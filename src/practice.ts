import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parseFrontmatter } from './frontmatter.js';
import { PracticeWorkflow, scheduleRule } from './practice-workflow.js';
import { type RecordedRedo, type RedoOutcome, ReviewItems, serializeNote as serialize, type RoundOutcome } from './srs/review-items.js';
import { criterionResultSchema, judge } from './srs/criteria.js';
import { type ExaminedTargets, type MistakeNote, mistakeNoteSchema, recordedNotes, sameNotes } from './srs/mistakes.js';
import { calendarDay, reviewProgress } from './srs/schedule.js';
import type { Settings } from './config.js';
import { NoteError } from './paths.js';
import type { NoteStore, NoteWriter } from './note-store.js';
import { OperationError, PracticeError } from './errors.js';
import { BLOCK_CHECKS, CANVAS_REVIEW_PREFIX, DESIGN_PROFILE, type PracticeDomain, domainSchema, practiceDomains, practiceNoteDomain, validatePracticeWritePath } from './practice-domains.js';
import { deepDiveResultSchema } from './deep-dives.js';
import { designSessionTemplate, designSessionSchema } from './design-session.js';
import { conceptObservationSchema, designOutline, mergeAttemptObservations, parseObservations, renderProfile, upsertObservations, type StoredObservation } from './design-profile.js';
import { readDesignCanvas, parseScene, writeDesignCanvas } from './design-canvas.js';
import { attemptIdSchema, conceptIdSchema, dateSchema, reviewSummarySchema as summarySchema, slugSchema } from './practice-schema.js';
import { parsePracticeNote, PracticeNotes } from './practice-note.js';
import type { ReviewIndex, SessionIndex } from './review-index.js';
import { RoundLocks } from './round-locks.js';
import { type blockChecksSchema, blockTemplateSchema, submittedPointSchema } from './sd-blocks.js';
import type { ModuleAttempt, PracticeModule, SavedRounds, ScoredAttempt, SubmittedAttempt } from './practice-module.js';
import { practiceModules } from './practice-modules.js';
import type { SdBlocksModule } from './sd-blocks-module.js';
import { type HistoryEntry, holdsReflection, ownText, parseHistory, parseRecords } from './srs/history.js';
import type { SystemDesignModule } from './system-design-module.js';
import { mapLimited } from './parallel.js';

export { PracticeError } from './errors.js';
export { domainSchema, validatePracticeWritePath } from './practice-domains.js';
export { dateSchema, slugSchema } from './practice-schema.js';
export const revisionSchema = z.string().min(1).max(256);
const text = z.string().max(12000);
const requiredText = text.refine(value => value.trim().length > 0);
export const addReviewSchema = z.strictObject({ id: slugSchema, domain: domainSchema, title: requiredText.max(200), prompt: requiredText,
  source: text.optional(), review_focus: text.optional(), concept_ids: z.array(conceptIdSchema).max(50).optional() });
export const recordReviewSchema = z.strictObject({ id: slugSchema, revision: revisionSchema,
  attempt_id: attemptIdSchema,
  criteria: z.array(criterionResultSchema).min(1).max(20), reflection: requiredText.optional(),
  completed_on: dateSchema, submission: text.optional(), observations: text.optional(),
  concept_observations: z.array(conceptObservationSchema).max(20).optional(),
  // The points one attempt examined, two or three, not every point of a block, so this does not follow the block map's maximum.
  points: z.array(submittedPointSchema).min(1).max(8).optional(), placement: z.boolean().optional(), problem: slugSchema.optional(),
  deep_dives: z.array(deepDiveResultSchema).max(20).optional(),
  /** One note for each wrong or partly right answer. Ignored while the module has no redos. */
  mistakes: z.array(mistakeNoteSchema).max(20).optional(),
  /** The round ended a first lesson, which never passes. Ignored while the module has no redos. */
  primer: z.boolean().optional() });
export const finishRoundSchema = z.strictObject({
  topic: addReviewSchema, attempt: recordReviewSchema.omit({ id: true, revision: true }),
  progress_path: z.string().max(1024).optional(),
});
/** The redo of one wrong point. Its time and scenario go into the record, as a round's do. */
export const finishRedoSchema = z.strictObject({ id: slugSchema, attempt_id: attemptIdSchema, completed_on: dateSchema, minutes: z.number().int().min(1).max(240),
  scenario: requiredText, point: submittedPointSchema, mistake: mistakeNoteSchema.omit({ id: true }).optional() });
export const listReviewsSchema = z.strictObject({ domain: domainSchema });
/** A System Design problem, by its block map id or its breakdown note's title. */
export const designPreflightSchema = z.strictObject({ problem: slugSchema.optional(), breakdown: z.string().trim().min(1).max(200).optional() })
  .refine(input => (input.problem === undefined) !== (input.breakdown === undefined), 'Provide either problem or breakdown');
/** The session key of an attempt recorded by a standalone review rather than finished from a session note. */
const STANDALONE_SESSION = 'standalone';
/** How long a confirmed save may wait for what it only shows, within the request's own deadline. */
const EXTRA_BUDGET_MS = 1500;

const drawingDigest = (drawing: object) => createHash('sha256').update(JSON.stringify(drawing)).digest('hex');

export class Practice {
  private readonly notes: PracticeNotes;
  private readonly workflows: PracticeWorkflow;
  private readonly items: ReviewItems<PracticeDomain>;
  private readonly modules: Partial<Record<PracticeDomain, PracticeModule>>;
  private readonly sdBlocks: SdBlocksModule;
  private readonly systemDesign: SystemDesignModule;

  constructor(private readonly store: NoteStore, private readonly index: ReviewIndex & SessionIndex, private readonly settings: Pick<Settings, 'prefix' | 'practice' | 'limits'>,
    private readonly signal: AbortSignal, private readonly dependencies: { writer?: NoteWriter; now?: () => Date } = {}) {
    this.notes = new PracticeNotes(store, settings.prefix, signal, settings.limits.practiceNoteBytes, settings.practice.writesEnabled ? dependencies.writer : undefined);
    ({ modules: this.modules, sdBlocks: this.sdBlocks, systemDesign: this.systemDesign } = practiceModules({ read: path => this.read(path), optional: path => this.optional(path),
      notesIn: prefix => this.notesIn(prefix), activeReviews: domain => this.index.activeReviews(domain, this.signal),
      item: async id => {
        const note = await this.items.note(id, true);
        return { ...note.item, last_passed: parseHistory(note.body, note.item.redo_ids.length).at(-1)?.passed ?? null };
      },
      today: () => this.today(), signal }, {
      pullForward: (id, domain, day, signalDate) => this.items.pullForward(id, domain, day, signalDate),
      available: async domain => {
        try { await this.workflows.config(domain); return true; } catch { this.signal.throwIfAborted(); return false; }
      } }, { finishedSessions: () => this.index.finishedSessions(this.signal) },
    { store: new RoundLocks({ optional: path => this.optional(path), put: (path, value) => this.notes.put(path, value) }), canLock: settings.practice.writesEnabled && dependencies.writer !== undefined }));
    const checks = Object.fromEntries(Object.entries(this.modules).flatMap(([domain, module]) => module.check ? [[domain, () => module.check!()]] : []));
    this.workflows = new PracticeWorkflow(settings.practice, path => this.read(path), dependencies.now ?? (() => new Date()), signal, checks);
    this.items = new ReviewItems({
      notes: this.notes, index, signal, today: () => this.today(),
      registered: (domain): domain is PracticeDomain => domainSchema.safeParse(domain).success,
      policy: async domain => {
        const { schedule, policy } = await this.workflows.config(domainSchema.parse(domain)), module = this.modules[domain];
        return { criteria: policy!.pass_criteria, placementStage: policy!.placement_stage, schedule: scheduleRule(schedule),
          ...(policy!.redo && module?.targets ? { redo: { afterDays: policy!.redo.after_days, minutes: policy!.redo.minutes, targets: id => module.targets!(id) } } : {}) };
      },
    });
  }
  private today() { return calendarDay(this.settings.practice.timeZone, this.dependencies.now?.() ?? new Date()); }
  read(path: string) {
    return this.notes.read(path);
  }
  /**
   * A note's text, or undefined when it does not exist. The store answers a missing note and a failed read
   * alike, so only a listing that succeeds and lacks the note counts as missing.
   */
  private async optional(path: string) {
    try { return (await this.read(path)).text; } catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'note_unavailable' || (await this.notesIn(path)).includes(path)) throw error;
      return undefined;
    }
  }
  /** Vault paths of the notes directly inside a folder, or starting with a name prefix. */
  private async notesIn(prefix: string) {
    const paths: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.store.list(this.settings.prefix + prefix, 100, cursor, this.signal);
      paths.push(...page.notes.map(note => note.key.slice(this.settings.prefix.length)));
      cursor = page.next;
    } while (cursor);
    return paths;
  }
  /** The attempt as it is judged and recorded: a module may work out some of its results itself. */
  private async score(domain: PracticeDomain, itemId: string, attempt: SubmittedAttempt): Promise<ScoredAttempt> {
    const module = this.modules[domain];
    if (module?.score) return module.score(itemId, attempt, async () => {
      const { pass_criteria, redo } = (await this.workflows.config(domain)).policy!;
      return { criteria: pass_criteria, redo: redo !== undefined };
    });
    if (attempt.points?.length) throw new PracticeError('unsupported_practice_domain');
    return { criteria: attempt.criteria, points: undefined };
  }
  /**
   * Checks a new attempt's module fields with its module's hook, which returns
   * the history section to record. A module without the hook refuses them.
   */
  private async checkAttempt(domain: PracticeDomain, itemId: string, attempt: ModuleAttempt) {
    const module = this.modules[domain];
    if (!module?.attempt) {
      if (attempt.problem !== undefined || attempt.deep_dives !== undefined) throw new PracticeError('unsupported_practice_domain');
      return undefined;
    }
    const { redo } = (await this.workflows.config(domain)).policy!;
    return module.attempt(itemId, redo ? attempt : { ...attempt, mistakes: undefined });
  }
  /** The item's note, or null when it cannot be read, as before its creation. */
  private async existingItem(id: string) {
    try { return await this.items.note(id); } catch (error) {
      if (error instanceof NoteError && error.code === 'note_unavailable') return null;
      throw error;
    }
  }

  /** The pass criteria the domain's module declares, and how its redos work; without redos it keeps no mistake notes either. */
  async rules(domain: PracticeDomain) {
    const { pass_criteria, redo } = (await this.workflows.config(domain)).policy!;
    return { criteria: pass_criteria, redo };
  }

  /** When the item is due next, or null when it is not scheduled or does not exist. */
  async nextReview(id: string) { return (await this.existingItem(id))?.item.next_review ?? null; }

  async workflow(domain?: PracticeDomain) {
    const workflow = await this.workflows.workflow(domain);
    const selected = workflow.selected_domain;
    const module = selected ? this.modules[selected] : undefined;
    const extra = module?.workflow ? await module.workflow() : {};
    // Saved System Design sessions belong to the combined overview and to System Design itself.
    if ((selected && selected !== 'system-design') || !workflow.available_domains.some(item => item.domain === 'system-design')) return { ...workflow, ...extra };
    try {
      const [unfinished_sessions, pending_finalizations] = await Promise.all([this.index.unfinishedSessions(this.signal), this.index.pendingFinalizations(this.signal)]);
      return { ...workflow, ...extra, unfinished_sessions, pending_finalizations };
    } catch {
      this.signal.throwIfAborted();
      return { ...workflow, ...extra, unfinished_sessions: null, pending_finalizations: null };
    }
  }

  /** The review state of a System Design problem's blocks, before the problem starts. */
  async designPreflight(input: z.infer<typeof designPreflightSchema>) {
    await this.workflows.config('system-design');
    return this.systemDesign.preflight(designPreflightSchema.parse(input));
  }

  instruction(path: string, offset: number) {
    return this.workflows.instruction(path, offset);
  }

  async reviews(input: z.infer<typeof listReviewsSchema>) {
    const { date, domain, ...queue } = await this.items.reviews(domainSchema.parse(input.domain));
    return { date, time_zone: this.settings.practice.timeZone, domain, ...queue, complete: true };
  }
  async review(id: string, includeHistory = false) {
    const { open_points, ...review } = await this.items.review(id, includeHistory);
    const module = this.modules[domainSchema.parse(review.domain)];
    if (!module?.review) return review;
    const { item, body } = await this.items.note(id);
    return { ...review, ...await module.review(id, parseRecords(body, item.redo_ids.length), open_points) };
  }
  async add(input: z.infer<typeof addReviewSchema>) {
    const domain = domainSchema.parse(input.domain);
    // An existing item is returned as it is, even after its module stopped accepting its id.
    const module = this.modules[domain];
    if (module?.add && !(await this.existingItem(input.id))) {
      await this.workflows.config(domain);
      await module.add(input.id);
    }
    return this.items.add({ ...input, domain });
  }
  async record(input: z.infer<typeof recordReviewSchema>) {
    if (input.concept_observations?.length) throw new PracticeError('use_practice_finish_round_for_evidence');
    const current = await this.items.note(input.id);
    const domain = domainSchema.parse(current.item.domain);
    // A retry of a recorded attempt returns it unchanged, so only a new attempt is scored and checked.
    const scored = current.item.attempt_ids.includes(input.attempt_id) ? undefined : await this.score(domain, input.id, input);
    // A standalone review carries no evidence, so evidence-based module checks do not apply.
    const details = scored && await this.checkAttempt(domain, input.id, { ...input, ...scored, concept_ids: current.item.concept_ids, concept_observations: undefined });
    const recorded = await this.recordChecked({ ...input, criteria: scored?.criteria ?? input.criteria, points: scored?.points }, details, STANDALONE_SESSION);
    return { ...recorded, ...this.notice(scored), ...await this.coverage(domain, input.id, input.attempt_id) };
  }
  /** Tells the caller that some targets were judged without their fixed checks. */
  private notice(scored?: ScoredAttempt) { return scored?.scoring?.notice ? { scoring_notice: scored.scoring.notice } : {}; }
  /**
   * What the saved rounds of an item have examined, for the result of a
   * confirmed save. A failure is reported in the field and never thrown.
   */
  private async coverage(domain: PracticeDomain, id: string, attemptId: string) {
    const module = this.modules[domain];
    if (!module?.coverage) return {};
    const tables = await this.afterSave(async () => module.coverage!(id, await this.savedRounds(id, attemptId)));
    return { coverage: 'value' in tables ? { status: 'ready' as const, tables: tables.value } : { status: 'unavailable' as const, reason: tables.reason } };
  }

  /** Where the item stands on the live schedule after a save; null when it has no saved round or this cannot be worked out. */
  async reviewProgress(id: string) {
    const progress = await this.afterSave(async () => {
      const [note, { schedule }] = await Promise.all([this.existingItem(id), this.workflows.config()]);
      return note && reviewProgress(note.item, parseHistory(note.body, note.item.redo_ids.length), scheduleRule(schedule));
    });
    return 'value' in progress ? progress.value : null;
  }

  /**
   * Works out something a confirmed save only shows. The save stands even when
   * this fails or takes too long, so the answer is then a reason, never an error.
   */
  private async afterSave<Value>(work: () => Promise<Value>): Promise<{ value: Value } | { reason: string }> {
    let expire = () => {};
    const expired = new Promise<never>((_, reject) => { expire = () => reject(new PracticeError('timeout')); });
    const timer = setTimeout(expire, EXTRA_BUDGET_MS);
    this.signal.addEventListener('abort', expire, { once: true });
    if (this.signal.aborted) expire();
    try { return { value: await Promise.race([expired, work()]) }; } catch (error) {
      return { reason: this.signal.aborted ? 'timeout' : error instanceof OperationError ? error.code : 'note_unavailable' };
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', expire);
    }
  }
  /** The item's rounds as its note holds them now, read after the save. */
  private async savedRounds(id: string, attemptId: string): Promise<SavedRounds> {
    const { item, body } = await this.items.note(id);
    const records = parseRecords(body, item.redo_ids.length), history = records.filter(record => 'round' in record);
    // Learner text that imitates a whole entry must not count as a round.
    if (history.length !== item.review_count) throw new PracticeError('invalid_practice_history');
    // Each record appends one attempt id and one entry, so they align from the end; the oldest rounds may have no id.
    const offset = history.length - item.attempt_ids.length;
    const attempts = history.map((_, index) => {
      const attempt = item.attempt_ids[index - offset], session = attempt === undefined ? undefined : item.attempt_sessions[attempt];
      return { attempt_id: attempt, session: session === STANDALONE_SESSION ? undefined : session };
    });
    // The problem comes from the note, not from the call: a retry is not checked, so it must not choose whose targets are named.
    return { history, records, attempts, current: attempts.findIndex(attempt => attempt.attempt_id === attemptId), problem: item.attempt_subjects[attemptId] };
  }
  /**
   * Records an attempt whose module fields were already checked, with their history section. `session` names
   * where it was finished from; a standalone review records `STANDALONE_SESSION`, so every new attempt has one.
   */
  private recordChecked(input: Omit<z.infer<typeof recordReviewSchema>, 'points' | 'criteria'> & Pick<ScoredAttempt, 'criteria' | 'points'>, details: string | undefined, session: string, expected?: RoundOutcome) {
    const { id, revision, attempt_id, reflection, completed_on, criteria, submission, observations, placement, problem } = input;
    return this.items.record({ id, revision, attempt_id, reflection, completed_on, criteria, submission, observations, placement, details, examined: this.examined(input), session, subject: problem, expected });
  }
  /** What the attempt examined, as the schedule and the redos see it; undefined for a module that records no such results. */
  private examined({ points, mistakes }: Pick<ScoredAttempt, 'points'> & Pick<ModuleAttempt, 'mistakes'>): ExaminedTargets | undefined {
    return points && { answers: points, notes: mistakes ?? [] };
  }
  async finishRound(input: z.infer<typeof finishRoundSchema>) {
    const { recorded, scored } = await this.recordScored(input);
    const extra = await this.completeRound(input);
    return { ...recorded, attempt_id: input.attempt.attempt_id, verified: true, ...extra, ...this.notice(scored), ...await this.coverage(input.topic.domain, input.topic.id, input.attempt.attempt_id) };
  }

  /** Records the redo of one wrong point between the rounds. The stage and the next review of its item stay as they are. `expected` refuses a different outcome. */
  async finishRedo(input: z.infer<typeof finishRedoSchema>, expected?: RedoOutcome) {
    // A retry of a recorded redo returns it unchanged, so only a new one is scored.
    const recorded = await this.items.recordedRedo(input.id, input.attempt_id, input.point.id);
    if (recorded) return { ...recorded, verified: true };
    const { redo, scored } = await this.scoredRedo(domainSchema.parse((await this.items.note(input.id)).item.domain), input);
    return { ...await this.items.recordRedo({ ...redo, expected }), verified: true, ...this.notice(scored) };
  }
  private async scoredRedo(domain: PracticeDomain, { id, attempt_id, completed_on, minutes, scenario, point, mistake }: z.infer<typeof finishRedoSchema>): Promise<{ redo: RecordedRedo; scored: ScoredAttempt }> {
    const scored = await this.score(domain, id, { attempt_id, criteria: [], points: [point] });
    return { scored, redo: { id, attempt_id, completed_on, minutes, submission: scenario, answer: scored.points![0]!, ...(mistake ? { note: { id: point.id, ...mistake } } : {}) } };
  }
  /** Checks a redo and works out what recording it now would give, without writing anything. A recorded one returns as it was saved. */
  async previewRedo(topic: z.infer<typeof addReviewSchema>, input: Omit<z.infer<typeof finishRedoSchema>, 'id'>) {
    const { redo, scored } = await this.scoredRedo(topic.domain, { ...input, id: topic.id });
    const shown = await this.items.expectedRedo(topic, redo), rule = (await this.rules(topic.domain)).redo;
    // Only a redo from before the setting was removed has no limit to compare with any more.
    return { ...shown, scored, limit: rule?.minutes ?? null };
  }
  /** Whether an attempt is recorded as a redo of this point, with whatever result. */
  recordHoldsRedo(id: string, attemptId: string, point: string) { return this.items.holdsRedo(id, attemptId, point); }
  /** A saved redo as its item holds it now; null when it is not recorded. */
  async redoResult(id: string, attemptId: string) { return await this.items.shownRedo(id, attemptId) ?? null; }

  /**
   * Checks a round as `recordRound` does, without writing anything. `progress` is the session note's text to
   * check against when an approved edit of it is still unsaved.
   */
  private async checkRound({ topic, attempt, progress_path }: z.infer<typeof finishRoundSchema>, progress?: string) {
    if (topic.domain !== 'system-design' && attempt.concept_observations?.length) throw new PracticeError('unsupported_practice_domain');
    if (attempt.completed_on > this.today()) throw new PracticeError('review_date_is_in_future');
    if (topic.domain === 'system-design' && !progress_path) throw new PracticeError('session_progress_required');
    // Judge before binding the session or creating the item, so a mismatched judgment writes nothing.
    const { pass_criteria } = (await this.workflows.config(topic.domain)).policy!;
    const scored = await this.score(topic.domain, topic.id, attempt);
    judge(pass_criteria, scored.criteria);
    // A retry of a recorded attempt re-verifies it without checking it against a map that may have changed.
    const existing = this.modules[topic.domain]?.attempt ? await this.existingItem(topic.id) : null;
    // An empty concept list takes the topic's, as registration below does.
    const concept_ids = existing?.item.concept_ids.length ? existing.item.concept_ids : topic.concept_ids ?? [];
    const recorded = existing?.item.attempt_ids.includes(attempt.attempt_id) ?? false;
    // Module checks judge the round's evidence as the session will store it.
    let evidence: StoredObservation[] | undefined;
    const check = async (concepts: readonly string[]) => {
      try { return await this.checkAttempt(topic.domain, topic.id, { ...attempt, ...scored, concept_ids: concepts, concept_observations: evidence }); }
      catch (error) {
        // An exact, already confirmed registration may predate the coverage rule; without its evidence the
        // check skips that rule and still returns the section to record.
        if (session?.metadata.confirmed_registration && error instanceof PracticeError && error.code === 'core_assessment_incomplete') {
          return this.checkAttempt(topic.domain, topic.id, { ...attempt, ...scored, concept_ids: concepts, concept_observations: undefined });
        }
        throw error;
      }
    };
    let session: { note: { revision: string }; metadata: Record<string, unknown>; body: string; tags: unknown[] } | undefined;
    if (progress_path) {
      if (topic.domain !== 'system-design' || validatePracticeWritePath(progress_path) !== topic.domain ||
        !progress_path.startsWith(practiceDomains['system-design'].root + 'Solutions/') || !progress_path.endsWith('/progress.md')) throw new NoteError('invalid_path');
      const note = await this.read(progress_path);
      const { metadata, body } = parsePracticeNote(progress ?? note.text);
      const tags = Array.isArray(metadata.tags) ? metadata.tags : [metadata.tags];
      if (metadata.review_item_id == null &&
        (typeof metadata.topic !== 'string' || metadata.topic.trim().toLowerCase() !== topic.title.trim().toLowerCase())) {
        throw new PracticeError('session_topic_mismatch');
      }
      const bound = metadata.round_id === attempt.attempt_id && metadata.review_item_id === topic.id;
      // A recorded attempt is retried only from the session it was recorded from: the one the item names, or for
      // an attempt recorded without one, the session bound to it before this call.
      const owner = existing?.item.attempt_sessions[attempt.attempt_id];
      if (recorded && (owner === undefined ? !bound : owner !== progress_path)) throw new PracticeError('attempt_already_recorded');
      if ((!tags.includes('system-design/wip') && !(bound && tags.includes('system-design/done'))) ||
        (metadata.round_id && metadata.round_id !== attempt.attempt_id) ||
        (metadata.review_item_id != null && metadata.review_item_id !== topic.id) ||
        (metadata.round_completed_on && metadata.round_completed_on !== attempt.completed_on)) throw new PracticeError('session_round_mismatch');
      if (metadata.confirmed_registration && !isDeepStrictEqual(metadata.confirmed_registration, { topic, attempt })) throw new PracticeError('confirmed_registration_mismatch');
      await this.assessmentObservations({ progressPath: progress_path, completedOn: attempt.completed_on });
      evidence = mergeAttemptObservations(body, attempt.concept_observations ?? [], attempt.attempt_id, attempt.completed_on).attempt;
      session = { note, metadata, body, tags };
    }
    return { scored, concept_ids, recorded, session, check, details: recorded ? undefined : await check(concept_ids) };
  }

  /**
   * Checks a round and works out what recording it now would give, without writing anything. A recorded
   * attempt returns `recorded` with the result it was given then. `scored` holds the results as judged.
   */
  async previewRound(input: z.infer<typeof finishRoundSchema>, progress?: string) {
    const { topic, attempt } = input;
    const { scored } = await this.checkRound(input, progress);
    const existing = await this.existingItem(topic.id);
    if (!existing) await this.modules[topic.domain]?.add?.(topic.id);
    const round = await this.items.expected(topic, { ...attempt, criteria: scored.criteria, examined: this.examined({ ...attempt, ...scored }) });
    if (round.recorded && scored.scoring?.targets.length) await this.checkRecorded(topic, attempt.attempt_id, round.passed, scored);
    // A recorded round shows the notes it was saved with, not the ones of this call.
    const missed = round.recorded && (await this.rules(topic.domain)).redo ? { missed: await this.recordedMissed(topic.id, attempt.attempt_id) } : {};
    return { ...round, ...missed, scored };
  }
  private async recordedMissed(id: string, attemptId: string) {
    const { history, current } = await this.savedRounds(id, attemptId), entry = history[current];
    if (!entry) throw new PracticeError('invalid_practice_history');
    return this.items.recordedMissed(id, entry);
  }
  /** A recorded round that its module scored cannot be shown with other results than the saved ones. */
  private async checkRecorded({ id, domain }: z.infer<typeof addReviewSchema>, attemptId: string, passed: boolean, scored: ScoredAttempt) {
    const { history, current } = await this.savedRounds(id, attemptId), entry = history[current];
    if (entry?.passed !== passed || !this.modules[domain]?.records?.(entry, scored)) {
      throw new PracticeError('attempt_already_recorded', undefined, 'The round is already recorded with other results, so its judgment cannot change any more. Send it as it was saved.');
    }
  }

  /** What recording the attempt now would give, from the item alone. */
  async expectedRound(topic: z.infer<typeof addReviewSchema>, attempt: z.infer<typeof finishRoundSchema>['attempt']) {
    const { criteria, points } = await this.score(topic.domain, topic.id, attempt);
    return this.items.expected(topic, { ...attempt, criteria, examined: this.examined({ ...attempt, points }) });
  }

  /** The first part of finishing a round: registers its item and records the attempt, once. `expected` refuses a different outcome. */
  async recordRound(input: z.infer<typeof finishRoundSchema>, expected?: RoundOutcome) { return (await this.recordScored(input, expected)).recorded; }
  private async recordScored(input: z.infer<typeof finishRoundSchema>, expected?: RoundOutcome) {
    const { topic, attempt, progress_path } = input;
    const checked = await this.checkRound(input);
    const { scored, concept_ids, recorded, session, check } = checked;
    let details = checked.details;
    // Claim an unconfirmed session before registering anything: the conditional write is the session's lock,
    // so of two finishes racing on it only one registers an item. A claim without confirmed_registration
    // still accepts a corrected retry of the same round.
    const unconfirmed = progress_path && session && session.tags.includes('system-design/wip') && !session.metadata.confirmed_registration ? session : undefined;
    let claimed: { metadata: Record<string, unknown>; revision: string } | undefined;
    if (progress_path && unconfirmed) {
      const metadata = { ...unconfirmed.metadata, round_id: attempt.attempt_id, review_item_id: topic.id, round_completed_on: attempt.completed_on };
      claimed = { metadata, revision: await this.notes.put(progress_path, serialize(metadata, unconfirmed.body), unconfirmed.note.revision) };
    }
    await this.add(topic);
    let current = await this.items.note(topic.id);
    if (topic.domain === 'system-design' && !current.item.concept_ids.length && topic.concept_ids?.length) {
      await this.notes.put(current.path, serialize({ ...current.metadata, concept_ids: topic.concept_ids }, current.body), current.revision);
      current = await this.items.note(topic.id);
    }
    // A concurrent first finish may have stored another concept list; judge against the stored one. This runs
    // before the registration is confirmed, so a refused judgment can be corrected and retried.
    if (!current.item.attempt_ids.includes(attempt.attempt_id) && !isDeepStrictEqual(current.item.concept_ids, concept_ids)) {
      details = await check(current.item.concept_ids);
    }
    if (progress_path && unconfirmed && claimed) {
      await this.notes.put(progress_path, serialize({ ...claimed.metadata, confirmed_registration: { topic, attempt } }, unconfirmed.body), claimed.revision);
    }
    if (!current.item.attempt_ids.includes(attempt.attempt_id)) {
      await this.recordChecked({ ...attempt, criteria: scored.criteria, points: scored.points, id: topic.id, revision: current.revision }, details, progress_path ?? STANDALONE_SESSION, expected);
    }
    const verified = await this.items.note(topic.id);
    // Of calls racing on one attempt id, the item's conditional write records exactly one with its session; the
    // others store nothing and send no signals. Only an attempt recorded before sessions were stored has none,
    // and the check before the claim already required this session to be bound to it.
    const owner = verified.item.attempt_sessions[attempt.attempt_id];
    if (progress_path && owner !== progress_path && !(owner === undefined && recorded)) throw new PracticeError('attempt_already_recorded');
    if (!verified.item.attempt_ids.includes(attempt.attempt_id) ||
      (verified.item.status === 'active' && !verified.item.next_review)) throw new PracticeError('registration_verification_failed');
    return { recorded: summarySchema.parse(verified.item), scored };
  }

  /**
   * The second part, after `recordRound` succeeded: stores the round's evidence in the profile, closes its
   * session and runs its module's finish hook. Every write is safe to repeat.
   */
  async completeRound({ topic, attempt, progress_path }: z.infer<typeof finishRoundSchema>): Promise<Record<string, unknown>> {
    if (topic.domain === 'system-design' && progress_path) {
      await this.persistDesignProfile(progress_path, attempt.attempt_id, attempt.completed_on, attempt.concept_observations ?? []);
    }
    // A module's finish hook sees the observations stored for the recorded round; without a session none are stored.
    let stored: StoredObservation[] = [];
    if (progress_path) {
      const note = await this.read(progress_path);
      const { metadata, body } = parsePracticeNote(note.text);
      stored = parseObservations(body, attempt.completed_on).filter(item => item.attempt_id === attempt.attempt_id);
      if (metadata.round_id !== attempt.attempt_id || metadata.review_item_id !== topic.id ||
        metadata.round_completed_on !== attempt.completed_on) throw new PracticeError('session_round_mismatch');
      const tags = Array.isArray(metadata.tags) ? metadata.tags : [metadata.tags];
      if (tags.includes('system-design/wip')) {
        delete metadata.confirmed_registration;
        await this.notes.put(progress_path, serialize({ ...metadata,
          tags: tags.map(tag => tag === 'system-design/wip' ? 'system-design/done' : tag) }, body), note.revision);
      } else if (!tags.includes('system-design/done')) throw new PracticeError('session_round_mismatch');
    }
    const finish = this.modules[topic.domain];
    return finish?.finish ? finish.finish(topic.id, { ...attempt, points: undefined, concept_observations: stored }) : {};
  }

  /** A recorded attempt's result as its item holds it now, with its coverage; null when it is not recorded. */
  async roundResult(id: string, attemptId: string) {
    const note = await this.existingItem(id);
    if (!note?.item.attempt_ids.includes(attemptId)) return null;
    const { history, current } = await this.savedRounds(id, attemptId);
    const entry = history[current];
    if (!entry) throw new PracticeError('invalid_practice_history');
    return { ...summarySchema.parse(note.item), attempt_id: attemptId, passed: entry.passed, round: entry.round, completed_on: entry.date,
      ...await this.coverage(domainSchema.parse(note.item.domain), id, attemptId) };
  }

  /** Whether a recorded attempt was saved with exactly this reflection. False also when its history cannot be read back. */
  async recordHoldsReflection(id: string, attemptId: string, reflection: string) {
    return this.recordHolds(id, attemptId, entry => holdsReflection(entry, reflection));
  }
  /** Whether a recorded round was saved with exactly these mistake notes. False also when its history cannot be read back. */
  async recordHoldsMistakes(id: string, attemptId: string, notes: readonly MistakeNote[]) {
    return this.recordHolds(id, attemptId, entry => sameNotes(recordedNotes(ownText(entry)), notes));
  }
  private async recordHolds(id: string, attemptId: string, test: (entry: HistoryEntry) => boolean) {
    try {
      const { history, current } = await this.savedRounds(id, attemptId), entry = history[current];
      return entry !== undefined && test(entry);
    } catch (error) {
      if (error instanceof PracticeError) return false;
      throw error;
    }
  }

  private async persistDesignProfile(progressPath: string, attemptId: string, date: string, observations: z.infer<typeof conceptObservationSchema>[]) {
    const note = await this.read(progressPath);
    const { metadata, body: assessment } = parsePracticeNote(note.text);
    const tags = Array.isArray(metadata.tags) ? metadata.tags : [metadata.tags];
    if (tags.includes('system-design/done')) return;
    const { stored } = mergeAttemptObservations(assessment, observations, attemptId, date);
    const body = upsertObservations(assessment, stored, date);
    await this.notes.put(progressPath, serialize(metadata, body), note.revision);
    await this.rebuildDesignProfile();
  }

  /** Every saved session's observations, in session path order. */
  private async assessmentObservations(session?: { progressPath: string; completedOn: string }) {
    const root = this.settings.prefix + practiceDomains['system-design'].root + 'Solutions/';
    const observations: StoredObservation[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.store.list(root, 100, cursor, this.signal);
      const folders = [...page.folders].sort();
      if (folders.some(folder => !folder.startsWith(root) || !/^[^/]+\/$/u.test(folder.slice(root.length)))) throw new NoteError('invalid_path');
      // One at a time, a few dozen sessions would outlast the request deadline.
      observations.push(...(await mapLimited(folders, this.settings.limits.parallelReads, folder => this.sessionObservations(folder, session))).flat());
      cursor = page.next;
    } while (cursor);
    return observations;
  }

  private async sessionObservations(folder: string, session?: { progressPath: string; completedOn: string }) {
    const observations: StoredObservation[] = [];
    let next: string | undefined;
    do {
      const children = await this.store.list(folder, 100, next, this.signal);
      if (children.notes.some(note => note.key === folder + 'progress.md')) {
        const progressPath = (folder + 'progress.md').slice(this.settings.prefix.length);
        const note = await this.read(progressPath);
        const parsed = parsePracticeNote(note.text);
        const completed = dateSchema.safeParse(progressPath === session?.progressPath ? session.completedOn : parsed.metadata.round_completed_on);
        const tags = Array.isArray(parsed.metadata.tags) ? parsed.metadata.tags : [parsed.metadata.tags];
        observations.push(...parseObservations(parsed.body, completed.success ? completed.data : undefined, {
          deferUndated: parsed.metadata.round_completed_on == null && tags.includes('system-design/wip'),
        }));
      }
      next = children.next;
    } while (next);
    return observations;
  }

  async rebuildDesignProfile() {
    await this.workflows.config('system-design');
    let revision: string | undefined;
    try { revision = (await this.read(DESIGN_PROFILE)).revision; }
    catch (error) { if (!(error instanceof NoteError) || error.code !== 'note_unavailable') throw error; }
    const observations = await this.assessmentObservations();
    await this.notes.put(DESIGN_PROFILE, renderProfile(observations), revision);
    return { observations: observations.length, rebuilt: true };
  }

  /** In-scope follow-ups and, for a named `problem`, its own deep dives in asking order. */
  async outline(input: { id?: string; concept_ids?: string[]; problem?: string }) {
    await this.workflows.config('system-design');
    if ((input.id === undefined) === (input.concept_ids === undefined)) throw new PracticeError('provide_review_or_concepts');
    let concepts = input.concept_ids ?? [], item: { body: string; review_count: number; redo_ids: readonly string[] } | undefined;
    if (input.id) {
      const note = await this.items.note(input.id);
      if (note.item.domain !== 'system-design') throw new PracticeError('unsupported_practice_domain');
      concepts = note.item.concept_ids;
      item = { body: note.body, review_count: note.item.review_count, redo_ids: note.item.redo_ids };
    }
    const deep_dives = input.problem === undefined ? {} : { deep_dives: await this.systemDesign.deepDives(input.problem, item) };
    return { ...designOutline(concepts, await this.assessmentObservations()), ...deep_dives };
  }

  async readNote(path: string) {
    const domain = practiceNoteDomain(path);
    // The checks belong to `blockChecks`, which returns them only for a round whose answer is submitted.
    if (path === BLOCK_CHECKS) throw new PracticeError('block_checks_private', undefined, 'Use practice_block_checks for the checks of a round, after the learner has submitted the answer.');
    try { await this.workflows.config(domain); } catch (error) {
      // A usable module may read notes of another domain it depends on, such as SD Blocks reading the notes its map links.
      if (!(await this.moduleReads(domain, path))) throw error;
    }
    return { path, ...await this.read(path) };
  }
  /** Whether a usable module other than the note's own domain grants reading the note. */
  private async moduleReads(noteDomain: PracticeDomain, path: string) {
    for (const [domain, module] of Object.entries(this.modules) as [PracticeDomain, PracticeModule][]) {
      if (domain === noteDomain || !module.reads) continue;
      try {
        await this.workflows.config(domain);
        if ((await module.reads()).has(path)) return true;
      } catch {
        this.signal.throwIfAborted();
      }
    }
    return false;
  }
  async designTemplate(input: z.infer<typeof designSessionSchema>) {
    await this.workflows.config('system-design');
    return designSessionTemplate(input, this.today());
  }
  /** A canvas is a System Design session drawing or an SD Blocks review drawing. */
  private async checkCanvasPath(path: string) {
    const domain = validatePracticeWritePath(path);
    const session = domain === 'system-design' && path.startsWith(practiceDomains['system-design'].root + 'Solutions/');
    if (!path.endsWith('.excalidraw.md') || (!session && !this.modules[domain]?.canvas?.(path))) throw new NoteError('invalid_path');
    await this.workflows.config(domain);
  }
  async blockTemplate(input: z.input<typeof blockTemplateSchema>) {
    const parsed = blockTemplateSchema.parse(input), rule = (await this.rules('sd-blocks')).redo;
    if (parsed.redo && !rule) throw new PracticeError('redos_not_enabled', undefined, 'This kind of practice has no redos.');
    return this.sdBlocks.template(parsed, parsed.redo ? rule : undefined);
  }
  /** The checks locked for a round, once its reviewed drawing is stored or the caller says it cannot be. */
  async blockChecks(input: z.infer<typeof blockChecksSchema>) {
    await this.workflows.config('sd-blocks');
    return this.sdBlocks.checks(input, async path => await this.optional(this.reviewPath(path)) !== undefined);
  }

  async designCanvas(path: string) {
    await this.checkCanvasPath(path);
    const note = await this.read(path);
    return { path, revision: note.revision, ...readDesignCanvas(note.text, this.settings.limits) };
  }
  private reviewPath(path: string) {
    return CANVAS_REVIEW_PREFIX + createHash('sha256').update(path).digest('hex') + '.md';
  }

  private reviewedScene(json: string) {
    const drawing = parseScene(json, this.settings.limits);
    for (const element of drawing.elements) {
      if (element.type !== 'image' || element.isDeleted) continue;
      const file = typeof element.fileId === 'string' && drawing.files?.[element.fileId];
      if (!file || typeof file !== 'object' || !('dataURL' in file) || !file.dataURL) {
        throw new PracticeError('canvas_image_missing');
      }
    }
    return drawing;
  }

  async stageCanvas(path: string, scene: Record<string, unknown>) {
    await this.checkCanvasPath(path);
    const json = JSON.stringify(scene);
    this.reviewedScene(json);
    const key = this.reviewPath(path);
    let snapshot;
    try { snapshot = await this.notes.put(key, json); }
    catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error;
      const prior = await this.read(key);
      snapshot = prior.text === json ? prior.revision : await this.notes.put(key, json, prior.revision);
    }
    return { path, snapshot };
  }

  /**
   * Identifies a staged drawing and compares its destination, without writing: `ready` to be saved over
   * `revision`, already `saved` with this drawing, or `changed` since that revision.
   */
  async checkCanvas(path: string, snapshot: string, revision: string | null) {
    await this.checkCanvasPath(path);
    const staged = await this.read(this.reviewPath(path));
    if (staged.revision !== snapshot) throw new PracticeError('canvas_review_superseded');
    const digest = drawingDigest(this.reviewedScene(staged.text));
    let current: Awaited<ReturnType<typeof this.designCanvas>> | undefined;
    try { current = await this.designCanvas(path); } catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'note_unavailable') throw error;
    }
    const state = current && drawingDigest(current.drawing) === digest ? 'saved' as const : (current?.revision ?? null) === revision ? 'ready' as const : 'changed' as const;
    return { digest, state };
  }
  /** Whether the saved canvas holds the drawing `checkCanvas` identified. */
  async canvasHolds(path: string, digest: string) { return drawingDigest((await this.designCanvas(path)).drawing) === digest; }

  async saveCanvas(path: string, input: { snapshot?: string; scene?: Record<string, unknown> }, revision: string | null) {
    await this.checkCanvasPath(path);
    const { snapshot, scene: supplied } = input;
    if ((snapshot === undefined) === (supplied === undefined)) throw new PracticeError('provide_snapshot_or_scene');
    let json: string;
    if (snapshot !== undefined) {
      const staged = await this.read(this.reviewPath(path));
      if (staged.revision !== snapshot) throw new PracticeError('canvas_review_superseded');
      json = staged.text;
    } else {
      if (!supplied?.appState || !supplied.files) throw new PracticeError('incomplete_canvas_scene');
      json = JSON.stringify(supplied);
    }
    const scene = this.reviewedScene(json);
    const prior = revision === null ? undefined : await this.read(path);
    if (prior && prior.revision !== revision) throw new PracticeError('revision_conflict');
    const content = writeDesignCanvas(prior?.text, scene);
    readDesignCanvas(content, this.settings.limits);
    await this.notes.put(path, content, prior?.revision);
    const saved = await this.designCanvas(path);
    if (!isDeepStrictEqual(saved.drawing, scene)) throw new PracticeError('canvas_verification_failed');
    return { path, snapshot, revision: saved.revision, elements: scene.elements.length, verified: true };
  }

  private checkSessionCompletion(path: string, before: string | undefined, after: string) {
    if (!path.startsWith(practiceDomains['system-design'].root + 'Solutions/') || !path.endsWith('/progress.md')) return;
    const fields = (content: string) => {
      const metadata = parseFrontmatter(content)?.metadata ?? {};
      const tags = Array.isArray(metadata.tags) ? metadata.tags : [metadata.tags];
      return { done: tags.includes('system-design/done'), round: metadata.round_id, topic: metadata.review_item_id, completed: metadata.round_completed_on, confirmed: metadata.confirmed_registration };
    };
    const next = fields(after);
    const prior = before ? fields(before) : undefined;
    if ((prior?.confirmed || next.confirmed) && !isDeepStrictEqual(prior, next)) throw new PracticeError('use_practice_finish_round');
    if (next.done && !prior?.done) throw new PracticeError('use_practice_finish_round');
    if (prior?.done && (!next.done || prior.round !== next.round || prior.topic !== next.topic)) throw new PracticeError('session_already_closed');
  }

  /** Checks a new note as `createNote` does, without writing it. */
  async checkCreate(path: string, content: string) {
    await this.workflows.config(validatePracticeWritePath(path));
    this.checkSessionCompletion(path, undefined, content);
  }
  async createNote(path: string, content: string) {
    await this.checkCreate(path, content);
    await this.notes.put(path, content);
    return { path, created: true };
  }
  /** Checks an update as `updateNote` does and returns the text it would write. */
  async planUpdate(path: string, revision: string, edits: { old: string; replacement: string }[]) {
    await this.workflows.config(validatePracticeWritePath(path));
    const note = await this.read(path);
    if (note.revision !== revision) throw new PracticeError('revision_conflict');
    let result = note.text;
    for (const edit of edits) {
      const start = result.indexOf(edit.old);
      if (start < 0 || result.indexOf(edit.old, start + 1) >= 0) throw new PracticeError('edit_anchor_not_unique');
      result = result.slice(0, start) + edit.replacement + result.slice(start + edit.old.length);
    }
    this.checkSessionCompletion(path, note.text, result);
    return result;
  }
  async updateNote(path: string, revision: string, edits: { old: string; replacement: string }[]) {
    await this.notes.put(path, await this.planUpdate(path, revision, edits), revision);
    return { path, updated: true };
  }
}
