import { z } from 'zod';
import { type HistoryEntry, ownText, type PracticeRecord } from './srs/history.js';
import { type ExaminedResult, readResults, RESULTS, resultLine } from './srs/results.js';

export type { ExaminedResult } from './srs/results.js';

/**
 * What a round examined and how each was answered: SD Blocks points and
 * System Design deep dives. A module records them in a section of its own in
 * the history entry, and reads the sections back to decide what to examine next.
 */

/** One examined target with its judgment and evidence; `id` is the module's own id format. */
export const examinedResultSchema = (id: z.ZodString) => z.strictObject({
  id,
  result: z.enum(RESULTS),
  evidence: z.string().max(2000).refine(value => value.trim().length > 0),
});
export type ExaminedAnswer = z.infer<ReturnType<typeof examinedResultSchema>>;

/** Whether every answer names one of the targets, each at most once. */
export function matchesTargets(targets: readonly { id: string }[], answers: readonly ExaminedAnswer[]) {
  const known = new Set(targets.map(target => target.id)), ids = answers.map(answer => answer.id);
  return new Set(ids).size === ids.length && ids.every(id => known.has(id));
}

/** The history section under a level-4 `heading` that records the answers; `examinedRotation` reads it back. */
export function renderExamined(heading: string, answers: readonly ExaminedAnswer[]) {
  return `#### ${heading}\n\n${answers.map(resultLine).join('\n')}\n`;
}

/** The answers one entry recorded, read only from the module's own section, before any learner text. */
export function recordedAnswers(heading: string, entry: HistoryEntry): ExaminedAnswer[] {
  const own = ownText(entry), marker = `\n#### ${heading}\n`, start = own.indexOf(marker);
  if (start < 0) return [];
  const rest = own.slice(start + marker.length);
  const end = rest.search(/^#{1,4} /mu);
  return readResults(end < 0 ? rest : rest.slice(0, end));
}

export interface Examined<Target> {
  target: Target;
  /** How many rounds examined the target. */
  count: number;
  last_result: ExaminedResult | null;
  last_date: string | null;
}

/** One round's answers, in history order, or those of a redo between two rounds. */
export interface ExaminedRound { readonly date: string; readonly answers: readonly { id: string; result: ExaminedResult }[]; readonly redo?: true }

/** What each round of a history recorded under the module's `heading`, and what each redo did. */
export const examinedRounds = (heading: string, records: readonly PracticeRecord[]): ExaminedRound[] =>
  records.map(record => 'round' in record ? { date: record.date, answers: recordedAnswers(heading, record) } : { date: record.date, answers: readResults(ownText(record)), redo: true });

/**
 * Counts each target over the rounds, in the targets' given order; `mastered` counts only its mastered rounds,
 * `lastEntry` is its latest record, or -1. A redo gives the latest result but does not count as a round.
 */
function tally<Target extends { readonly id: string }>(targets: readonly Target[], rounds: readonly ExaminedRound[]) {
  const rows = targets.map((target, order) => ({ target, order, count: 0, mastered: 0, last_result: null as ExaminedResult | null, last_date: null as string | null, lastEntry: -1 }));
  const byId = new Map(rows.map(row => [row.target.id, row]));
  rounds.forEach(({ date, answers, redo }, index) => {
    const round = Number(!redo);
    for (const { id, result } of answers) {
      const row = byId.get(id);
      // A target that no longer exists keeps its history but is no longer examined.
      if (row) Object.assign(row, { count: row.count + round, mastered: row.mastered + (result === 'mastered' ? round : 0), last_result: result, last_date: date, lastEntry: index });
    }
  });
  return rows;
}

/**
 * The targets in the order the next round should examine them: never examined
 * first, then those last answered weak, then partial, then mastered; within
 * each, the least recently examined first, then their given order. Those last
 * answered mastered go by the fewest mastered rounds before recency; weak and
 * partial rounds do not count, so a target once missed is not pushed back.
 * Recency follows the history's entry order, so two rounds on one day keep
 * their order.
 */
export function examinedRotation<Target extends { readonly id: string }>(heading: string, targets: readonly Target[], history: readonly PracticeRecord[]): Examined<Target>[] {
  const rank = (result: ExaminedResult | null) => result === null ? -1 : RESULTS.length - 1 - RESULTS.indexOf(result);
  return tally(targets, examinedRounds(heading, history))
    .sort((a, b) => rank(a.last_result) - rank(b.last_result)
      || (a.last_result === 'mastered' ? a.mastered - b.mastered : 0)
      || a.lastEntry - b.lastEntry || a.order - b.order)
    .map(({ target, count, last_result, last_date }) => ({ target, count, last_result, last_date }));
}

/** Every target of one kind after a saved round, for the learner to see. */
export interface CoverageTable {
  kind: 'points' | 'deep_dives' | 'core_blocks';
  title: string;
  /** How many of the `total` targets any saved round examined. */
  covered: number;
  total: number;
  rows: { id: string; name: string; examined: number; last_result: ExaminedResult | null; last_examined: string | null; this_round: boolean }[];
}

/**
 * The targets with their counts: those the round at index `current` examined
 * first, then those examined in other rounds, then those never examined, each
 * group in the targets' given order.
 */
export function coverageTable(kind: CoverageTable['kind'], title: string, targets: readonly { id: string; name: string }[],
  rounds: readonly ExaminedRound[], current: number): CoverageTable {
  const now = new Set(rounds[current]?.answers.map(answer => answer.id));
  const rows = tally(targets, rounds).map(({ target, count, last_result, last_date }) =>
    ({ id: target.id, name: target.name, examined: count, last_result, last_examined: last_date, this_round: now.has(target.id) }));
  const group = (row: CoverageTable['rows'][number]) => row.this_round ? 0 : row.examined ? 1 : 2;
  return { kind, title, covered: rows.filter(row => row.examined).length, total: rows.length, rows: rows.sort((a, b) => group(a) - group(b)) };
}
