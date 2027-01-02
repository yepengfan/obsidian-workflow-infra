import { PracticeError } from '../errors.js';
import { dateSchema, type ReviewSummary } from '../practice-schema.js';

/**
 * The one spaced-repetition rule every module follows. Stage 0 means the item
 * has never passed; stage N waits `intervals[N - 1]` days. The top stage is
 * `intervals.length`.
 */
export interface ScheduleConfig {
  readonly intervals: readonly number[];
  /** Stages a failed attempt drops, never below 0. With 0 it keeps its stage. */
  readonly stepBack: number;
  /** Days until a failed attempt is retried, never longer than the wait of its stage after the fail. */
  readonly retryDays: number;
  /** Whether passing at the top stage archives the item. */
  readonly archiveAfterFinal: boolean;
}

/** The review fields one recorded attempt changes. */
export type ScheduleChange = Pick<ReviewSummary, 'stage' | 'next_review' | 'last_review' | 'review_count' | 'status'> & { archived_on?: string };

/** What the schedule needs to know about an item before its next attempt. */
export type ScheduleState = Pick<ReviewSummary, 'stage' | 'last_review' | 'review_count'> & {
  /** Whether the latest recorded round passed; null without one, or when an old item does not tell. */
  last_passed: boolean | null;
  /** A target is still wrong once this attempt counts, so a pass must not archive the item. */
  held?: boolean;
};

/**
 * What a pass does to an item: it moves up one stage, `repeats` the last one
 * because the round before failed there or a target is still wrong, `archives` the item, or `stays`
 * at the last stage on a schedule that archives nothing.
 */
export type PassEffect = 'moves_up' | 'repeats' | 'archives' | 'stays';

/** Where an item stands on the schedule's steps, as its saved rounds left it. */
export interface ReviewProgress {
  /** The days each step waits, first to last. */
  steps: readonly number[];
  /** The step the item is at, counted from 1; 0 is before the first one. */
  stage: number;
  archived: boolean;
  /** The latest round failed, so the next review comes after the retry wait and not after the step's own. */
  retry: boolean;
  /** The only round so far was a passed placement, so the steps before `stage` were skipped and not passed. */
  placed: boolean;
  /** What a pass in the next round does when it leaves no target wrong; null for an archived item. */
  next_pass: PassEffect | null;
}

export function calendarDay(timeZone: string, now: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const value = (type: string) => parts.find(part => part.type === type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function addDays(day: string, days: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dateSchema.parse(date.toISOString().slice(0, 10));
}

/**
 * The one rule for a pass at the last stage. A fail that costs no stage leaves
 * the item there, so the pass right after it only makes up for the fail. A
 * fail that steps back already costs a stage, so the rule adds nothing to it.
 * A target that is still wrong holds the item there for as long as it is.
 */
export function passEffect(item: Pick<ScheduleState, 'stage' | 'last_passed' | 'held'>, config: Pick<ScheduleConfig, 'intervals' | 'stepBack' | 'archiveAfterFinal'>): PassEffect {
  if (item.stage < config.intervals.length) return 'moves_up';
  if (!config.archiveAfterFinal) return 'stays';
  return item.held || (config.stepBack === 0 && item.last_passed === false) ? 'repeats' : 'archives';
}

/**
 * Schedules one ended attempt from the day it was completed. Passing moves up
 * one stage; `passEffect` decides what it does at the top one. Failing drops
 * `stepBack` stages and retries after `retryDays`, or after the wait of the
 * stage it is then at if that is shorter. Early attempts count.
 *
 * A placement is an item's first attempt recorded for a module that places
 * familiar items: passing it moves straight to `placementStage`, and failing
 * it is an ordinary fail.
 */
export function nextSchedule(item: ScheduleState, passed: boolean, day: string, config: ScheduleConfig,
  placementStage?: number): ScheduleChange {
  dateSchema.parse(day);
  const top = config.intervals.length;
  if (item.last_review && day < item.last_review) throw new PracticeError('review_date_precedes_last_review');
  if (item.stage > top) throw new PracticeError('invalid_review_stage');
  if (placementStage !== undefined) {
    if (item.review_count !== 0) throw new PracticeError('placement_requires_first_attempt');
    if (!Number.isInteger(placementStage) || placementStage < 1 || placementStage > top) throw new PracticeError('invalid_placement_stage');
  }
  const active = { last_review: day, review_count: item.review_count + 1, status: 'active' as const };
  if (!passed) {
    const stage = Math.max(0, item.stage - config.stepBack);
    // Stage 0 has no wait of its own, so it takes the first one.
    return { ...active, stage, next_review: addDays(day, Math.min(config.retryDays, config.intervals[Math.max(stage, 1) - 1]!)) };
  }
  if (passEffect(item, config) === 'archives') {
    return { ...active, stage: top, next_review: null, status: 'archived' as const, archived_on: day };
  }
  const stage = placementStage ?? Math.min(item.stage + 1, top);
  return { ...active, stage, next_review: addDays(day, config.intervals[stage - 1]!) };
}

/** The item's place on the live steps; null without a saved round, or when the steps no longer hold its stage. */
export function reviewProgress(item: Pick<ReviewSummary, 'stage' | 'status' | 'review_count'>, history: readonly { passed: boolean; placement: boolean }[],
  config: Pick<ScheduleConfig, 'intervals' | 'stepBack' | 'archiveAfterFinal'>): ReviewProgress | null {
  const latest = history.at(-1);
  if (!latest || history.length !== item.review_count || item.stage > config.intervals.length) return null;
  const archived = item.status === 'archived';
  return { steps: [...config.intervals], stage: item.stage, archived, retry: !archived && !latest.passed, placed: history.length === 1 && latest.placement && latest.passed,
    next_pass: archived ? null : passEffect({ stage: item.stage, last_passed: latest.passed }, config) };
}
