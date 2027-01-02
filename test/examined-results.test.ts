import { describe, expect, it } from 'vitest';
import { coverageTable, type ExaminedResult, examinedRotation, examinedRounds, renderExamined } from '../src/examined-results.js';
import { parseHistory, renderEntry } from '../src/srs/history.js';

const heading = 'Points';
const targets = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id }));
type Round = Record<string, ExaminedResult>;
/** One history entry per round, a day apart. */
const history = (rounds: Round[]) => parseHistory(rounds.map((round, index) => renderEntry({ date: `2026-11-${10 + index}`, round: index + 1, passed: true,
  nextReview: '2026-12-01', criteria: [{ id: 'all_steps_done', met: true, evidence: 'e' }],
  details: renderExamined(heading, Object.entries(round).map(([id, result]) => ({ id, result, evidence: 'e' }))) })).join('\n'), 0);

describe('the rotation of examined targets', () => {
  const cases: { name: string; rounds: Round[]; order: string }[] = [
    { name: 'fewer times mastered first, although examined more recently',
      rounds: [{ a: 'mastered', b: 'mastered', c: 'mastered' }, { a: 'mastered', b: 'mastered', c: 'mastered' }, { d: 'mastered' }], order: 'dabc' },
    { name: 'only mastered rounds count, so more rounds with fewer mastered go first',
      rounds: [{ a: 'mastered', b: 'mastered', c: 'mastered', d: 'weak' }, { a: 'mastered', b: 'mastered', c: 'mastered', d: 'partial' }, { d: 'mastered' }], order: 'dabc' },
    { name: 'equal counts by the least recent, then the given order',
      rounds: [{ d: 'mastered' }, { c: 'mastered', b: 'mastered' }, { a: 'mastered' }], order: 'dbca' },
    { name: 'weak and partial by the least recent, whatever they mastered before',
      rounds: [{ a: 'mastered', c: 'mastered' }, { a: 'weak', c: 'partial' }, { b: 'weak', d: 'partial' }], order: 'abcd' },
    { name: 'never examined first, in the given order', rounds: [{ a: 'weak', c: 'mastered' }], order: 'bdac' },
  ];
  it.each(cases)('$name', ({ rounds, order }) => {
    expect(examinedRotation(heading, targets, history(rounds)).map(row => row.target.id).join('')).toBe(order);
  });

  it('leaves the reported counts and the coverage table on every round', () => {
    const entries = history([{ a: 'mastered', b: 'weak' }, { a: 'mastered', b: 'partial' }, { b: 'mastered' }]);
    expect(examinedRotation(heading, targets, entries).slice(2)).toEqual([
      { target: targets[1], count: 3, last_result: 'mastered', last_date: '2026-11-12' }, { target: targets[0], count: 2, last_result: 'mastered', last_date: '2026-11-11' }]);
    expect(coverageTable('points', 'T', targets, examinedRounds(heading, entries), 1).rows.map(row => [row.id, row.examined])).toEqual([['a', 2], ['b', 3], ['c', 0], ['d', 0]]);
  });
});
