import { z } from 'zod';
import type { Block, BlockMap } from './block-map.js';
import { checkAnswerSchema, POINTS_ANSWERED } from './check-scoring.js';
import { textCanvas } from './design-canvas.js';
import { PracticeError } from './errors.js';
import { coverageTable, type ExaminedAnswer, examinedResultSchema, examinedRotation, examinedRounds, type ExaminedResult, matchesTargets, recordedAnswers, renderExamined } from './examined-results.js';
import { practiceDomains } from './practice-domains.js';
import { attemptIdSchema, slugSchema } from './practice-schema.js';
import type { HistoryEntry, PracticeRecord } from './srs/history.js';
import type { OpenPoint } from './srs/mistakes.js';

/**
 * SD Blocks module rules: each block of the map is one review item, and each
 * review records how every point it examined was answered. Those results
 * decide which points the next review examines.
 */

const ITEM_PREFIX = 'sdb-';
const HEADING = 'Points';

const pointIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(64);
/**
 * One examined point as the coach sends it: `result` and `evidence`, or `checks`
 * for a point whose checks were fixed when the round started. `scoreRound`
 * decides which one it needs, so that its error can name what to correct.
 * `helped` says that the learner needed substantive help with the point.
 */
export const submittedPointSchema = examinedResultSchema(pointIdSchema).partial({ result: true, evidence: true })
  .extend({ checks: z.array(checkAnswerSchema).min(1).max(20).optional(), helped: z.boolean().optional() });
export type SubmittedPoint = z.infer<typeof submittedPointSchema>;
/** One examined point as it is judged and recorded. */
export type BlockPointResult = ExaminedAnswer;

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

/** `points_answered`, when the module judges it and no fixed check decides it, must be met exactly when every examined point was mastered. */
export function checkPointsAnswered(criteria: readonly { id: string; met: boolean }[], points: readonly BlockPointResult[]) {
  const answered = criteria.find(criterion => criterion.id === POINTS_ANSWERED);
  if (answered && answered.met !== points.every(point => point.result === 'mastered')) throw new PracticeError('points_answered_mismatch');
}

/** The history section that records the examined points; `pointRotation` reads it back. */
export const renderPoints = (points: readonly BlockPointResult[]) => renderExamined(HEADING, points);

/** Whether a recorded round holds these points: the same results and, for `counted` ones, the same number of checks met. */
export function recordsPoints(entry: HistoryEntry, points: readonly BlockPointResult[], counted: ReadonlySet<string>) {
  const saved = new Map(recordedAnswers(HEADING, entry).map(answer => [answer.id, answer]));
  return saved.size === points.length && points.every(({ id, result, evidence }) => {
    const answer = saved.get(id);
    return answer?.result === result && (!counted.has(id) || answer.evidence === evidence);
  });
}

export interface PointRotation {
  id: string; text: string;
  /** How many reviews examined the point; a redo is not one. */
  examined: number;
  last_result: ExaminedResult | null;
  last_examined: string | null;
}

/**
 * The block's points in the order the next review should examine them. Those
 * the latest round answered weak, then partial, come first, even before points
 * never examined, whether that round passed, failed or was a primer. A redo
 * since then replaces the result of its point. The rest follow
 * `examinedRotation`, which also orders points with the same result. With
 * `open`, the points that are still wrong come before all of these, then those
 * that are partly right, also when a later round did not examine them.
 */
export function pointRotation(block: Block, records: readonly PracticeRecord[], open: readonly OpenPoint[] = []): PointRotation[] {
  const examined = examinedRounds(HEADING, records), latest = new Map(examined.slice(examined.findLastIndex(round => !round.redo))
    .flatMap(({ answers }) => answers.map(answer => [answer.id, answer.result] as const)));
  const rows = examinedRotation(HEADING, block.points, records).map(({ target, count, last_result, last_date }) =>
    ({ id: target.id, text: target.text, examined: count, last_result, last_examined: last_date }));
  const missed = (result: ExaminedResult) => rows.filter(row => latest.get(row.id) === result);
  const still = (state: OpenPoint['state']) => rows.filter(row => open.some(point => point.id === row.id && point.state === state));
  return [...new Set([...still('wrong'), ...still('partly right'), ...missed('weak'), ...missed('partial'), ...rows])];
}

/**
 * Every point of the block after the round `current`; see
 * `coverageTable`. A point is named by its id, since its text often holds the answer.
 */
export const pointCoverage = (block: Block, records: readonly PracticeRecord[], current: HistoryEntry | undefined) =>
  coverageTable('points', block.title, block.points.map(point => ({ id: point.id, name: point.id.replaceAll('-', ' ') })), examinedRounds(HEADING, records), records.findIndex(record => record === current));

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
  points: z.array(pointIdSchema).min(1).max(8).refine(ids => new Set(ids).size === ids.length, 'Name each point once').optional(),
  /** The canvas of a redo, which examines one wrong point on its own. */
  redo: z.boolean().default(false),
}).refine(input => !input.redo || input.points?.length === 1, 'A redo needs points with exactly one point');
export const blockChecksSchema = z.strictObject({ block: slugSchema, attempt_id: attemptIdSchema, canvas_unavailable: z.boolean().default(false) });

/** Each attempt has its own review canvas. */
export const reviewCanvasPath = (block: string, attemptId: string, day: string) => `${practiceDomains['sd-blocks'].root}Reviews/${block}/${day}-${attemptId}.excalidraw.md`;

/** An unsaved canvas for one block review, or for the redo of one of its points, showing its scenario. */
export function blockReviewCanvas(block: Block, { attempt_id, scenario }: z.input<typeof blockTemplateSchema>, day: string, redo?: { readonly minutes: number }) {
  const heading = redo ? `Redo: ${block.title}\nOne point, ${redo.minutes} minute${redo.minutes === 1 ? '' : 's'}. Stage and next review date do not change.` : `Block review: ${block.title}`;
  return { saved: false, canvas: { path: reviewCanvasPath(block.id, attempt_id, day), drawing: textCanvas([heading, `Scenario\n${scenario}`], 'sdb-template') } };
}
