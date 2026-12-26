import { z } from 'zod';
import type { HistoryEntry } from './srs/history.js';

/**
 * What a round examined and how each was answered: SD Blocks points and
 * System Design deep dives. A module records them in a section of its own in
 * the history entry, and reads the sections back to decide what to examine next.
 */

const RESULTS = ['mastered', 'partial', 'weak'] as const;
export type ExaminedResult = (typeof RESULTS)[number];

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

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** The history section under a level-4 `heading` that records the answers; `examinedRotation` reads it back. */
export function renderExamined(heading: string, answers: readonly ExaminedAnswer[]) {
  return `#### ${heading}\n\n${answers.map(answer => `- ${answer.result} \`${answer.id}\`: ${oneLine(answer.evidence)}`).join('\n')}\n`;
}

/** The answers one entry recorded, read only from the module's own section, before any learner text. */
function entryAnswers(heading: string, entry: HistoryEntry) {
  // A legacy entry predates these sections, so a matching heading in it is learner text.
  if (entry.unmet === null) return [];
  const marker = `\n#### ${heading}\n`;
  const start = entry.text.indexOf(marker);
  const learnerText = entry.text.search(/^#### (?:My reflection|Submission|Feedback)$/mu);
  if (start < 0 || (learnerText >= 0 && learnerText < start)) return [];
  const rest = entry.text.slice(start + marker.length);
  const end = rest.search(/^#{1,4} /mu);
  return [...(end < 0 ? rest : rest.slice(0, end)).matchAll(/^- (mastered|partial|weak) `([a-z0-9-]+)`: /gmu)]
    .map(match => ({ id: match[2]!, result: match[1] as ExaminedResult }));
}

export interface Examined<Target> {
  target: Target;
  /** How many rounds examined the target. */
  count: number;
  last_result: ExaminedResult | null;
  last_date: string | null;
}

/**
 * The targets in the order the next round should examine them: never examined
 * first, then those last answered weak, then partial, then mastered; within
 * each, the least recently examined first, then their given order. Recency
 * follows the history's entry order, so two rounds on one day keep their order.
 */
export function examinedRotation<Target extends { readonly id: string }>(heading: string, targets: readonly Target[], history: readonly HistoryEntry[]): Examined<Target>[] {
  const rows = targets.map((target, order) => ({ target, order, count: 0, last_result: null as ExaminedResult | null, last_date: null as string | null, lastEntry: -1 }));
  const byId = new Map(rows.map(row => [row.target.id, row]));
  history.forEach((entry, index) => {
    for (const { id, result } of entryAnswers(heading, entry)) {
      const row = byId.get(id);
      // A target that no longer exists keeps its history but is no longer examined.
      if (row) Object.assign(row, { count: row.count + 1, last_result: result, last_date: entry.date, lastEntry: index });
    }
  });
  const rank = (result: ExaminedResult | null) => result === null ? -1 : RESULTS.length - 1 - RESULTS.indexOf(result);
  return rows.sort((a, b) => rank(a.last_result) - rank(b.last_result) || a.lastEntry - b.lastEntry || a.order - b.order)
    .map(({ target, count, last_result, last_date }) => ({ target, count, last_result, last_date }));
}
