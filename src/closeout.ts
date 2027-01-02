import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { buildCard, checkMessage, type CheckedRound, type CloseoutFile, closingMarkdown, markChanges, noteLabel, savedFeedback } from './closeout-card.js';
import { CloseoutDrafts, type Draft, type DraftStep, type StoredDraft } from './closeout-drafts.js';
import type { CloseoutInput, CloseoutNote, commitSchema } from './closeout-schema.js';
import { OperationError, PracticeError } from './errors.js';
import { NoteError } from './paths.js';
import type { Practice } from './practice.js';
import { practiceNoteDomain } from './practice-domains.js';
import type { ReviewProgress } from './srs/schedule.js';

/** An unsaved preview can be saved for this long. */
const VALID_MS = 7 * 24 * 60 * 60 * 1000;
/** Longer than any request can run, so a write of the old preview cannot land after a new one is stored. */
const SAVING_MS = 15_000;
/** A mark this fresh still covers the write about to start. */
const MARK_FRESH_MS = 3_000;
/** Failures the same preview can get past; anything else needs a new preview. */
const RETRY = new Set(['timeout', 'note_unavailable', 'closeout_busy']);

type Round = Parameters<Practice['finishRound']>[0];
/** What a closeout needs from the practice service. */
export type CloseoutRounds = Pick<Practice, 'read' | 'passCriteria' | 'nextReview' | 'previewRound' | 'expectedRound' | 'recordRound' | 'completeRound' | 'roundResult' | 'recordHoldsReflection' | 'reviewProgress' |
  'checkCanvas' | 'canvasHolds' | 'saveCanvas' | 'checkCreate' | 'createNote' | 'planUpdate' | 'updateNote'>;

export interface CloseoutStatus {
  state: 'ready' | 'partial' | 'saved' | 'closed' | 'replaced' | 'expired' | 'outdated';
  saved: string[];
  /** Whether the review record is saved, by this preview or in chat. */
  recorded: boolean;
  /** The round was recorded in chat with another reflection than the card shows, or none, so the card must not show it. */
  reflection_differs?: boolean;
  /** `retry`: the same preview can be tried again. Otherwise the chat must make a new one. */
  failed?: { key: string; code: string; retry: boolean };
  result?: Awaited<ReturnType<Practice['roundResult']>>;
  /** Where the item stands on the schedule, only once everything is saved. */
  progress?: ReviewProgress;
  block_signals?: { block: string; result: string }[];
}

const digest = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const refuse = (code: string, guidance: string) => new PracticeError(code, undefined, guidance);
const has = (error: unknown, ...codes: string[]) => error instanceof OperationError && codes.includes(error.code);

/**
 * Closes a round from one confirmed preview. `preview` checks and stores everything the learner is shown;
 * `commit` writes it, one file per call, in a fixed order; `status` tells what is saved. The practice
 * service keeps every rule about notes, canvases and reviews.
 */
export class Closeout {
  constructor(private readonly rounds: CloseoutRounds, private readonly drafts: CloseoutDrafts, private readonly signal: AbortSignal,
    private readonly now: () => number = Date.now) {}

  async preview(input: CloseoutInput) {
    const { topic, attempt } = input, attemptId = attempt?.attempt_id ?? input.ungraded?.attempt_id ?? '';
    const key = CloseoutDrafts.key(topic.id, attemptId);
    const prior = await this.drafts.load(key);
    if (prior && !this.settled(prior.draft) && this.saving(prior.draft)) throw refuse('closeout_saving', 'The previous preview is being saved. Wait 15 seconds, then try again.');
    const earlier = new Set(prior?.draft.steps.filter(step => prior.draft.state.done.includes(step.key)).map(step => step.fingerprint));
    const files = await this.checkFiles(input, earlier);
    const progress = files.find(file => file.path === input.progress_path)?.text;
    const round = await this.checkRound(input, progress);
    checkMessage(input, attempt ? round : null, await this.rounds.passCriteria(topic.domain));
    const steps: DraftStep[] = files.map(({ step }) => step), done = files.filter(file => file.saved).map(({ step }) => step.key);
    const cardFiles = files.map(({ file }) => file);
    if (attempt && !round.archived) {
      steps.push({ key: 'record', kind: 'record', fingerprint: digest(['record', topic.id, attemptId]) });
      cardFiles.push({ key: 'record', label: round.reflection ? 'Review record with your reflection' : 'Review record', change: round.existing ? 'updated' : 'new' });
      if (round.recorded) done.push('record');
      if (input.progress_path) {
        const step: DraftStep = { key: 'complete', kind: 'complete', fingerprint: digest(['complete', topic.id, attemptId]) };
        steps.push(step);
        cardFiles.push({ key: 'complete', label: 'Session and profile', change: 'updated' });
        if (earlier.has(step.fingerprint)) done.push('complete');
      }
    }
    // Compose every version now, so one that cannot be saved is refused before the learner sees it.
    const card = markChanges(buildCard(input, round, cardFiles), prior?.draft.content?.card, input.appeal), { best_solution } = card;
    if (attempt) for (const view of ['shown', 'not_viewed', 'after_save'] as const) savedFeedback(input, view);
    const draft: Draft = { version: 1, preview_id: CloseoutDrafts.newId(key), ...(best_solution?.show === 'on_request' ? { solution_preview_id: CloseoutDrafts.newId(key) } : {}),
      created_at: this.now(), item_id: topic.id, attempt_id: attemptId, graded: attempt !== undefined && !round.archived, steps, state: { done },
      content: { input, card, ...(round.outcome ? { expected: round.outcome } : {}) } };
    let stored: StoredDraft;
    try { stored = await this.drafts.save(this.settled(draft) && steps.length ? this.compact(draft) : draft, prior?.revision); } catch (error) {
      if (has(error, 'revision_conflict')) throw refuse('closeout_busy', 'Another preview or save of this round is running. Try again.');
      throw error;
    }
    return { preview_id: draft.preview_id, ...(draft.solution_preview_id ? { solution_preview_id: draft.solution_preview_id } : {}), card,
      status: this.describe(stored.draft), closing_message: closingMarkdown(card) };
  }

  /** Writes the next missing file of a confirmed preview. */
  async commit({ preview_id, verdict }: z.infer<typeof commitSchema>): Promise<CloseoutStatus> {
    let stored = await this.drafts.byId(preview_id);
    const blocked = this.blocked(stored?.draft);
    if (!stored || blocked) return blocked ? this.withResult(blocked, stored?.draft) : this.gone('replaced');
    const { draft } = stored, { state } = draft, { input, expected, card } = draft.content!;
    // The card offers the verdict exactly when one is needed; a recorded attempt needs none.
    const asked = card.buttons.not_accepted && !state.accepted;
    const recorded = asked && (await this.rounds.expectedRound(input.topic, this.attempt(input))).recorded;
    if (recorded) {
      // Saved in chat after the preview: the verdict is settled, only the other files are missing.
      if (verdict === 'not_accepted') throw refuse('attempt_already_recorded', 'The round was recorded in chat, so it cannot be rejected here.');
    } else if (asked) {
      if (verdict === 'not_accepted') {
        await this.update(stored, current => { current.closed = true; });
        return this.gone('closed');
      }
      if (verdict !== 'accepted') throw refuse('verdict_required', 'The learner must report the Accepted verdict for this submission.');
    } else if (verdict !== undefined && !(verdict === 'accepted' && state.accepted)) throw new PracticeError('verdict_mismatch');
    const step = draft.steps.find(candidate => !state.done.includes(candidate.key));
    if (!step) return this.describe(draft);
    try {
      let differs = state.reflection_differs;
      // The learner confirmed a result and date, so nothing is written once they would come out differently.
      if (expected && !state.done.includes('record')) {
        const current = await this.rounds.expectedRound(input.topic, this.attempt(input));
        if (!current.recorded && digest(current.outcome ?? null) !== digest(expected)) return { ...this.describe(draft), state: 'outdated' };
        differs = await this.reflectionDiffers(input, current.recorded);
      }
      if (state.saving_at === undefined || this.now() - state.saving_at > MARK_FRESH_MS || state.chosen === undefined || differs !== state.reflection_differs) {
        stored = await this.update(stored, current => {
          current.saving_at = this.now();
          // Both ids name this preview; the one saving started with decides what the record says.
          current.chosen ??= preview_id;
          if (verdict === 'accepted') current.accepted = true;
          if (differs) current.reflection_differs = true;
        });
      }
      const signals = await this.write(stored.draft, step);
      stored = await this.update(stored, current => {
        if (!current.done.includes(step.key)) current.done.push(step.key);
        current.saving_at = this.now();
        if (signals) current.signals = signals;
      });
      return this.describe(stored.draft);
    } catch (error) {
      const code = this.signal.aborted ? 'timeout' : error instanceof OperationError ? error.code : 'note_unavailable';
      if (code === 'closeout_replaced') return this.gone('replaced');
      // A lost race on the record or session is settled by reading them again.
      const retry = RETRY.has(code) || (code === 'revision_conflict' && (step.kind === 'record' || step.kind === 'complete'));
      return { ...this.describe(stored.draft), state: code === 'round_outcome_changed' ? 'outdated' : stored.draft.state.done.length ? 'partial' : 'ready', failed: { key: step.key, code, retry } };
    }
  }

  /** What is saved now, with the server's result, coverage and schedule progress once everything is. */
  async status({ preview_id }: { preview_id: string }): Promise<CloseoutStatus> {
    const stored = await this.drafts.byId(preview_id);
    if (!stored) return this.gone('replaced');
    return this.withResult(this.blocked(stored.draft) ?? this.describe(stored.draft), stored.draft);
  }

  private async withResult(status: CloseoutStatus, draft?: Draft): Promise<CloseoutStatus> {
    if (!draft || draft.state.closed) return status;
    if (status.state === 'saved') {
      const [result, progress] = await Promise.all([draft.graded ? this.rounds.roundResult(draft.item_id, draft.attempt_id) : undefined, this.rounds.reviewProgress(draft.item_id)]);
      return { ...status, ...(result === undefined ? {} : { result }), ...(progress ? { progress } : {}) };
    }
    if (!draft.graded) return status;
    // The round may have been saved in chat after this preview.
    if (!status.recorded && draft.content?.input.attempt) {
      const { input } = draft.content, { recorded } = await this.rounds.expectedRound(input.topic, this.attempt(input));
      return { ...status, recorded, ...(await this.reflectionDiffers(input, recorded) ? { reflection_differs: true } : {}) };
    }
    return status;
  }

  /** Whether an attempt recorded elsewhere holds other words than this preview shows; true or undefined, as it is stored. */
  private async reflectionDiffers({ topic, attempt }: CloseoutInput, recorded: boolean): Promise<true | undefined> {
    if (!recorded || attempt?.reflection === undefined) return undefined;
    return await this.rounds.recordHoldsReflection(topic.id, attempt.attempt_id, attempt.reflection) ? undefined : true;
  }

  private gone(state: CloseoutStatus['state']): CloseoutStatus { return { state, saved: [], recorded: false }; }
  private settled(draft: Draft) { return draft.steps.every(step => draft.state.done.includes(step.key)); }
  private saving(draft: Draft) { return draft.state.saving_at !== undefined && this.now() - draft.state.saving_at < SAVING_MS; }

  private describe({ steps, state }: Draft): CloseoutStatus {
    const complete = steps.length > 0 && steps.every(step => state.done.includes(step.key));
    return { state: complete ? 'saved' : state.done.length ? 'partial' : 'ready', saved: [...state.done], recorded: state.done.includes('record'),
      ...(state.reflection_differs ? { reflection_differs: true } : {}), ...(state.signals?.length ? { block_signals: state.signals } : {}) };
  }

  /** The status of a preview nothing more can be saved from. */
  private blocked(draft?: Draft): CloseoutStatus | undefined {
    if (!draft) return undefined;
    if (draft.state.closed) return this.gone('closed');
    const status = this.describe(draft);
    if (status.state === 'saved' || !draft.content) return { ...status, state: 'saved' };
    // A save that has started may always be finished.
    if (!draft.state.done.length && this.now() - draft.created_at > VALID_MS) return this.gone('expired');
    return undefined;
  }

  /** Keeps what a retry, a double click and a reopened card need, without the private content. */
  private compact(draft: Draft): Draft {
    const receipt = { ...draft, steps: draft.steps.map(({ key, kind, fingerprint }) => ({ key, kind, fingerprint })) };
    delete receipt.content;
    return receipt;
  }

  /** Changes a draft's state, keeping what a concurrent save of the same preview stored meanwhile. */
  private async update(stored: StoredDraft, change: (state: Draft['state']) => void): Promise<StoredDraft> {
    let current = stored;
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = structuredClone(current.draft.state);
      change(state);
      const next = { ...current.draft, state };
      try { return await this.drafts.save(this.settled(next) ? this.compact(next) : next, current.revision); } catch (error) {
        if (!has(error, 'revision_conflict')) throw error;
        const latest = await this.drafts.byId(stored.draft.preview_id);
        if (!latest || latest.draft.state.closed) throw new PracticeError('closeout_replaced');
        if (!latest.draft.content) return latest;
        current = latest;
      }
    }
    throw new PracticeError('closeout_busy');
  }

  private async checkRound(input: CloseoutInput, progress?: string): Promise<CheckedRound> {
    const { topic, attempt } = input;
    if (!attempt) {
      return { passed: false, existing: false, recorded: false, archived: false, next_review: await this.rounds.nextReview(topic.id) };
    }
    const round = await this.rounds.previewRound(this.round(input, input.message.best_solution?.shown ? 'shown' : 'not_viewed'), progress);
    const { reflection } = attempt;
    if (!round.recorded) return { ...round, ...(round.archived ? {} : { reflection }) };
    // The card repeats what was recorded, not what this call says.
    const [result, differs] = await Promise.all([this.rounds.roundResult(topic.id, attempt.attempt_id), this.reflectionDiffers(input, true)]);
    return { ...round, passed: result?.passed ?? round.passed, ...(differs ? {} : { reflection }) };
  }

  /** The attempt as the practice service judges it. */
  private attempt({ attempt, primer }: CloseoutInput): Round['attempt'] { return { ...attempt!, ...(primer ? { primer } : {}) }; }

  /** The round in the form the practice service records. */
  private round(input: CloseoutInput, view: Parameters<typeof savedFeedback>[1]): Round {
    const { topic, progress_path, message } = input;
    return { topic, progress_path, attempt: { ...this.attempt(input), ...(message.best_solution ? { observations: savedFeedback(input, view) } : {}) } };
  }

  /** Checks every file against its current state; `saved` ones already hold what this preview would write. */
  private async checkFiles(input: CloseoutInput, earlier: ReadonlySet<string>) {
    const { canvas, notes, topic } = input;
    const paths = [...notes.map(note => note.path), ...(canvas ? [canvas.path] : [])];
    if (new Set(paths).size !== paths.length) throw refuse('duplicate_path', 'Send one entry for each file.');
    if (paths.some(path => practiceNoteDomain(path) !== topic.domain)) throw new NoteError('invalid_path');
    type Checked = { path: string; step: DraftStep; file: CloseoutFile; saved: boolean; text?: string };
    const checked: Promise<Checked>[] = [];
    if (canvas) checked.push(this.checkCanvas(canvas, topic.domain === 'sd-blocks' ? 'Review canvas' : 'Canvas'));
    notes.forEach((note, index) => checked.push(this.checkNote(note, index, earlier)));
    return Promise.all(checked);
  }

  private async checkCanvas(canvas: NonNullable<CloseoutInput['canvas']>, label: string) {
    const { digest: drawing, state } = await this.rounds.checkCanvas(canvas.path, canvas.snapshot, canvas.revision);
    if (state === 'changed') throw refuse('revision_conflict', 'The saved canvas changed. Read it again before making a new preview.');
    return { path: canvas.path, saved: state === 'saved', file: { key: 'canvas', label, change: canvas.revision === null ? 'new' as const : 'updated' as const },
      step: { key: 'canvas', kind: 'canvas' as const, fingerprint: digest(['canvas', canvas.path, drawing]), digest: drawing } };
  }

  private async checkNote(note: CloseoutNote, index: number, earlier: ReadonlySet<string>) {
    const { path, content, revision, edits } = note, creates = content !== undefined;
    if (creates ? revision !== undefined || edits !== undefined : revision === undefined || edits === undefined) {
      throw refuse('invalid_note_change', 'Send content for a new note, or revision with edits for an existing one.');
    }
    const step: DraftStep = { key: `note-${index + 1}`, kind: 'note', note: index, fingerprint: digest(['note', note]) };
    const file: CloseoutFile = { key: step.key, label: noteLabel(path), change: creates ? 'new' : 'updated' };
    if (earlier.has(step.fingerprint)) return { path, step, file, saved: true };
    if (!creates) {
      const text = await this.rounds.planUpdate(path, revision!, edits!);
      return { path, step: { ...step, digest: digest(text) }, file, saved: false, text };
    }
    await this.rounds.checkCreate(path, content);
    const current = await this.text(path);
    if (current !== undefined && current !== content) throw refuse('note_already_exists', 'Read the existing note and send an update instead.');
    return { path, step: { ...step, digest: digest(content) }, file, saved: current !== undefined };
  }

  private async text(path: string) {
    try { return (await this.rounds.read(path)).text; } catch (error) {
      if (has(error, 'note_unavailable')) return undefined;
      throw error;
    }
  }

  /** Writes one step. A write that lost a race, or whose answer was lost, counts once the file holds the previewed content. */
  private async write(draft: Draft, step: DraftStep) {
    const { input, expected, card } = draft.content!, { state } = draft;
    const view = card.best_solution?.show === 'after_save' ? 'after_save' : card.best_solution?.show === 'now' || state.chosen === draft.solution_preview_id ? 'shown' : 'not_viewed';
    if (step.kind === 'record') { await this.rounds.recordRound(this.round(input, view), expected); return undefined; }
    if (step.kind === 'complete') {
      const { block_signals } = await this.rounds.completeRound(this.round(input, view)) as { block_signals?: { block: string; result: string }[] };
      return block_signals?.map(({ block, result }) => ({ block, result }));
    }
    try {
      if (step.kind === 'canvas') await this.rounds.saveCanvas(input.canvas!.path, { snapshot: input.canvas!.snapshot }, input.canvas!.revision);
      else {
        const note = input.notes[step.note!]!;
        if (note.content !== undefined) await this.rounds.createNote(note.path, note.content);
        else await this.rounds.updateNote(note.path, note.revision!, note.edits!);
      }
    } catch (error) {
      if (!has(error, 'revision_conflict', 'canvas_review_superseded') || !await this.holds(input, step)) throw error;
    }
    return undefined;
  }

  private async holds(input: CloseoutInput, step: DraftStep) {
    if (step.kind === 'canvas') {
      try { return await this.rounds.canvasHolds(input.canvas!.path, step.digest!); } catch (error) {
        if (has(error, 'note_unavailable')) return false;
        throw error;
      }
    }
    const text = await this.text(input.notes[step.note!]!.path);
    return text !== undefined && digest(text) === step.digest;
  }
}
