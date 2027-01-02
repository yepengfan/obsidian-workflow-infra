import { buildCard, type CheckedRound, type CloseoutCard, type CloseoutFile, checkMessage, checkRedo, buildRedoCard, recordLabel, savedFeedback, type SolutionView } from './closeout-card.js';
import type { CloseoutInput } from './closeout-schema.js';
import { OperationError, PracticeError } from './errors.js';
import type { Practice } from './practice.js';
import { sameNotes } from './srs/mistakes.js';
import type { RedoOutcome, RoundOutcome } from './srs/review-items.js';

/** What a closeout records beside its files: a round, graded or not, or the redo of one point. */

/** What the learner confirms; nothing is recorded once it would come out differently. */
export type ConfirmedOutcome = RoundOutcome | RedoOutcome;

export interface CheckedCloseout {
  /** The record the save writes; absent when it records nothing. `saved` says that it is there already. */
  readonly record?: { readonly label: string; readonly change: CloseoutFile['change']; readonly saved: boolean };
  readonly expected?: ConfirmedOutcome;
  card(files: CloseoutFile[]): CloseoutCard;
}

/** What recording would give now. Without an outcome nothing can be recorded any more, unless it is recorded already. */
export interface CurrentRecord {
  readonly recorded: boolean;
  readonly outcome?: ConfirmedOutcome;
  /** It was recorded elsewhere with other words than the card shows; true or absent, as it is stored. */
  readonly reflection_differs?: true;
  readonly mistakes_differ?: true;
}

export interface BlockSignal { block: string; result: string }

export interface CloseoutSubject {
  readonly attemptId: string;
  /** Checks everything that will be recorded, without writing. `progress` is the session note as it will be saved. */
  check(progress?: string): Promise<CheckedCloseout>;
  current(): Promise<CurrentRecord>;
  /** `view` tells how the learner had seen the best solution. A different outcome than `expected` is refused with `round_outcome_changed`. */
  write(step: 'record' | 'complete', view: SolutionView, expected?: ConfirmedOutcome): Promise<BlockSignal[] | undefined>;
}

export type SubjectRounds = Pick<Practice, 'rules' | 'nextReview' | 'previewRound' | 'expectedRound' | 'recordRound' | 'completeRound' | 'roundResult' | 'recordHoldsReflection' | 'recordHoldsMistakes' |
  'previewRedo' | 'recordHoldsRedo' | 'finishRedo'>;

type Round = Parameters<Practice['finishRound']>[0];

class RoundSubject implements CloseoutSubject {
  readonly attemptId: string;
  constructor(private readonly input: CloseoutInput, private readonly rounds: SubjectRounds, private readonly keepsNotes: boolean) {
    this.attemptId = input.attempt?.attempt_id ?? input.ungraded?.attempt_id ?? '';
  }

  async check(progress?: string): Promise<CheckedCloseout> {
    const { input, rounds } = this, { attempt, topic } = input, { criteria, redo } = await rounds.rules(topic.domain), round = await this.checkRound(redo !== undefined, progress);
    checkMessage(input, attempt ? round : null, criteria);
    // Compose every version now, so one that cannot be saved is refused before the learner sees it.
    if (attempt) for (const view of ['shown', 'not_viewed', 'after_save'] as const) savedFeedback(input, view, round.missed !== undefined);
    const notes = round.missed?.filter(target => target.note).length ?? 0;
    return { card: files => buildCard(input, round, files, criteria), ...(round.outcome ? { expected: round.outcome } : {}),
      ...(attempt && !round.archived ? { record: { label: recordLabel(notes, round.reflection !== undefined), change: round.existing ? 'updated' as const : 'new' as const, saved: round.recorded } } : {}) };
  }

  private async checkRound(keepsNotes: boolean, progress?: string): Promise<CheckedRound> {
    const { input, rounds } = this, { topic, attempt } = input;
    if (!attempt) {
      return { passed: false, existing: false, recorded: false, archived: false, next_review: await rounds.nextReview(topic.id), ...(keepsNotes ? { missed: [] } : {}) };
    }
    const round = await rounds.previewRound(this.round(input.message.best_solution?.shown ? 'shown' : 'not_viewed', keepsNotes), progress);
    const { reflection } = attempt;
    if (!round.recorded) {
      // An archived item records nothing, so its missed points come back nowhere.
      const unscheduled = () => (round.scored.points ?? []).filter(point => point.result !== 'mastered').map(({ id }) =>
        ({ id, redo: null, first: false, note: attempt.mistakes?.find(note => note.id === id) }));
      return { ...round, ...(keepsNotes ? { missed: round.missed ?? unscheduled() } : {}), ...(round.archived ? {} : { reflection }) };
    }
    // The card repeats what was recorded, not what this call says.
    const [result, { reflection_differs }] = await Promise.all([rounds.roundResult(topic.id, attempt.attempt_id), this.differs(false)]);
    return { ...round, passed: result?.passed ?? round.passed, ...(reflection_differs ? {} : { reflection }) };
  }

  async current(): Promise<CurrentRecord> {
    const { recorded, outcome } = await this.rounds.expectedRound(this.input.topic, this.attempt());
    return { recorded, outcome, ...(recorded ? await this.differs(this.keepsNotes) : {}) };
  }

  /** What an attempt recorded elsewhere holds differently from this preview. */
  private async differs(keepsNotes: boolean): Promise<Pick<CurrentRecord, 'reflection_differs' | 'mistakes_differ'>> {
    const { topic, attempt } = this.input, { attempt_id, reflection, mistakes = [] } = attempt!;
    const [words, notes] = await Promise.all([reflection === undefined || this.rounds.recordHoldsReflection(topic.id, attempt_id, reflection),
      !keepsNotes || this.rounds.recordHoldsMistakes(topic.id, attempt_id, mistakes)]);
    return { ...(words ? {} : { reflection_differs: true as const }), ...(notes ? {} : { mistakes_differ: true as const }) };
  }

  async write(step: 'record' | 'complete', view: SolutionView, expected?: ConfirmedOutcome) {
    const round = this.round(view, this.keepsNotes);
    if (step === 'record') { await this.rounds.recordRound(round, expected as RoundOutcome | undefined); return undefined; }
    const { block_signals } = await this.rounds.completeRound(round) as { block_signals?: BlockSignal[] };
    return block_signals?.map(({ block, result }) => ({ block, result }));
  }

  /** The attempt as the practice service judges it. */
  private attempt(): Round['attempt'] { const { attempt, primer } = this.input; return { ...attempt!, ...(primer ? { primer } : {}) }; }

  /** The round in the form the practice service records. */
  private round(view: SolutionView, keepsNotes: boolean): Round {
    const { topic, progress_path, message } = this.input;
    return { topic, progress_path, attempt: { ...this.attempt(), ...(message.best_solution ? { observations: savedFeedback(this.input, view, keepsNotes) } : {}) } };
  }
}

/** Refusals that mean the point or its block changed after the preview. */
const CHANGED = new Set(['redo_not_open', 'redos_not_enabled', 'review_archived', 'review_date_precedes_last_review']);
const changed = (error: unknown) => error instanceof OperationError && CHANGED.has(error.code);

class RedoSubject implements CloseoutSubject {
  private readonly redo: NonNullable<CloseoutInput['redo']>;
  constructor(private readonly input: CloseoutInput, private readonly rounds: SubjectRounds) { this.redo = input.redo!; }
  get attemptId() { return this.redo.attempt_id; }

  async check(): Promise<CheckedCloseout> {
    const { input, redo } = this;
    checkRedo(input);
    const shown = await this.rounds.previewRedo(input.topic, redo);
    return { card: files => buildRedoCard(input, shown, files), ...(shown.recorded ? {} : { expected: shown.outcome }),
      record: { label: recordLabel(shown.missed.filter(target => target.note).length, false), change: 'updated', saved: shown.recorded } };
  }

  async current(): Promise<CurrentRecord> {
    const { topic } = this.input, { attempt_id, point, mistake } = this.redo;
    try {
      const { recorded, outcome, missed } = await this.rounds.previewRedo(topic, this.redo);
      const same = !recorded || sameNotes(missed.flatMap(target => target.note ?? []), mistake ? [{ id: point.id, ...mistake }] : []);
      return { recorded, outcome, ...(same ? {} : { mistakes_differ: true as const }) };
    } catch (error) {
      // The id names this point's redo with another result, or something else, and then this redo is not recorded and cannot be.
      if (error instanceof OperationError && error.code === 'attempt_already_recorded') {
        return await this.rounds.recordHoldsRedo(topic.id, attempt_id, point.id) ? { recorded: true, mistakes_differ: true } : { recorded: false };
      }
      if (changed(error)) return { recorded: false };
      throw error;
    }
  }

  async write(_step: 'record' | 'complete', _view: SolutionView, expected?: ConfirmedOutcome) {
    try { await this.rounds.finishRedo({ id: this.input.topic.id, ...this.redo }, expected as RedoOutcome | undefined); } catch (error) {
      throw changed(error) ? new PracticeError('round_outcome_changed') : error;
    }
    return undefined;
  }
}

/** `card` is the one the learner confirmed, for a preview that is stored already: what it showed decides what is recorded. */
export const closeoutSubject = (input: CloseoutInput, rounds: SubjectRounds, card?: CloseoutCard): CloseoutSubject =>
  input.redo ? new RedoSubject(input, rounds) : new RoundSubject(input, rounds, card?.mistake_notes === true);
