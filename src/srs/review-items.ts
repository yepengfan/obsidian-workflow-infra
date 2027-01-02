import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { z } from 'zod';
import { PracticeError } from '../errors.js';
import { NoteError } from '../paths.js';
import { parsePracticeNote } from '../practice-note.js';
import { conceptIdSchema, REVIEW_ITEMS_PREFIX, reviewSummarySchema as summarySchema, slugSchema, type ReviewSummary } from '../practice-schema.js';
import type { IndexedReview } from '../review-index.js';
import { judge, type CriterionResult, type PassCriterion } from './criteria.js';
import { escapeRedos, latestPassed, ownText, parseRecords, type PracticeRecord, renderEntry, renderRedo } from './history.js';
import { type ComesBack, comesBack, type ExaminedTargets, holdsItem, type MistakeNote, missedInRedo, missedInRound, nextOpenPoints, type OpenPoint, openPoints, openPointsSchema, type QueuedRedo, queuedRedo, recordedMissed, recordedNotes, renderMistakes, stageOfPlacement } from './mistakes.js';
import { type ExaminedResult, readResults } from './results.js';
import { nextSchedule, passEffect, type ScheduleConfig, type ScheduleState } from './schedule.js';

const text = z.string().max(12000);
const requiredText = text.refine(value => value.trim().length > 0);
const itemSchema = summarySchema.extend({ prompt: requiredText, source: text.optional(), concept_ids: z.array(conceptIdSchema).max(50).default([]), attempt_ids: z.array(z.string()).max(5000).default([]),
  /** Where each attempt was finished from, an opaque key such as a session note path, when its caller named one. */
  attempt_sessions: z.record(z.string(), z.string()).default({}),
  /** What each attempt was about, an opaque key such as a problem id, when its caller named one. */
  attempt_subjects: z.record(z.string(), z.string()).default({}),
  /** The redos in the history, which are not rounds and so never in `attempt_ids`. */
  redo_ids: z.array(z.string()).max(5000).default([]),
  open_points: openPointsSchema });

export function serializeNote(metadata: Record<string, unknown>, body: string) { return `---\n${stringify(metadata)}---\n${body}`; }

/** Read and conditional-write access to review notes. */
export interface ReviewNotes {
  read(path: string): Promise<{ text: string; revision: string }>;
  put(path: string, text: string, revision?: string): Promise<string>;
}

/** The active rows the index holds for one domain. */
export interface ActiveReviews<Domain extends string> {
  activeReviews(domain: Domain, signal: AbortSignal): Promise<IndexedReview[]>;
}

export interface NewReview<Domain extends string> {
  id: string; domain: Domain; title: string; prompt: string;
  source?: string; review_focus?: string; concept_ids?: string[];
}

/** One ended attempt, judged against every pass criterion of its module. */
export interface RecordedAttempt {
  id: string; revision: string; attempt_id: string; reflection?: string; completed_on: string;
  criteria: readonly CriterionResult[]; submission?: string; observations?: string;
  /** Records the item's first attempt as a placement; see `nextSchedule`. */
  placement?: boolean;
  /** A module's own history section, rendered after the criteria. */
  details?: string;
  /** What the attempt examined, when its missed targets come back as redos. */
  examined?: ExaminedTargets;
  /**
   * An opaque key for where the attempt was finished from, stored with the
   * attempt in the same conditional write, so a caller can tell a retry from
   * the same place apart from a reuse of the attempt id elsewhere.
   */
  session?: string;
  /** An opaque key for what the attempt was about, stored in the same write, so a retry cannot change it. */
  subject?: string;
  /** The outcome the learner confirmed; recording a different one is refused with `round_outcome_changed`. */
  expected?: RoundOutcome;
}

/** One missed target, redone on its own. */
export interface RecordedRedo {
  id: string; attempt_id: string; completed_on: string;
  /** How long it took, in whole minutes. */
  minutes: number;
  answer: { readonly id: string; readonly result: ExaminedResult; readonly evidence: string };
  /** The new note, when the target was missed again. */
  note?: MistakeNote;
  submission?: string;
  /** What the learner confirmed; recording something else is refused with `round_outcome_changed`. */
  expected?: RedoOutcome;
}

/** What a redo leaves: its result, the target's new redo date, and its item's stage and next review, which it never changes. */
export interface RedoOutcome { result: ExaminedResult; due: string | null; stage: number; next_review: string | null }

/** A missed target of one record: its saved note, if it has one, and how it comes back. */
export type MissedTarget = ComesBack & { readonly note?: MistakeNote };

/** A redo as the learner sees it, before or after the save. */
export interface ShownRedo {
  readonly recorded: boolean;
  readonly outcome: RedoOutcome;
  /** The target when it was missed again; none once it was answered right. */
  readonly missed: readonly MissedTarget[];
  /** How many wrong targets of the item still wait for their redo. */
  readonly left: number;
  readonly completed_on: string;
}

/** What recording an attempt changes, as far as a learner sees it. */
export interface RoundOutcome { passed: boolean; status: string; stage: number; next_review: string | null; round: number }

/** What recording an attempt now would give; see `ReviewItems.expected`. */
export interface ExpectedRound {
  readonly existing: boolean;
  readonly next_review: string | null;
  readonly passed: boolean;
  readonly recorded: boolean;
  readonly archived: boolean;
  /** Only for an attempt that can be recorded, as are the fields after it. */
  readonly outcome?: RoundOutcome;
  readonly repeats?: boolean;
  readonly held?: boolean;
  /** How each missed target comes back; absent while the module has no redos. */
  readonly missed?: readonly MissedTarget[];
}

/** How one module's items are scheduled and judged. */
export interface ReviewPolicy {
  readonly schedule: ScheduleConfig;
  readonly criteria: readonly PassCriterion[];
  /** The stage a passed placement moves to; absent when the module records no placements. */
  readonly placementStage?: number;
  /** How a wrong target of a round comes back on its own; absent when the module has no redos. */
  readonly redo?: {
    readonly afterDays: number;
    /** The time one redo takes. */
    readonly minutes: number;
    /** Every target of an item that exists now. An open one that was renamed or removed no longer counts. */
    targets(itemId: string): Promise<readonly string[]>;
  };
}

export interface ReviewItemsDependencies<Domain extends string> {
  readonly notes: ReviewNotes;
  readonly index: ActiveReviews<Domain>;
  /** Whether a domain belongs to a registered module. */
  registered(domain: string): domain is Domain;
  /** Checks that the domain may be used and returns its policy. */
  policy(domain: Domain): Promise<ReviewPolicy>;
  today(): string;
  readonly signal: AbortSignal;
}

/** `redo_first` counts the redos that are part of the item's normal round. */
type QueueEntry = ReviewSummary & { redo_first?: number };
type Queue = Record<'overdue' | 'today' | 'unstarted' | 'upcoming', QueueEntry[]>;
type QueueRow = ReviewSummary & { redo?: QueuedRedo | null };
type Note = Awaited<ReturnType<ReviewItems<string>['note']>>;

/** How often a redo is checked again after another write reached its note first. */
const REDO_TRIES = 3;

/**
 * The spaced-repetition core: review items, the due queue and recorded
 * attempts. Every module follows the same schedule rule; a module supplies
 * only its configuration and pass criteria.
 */
export class ReviewItems<Domain extends string> {
  constructor(private readonly deps: ReviewItemsDependencies<Domain>) {}

  /** Reads one item. Outside the queue, an item of an unregistered domain is refused. */
  async note(id: string, forQueue = false) {
    const path = REVIEW_ITEMS_PREFIX + slugSchema.parse(id) + '.md';
    const note = await this.deps.notes.read(path);
    const parsed = parsePracticeNote(note.text);
    const item = itemSchema.parse(parsed.metadata);
    if (item.id !== id) throw new PracticeError('review_id_mismatch');
    if (!forQueue && !this.deps.registered(item.domain)) throw new PracticeError('unsupported_practice_domain');
    return { ...note, ...parsed, item, path };
  }

  private queue(rows: readonly QueueRow[], day: string) {
    const queue: Queue = { overdue: [], today: [], unstarted: [], upcoming: [] };
    const ordered = [...rows].sort((a, b) => (a.next_review ?? '').localeCompare(b.next_review ?? '') || a.id.localeCompare(b.id));
    for (const row of ordered) {
      const entry: QueueEntry = { ...summarySchema.parse(row), ...(row.redo?.merged ? { redo_first: row.redo.points } : {}) };
      if (row.next_review === null) queue.unstarted.push(entry);
      else if (row.next_review < day) queue.overdue.push(entry);
      else if (row.next_review === day) queue.today.push(entry);
      else queue.upcoming.push(entry);
    }
    return queue;
  }

  async reviews(domain: Domain) {
    const policy = await this.deps.policy(domain), day = this.deps.today();
    const rows = (await this.currentReviews(await this.indexed(domain), day, policy)).filter(row => row.domain === domain && row.status === 'active');
    return { date: day, domain, ...this.queue(rows, day), ...(policy.redo ? { redos: this.redos(rows) } : {}) };
  }

  /** The redos that are not part of a normal round, one entry per item. It never names a target. */
  private redos(rows: readonly QueueRow[]) {
    return rows.flatMap(({ id, title, redo }) => redo && !redo.merged ? [{ id, title, due: redo.due, points: redo.points, minutes: redo.minutes }] : [])
      .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  }

  private async indexed(domain: Domain) {
    try { return await this.deps.index.activeReviews(domain, this.deps.signal); }
    catch {
      this.deps.signal.throwIfAborted();
      throw new PracticeError('review_index_unavailable');
    }
  }

  /** Confirms due and unstarted rows, and those with a redo, against their notes, four at a time. */
  private async currentReviews(indexed: IndexedReview[], day: string, policy: ReviewPolicy) {
    const summary = (row: ReviewSummary): ReviewSummary => summarySchema.parse(row);
    const needsNote = (row: IndexedReview) => row.next_review === null || row.next_review <= day || (policy.redo !== undefined && row.redo_due !== undefined);
    const rows: QueueRow[] = indexed.filter(row => !needsNote(row)).map(summary);
    const unconfirmed = indexed.filter(needsNote);
    for (let index = 0; index < unconfirmed.length; index += 4) {
      rows.push(...await Promise.all(unconfirmed.slice(index, index + 4).map(async row => {
        const note = await this.note(row.id, true);
        return { ...summary(note.item), redo: await this.redo(note, policy) };
      })));
    }
    return rows;
  }

  async review(id: string, includeHistory = false) {
    const note = await this.note(id);
    const { redo } = await this.deps.policy(note.item.domain as Domain);
    if (note.item.status !== 'active') throw new PracticeError('review_archived');
    const passed = latestPassed(note.metadata, note.body);
    return { ...summarySchema.parse(note.item), last_result: passed === null ? null : passed ? 'passed' as const : 'failed' as const, prompt: note.item.prompt, concept_ids: note.item.concept_ids, source: note.item.source ?? null,
      revision: note.revision, ...(includeHistory ? { history: note.body } : {}), ...(redo ? { open_points: this.open(note) } : {}) };
  }

  /** The item's open targets. Its history decides; only when that cannot be read back as the item's rounds does the saved copy. */
  private open(note: Note) {
    const records = this.records(note);
    return records ? openPoints(records) : note.item.open_points;
  }

  /** The item's rounds and redos, or undefined when its history cannot be read back as them. */
  private records({ item, body }: Note) {
    try {
      const records = parseRecords(body, item.redo_ids.length), rounds = records.filter(record => 'round' in record).length;
      return rounds === item.review_count && records.length === rounds + item.redo_ids.length ? records : undefined;
    } catch (error) {
      if (!(error instanceof PracticeError)) throw error;
      return undefined;
    }
  }

  /** Leaves out the open targets that no longer exist. Without redos this is not known, and they all stay. */
  private async existing(open: readonly OpenPoint[], id: string, { redo }: ReviewPolicy) {
    const targets = await redo?.targets(id);
    return targets ? open.filter(point => targets.includes(point.id)) : [...open];
  }

  /** The item's open redos as one entry, or null without any. */
  private async redo(note: Note, policy: ReviewPolicy) {
    return policy.redo ? queuedRedo(await this.existing(this.open(note), note.item.id, policy), note.item.next_review, this.deps.today(), policy.redo.minutes) : null;
  }

  /** The history is in date order, so nothing can be recorded for a day before its last record. */
  private checkOrder(note: Note, day: string) {
    const last = this.records(note)?.at(-1)?.date;
    if (last && day < last) throw new PracticeError('review_date_precedes_last_review', undefined, `Nothing was saved. The item already holds a record of ${last}, and its history stays in date order.`);
  }

  /**
   * The `Mistakes` section and the open targets an attempt leaves; undefined when it can leave none. Without redos
   * it adds no section and opens nothing, but it still closes what it answered right.
   */
  private async missed(note: Note | undefined, policy: ReviewPolicy, input: Pick<RecordedAttempt, 'completed_on' | 'examined'> & { id: string }) {
    const { redo } = policy;
    if (!input.examined || !(redo || note?.item.open_points.length)) return undefined;
    const { answers, notes } = input.examined, points = redo ? missedInRound(answers, input.completed_on, redo.afterDays) : [];
    const open = await this.existing(nextOpenPoints(note ? this.open(note) : [], answers, points), input.id, policy);
    return { open, points, ...(points.length ? { section: renderMistakes(points, notes) } : {}) };
  }

  /** Creates an unstarted item once; an existing item with the same domain and title is returned unchanged. */
  async add(input: NewReview<Domain>) {
    await this.deps.policy(input.domain);
    const metadata = { id: input.id, domain: input.domain, title: input.title.trim(), status: 'active', prompt: input.prompt,
      concept_ids: input.concept_ids ?? [], review_count: 0, stage: 0, last_review: null, next_review: null, attempt_ids: [], ...(input.source ? { source: input.source } : {}) };
    const body = `# ${metadata.title.replace(/[\r\n]/gu, ' ')}\n\n${input.review_focus ? '## Review focus\n\n' + input.review_focus + '\n\n' : ''}## Practice history\n`;
    try { await this.deps.notes.put(REVIEW_ITEMS_PREFIX + input.id + '.md', serializeNote(metadata, body)); }
    catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error;
      const existing = await this.note(input.id);
      if (existing.item.domain !== input.domain || existing.item.title !== metadata.title) throw new PracticeError('review_id_conflict');
      return { ...summarySchema.parse(existing.item), concept_ids: existing.item.concept_ids, created: false, revision: existing.revision };
    }
    return { ...summarySchema.parse(metadata), concept_ids: metadata.concept_ids, created: true };
  }

  private state({ item, metadata, body }: Note): ScheduleState {
    return { stage: item.stage, last_review: item.last_review, review_count: item.review_count, last_passed: latestPassed(metadata, body) };
  }

  /** The outcome of an attempt from the item's current note, if it has one, checked as `record` checks it. */
  private async outcome(note: Note | undefined, policy: ReviewPolicy, input: Pick<RecordedAttempt, 'id' | 'attempt_id' | 'completed_on' | 'criteria' | 'placement' | 'examined'>) {
    if (note?.item.redo_ids.includes(input.attempt_id)) throw new PracticeError('attempt_already_recorded', undefined, 'Nothing was saved. This attempt is already recorded as a redo, so it cannot be a round too.');
    if (input.completed_on > this.deps.today()) throw new PracticeError('review_date_is_in_future');
    if (input.placement && policy.placementStage === undefined) throw new PracticeError('placement_not_supported');
    // The schedule checks the order of rounds alone.
    if (note?.item.redo_ids.length) this.checkOrder(note, input.completed_on);
    const { passed, unmet } = judge(policy.criteria, input.criteria);
    const missed = await this.missed(note, policy, input), held = policy.redo !== undefined && missed !== undefined && holdsItem(missed.open);
    const item = { ...(note ? this.state(note) : { stage: 0, last_review: null, review_count: 0, last_passed: null }), held };
    const placement = input.placement ? policy.redo ? stageOfPlacement(input.examined?.answers ?? [], policy.placementStage!) : policy.placementStage : undefined;
    const change = nextSchedule(item, passed, input.completed_on, policy.schedule, placement);
    const outcome: RoundOutcome = { passed, status: change.status, stage: change.stage, next_review: change.next_review, round: change.review_count };
    return { unmet, change, outcome, missed, repeats: passed && passEffect(item, policy.schedule) === 'repeats', held };
  }

  /**
   * What recording the attempt now would give, without writing anything. `recorded` is true for an attempt
   * the item already holds and `archived` for a new attempt at an archived item, which cannot be recorded.
   * `repeats` is true for a pass that repeats the last stage, and `held` when a target that is still wrong is a reason; see `passEffect`.
   */
  async expected(topic: Pick<NewReview<Domain>, 'id' | 'domain' | 'title'>, input: Pick<RecordedAttempt, 'attempt_id' | 'completed_on' | 'criteria' | 'placement' | 'examined'>): Promise<ExpectedRound> {
    const policy = await this.deps.policy(topic.domain);
    const { passed } = judge(policy.criteria, input.criteria);
    let note: Note | undefined;
    try { note = await this.note(topic.id); } catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'note_unavailable') throw error;
    }
    const item = note?.item;
    if (item && (item.domain !== topic.domain || item.title !== topic.title.trim())) throw new PracticeError('review_id_conflict');
    const existing = item !== undefined, next_review = item?.next_review ?? null;
    if (item?.attempt_ids.includes(input.attempt_id)) return { existing, next_review, passed, recorded: true, archived: false };
    if (item && item.status !== 'active') return { existing, next_review, passed, recorded: false, archived: true };
    const { outcome, repeats, held, missed } = await this.outcome(note, policy, { ...input, id: topic.id });
    return { existing, next_review, passed, recorded: false, archived: false, outcome, repeats, held,
      ...(policy.redo && missed ? { missed: this.withNotes(comesBack(missed.points, missed.open, outcome, this.deps.today()), input.examined?.notes ?? []) } : {}) };
  }

  /** The missed targets of one saved record with their notes, and how each comes back as the item stands now. */
  async recordedMissed(id: string, record: PracticeRecord): Promise<MissedTarget[]> {
    const note = await this.note(id);
    return this.missedOf(note, record, await this.openNow(note));
  }
  private missedOf(note: Note, record: PracticeRecord, open: readonly OpenPoint[]) {
    const own = ownText(record);
    return this.withNotes(comesBack(recordedMissed(own, record.date), open, note.item, this.deps.today()), recordedNotes(own));
  }
  /** The item's open targets that exist now. */
  private async openNow(note: Note) { return this.existing(this.open(note), note.item.id, await this.deps.policy(note.item.domain as Domain)); }
  private withNotes(missed: readonly ComesBack[], notes: readonly MistakeNote[]): MissedTarget[] {
    return missed.map(target => {
      const note = notes.find(candidate => candidate.id === target.id);
      return note ? { ...target, note } : target;
    });
  }

  /** Records one attempt exactly once, judges it and appends it to the practice history. */
  async record(input: RecordedAttempt) {
    const note = await this.note(input.id);
    const policy = await this.deps.policy(note.item.domain as Domain), { criteria } = policy;
    if (note.item.attempt_ids.includes(input.attempt_id)) return { ...summarySchema.parse(note.item), recorded: false };
    if (note.item.status !== 'active') throw new PracticeError('review_archived');
    if (input.completed_on > this.deps.today()) throw new PracticeError('review_date_is_in_future');
    if (input.revision !== note.revision) throw new PracticeError('revision_conflict');
    const { unmet, change, outcome, missed } = await this.outcome(note, policy, input), { passed } = outcome;
    if (input.expected && !isDeepStrictEqual(outcome, input.expected)) throw new PracticeError('round_outcome_changed');
    // last_result replaces the legacy last_outcome.
    const metadata: Record<string, unknown> = { ...note.metadata, ...change, last_result: passed ? 'passed' : 'failed',
      unmet_criteria: unmet, attempt_ids: [...note.item.attempt_ids, input.attempt_id],
      ...(input.session ? { attempt_sessions: { ...note.item.attempt_sessions, [input.attempt_id]: input.session } } : {}),
      ...(input.subject ? { attempt_subjects: { ...note.item.attempt_subjects, [input.attempt_id]: input.subject } } : {}) };
    delete metadata.last_outcome;
    if (missed?.open.length) metadata.open_points = missed.open;
    else if (missed) delete metadata.open_points;
    // Once an item can have redos, learner text must not read as one.
    const verbatim = !policy.redo && !note.item.redo_ids.length, learner = (value?: string) => value === undefined || verbatim ? value : escapeRedos(value);
    const ordered = criteria.map(({ id, recorded_only }) => ({ ...input.criteria.find(result => result.id === id)!, recorded_only }));
    const entry = renderEntry({ date: input.completed_on, round: change.review_count, passed, nextReview: change.next_review,
      criteria: ordered, reflection: learner(input.reflection), submission: learner(input.submission), observations: learner(input.observations),
      placement: input.placement, details: [input.details, missed?.section].filter(section => section !== undefined).join('\n') });
    await this.deps.notes.put(note.path, serializeNote(metadata, note.body + entry), note.revision);
    return { ...summarySchema.parse(metadata), passed, unmet_criteria: unmet, recorded: true };
  }

  /** A redo the item already holds, as it was recorded; undefined when it holds none with this attempt id. */
  async recordedRedo(id: string, attemptId: string, target: string) {
    const note = await this.note(id);
    return note.item.redo_ids.includes(attemptId) ? this.savedRedo(note, attemptId, target, false) : undefined;
  }

  /** Whether the item holds a redo of this target with this attempt id; one id can also name a round or another target's redo. */
  async holdsRedo(id: string, attemptId: string, target: string) {
    const note = await this.note(id);
    return note.item.redo_ids.includes(attemptId) && this.redoRecord(note, attemptId).target === target;
  }

  /** The record of a saved redo. Each redo appends one id and one record, so both lists have the same order. */
  private redoRecord(note: Note, attemptId: string) {
    const records = this.records(note);
    if (!records) throw new PracticeError('invalid_practice_history');
    return records.filter(record => 'target' in record)[note.item.redo_ids.indexOf(attemptId)]!;
  }

  /** The result of a saved redo, with where its target and its item stand now. */
  private async savedRedo(note: Note, attemptId: string, target: string, recorded: boolean) {
    const redo = this.redoRecord(note, attemptId);
    if (redo.target !== target) throw new PracticeError('attempt_already_recorded', undefined, 'Nothing was saved. This attempt_id already belongs to the redo of another point. Every redo is an attempt of its own.');
    const policy = await this.deps.policy(note.item.domain as Domain), entry = await this.redo(note, policy);
    const open = (await this.existing(this.open(note), note.item.id, policy)).find(point => point.id === target);
    return { ...summarySchema.parse(note.item), attempt_id: attemptId, recorded, result: readResults(ownText(redo))[0]!.result,
      open: open ? { state: open.state, redo: entry && !entry.merged ? open.due ?? null : null } : null };
  }

  /**
   * Records the redo of one wrong target exactly once, in one conditional write. It changes neither the stage nor the
   * next review and is not a round. When another write reaches the note first, the redo is checked against the new one.
   */
  async recordRedo(input: RecordedRedo) {
    for (let tries = 1; ; tries++) {
      const note = await this.note(input.id), { item } = note, { answer } = input;
      if (item.redo_ids.includes(input.attempt_id)) return this.savedRedo(note, input.attempt_id, answer.id, false);
      const { text, outcome } = await this.withRedo(note, await this.deps.policy(item.domain as Domain), input);
      if (input.expected && !isDeepStrictEqual(outcome, input.expected)) throw new PracticeError('round_outcome_changed');
      try { await this.deps.notes.put(note.path, text, note.revision); } catch (error) {
        if (!(error instanceof NoteError) || error.code !== 'revision_conflict' || tries === REDO_TRIES) throw error;
        continue;
      }
      return this.savedRedo(await this.note(input.id), input.attempt_id, answer.id, true);
    }
  }

  /** What recording the redo now would give, without writing anything, or the redo as it was saved. */
  async expectedRedo(topic: Pick<NewReview<Domain>, 'id' | 'domain' | 'title'>, input: Omit<RecordedRedo, 'id' | 'expected'>): Promise<ShownRedo> {
    const note = await this.note(topic.id), { item } = note;
    if (item.domain !== topic.domain || item.title !== topic.title.trim()) throw new PracticeError('review_id_conflict');
    if (item.redo_ids.includes(input.attempt_id)) {
      const saved = await this.shownRedo(topic.id, input.attempt_id);
      if (this.redoRecord(note, input.attempt_id).target === input.answer.id && saved!.outcome.result === input.answer.result) return saved!;
      throw new PracticeError('attempt_already_recorded', undefined, 'This attempt is already recorded as a redo with another point or result, so its judgment cannot change any more. Send it as it was saved.');
    }
    const { outcome, missed, open } = await this.withRedo(note, await this.deps.policy(topic.domain), { ...input, id: topic.id });
    return { recorded: false, outcome, missed: this.withNotes(comesBack(missed, open, item, this.deps.today()), input.note ? [input.note] : []), left: this.left(open), completed_on: input.completed_on };
  }

  /** A saved redo with how its target and its item stand now; undefined when the item holds none with this attempt id. */
  async shownRedo(id: string, attemptId: string): Promise<ShownRedo | undefined> {
    const note = await this.note(id), { item } = note;
    if (!item.redo_ids.includes(attemptId)) return undefined;
    const record = this.redoRecord(note, attemptId), open = await this.openNow(note), own = ownText(record);
    return { recorded: true, missed: this.missedOf(note, record, open), left: this.left(open), completed_on: record.date,
      outcome: { result: readResults(own)[0]!.result, due: recordedMissed(own, record.date)[0]?.due ?? null, stage: item.stage, next_review: item.next_review } };
  }
  private left(open: readonly OpenPoint[]) { return open.filter(point => point.due).length; }

  /** The item's note with one more redo, after every check, and what that leaves. */
  private async withRedo(note: Note, policy: ReviewPolicy, { attempt_id, completed_on, minutes, answer, note: mistake, submission }: RecordedRedo) {
    const { item } = note, { redo } = policy, refuse = (code: string, guidance: string) => new PracticeError(code, undefined, `Nothing was saved. ${guidance}`);
    if (!redo) throw refuse('redos_not_enabled', 'This kind of practice has no redos.');
    if (item.attempt_ids.includes(attempt_id)) throw refuse('attempt_already_recorded', 'This attempt is already recorded as a round, so it cannot be a redo too.');
    if (item.status !== 'active') throw new PracticeError('review_archived');
    if (completed_on > this.deps.today()) throw new PracticeError('review_date_is_in_future');
    // A record that cannot be read back could not be told from the one before it.
    if (!this.records(note)) throw new PracticeError('invalid_practice_history');
    this.checkOrder(note, completed_on);
    const before = await this.existing(this.open(note), item.id, policy), point = before.find(candidate => candidate.id === answer.id);
    if (!point?.due) throw refuse('redo_not_open', point ? 'This point is asked first in the next round and has no redo.' : 'This point is not open any more. It may have been answered right on another device.');
    if (completed_on <= point.date) throw refuse('redo_not_open', `This point was last answered on ${point.date}, so it can be redone from the next day on.`);
    if (mistake && answer.result === 'mastered') throw refuse('mistakes_mismatch', 'The point was answered right, so leave out mistake.');
    const missed = missedInRedo([answer], completed_on, redo.afterDays), open = nextOpenPoints(before, [answer], missed);
    const metadata: Record<string, unknown> = { ...note.metadata, redo_ids: [...item.redo_ids, attempt_id], open_points: open };
    if (!open.length) delete metadata.open_points;
    const outcome: RedoOutcome = { result: answer.result, due: missed[0]?.due ?? null, stage: item.stage, next_review: item.next_review };
    return { outcome, missed, open, text: serializeNote(metadata, note.body + renderRedo({ date: completed_on, target: answer.id, minutes, result: answer.result, evidence: answer.evidence, submission,
      ...(missed.length ? { mistakes: renderMistakes(missed, mistake ? [mistake] : []) } : {}) })) };
  }

  /**
   * A signal from another module's attempt, ended on `signalDate`: the item,
   * which must belong to `domain` (`review_domain_mismatch`), is reviewed by
   * `day` at the latest. An archived item is reactivated at the
   * stage it reached. An unstarted item, or one already due by then, is left
   * alone, and so is one reviewed on or after the signal's day: dates cannot
   * order two attempts of one day, so a same-day review is kept. This also
   * makes a repeated signal harmless.
   */
  async pullForward(id: string, domain: Domain, day: string, signalDate: string): Promise<PullForwardResult> {
    // Compared with the expected domain, so an item of any other domain, registered or not, is refused alike.
    const note = await this.note(id, true);
    const { item } = note;
    if (item.domain !== domain) throw new PracticeError('review_domain_mismatch');
    if (!item.review_count || (item.last_review !== null && item.last_review >= signalDate)) return 'unchanged';
    const archived = item.status !== 'active';
    if (!archived && item.next_review !== null && item.next_review <= day) return 'unchanged';
    const metadata: Record<string, unknown> = { ...note.metadata, status: 'active', next_review: day };
    delete metadata.archived_on;
    await this.deps.notes.put(note.path, serializeNote(metadata, note.body), note.revision);
    return archived ? 'reactivated' : 'pulled_forward';
  }
}

export type PullForwardResult = 'pulled_forward' | 'reactivated' | 'unchanged';
