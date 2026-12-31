import { z } from 'zod';
import type { Block, BlockMap } from './block-map.js';
import { textCanvas } from './design-canvas.js';
import { PracticeError } from './errors.js';
import { coverageTable, examinedResultSchema, examinedRotation, examinedRounds, type ExaminedResult, matchesTargets, renderExamined } from './examined-results.js';
import { practiceDomains } from './practice-domains.js';
import { attemptIdSchema, slugSchema } from './practice-schema.js';
import type { HistoryEntry } from './srs/history.js';

/**
 * SD Blocks module rules: each block of the map is one review item, and each
 * review records how every point it examined was answered. Those results
 * decide which points the next review examines.
 */

const ITEM_PREFIX = 'sdb-';
const HEADING = 'Points';

export const blockPointResultSchema = examinedResultSchema(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(64));
export type BlockPointResult = z.infer<typeof blockPointResultSchema>;

export const blockItemId = (block: string) => ITEM_PREFIX + block;

/** The block an item reviews; an item id that names no block of the map is refused. */
export function itemBlock(map: BlockMap, itemId: string): Block {
  const block = itemId.startsWith(ITEM_PREFIX) ? map.blocks.find(candidate => candidate.id === itemId.slice(ITEM_PREFIX.length)) : undefined;
  if (!block) throw new PracticeError('unknown_block');
  return block;
}

/** Checks that an attempt judged one or more of the block's points, once each. */
export function checkPoints(block: Block, points: readonly BlockPointResult[] | undefined) {
  if (!points?.length) throw new PracticeError('block_points_required');
  if (!matchesTargets(block.points, points)) throw new PracticeError('block_points_mismatch');
}

/** `points_answered`, when the module judges it, must be met exactly when every examined point was mastered. */
export function checkPointsAnswered(criteria: readonly { id: string; met: boolean }[], points: readonly BlockPointResult[]) {
  const answered = criteria.find(criterion => criterion.id === 'points_answered');
  if (answered && answered.met !== points.every(point => point.result === 'mastered')) throw new PracticeError('points_answered_mismatch');
}

/** The history section that records the examined points; `pointRotation` reads it back. */
export const renderPoints = (points: readonly BlockPointResult[]) => renderExamined(HEADING, points);

export interface PointRotation {
  id: string; text: string;
  /** How many reviews examined the point. */
  examined: number;
  last_result: ExaminedResult | null;
  last_examined: string | null;
}

/** The block's points in the order the next review should examine them; see `examinedRotation`. */
export function pointRotation(block: Block, history: readonly HistoryEntry[]): PointRotation[] {
  return examinedRotation(HEADING, block.points, history).map(({ target, count, last_result, last_date }) =>
    ({ id: target.id, text: target.text, examined: count, last_result, last_examined: last_date }));
}

/**
 * Every point of the block after the round at index `current`; see
 * `coverageTable`. A point is named by its id, since its text often holds the answer.
 */
export const pointCoverage = (block: Block, history: readonly HistoryEntry[], current: number) =>
  coverageTable('points', block.title, block.points.map(point => ({ id: point.id, name: point.id.replaceAll('-', ' ') })), examinedRounds(HEADING, history), current);

export interface BlockItemState { id: string; status: string; stage: number; next_review: string | null }

/** Every block in map order with its review item, or null before the block's first recorded attempt. */
export function blocksOverview(map: BlockMap, items: ReadonlyMap<string, BlockItemState>) {
  return map.blocks.map(block => ({ id: block.id, title: block.title, note: block.note, points: block.points.length,
    item_id: blockItemId(block.id), item: items.get(blockItemId(block.id)) ?? null }));
}

export const blockTemplateSchema = z.strictObject({
  block: slugSchema, attempt_id: attemptIdSchema,
  scenario: z.string().trim().min(1).max(1500).refine(value =>
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.replaceAll('\n', '')) && !value.includes('%%') && !value.includes('```'),
  'Use plain text without control characters, %% or code fences'),
});

/** An unsaved canvas for one block review, showing its scenario. Each attempt has its own file. */
export function blockReviewCanvas(block: Block, input: z.infer<typeof blockTemplateSchema>, day: string) {
  const { attempt_id, scenario } = blockTemplateSchema.parse(input);
  const path = `${practiceDomains['sd-blocks'].root}Reviews/${block.id}/${day}-${attempt_id}.excalidraw.md`;
  return { saved: false, canvas: { path, drawing: textCanvas([`Block review: ${block.title}`, `Scenario\n${scenario}`], 'sdb-template') } };
}
