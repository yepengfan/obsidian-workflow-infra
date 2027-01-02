import { describe, expect, it } from 'vitest';
import { judge } from '../src/srs/criteria.js';
import { latestPassed, parseHistory, renderEntry } from '../src/srs/history.js';
import { addDays, calendarDay, nextSchedule, reviewProgress, type ScheduleConfig, type ScheduleState } from '../src/srs/schedule.js';
import { KEEP_STAGE, rule as scheduleOf, STEP_BACK } from './schedule-fixtures.js';

const rule = scheduleOf(STEP_BACK, [1, 3, 7, 14, 30, 60]);
const item: ScheduleState = { stage: 0, review_count: 0, last_review: null, last_passed: null };

describe('the global schedule rule', () => {
  it.each([
    { name: 'first pass leaves stage 0 and waits one day', prior: {}, passed: true, stage: 1, due: '2026-11-15' },
    { name: 'a pass waits the new stage interval', prior: { stage: 1 }, passed: true, stage: 2, due: '2026-11-17' },
    { name: 'stage 5 passes into the 60-day stage', prior: { stage: 5 }, passed: true, stage: 6, due: '2027-01-13' },
    { name: 'a fail steps back one stage and retries tomorrow', prior: { stage: 4 }, passed: false, stage: 3, due: '2026-11-15' },
    { name: 'a fail at stage 0 stays at 0', prior: {}, passed: false, stage: 0, due: '2026-11-15' },
  ])('$name', ({ prior, passed, stage, due }) => {
    expect(nextSchedule({ ...item, ...prior }, passed, '2026-11-14', rule)).toEqual({ stage, next_review: due, last_review: '2026-11-14', review_count: 1, status: 'active' });
  });

  it('archives a pass at the top stage and retries a fail there', () => {
    const top = { stage: 6, review_count: 9, last_review: '2026-09-15', last_passed: true };
    expect(nextSchedule(top, true, '2026-11-14', rule)).toEqual({ stage: 6, next_review: null, last_review: '2026-11-14', review_count: 10, status: 'archived', archived_on: '2026-11-14' });
    expect(nextSchedule(top, false, '2026-11-14', rule)).toMatchObject({ stage: 5, next_review: '2026-11-15', status: 'active' });
    expect(nextSchedule(top, true, '2026-11-14', { ...rule, archiveAfterFinal: false })).toMatchObject({ stage: 6, next_review: '2027-01-13', status: 'active' });
  });

  it('counts an early attempt from the day it ended', () => {
    // Due 2026-11-20 at stage 2; passing early on 11-14 still moves up and counts from 11-14.
    expect(nextSchedule({ stage: 2, review_count: 2, last_review: '2026-11-13', last_passed: true }, true, '2026-11-14', rule)).toMatchObject({ stage: 3, next_review: '2026-11-21' });
  });

  it('replays the documented examples', () => {
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-06', '2026-12-13', '2026-12-27', '2027-01-26'];
    let state = { ...item };
    const results = days.map((day, index) => {
      const change = nextSchedule(state, index > 0, day, rule);
      state = { ...change, last_passed: index > 0 };
      return [change.stage, change.next_review];
    });
    expect(results).toEqual([[0, '2026-12-02'], [1, '2026-12-03'], [2, '2026-12-06'], [3, '2026-12-13'], [4, '2026-12-27'], [5, '2027-01-26'], [6, '2027-03-27']]);
    const forgotten = nextSchedule(state, false, '2027-03-27', rule);
    expect(forgotten).toMatchObject({ stage: 5, next_review: '2027-03-28' });
    const recovered = nextSchedule({ ...forgotten, last_passed: false }, true, '2027-03-28', rule);
    expect(recovered).toMatchObject({ stage: 6, next_review: '2027-05-27' });
    expect(nextSchedule({ ...recovered, last_passed: true }, true, '2027-05-27', rule)).toMatchObject({ status: 'archived', archived_on: '2027-05-27' });
  });

  it('moves a passed placement straight to its stage and fails a placement like any attempt', () => {
    expect(nextSchedule(item, true, '2026-11-14', rule, 4)).toEqual({ stage: 4, next_review: '2026-11-28', last_review: '2026-11-14', review_count: 1, status: 'active' });
    expect(nextSchedule(item, false, '2026-11-14', rule, 4)).toEqual({ stage: 0, next_review: '2026-11-15', last_review: '2026-11-14', review_count: 1, status: 'active' });
    expect(() => nextSchedule({ ...item, review_count: 1, last_review: '2026-11-13' }, true, '2026-11-14', rule, 4)).toThrow('placement_requires_first_attempt');
    for (const stage of [0, 7, 1.5]) expect(() => nextSchedule(item, true, '2026-11-14', rule, stage)).toThrow('invalid_placement_stage');
  });

  it.each([
    { name: 'a pass waits at its step', item: { stage: 3, review_count: 3 }, rounds: [true, true, true], at: {} },
    { name: 'a fail is to be repeated, whatever it stepped back from', item: { stage: 2, review_count: 4 }, rounds: [true, true, true, false], at: { retry: true } },
    { name: 'a fail at the start stays before the first step', item: { stage: 0, review_count: 1 }, rounds: [false], at: { retry: true } },
    { name: 'an archived item has nothing to repeat', item: { stage: 6, review_count: 1, status: 'archived' as const }, rounds: [false], at: { archived: true } },
  ])('says where an item stands: $name', ({ item, rounds, at }) => {
    expect(reviewProgress({ status: 'active', ...item }, rounds.map(passed => ({ passed, placement: false })), rule))
      .toEqual({ steps: [1, 3, 7, 14, 30, 60], stage: item.stage, archived: false, retry: false, placed: false, next_pass: 'archived' in at ? null : 'moves_up', ...at });
  });

  it('tells skipped steps from passed ones only while the placement is the latest round', () => {
    const placement = { passed: true, placement: true }, active = { status: 'active' as const, stage: 4 };
    expect(reviewProgress({ ...active, review_count: 1 }, [placement], rule)).toMatchObject({ stage: 4, placed: true });
    expect(reviewProgress({ ...active, review_count: 2, stage: 5 }, [placement, { passed: true, placement: false }], rule)).toMatchObject({ stage: 5, placed: false });
    expect(reviewProgress({ ...active, review_count: 1, stage: 0 }, [{ passed: false, placement: true }], rule)).toMatchObject({ stage: 0, placed: false, retry: true });
  });

  it('shows no place on the steps without a round, with an unreadable history or for a stage the schedule no longer has', () => {
    const round = { passed: true, placement: false }, active = { status: 'active' as const, stage: 1, review_count: 1 };
    expect(reviewProgress({ ...active, stage: 0, review_count: 0 }, [], rule)).toBeNull();
    expect(reviewProgress({ ...active, review_count: 2 }, [round], rule)).toBeNull();
    expect(reviewProgress({ ...active, stage: 7 }, [round], rule)).toBeNull();
  });

  it('refuses an earlier date than the last review and a stage above the top', () => {
    expect(() => nextSchedule({ ...item, last_review: '2026-11-15' }, true, '2026-11-14', rule)).toThrow('review_date_precedes_last_review');
    expect(() => nextSchedule({ ...item, stage: 7 }, true, '2026-11-14', rule)).toThrow('invalid_review_stage');
    expect(() => nextSchedule(item, true, '2026-02-30', rule)).toThrow();
  });

  it('uses the vault calendar rather than UTC and handles daylight saving', () => {
    expect(calendarDay('Australia/Brisbane', new Date('2026-11-14T15:00:00Z'))).toBe('2026-11-15');
    expect(calendarDay('America/New_York', new Date('2026-11-01T05:30:00Z'))).toBe('2026-11-01');
  });
});

/** The rule as it was before a fail could keep the stage, kept to compare with. */
function scheduleBefore(item: Pick<ScheduleState, 'stage' | 'review_count'>, passed: boolean, day: string, { intervals, stepBack, retryDays }: ScheduleConfig, placementStage?: number) {
  const active = { last_review: day, review_count: item.review_count + 1, status: 'active' };
  if (!passed) return { ...active, stage: Math.max(0, item.stage - stepBack), next_review: addDays(day, retryDays) };
  if (item.stage === intervals.length) return { ...active, stage: item.stage, next_review: null, status: 'archived', archived_on: day };
  const stage = placementStage ?? Math.min(item.stage + 1, intervals.length);
  return { ...active, stage, next_review: addDays(day, intervals[stage - 1]!) };
}

describe('the schedule with the settings a fail has now and will have', () => {
  const steps = [1, 3, 7, 14, 30], day = '2026-11-14', now = scheduleOf(STEP_BACK), softer = scheduleOf(KEEP_STAGE);
  const at = (stage: number, last_passed: boolean | null = true): ScheduleState => ({ stage, review_count: stage ? 7 : 0, last_review: stage ? '2026-11-01' : null, last_passed: stage ? last_passed : null });
  /** Each result as the stage and the days until the next review, every round on the day it is due. */
  const run = (start: ScheduleState, results: string, config: ScheduleConfig) => {
    let state = start, date = day;
    return [...results].map(result => {
      const passed = result === 'P', change = nextSchedule(state, passed, date, config);
      state = { ...change, last_passed: passed };
      if (change.next_review === null) return 'archived';
      const wait = (Date.parse(change.next_review) - Date.parse(date)) / 86_400_000;
      date = change.next_review;
      return `${change.stage} +${wait}`;
    }).join(', ');
  };

  it('schedules every state exactly as before with the settings of today', () => {
    let compared = 0;
    for (const config of [now, scheduleOf(STEP_BACK, [1, 3, 7, 14, 30, 60]), scheduleOf(STEP_BACK, [2])]) {
      for (let stage = 0; stage <= config.intervals.length; stage++) for (const last of [true, false, null]) for (const passed of [true, false]) for (const placement of stage ? [undefined] : [undefined, 1]) {
        expect(nextSchedule(at(stage, last), passed, day, config, placement)).toEqual(scheduleBefore(at(stage), passed, day, config, placement)); compared++;
      }
    }
    expect(compared).toBe(108);
  });

  it.each([
    [0, '1 +1', '0 +1', '0 +1, 0 +1', '0 +1, 1 +1'], [1, '2 +3', '1 +1', '1 +1, 1 +1', '1 +1, 2 +3'], [2, '3 +7', '2 +3', '2 +3, 2 +3', '2 +3, 3 +7'],
    [3, '4 +14', '3 +3', '3 +3, 3 +3', '3 +3, 4 +14'], [4, '5 +30', '4 +3', '4 +3, 4 +3', '4 +3, 5 +30'], [5, 'archived', '5 +3', '5 +3, 5 +3', '5 +3, 5 +30'],
  ])('keeps stage %i after a fail and retries softly: pass %s, fail %s, fail twice %s, retry passed %s', (stage, pass, fail, twice, retried) => {
    expect([run(at(stage), 'P', softer), run(at(stage), 'F', softer), run(at(stage), 'FF', softer), run(at(stage), 'FP', softer)]).toEqual([pass, fail, twice, retried]);
  });

  it.each([
    [0, '1 +1', '0 +1', '0 +1, 0 +1', '0 +1, 1 +1'], [1, '2 +3', '0 +1', '0 +1, 0 +1', '0 +1, 1 +1'], [2, '3 +7', '1 +1', '1 +1, 0 +1', '1 +1, 2 +3'],
    [3, '4 +14', '2 +1', '2 +1, 1 +1', '2 +1, 3 +7'], [4, '5 +30', '3 +1', '3 +1, 2 +1', '3 +1, 4 +14'], [5, 'archived', '4 +1', '4 +1, 3 +1', '4 +1, 5 +30'],
  ])('steps back from stage %i after a fail until the settings change: pass %s, fail %s, fail twice %s, retry passed %s', (stage, pass, fail, twice, retried) => {
    expect([run(at(stage), 'P', now), run(at(stage), 'F', now), run(at(stage), 'FF', now), run(at(stage), 'FP', now)]).toEqual([pass, fail, twice, retried]);
  });

  it('archives the last stage only after a pass that does not directly follow a fail', () => {
    expect(run(at(5), 'FPP', softer)).toBe('5 +3, 5 +30, archived');
    expect(run(at(5), 'FFPP', softer)).toBe('5 +3, 5 +3, 5 +30, archived');
    expect(run(at(5), 'FPFPP', softer)).toBe('5 +3, 5 +30, 5 +3, 5 +30, archived');
    // A pass that reaches the last stage after a fail one stage below repeats nothing.
    expect(run(at(4), 'FPP', softer)).toBe('4 +3, 5 +30, archived');
    // An old item that does not tell its latest result archives as before.
    expect(run(at(5, null), 'P', softer)).toBe('archived');
    expect(nextSchedule(at(5, false), true, day, { ...softer, archiveAfterFinal: false })).toMatchObject({ stage: 5, next_review: '2026-12-14', status: 'active' });
  });

  it('goes on from a fail recorded under the earlier settings', () => {
    for (const [stage, later] of [[1, '1 +1, 2 +3'], [3, '3 +7, 4 +14'], [5, '5 +30, archived']] as const) {
      const failed = nextSchedule(at(stage), false, day, now);
      expect(failed).toMatchObject({ stage: stage - 1, next_review: '2026-11-15' });
      expect(run({ ...failed, last_passed: false }, 'PP', softer)).toBe(later);
    }
  });

  it('counts early attempts, and retries a failed placement the next day', () => {
    expect(nextSchedule({ ...at(5), last_review: '2026-11-13' }, false, day, softer)).toMatchObject({ stage: 5, next_review: '2026-11-17' });
    expect(nextSchedule({ ...at(5, false), last_review: day }, true, day, softer)).toMatchObject({ stage: 5, next_review: '2026-12-14', status: 'active' });
    expect(nextSchedule(item, true, day, softer, 4)).toMatchObject({ stage: 4, next_review: '2026-11-28' });
    expect(nextSchedule(item, false, day, softer, 4)).toMatchObject({ stage: 0, next_review: '2026-11-15' });
    expect(run(at(4), 'F', softer)).toBe('4 +3');
  });

  it('says what the next pass does exactly as it is then recorded', () => {
    for (const config of [now, softer, { ...softer, archiveAfterFinal: false }]) for (let stage = 0; stage <= steps.length; stage++) for (const passed of [true, false]) {
      const progress = reviewProgress({ stage, status: 'active', review_count: 1 }, [{ passed, placement: false }], config)!;
      const change = nextSchedule({ ...at(stage), last_passed: passed }, true, day, config);
      const seen = change.status === 'archived' ? 'archives' : change.stage > stage ? 'moves_up' : config.archiveAfterFinal ? 'repeats' : 'stays';
      expect(progress).toMatchObject({ stage, retry: !passed, next_pass: seen });
    }
  });
});

describe('the result of the latest round', () => {
  const entry = (round: number, passed: boolean) => renderEntry({ date: '2026-11-14', round, passed, nextReview: '2026-11-15', criteria: [{ id: 'tests_pass', met: passed, evidence: 'e' }] });
  it.each<[string, Record<string, unknown>, string, boolean | null]>([
    ['comes from the history', { review_count: 2, last_result: 'failed' }, entry(1, true) + entry(2, false), false],
    ['comes from the history of an old item without a saved result', { review_count: 1 }, '\n### 2026-11-01 \u00b7 Round 1\n\n**assisted** \u00b7 Next review 2026-11-02\n', false],
    ['follows the history, as a replay does, when the two differ', { review_count: 1, last_result: 'failed' }, entry(1, true), true],
    ['is the saved one when the history does not hold every round', { review_count: 3, last_result: 'failed' }, entry(1, true), false],
    ['is the saved one when the history cannot be read', { review_count: 1, last_result: 'passed' }, entry(4, false), true],
    ['is unknown for an old item with neither', { review_count: 3, last_outcome: 'assisted' }, '', null],
    ['does not exist before the first round', { review_count: 0, last_result: 'failed' }, '', null],
  ])('%s', (_name, metadata, body, expected) => { expect(latestPassed(metadata, body)).toBe(expected); });
});

describe('pass criteria', () => {
  const declared = [{ id: 'no_substantive_help', rule: 'No hints.' }, { id: 'tests_pass', rule: 'All tests pass.' }];
  const met = (id: string, value = true) => ({ id, met: value, evidence: 'Observed.' });

  it('passes only when every declared criterion is met', () => {
    expect(judge(declared, [met('tests_pass'), met('no_substantive_help')])).toEqual({ passed: true, unmet: [] });
    expect(judge(declared, [met('no_substantive_help', false), met('tests_pass')])).toEqual({ passed: false, unmet: ['no_substantive_help'] });
  });

  it.each([
    { name: 'a missing criterion', results: [met('tests_pass')] },
    { name: 'an undeclared criterion', results: [met('tests_pass'), met('no_substantive_help'), met('fast')] },
    { name: 'a repeated criterion', results: [met('tests_pass'), met('tests_pass')] },
    { name: 'a substitute criterion', results: [met('tests_pass'), met('fast')] },
  ])('rejects $name', ({ results }) => {
    expect(() => judge(declared, results)).toThrow('criteria_mismatch');
  });
});

describe('practice history', () => {
  const entry = (round: number, date: string, passed: boolean) => renderEntry({ date, round, passed, nextReview: passed ? '2026-12-01' : '2026-11-15',
    criteria: [{ id: 'no_substantive_help', met: passed, evidence: 'Asked for\nthe approach.' }, { id: 'tests_pass', met: true, evidence: 'Accepted.' }],
    reflection: 'My reflection.' });

  it('reads back rendered entries with their unmet criteria', () => {
    const body = '# Title\n\n## Practice history\n' + entry(1, '2026-11-14', false) + entry(2, '2026-11-15', true);
    expect(body).toContain('- Not met `no_substantive_help`: Asked for the approach.');
    expect(parseHistory(body, 0).map(entry => ({ ...entry, text: undefined }))).toEqual([
      { date: '2026-11-14', round: 1, passed: false, result: 'Failed', unmet: ['no_substantive_help'], placement: false },
      { date: '2026-11-15', round: 2, passed: true, result: 'Passed', unmet: [], placement: false },
    ]);
    expect(parseHistory(body, 0).map(row => row.text.trim())).toEqual([entry(1, '2026-11-14', false).trim(), entry(2, '2026-11-15', true).trim()]);
  });

  it('reads legacy outcomes, in English and Chinese, as passed or failed', () => {
    const body = '## Practice history\n\n### 2026-11-01 · 第 1 轮\n\n**独立完成** · 下次 2026-11-02\n\n' +
      '### 2026-11-02 · Round 2\n\n**assisted** · Next review 2026-11-03\n\n### 2026-11-03 · Round 3\n\n**incomplete** · Next review 2026-11-04\n\n' +
      '### 2026-11-04 · Round 4\n\n**completed** · Next review 2026-11-05\n\n### 2026-11-05 · 第 5 轮\n\n**已完成** · 下次 2026-11-06\n';
    expect(parseHistory(body, 0).map(row => [row.round, row.result, row.passed, row.unmet])).toEqual([
      [1, '独立完成', true, null], [2, 'assisted', false, null], [3, 'incomplete', false, null], [4, 'completed', false, null], [5, '已完成', false, null]]);
  });

  it('reads criteria only from each entry\'s own block, never from learner text', () => {
    const tricky = '### 2026-01-02 notes\n- Not met `tests_pass`: I worried about this.\n**Failed** · not a result';
    const passed = renderEntry({ date: '2026-11-14', round: 1, passed: true, nextReview: '2026-11-15', reflection: tricky, submission: tricky, observations: tricky,
      criteria: [{ id: 'no_substantive_help', met: true, evidence: 'None.' }, { id: 'tests_pass', met: true, evidence: 'Accepted.' }] });
    const failed = renderEntry({ date: '2026-11-15', round: 2, passed: false, nextReview: '2026-11-16', reflection: tricky,
      criteria: [{ id: 'no_substantive_help', met: false, evidence: 'Hint.' }, { id: 'tests_pass', met: true, evidence: 'Accepted.' }] });
    expect(parseHistory('## Practice history\n' + passed + failed, 0).map(entry => ({ ...entry, text: undefined }))).toEqual([
      { date: '2026-11-14', round: 1, passed: true, result: 'Passed', unmet: [], placement: false },
      { date: '2026-11-15', round: 2, passed: false, result: 'Failed', unmet: ['no_substantive_help'], placement: false },
    ]);
  });

  it('renders a module section after the criteria and reads a placement back', () => {
    const placed = renderEntry({ date: '2026-11-14', round: 1, passed: true, nextReview: '2026-11-28', placement: true, reflection: 'Mine.',
      criteria: [{ id: 'no_substantive_help', met: true, evidence: 'None.' }], details: '#### Points\n\n- mastered `occ`: Drew it.\n' });
    expect(placed).toContain('**Passed** · Placement · Next review 2026-11-28\n\n#### Pass criteria\n\n- Met `no_substantive_help`: None.\n\n#### Points\n\n- mastered `occ`: Drew it.\n\n#### My reflection');
    const [entry] = parseHistory(placed, 0);
    expect(entry).toMatchObject({ round: 1, passed: true, unmet: [], placement: true });
    expect(() => renderEntry({ date: '2026-11-14', round: 1, passed: true, nextReview: null, reflection: 'r', criteria: [], details: 'no heading' }))
      .toThrow('invalid_history_details');
    expect(() => parseHistory(entry!.text + placed.replace('Round 1', 'Round 2'), 0)).toThrow('invalid_practice_history');
  });

  it.each([
    { name: 'an unknown outcome', body: '### 2026-11-01 · Round 1\n\n**finished** · Next review 2026-11-02\n' },
    { name: 'a skipped round', body: '### 2026-11-01 · Round 2\n\n**assisted** · Next review 2026-11-02\n' },
    { name: 'a date going back', body: '### 2026-11-02 · Round 1\n\n**assisted** · x\n\n### 2026-11-01 · Round 2\n\n**assisted** · x\n' },
    { name: 'a heading copied out of sequence into learner text', body: '### 2026-11-01 · Round 1\n\n**assisted** · x\n\nMy notes:\n### 2026-11-01 · Round 5\n\n**independent** · x\n' },
    { name: 'a pass with an unmet criterion', body: '### 2026-11-01 · Round 1\n\n**Passed** · x\n\n#### Pass criteria\n\n- Not met `tests_pass`: no\n' },
    { name: 'a judged entry without its criteria block', body: '### 2026-11-01 · Round 1\n\n**Failed** · x\n\n- Not met `tests_pass`: no\n' },
  ])('rejects $name', ({ body }) => {
    expect(() => parseHistory(body, 0)).toThrow('invalid_practice_history');
  });
});
