import { describe, expect, it } from 'vitest';
import { parseBlockChecks } from '../src/block-checks.js';
import { checkedRoundMet, lockNotice, lockPoints } from '../src/check-scoring.js';

const section = (point: string, body: string) => `## parcel-lockers / ${point}\n${body}\n\n`;
const good = 'needs: a full locker\n- c1: Secret check one\n- c2: Secret check two\nadvice:\n- Secret advice\nsource: "a quote"; "- c9: not a check"';

describe('the checks file', () => {
  it('reads checks, needs and advice, and nothing else decides a result', () => {
    const { points, errors, unplaced } = parseBlockChecks(`---\ntags: [x]\n---\n# Checks\n\n- free text\n\n${section('reserve-a-locker', good)}${section('door-left-open', 'needs: a door\nchecks: none, on purpose\nadvice: none\nsource: "x"')}`);
    expect([...points]).toEqual([
      ['parcel-lockers/reserve-a-locker', { needs: 'a full locker', checks: [{ id: 'c1', text: 'Secret check one' }, { id: 'c2', text: 'Secret check two' }], advice: ['Secret advice'] }],
      ['parcel-lockers/door-left-open', { needs: 'a door', checks: [], advice: [] }]]);
    expect(errors.size + unplaced.length).toBe(0);
  });

  it.each([
    ['a repeated check', '- c1: Secret one\n- c1: Secret two', 'line 3: c1 is repeated'],
    ['a check without text', '- c1:', 'line 2: c1 has no text'],
    ['a check that is too long', `- c1: ${'Secret '.repeat(80)}`, 'line 2: c1 is longer than 500 characters'],
    ['a mistyped check', '- c1: Secret one\n- C2: Secret two', 'line 3: expected needs, a check such as "- c1: text", advice or source'],
    ['a check under advice', '- c1: Secret one\nadvice:\n- c2: Secret two', 'line 4: c2 must come before advice and source'],
    ['no check at all', 'needs: Secret need', 'line 1: a point needs either checks or "checks: none"'],
    ['checks and none', '- c1: Secret one\nchecks: none', 'line 1: a point needs either checks or "checks: none"'],
    ['another word for checks', 'checks: Secret', 'line 2: checks: may only say none'],
  ])('drops only the point with %s and names the line, never its text', (_name, body, message) => {
    const { points, errors } = parseBlockChecks(section('reserve-a-locker', body) + section('stale-code', '- c1: Fine'));
    expect([...points.keys()]).toEqual(['parcel-lockers/stale-code']);
    expect([...errors]).toEqual([['parcel-lockers/reserve-a-locker', [message]]]);
    expect(JSON.stringify([...errors])).not.toContain('Secret');
  });

  it('uses neither of two sections for one point', () => {
    const { points, errors } = parseBlockChecks(section('reserve-a-locker', good) + section('reserve-a-locker', good));
    expect(points.size).toBe(0); expect(errors.get('parcel-lockers/reserve-a-locker')).toEqual(['line 9: the point has a second section']);
  });

  it('suspects an unreadable heading only for points that have no section', () => {
    const file = parseBlockChecks(`## Parcel Lockers - reserve\n- c1: Secret\n\n${section('stale-code', '- c1: Fine')}`);
    expect(file.unplaced).toEqual(['line 1: a heading must be ## <block> / <point>']);
    expect(lockPoints('parcel-lockers', ['stale-code'], file).problem).toBeUndefined();
    expect(lockPoints('parcel-lockers', ['stale-code', 'reserve-a-locker'], file)).toMatchObject({ points: [{ checks: [{ id: 'c1' }] }, { checks: [] }],
      problem: { reason: 'invalid_block_checks', points: ['reserve-a-locker'], errors: file.unplaced } });
  });

  it('says why points lost their checks, and nothing when none did', () => {
    expect(lockNotice(undefined)).toBeUndefined();
    const lock = { version: 1 as const, item_id: 'i', attempt_id: 'a', day: '2026-11-14' };
    expect(lockNotice({ ...lock, ...lockPoints('parcel-lockers', ['stale-code'], parseBlockChecks('')) })).toBeUndefined();
    expect(lockNotice({ ...lock, ...lockPoints('parcel-lockers', ['stale-code'], 'block_checks_unreadable') })).toMatch(/could not be read/u);
  });
});

it.each<[string, boolean]>([['mastered', true], ['mastered mastered', true], ['mastered partial', true], ['partial mastered mastered', true],
  ['partial', false], ['partial partial', false], ['mastered partial partial', false], ['weak', false], ['mastered weak', false], ['mastered partial weak', false]])('a round of %s is met: %s', (results, met) => {
  expect(checkedRoundMet(results.split(' ').map((result, index) => ({ id: `p${index}`, result: result as 'weak', evidence: 'e' })))).toBe(met);
});
