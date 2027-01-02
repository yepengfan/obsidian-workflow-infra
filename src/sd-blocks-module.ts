import type { z } from 'zod';
import { loadBlockChecks } from './block-checks.js';
import type { BlockMap } from './block-map.js';
import { lockNotice, lockPoints, POINTS_ANSWERED, scoreRound } from './check-scoring.js';
import { BLOCK_MAP, practiceDomains } from './practice-domains.js';
import type { ItemState, JudgingRules, ModuleAttempt, PracticeModule, PracticeModulePorts, SavedRounds, ScoredAttempt, SubmittedAttempt } from './practice-module.js';
import { REVIEW_ITEMS_PREFIX } from './practice-schema.js';
import type { RoundLocks } from './round-locks.js';
import { type blockChecksSchema, blockItemId, blockReviewCanvas, blocksOverview, type blockTemplateSchema, checkPoints, checkPointsAnswered, itemBlock, pointCoverage,
  pointRotation, recordsPoints, renderPoints, reviewCanvasPath } from './sd-blocks.js';
import { PracticeError } from './errors.js';
import type { HistoryEntry, PracticeRecord } from './srs/history.js';
import { matchesMissed, type OpenPoint } from './srs/mistakes.js';

const ROOT = practiceDomains['sd-blocks'].root;

/** Whether a point is open, and until when; null once it was answered right. */
function openState(open: readonly OpenPoint[], id: string) {
  const point = open.find(candidate => candidate.id === id);
  return point ? { state: point.state, redo: point.due ?? null } : null;
}

/** SD Blocks behind the practice module contract: the block map, fixed checks, point results and review canvases. */
export class SdBlocksModule implements PracticeModule {
  constructor(private readonly ports: PracticeModulePorts, private readonly blockMap: () => Promise<BlockMap>,
    private readonly locks: { readonly store: RoundLocks; readonly canLock: boolean }) {}

  /** Each block's item state. Items missing from the active index, archived or newly added, are read from their notes. */
  private async items() {
    const [names, active] = await Promise.all([this.ports.notesIn(REVIEW_ITEMS_PREFIX + blockItemId('')), this.ports.activeReviews('sd-blocks')]);
    const states = new Map<string, ItemState>(active.map(row => [row.id, { id: row.id, status: row.status, stage: row.stage, next_review: row.next_review }]));
    const unindexed = names.map(path => path.slice(REVIEW_ITEMS_PREFIX.length, -3)).filter(id => id.length && !states.has(id));
    for (let index = 0; index < unindexed.length; index += 4) {
      for (const item of await Promise.all(unindexed.slice(index, index + 4).map(id => this.ports.item(id)))) {
        if (item.domain === 'sd-blocks') states.set(item.id, { id: item.id, status: item.status, stage: item.stage, next_review: item.next_review });
      }
    }
    return states;
  }

  async check() { await this.blockMap(); }

  async workflow() {
    try {
      return { blocks: blocksOverview(await this.blockMap(), await this.items()) };
    } catch {
      this.ports.signal.throwIfAborted();
      return { blocks: null };
    }
  }

  async review(itemId: string, records: readonly PracticeRecord[], open?: readonly OpenPoint[]) {
    const block = itemBlock(await this.blockMap(), itemId), points = pointRotation(block, records, open);
    return { block: { id: block.id, title: block.title, note: block.note, cards: block.cards,
      points: open ? points.map(point => ({ ...point, open: openState(open, point.id) })) : points } };
  }

  async add(itemId: string) { itemBlock(await this.blockMap(), itemId); }

  async score(itemId: string, attempt: SubmittedAttempt, rules: () => Promise<JudgingRules>) {
    return scoreRound(await this.locks.store.load(itemId, attempt.attempt_id), attempt, rules);
  }

  records(entry: HistoryEntry, { points, scoring }: ScoredAttempt) {
    return recordsPoints(entry, points ?? [], new Set(scoring?.targets.flatMap(target => target.checks ? [target.id] : [])));
  }

  async attempt(itemId: string, attempt: ModuleAttempt) {
    if (attempt.problem !== undefined || attempt.deep_dives !== undefined || attempt.concept_observations?.length) throw new PracticeError('unsupported_practice_domain');
    checkPoints(itemBlock(await this.blockMap(), itemId), attempt.points);
    if (!attempt.scoring || !Object.hasOwn(attempt.scoring.criteria, POINTS_ANSWERED)) checkPointsAnswered(attempt.criteria, attempt.points!);
    if (!matchesMissed(attempt.points!, attempt.mistakes ?? [])) {
      const missed = attempt.points!.filter(point => point.result !== 'mastered').map(point => point.id).join(', ');
      throw new PracticeError('mistakes_mismatch', undefined, `Nothing was saved. mistakes takes at most one note for each point answered partial or weak, and none for another point. ${missed ? `In this round: ${missed}.` : 'This round has none.'}`);
    }
    return renderPoints(attempt.points!);
  }

  async targets(itemId: string) {
    return (await this.blockMap()).blocks.find(block => blockItemId(block.id) === itemId)?.points.map(point => point.id) ?? [];
  }

  async coverage(itemId: string, { history, records, current }: SavedRounds) {
    return [pointCoverage(itemBlock(await this.blockMap(), itemId), records, history[current])];
  }

  /** `Blocks.md` and every note it links, all under System Design. */
  async reads() {
    const map = await this.blockMap();
    return new Set([BLOCK_MAP, ...map.blocks.flatMap(block => [block.note, ...block.cards]), ...map.problems.map(problem => problem.note)]);
  }

  canvas(path: string) { return path.startsWith(ROOT + 'Reviews/') && path.endsWith('.excalidraw.md'); }

  /**
   * An unsaved canvas for one review of a block of the map. With `points` it
   * first fixes them and their checks for the attempt. `locked` says only that:
   * the learner can read this result, so it is the same with and without checks.
   * `redo` is the rule for a canvas that examines one wrong point on its own.
   */
  async template(input: z.infer<typeof blockTemplateSchema>, redo?: { readonly minutes: number }) {
    const block = itemBlock(await this.blockMap(), blockItemId(input.block)), today = this.ports.today();
    if (!input.points) {
      // An attempt that is already locked is scored by its lock, so it keeps that canvas too.
      const lock = this.locks.canLock ? await this.locks.store.load(blockItemId(block.id), input.attempt_id) : undefined;
      return lock ? { ...blockReviewCanvas(block, input, lock.day), locked: true } : blockReviewCanvas(block, input, today);
    }
    if (input.points.some(id => !block.points.some(point => point.id === id))) throw new PracticeError('block_points_mismatch');
    if (!this.locks.canLock) return { ...blockReviewCanvas(block, input, today, redo), locked: false };
    const lock = await this.lock(blockItemId(block.id), block.id, input.attempt_id, input.points, today);
    return { ...blockReviewCanvas(block, input, lock.day, redo), locked: true };
  }

  private async lock(itemId: string, block: string, attemptId: string, points: readonly string[], day: string) {
    const lock = await this.locks.store.load(itemId, attemptId) ?? await this.locks.store.create({ version: 1, item_id: itemId, attempt_id: attemptId, day,
      ...lockPoints(block, points, await loadBlockChecks(this.ports, this.ports.signal)) });
    const fixed = new Set(lock.points.map(point => point.id));
    if (fixed.size !== points.length || points.some(id => !fixed.has(id))) {
      throw new PracticeError('round_points_locked', undefined, 'This attempt already started with other points. Open it again with the same points, or start a new attempt with a new attempt_id.');
    }
    return lock;
  }

  /**
   * The locked points with their checks, for judging. `submitted` tells whether
   * a reviewed drawing is stored for the attempt's canvas.
   */
  async checks({ block, attempt_id, canvas_unavailable }: z.infer<typeof blockChecksSchema>, submitted: (path: string) => Promise<boolean>) {
    const lock = await this.locks.store.load(blockItemId(block), attempt_id);
    if (!lock) return { block, attempt_id, locked: false, points: [] };
    if (!canvas_unavailable && !await submitted(reviewCanvasPath(block, attempt_id, lock.day))) {
      throw new PracticeError('answer_not_submitted', undefined, 'The server holds no reviewed canvas of this attempt. Call this only after the learner has submitted the answer with Review canvas. Set canvas_unavailable only when they have submitted it and the canvas could not be stored.');
    }
    const notice = lockNotice(lock);
    return { block, attempt_id, locked: true, points: lock.points.map(({ id, needs, checks }) => ({ id, ...(needs ? { needs } : {}), checks })),
      advice: Object.fromEntries(lock.points.flatMap(({ id, advice }) => advice.length ? [[id, advice]] : [])),
      ...(notice ? { notice, file_errors: lock.problem!.errors } : {}) };
  }
}
