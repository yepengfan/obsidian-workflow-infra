import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { type CloseoutFile, closingMarkdown, markChanges, noteLabel, type SolutionView } from './closeout-card.js';
import { CloseoutDrafts, type Draft, type DraftStep, type StoredDraft } from './closeout-drafts.js';
import type { CloseoutInput, CloseoutNote, commitSchema } from './closeout-schema.js';
import { closeoutSubject, type CurrentRecord, type SubjectRounds } from './closeout-subject.js';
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

/** What a closeout needs from the practice service. */
export type CloseoutRounds = SubjectRounds & Pick<Practice, 'read' | 'roundResult' | 'redoResult' | 'reviewProgress' |
  'checkCanvas' | 'canvasHolds' | 'saveCanvas' | 'checkCreate' | 'createNote' | 'planUpdate' | 'updateNote'>;

export interface CloseoutStatus {
  state: 'ready' | 'partial' | 'saved' | 'closed' | 'replaced' | 'expired' | 'outdated';
  saved: string[];
  /** Whether the review record is saved, by this preview or in chat. */
  recorded: boolean;
  /** The round was recorded in chat with another reflection than the card shows, or none, so the card must not show it. */
  reflection_differs?: boolean;
  /** The same for its mistake notes. */
  mistakes_differ?: boolean;
  /** `retry`: the same preview can be tried again. Otherwise the chat must make a new one. */
  failed?: { key: string; code: string; retry: boolean };
  result?: Awaited<ReturnType<Practice['roundResult']>> | Awaited<ReturnType<Practice['redoResult']>>;
  /** Where the item stands on the schedule, only once everything is saved. */
  progress?: ReviewProgress;
  block_signals?: { block: string; result: string }[];
}

const digest = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const refuse = (code: string, guidance: string) => new PracticeError(code, undefined, guidance);
const has = (error: unknown, ...codes: string[]) => error instanceof OperationError && codes.includes(error.code);

type Differences = Pick<CloseoutStatus, 'reflection_differs' | 'mistakes_differ'>;
/** Only what differs, so a status without differences names none. */
const differing = ({ reflection_differs, mistakes_differ }: Differences | CurrentRecord): Differences =>
  ({ ...(reflection_differs ? { reflection_differs } : {}), ...(mistakes_differ ? { mistakes_differ } : {}) });

/**
 * Closes a round or a redo from one confirmed preview. `preview` checks and stores everything the learner is shown;
 * `commit` writes it, one file per call, in a fixed order; `status` tells what is saved. The practice
 * service keeps every rule about notes, canvases and reviews.
 */
export class Closeout {
  constructor(private readonly rounds: CloseoutRounds, private readonly drafts: CloseoutDrafts, private readonly signal: AbortSignal,
    private readonly now: () => number = Date.now) {}

  async preview(input: CloseoutInput) {
    const { topic } = input, subject = closeoutSubject(input, this.rounds), { attemptId } = subject;
    const key = CloseoutDrafts.key(topic.id, attemptId);
    const prior = await this.drafts.load(key);
    if (prior && !this.settled(prior.draft) && this.saving(prior.draft)) throw refuse('closeout_saving', 'The previous preview is being saved. Wait 15 seconds, then try again.');
    const earlier = new Set(prior?.draft.steps.filter(step => prior.draft.state.done.includes(step.key)).map(step => step.fingerprint));
    const files = await this.checkFiles(input, earlier);
    const progress = files.find(file => file.path === input.progress_path)?.text;
    const { record, expected, card: build } = await subject.check(progress);
    const steps: DraftStep[] = files.map(({ step }) => step), done = files.filter(file => file.saved).map(({ step }) => step.key);
    const cardFiles = files.map(({ file }) => file);
    if (record) {
      steps.push({ key: 'record', kind: 'record', fingerprint: digest(['record', topic.id, attemptId]) });
      cardFiles.push({ key: 'record', label: record.label, change: record.change });
      if (record.saved) done.push('record');
      if (input.progress_path) {
        const step: DraftStep = { key: 'complete', kind: 'complete', fingerprint: digest(['complete', topic.id, attemptId]) };
        steps.push(step);
        cardFiles.push({ key: 'complete', label: 'Session and profile', change: 'updated' });
        if (earlier.has(step.fingerprint)) done.push('complete');
      }
    }
    const card = markChanges(build(cardFiles), prior?.draft.content?.card, input.appeal), { best_solution } = card;
    const draft: Draft = { version: 1, preview_id: CloseoutDrafts.newId(key), ...(best_solution?.show === 'on_request' ? { solution_preview_id: CloseoutDrafts.newId(key) } : {}),
      created_at: this.now(), item_id: topic.id, attempt_id: attemptId, graded: record !== undefined, ...(input.redo ? { redo: true } : {}), steps, state: { done },
      content: { input, card, ...(expected ? { expected } : {}) } };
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
    const { draft } = stored, { state } = draft, { input, expected, card } = draft.content!, subject = closeoutSubject(input, this.rounds, card);
    // The card offers the verdict exactly when one is needed; a recorded attempt needs none.
    const asked = card.buttons.not_accepted && !state.accepted;
    const recorded = asked && (await subject.current()).recorded;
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
      let differs: Differences = state;
      // The learner confirmed a result and date, so nothing is written once they would come out differently.
      if (expected && !state.done.includes('record')) {
        const current = await subject.current();
        if (!current.recorded && digest(current.outcome ?? null) !== digest(expected)) return { ...this.describe(draft), state: 'outdated' };
        differs = current;
      }
      if (state.saving_at === undefined || this.now() - state.saving_at > MARK_FRESH_MS || state.chosen === undefined || differs.reflection_differs !== state.reflection_differs || differs.mistakes_differ !== state.mistakes_differ) {
        stored = await this.update(stored, current => {
          current.saving_at = this.now();
          // Both ids name this preview; the one saving started with decides what the record says.
          current.chosen ??= preview_id;
          if (verdict === 'accepted') current.accepted = true;
          Object.assign(current, differing(differs));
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
      // A redo moves no step of the schedule.
      if (draft.redo) return { ...status, result: await this.rounds.redoResult(draft.item_id, draft.attempt_id) };
      const [result, progress] = await Promise.all([draft.graded ? this.rounds.roundResult(draft.item_id, draft.attempt_id) : undefined, this.rounds.reviewProgress(draft.item_id)]);
      return { ...status, ...(result === undefined ? {} : { result }), ...(progress ? { progress } : {}) };
    }
    if (!draft.graded) return status;
    // It may have been recorded in chat after this preview.
    if (!status.recorded && draft.content) {
      const current = await closeoutSubject(draft.content.input, this.rounds, draft.content.card).current();
      return { ...status, recorded: current.recorded, ...differing(current) };
    }
    return status;
  }

  private gone(state: CloseoutStatus['state']): CloseoutStatus { return { state, saved: [], recorded: false }; }
  private settled(draft: Draft) { return draft.steps.every(step => draft.state.done.includes(step.key)); }
  private saving(draft: Draft) { return draft.state.saving_at !== undefined && this.now() - draft.state.saving_at < SAVING_MS; }

  private describe({ steps, state }: Draft): CloseoutStatus {
    const complete = steps.length > 0 && steps.every(step => state.done.includes(step.key));
    return { state: complete ? 'saved' : state.done.length ? 'partial' : 'ready', saved: [...state.done], recorded: state.done.includes('record'),
      ...differing(state), ...(state.signals?.length ? { block_signals: state.signals } : {}) };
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
    const view: SolutionView = card.best_solution?.show === 'after_save' ? 'after_save' : card.best_solution?.show === 'now' || state.chosen === draft.solution_preview_id ? 'shown' : 'not_viewed';
    if (step.kind === 'record' || step.kind === 'complete') return closeoutSubject(input, this.rounds, card).write(step.kind, view, expected);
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
