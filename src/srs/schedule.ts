import { PracticeError } from '../errors.js';
import { dateSchema, type ReviewSummary } from '../practice-schema.js';

/**
 * The one spaced-repetition rule every module follows. Stage 0 means the item
 * has never passed; stage N waits `intervals[N - 1]` days. The top stage is
 * `intervals.length`.
 */
export interface ScheduleConfig {
  readonly intervals: readonly number[];
  /** Stages a failed attempt drops, never below 0. */
  readonly stepBack: number;
  /** Days until a failed attempt is retried. */
  readonly retryDays: number;
  /** Whether passing at the top stage archives the item. */
  readonly archiveAfterFinal: boolean;
}

/** The review fields one recorded attempt changes. */
export type ScheduleChange = Pick<ReviewSummary, 'stage' | 'next_review' | 'last_review' | 'review_count' | 'status'> & { archived_on?: string };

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
 * Schedules one ended attempt from the day it was completed. Passing moves up
 * one stage, and passing at the top stage archives the item. Failing drops
 * `stepBack` stages and retries after `retryDays`. Early attempts count.
 *
 * A placement is an item's first attempt recorded for a module that places
 * familiar items: passing it moves straight to `placementStage`, and failing
 * it is an ordinary fail.
 */
export function nextSchedule(item: Pick<ReviewSummary, 'stage' | 'last_review' | 'review_count'>, passed: boolean, day: string, config: ScheduleConfig,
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
    return { ...active, stage: Math.max(0, item.stage - config.stepBack), next_review: addDays(day, config.retryDays) };
  }
  if (item.stage === top && config.archiveAfterFinal) {
    return { ...active, stage: top, next_review: null, status: 'archived' as const, archived_on: day };
  }
  const stage = placementStage ?? Math.min(item.stage + 1, top);
  return { ...active, stage, next_review: addDays(day, config.intervals[stage - 1]!) };
}

/** The item's place on the live steps; null without a saved round, or when the steps no longer hold its stage. */
export function reviewProgress(item: Pick<ReviewSummary, 'stage' | 'status' | 'review_count'>, history: readonly { passed: boolean; placement: boolean }[],
  config: Pick<ScheduleConfig, 'intervals'>): ReviewProgress | null {
  const latest = history.at(-1);
  if (!latest || history.length !== item.review_count || item.stage > config.intervals.length) return null;
  const archived = item.status === 'archived';
  return { steps: [...config.intervals], stage: item.stage, archived, retry: !archived && !latest.passed, placed: history.length === 1 && latest.placement && latest.passed };
}
