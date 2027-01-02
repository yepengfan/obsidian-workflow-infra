import { z } from 'zod';
import { type BlockChecks, checksKey, type ChecksFailure } from './block-checks.js';
import { PracticeError } from './errors.js';
import type { JudgingRules, ScoredAttempt, SubmittedAttempt } from './practice-module.js';
import type { RoundLock } from './round-locks.js';
import type { BlockPointResult, SubmittedPoint } from './sd-blocks.js';

/**
 * Works out a round from fixed yes/no checks. The coach only judges each
 * locked check; the point results and the `points_answered` criterion follow
 * from them here and nowhere else. Pure: no storage and no clock.
 */

/** The criterion that judges the examined points together. */
export const POINTS_ANSWERED = 'points_answered';

/** One judged check. "Ask" is a step in the chat, so it is no answer here. */
export const checkAnswerSchema = z.strictObject({
  id: z.string().regex(/^c[1-9][0-9]?$/u), result: z.enum(['yes', 'no']), evidence: z.string().max(500),
});

/** Fixes the examined points of a round with their checks as the file has them now. */
export function lockPoints(block: string, points: readonly string[], file: BlockChecks | ChecksFailure): Pick<RoundLock, 'points' | 'problem'> {
  const bare = (id: string) => ({ id, checks: [], advice: [] });
  if (typeof file === 'string') return { points: points.map(bare), problem: { reason: file, points: [...points], errors: [] } };
  const found = (id: string) => file.points.get(checksKey(block, id));
  // A section whose heading cannot be read may belong to any point that seems to have none.
  const affected = points.filter(id => file.errors.has(checksKey(block, id)) || (file.unplaced.length > 0 && !found(id)));
  const errors = [...new Set([...affected.flatMap(id => file.errors.get(checksKey(block, id)) ?? []),
    ...affected.some(id => !file.errors.has(checksKey(block, id))) ? file.unplaced : []])].slice(0, 20);
  return { points: points.map(id => {
    const section = found(id);
    return section ? { id, ...(section.needs ? { needs: section.needs } : {}), checks: [...section.checks], advice: [...section.advice] } : bare(id);
  }), ...(affected.length ? { problem: { reason: 'invalid_block_checks' as const, points: affected, errors } } : {}) };
}

/** Why some points are judged without their checks, for the learner. Undefined when nothing went wrong. */
export function lockNotice(lock: RoundLock | undefined) {
  if (!lock?.problem) return undefined;
  const { reason, points } = lock.problem, names = points.map(id => id.replaceAll('-', ' ')).join(', ');
  return reason === 'block_checks_unreadable' ? 'Block Checks.md could not be read when this round started, so its points were judged without fixed checks.'
    : `Block Checks.md had errors when this round started, so these points were judged without fixed checks: ${names}.`;
}

const list = (ids: readonly string[]) => ids.join(', ');

/** What a point's judgment gets wrong, by ids only. */
function pointProblems({ id, result, evidence, checks }: SubmittedPoint, locked: readonly { id: string }[]) {
  if (!locked.length) {
    return [...checks ? [`${id} has no fixed checks, so leave out checks`] : [], ...result === undefined || evidence === undefined ? [`${id} needs result and evidence`] : []];
  }
  const own = result !== undefined || evidence !== undefined ? [`${id} is scored by its checks, so leave out its own result and evidence`] : [];
  if (!checks) return [...own, `${id} needs checks: yes or no with evidence for ${list(locked.map(check => check.id))}`];
  const ids = checks.map(check => check.id), known = new Set(locked.map(check => check.id));
  const named = (label: string, found: readonly string[]) => found.length ? [`${id} ${label} ${list([...new Set(found)])}`] : [];
  return [...own, ...named('is missing', [...known].filter(check => !ids.includes(check))), ...named('has no check', ids.filter(check => !known.has(check))),
    ...named('repeats', ids.filter((check, index) => ids.indexOf(check) !== index)), ...named('needs evidence for', checks.filter(check => !check.evidence.trim()).map(check => check.id))];
}

/** All yes is mastered, some is partial, none is weak. */
const pointResult = (yes: number, total: number): BlockPointResult['result'] => yes === total ? 'mastered' : yes ? 'partial' : 'weak';

/** Every point mastered, or one partial with at least one other point and all the others mastered. */
export function checkedRoundMet(points: readonly BlockPointResult[]) {
  const mastered = points.filter(point => point.result === 'mastered').length;
  return mastered === points.length || (mastered > 0 && mastered === points.length - 1 && points.some(point => point.result === 'partial'));
}

/** Where single wrong answers come back as redos, a round fails only when nothing in it was known. Nor does a first lesson pass. */
const lightRoundMet = (points: readonly BlockPointResult[], primer: boolean) => !primer && points.some(point => point.result !== 'weak');

function summary(points: readonly BlockPointResult[], allowed = checkedRoundMet(points)) {
  const count = (result: string) => points.filter(point => point.result === result).length, mastered = count('mastered'), partial = count('partial'), weak = count('weak');
  if (mastered === points.length) return points.length === 1 ? 'The point is mastered' : `All ${points.length} points mastered`;
  return [`${mastered} of ${points.length} points mastered`, partial && `${partial} partial${allowed ? ' (one is allowed)' : ''}`, weak && `${weak} weak`].filter(Boolean).join(', ');
}

/**
 * The attempt as it is judged and recorded. Without a locked check the points
 * are the coach's own judgment. Otherwise the judged points must be exactly
 * the locked ones, and every wrong entry is named at once. In a module with
 * redos the server judges the points together in every round, and a point
 * answered with help is at most partly right.
 */
export async function scoreRound(lock: RoundLock | undefined, attempt: SubmittedAttempt, rules: () => Promise<JudgingRules>): Promise<ScoredAttempt> {
  const submitted = attempt.points, fixed = new Map((lock?.points ?? []).map(point => [point.id, point.checks]));
  const scored = [...fixed.values()].some(checks => checks.length > 0), notice = lockNotice(lock);
  const problems = (submitted ?? []).flatMap(point => pointProblems(point, fixed.get(point.id) ?? []));
  if (scored) {
    const ids = (submitted ?? []).map(point => point.id), missing = [...fixed.keys()].filter(id => !ids.includes(id));
    const extra = ids.filter(id => !fixed.has(id)), repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (missing.length) problems.push(`points is missing ${list(missing)}`);
    if (extra.length) problems.push(`this round does not examine ${list([...new Set(extra)])}`);
    if (repeated.length) problems.push(`points repeats ${list([...new Set(repeated)])}`);
  }
  if (problems.length) {
    throw new PracticeError('block_judgment_invalid', undefined, `Nothing was saved. Correct this and call again: ${problems.join('; ')}.${scored ? ' practice_block_checks returns the checks of this attempt.' : ''}`);
  }
  const { criteria: declared, redo } = submitted ? await rules() : { criteria: [], redo: false };
  const results = submitted?.map(({ id, result, evidence, checks, helped }): BlockPointResult => {
    const yes = checks?.filter(check => check.result === 'yes').length ?? 0, capped = redo && helped === true;
    const own = checks ? { result: pointResult(yes, checks.length), evidence: `${yes} of ${checks.length} fixed checks met${capped ? ', with help' : ''}` } : { result: result!, evidence: evidence! };
    return { id, ...own, ...(capped && own.result === 'mastered' ? { result: 'partial' as const } : {}) };
  });
  if (!results || !(scored || redo)) return { criteria: attempt.criteria, points: results, ...(notice ? { scoring: { targets: [], criteria: {}, notice } } : {}) };
  const targets = !scored ? [] : results.map((point, index) => {
    const judged = submitted![index]!.checks;
    return { id: point.id, result: point.result, ...(judged ? { checks: fixed.get(point.id)!.map(({ id, text }) => {
      const answer = judged.find(check => check.id === id)!;
      return { id, text, met: answer.result === 'yes', evidence: answer.evidence.trim() };
    }) } : {}) };
  });
  const judges = declared.some(criterion => criterion.id === POINTS_ANSWERED), primer = attempt.primer === true;
  const text = redo ? (primer ? 'Taught in this session. ' : '') + summary(results, false) : summary(results), met = redo ? lightRoundMet(results, primer) : checkedRoundMet(results);
  return { points: results, scoring: { targets, criteria: judges ? { [POINTS_ANSWERED]: text } : {}, ...(notice ? { notice } : {}) },
    criteria: judges ? [...attempt.criteria.filter(criterion => criterion.id !== POINTS_ANSWERED), { id: POINTS_ANSWERED, met, evidence: `${text}.` }] : attempt.criteria };
}
