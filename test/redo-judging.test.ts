import { describe, expect, it } from 'vitest';
import type { CloseoutInput } from '../src/closeout-schema.js';
import { examinedRounds } from '../src/examined-results.js';
import { migrateReview, type MigrationPolicy } from '../src/review-migration.js';
import { deepDiveRotation } from '../src/deep-dives.js';
import { latestPassed, parseHistory, parseRecords } from '../src/srs/history.js';
import { addDays } from '../src/srs/schedule.js';
import { design, itemPath, today } from './closeout-fixtures.js';
import { a, attempt, b, item, note, type Point, point, redo, type Result, round, section, setting, setup, withRedo } from './redo-fixtures.js';
import { KEEP_STAGE, rule } from './schedule-fixtures.js';
import { itemsIn, sequences } from './sequence-fixtures.js';

const c = 'door-left-open', d = 'unasked-full-lockers', steps = [1, 3, 7, 14, 30], light = ['no_substantive_help', 'within_time_limit'];
const on = (change = {}) => setup(setting, { recordedOnly: light, onFail: KEEP_STAGE, ...change });
const results = (...words: Result[]) => words.map((word, at) => point([a, b, c][at]!, word));
type Attempt = Partial<NonNullable<CloseoutInput['attempt']>>;
const criteria = (unmet: string[], ids = ['no_substantive_help', 'within_time_limit', 'points_answered']) => ids.map(id => ({ id, met: !unmet.includes(id), evidence: `Seen for ${id}` }));
/** The item as its last round left it, at a stage it reached some time ago. */
async function at(stage: number, env = on()) {
  await env.practice().add(attempt([point(a, 'mastered')]).topic);
  env.edit({ stage });
  return env;
}
const policy = (redos: MigrationPolicy['redos'] = ['sd-blocks']): MigrationPolicy => ({ schedule: rule(KEEP_STAGE), placementStages: { 'sd-blocks': 4 }, criteria: { algorithm: [], 'system-design': [], 'sd-blocks': [] }, redos });
const replay = (env: ReturnType<typeof setup>, redos?: MigrationPolicy['redos']) => migrateReview(item, env.text(), policy(redos)).row;

describe('a round where single wrong answers come back as redos', () => {
  const words: Result[] = ['mastered', 'partial', 'weak'];
  const mixes = words.flatMap(first => words.flatMap(second => words.map(third => [first, second, third] as const)));
  it.each([0, 1, 2, 3, 4, 5])('passes at stage %i with every mix of results except all wrong, and the card shows what is saved', async stage => {
    for (const mix of mixes) {
      const wrong = mix.filter(word => word === 'weak').length, passed = wrong < 3, input = attempt(results(...mix));
      const env = await at(stage), { card } = await env.preview(input), saved = await env.finish(input);
      const expected = !passed ? { stage, status: 'active', next_review: addDays(today, Math.min(3, steps[Math.max(stage, 1) - 1]!)) }
        : stage < 5 ? { stage: stage + 1, status: 'active', next_review: addDays(today, steps[stage]!) }
          : wrong ? { stage: 5, status: 'active', next_review: addDays(today, 30) } : { stage: 5, status: 'archived', next_review: null };
      expect(saved, mix.join()).toMatchObject(expected);
      expect(env.metadata()).toMatchObject({ last_result: passed ? 'passed' : 'failed', unmet_criteria: passed ? [] : ['points_answered'] });
      expect(card).toMatchObject({ heading: passed ? 'pass' : 'fail', schedule: { next_review: expected.next_review } });
      expect(card.schedule.note?.startsWith('A point is still wrong') ?? false, mix.join()).toBe(stage === 5 && passed && wrong > 0);
    }
  });

  it('records overtime and help without failing, and keeps them apart from a criterion that was met', async () => {
    const env = on(), input = attempt(results('mastered', 'weak'), { criteria: criteria(['within_time_limit', 'no_substantive_help']) });
    await env.finish(input);
    expect(env.text()).toContain('**Passed** · Next review 2026-11-15\n\n#### Pass criteria\n\n- Recorded `no_substantive_help`: Seen for no_substantive_help\n- Recorded `within_time_limit`: Seen for within_time_limit\n- Met `points_answered`: 1 of 2 points mastered, 1 weak.\n');
    expect(env.metadata()).toMatchObject({ last_result: 'passed', unmet_criteria: [], stage: 1 });
    expect(parseHistory(env.text(), 0)).toMatchObject([{ passed: true, unmet: [] }]);
    const inTime = on(); await inTime.finish(attempt(results('mastered'))); expect(inTime.text()).toContain('- Met `within_time_limit`');
  });

  it.each<[string, Attempt['criteria']]>([['a wrong value', criteria(['points_answered'])], ['the right value', criteria([])], ['no value', criteria([], light)]])('works out points_answered itself when a client sends %s', async (_name, sent) => {
    const env = on(); await env.finish(attempt(results('mastered', 'weak'), { criteria: sent }));
    expect(env.metadata()).toMatchObject({ last_result: 'passed' }); expect(env.text()).not.toContain('Seen for points_answered');
  });

  it('makes a point answered with help at most partly right, and leaves a wrong one wrong', async () => {
    const env = on(), points: (Point & { helped?: boolean })[] = [{ ...point(a, 'mastered'), helped: true }, { ...point(b, 'weak'), helped: true }, point(c, 'mastered')];
    await env.finish(attempt(points, { mistakes: [note(a)] }));
    expect(env.text()).toContain(`- partial \`${a}\`: Judged ${a}\n- weak \`${b}\`: Judged ${b}\n- mastered \`${c}\``);
    expect(env.metadata()).toMatchObject({ open_points: [{ id: a, state: 'partly right', date: today }, { id: b, state: 'wrong', date: today, due: '2026-11-17' }] });
  });

  it('caps a helped point that fixed checks score, and says so in its evidence', async () => {
    const env = on(); env.store.set(`${design}Block Checks.md`, `## parcel-lockers / ${a}\n- c1: One\n- c2: Two\n`);
    await env.practice().blockTemplate({ block: 'parcel-lockers', attempt_id: 'round-1', scenario: 'S', points: [a] });
    const checks = ['c1', 'c2'].map(id => ({ id, result: 'yes' as const, evidence: 'e' })), input = attempt([point(a, 'partial')]);
    await env.finish({ ...input, attempt: { ...input.attempt, points: [{ id: a, checks, helped: true }] } });
    expect(env.text()).toContain(`- partial \`${a}\`: 2 of 2 fixed checks met, with help\n`);
  });

  it('never passes a primer, whatever its points show, from the card and the text flow', async () => {
    const base = attempt(results('mastered', 'mastered'), { criteria: criteria(['no_substantive_help']) }), text = on(), card = on();
    await text.finish({ ...base, attempt: { ...base.attempt, primer: true } as typeof base.attempt });
    expect(await card.card({ ...base, primer: true })).toMatchObject({ state: 'saved', result: { passed: false, stage: 0, next_review: '2026-11-15' } });
    for (const env of [text, card]) {
      expect(env.text()).toContain('- Recorded `no_substantive_help`: Seen for no_substantive_help\n- Met `within_time_limit`: Seen for within_time_limit\n- Not met `points_answered`: Taught in this session. All 2 points mastered.\n');
      expect(replay(env)).toMatchObject({ changed: false });
    }
  });

  it.each<[string, Result[], number, string]>([
    ['jumps when all is right', ['mastered', 'mastered'], 4, '2026-11-28'], ['jumps with a partly right point', ['mastered', 'partial'], 4, '2026-11-28'],
    ['starts at the first stage with a wrong point', ['mastered', 'weak'], 1, '2026-11-15'], ['fails when all is wrong', ['weak', 'weak'], 0, '2026-11-15'],
  ])('as a placement %s', async (_name, mix, stage, next_review) => {
    const env = on(), input = attempt(results(...mix), { placement: true }), { card } = await env.preview(input);
    expect(card.schedule).toMatchObject({ next_review }); expect(await env.finish(input)).toMatchObject({ stage, next_review });
    expect(replay(env)).toMatchObject({ changed: false, entries: [{ stage }] });
    await expect(env.finish({ ...input, attempt: { ...input.attempt, attempt_id: 'round-2' } })).rejects.toMatchObject({ code: 'placement_requires_first_attempt' });
  });

  it('marks the criteria that are only recorded, and refuses a list that leaves nothing to decide or names an unknown one', async () => {
    expect(await on().practice().workflow('sd-blocks')).toMatchObject({ pass_criteria: { 'sd-blocks': [{ id: 'no_substantive_help', recorded_only: true }, { id: 'within_time_limit', recorded_only: true }, { id: 'points_answered' }] } });
    for (const recordedOnly of [[...light, 'points_answered'], ['tests_pass'], 'within_time_limit', null]) {
      await expect(on({ recordedOnly }).practice().rules('sd-blocks')).rejects.toMatchObject({ code: 'invalid_pass_criteria' });
    }
  });
});

describe('a module without redos', () => {
  it('judges, records and shows a round as before, also with the new fields and a list of recorded criteria', async () => {
    for (const unmet of [[], ['within_time_limit'], ['no_substantive_help'], ['points_answered']]) {
      const input = attempt(results('mastered', unmet.includes('points_answered') ? 'weak' : 'mastered'), { criteria: criteria(unmet) });
      const after = setup(undefined, { recordedOnly: light }), before = setup();
      const sent = { ...input, attempt: { ...input.attempt, primer: true, points: input.attempt.points!.map(entry => ({ ...entry, helped: true })) } as typeof input.attempt };
      expect({ ...await after.preview(input), preview_id: '' }).toEqual({ ...await before.preview(input), preview_id: '' });
      expect(await after.finish(sent)).toEqual(await before.finish(input)); expect(after.text()).toBe(before.text());
      expect(after.metadata()).toMatchObject({ last_result: unmet.length ? 'failed' : 'passed' });
    }
    const wrong = attempt(results('mastered', 'weak'), { criteria: criteria([]) });
    await expect(setup().finish(wrong)).rejects.toMatchObject({ code: 'points_answered_mismatch' });
  });
});

describe('an item at the last stage', () => {
  const next = (number: number, ...mix: Point[]) => attempt(mix, { attempt_id: `round-${number}`, completed_on: addDays(today, 30 * (number - 1)) });
  const play = async (env: ReturnType<typeof setup>, number: number, ...mix: Point[]) => { env.time.now = Date.parse(`${addDays(today, 30 * (number - 1))}T02:00:00Z`); return env.finish(next(number, ...mix)); };

  it('stays for as long as a point is wrong, also when a round did not ask it, and is archived after a right redo', async () => {
    const env = await at(5);
    expect(await play(env, 1, point(a, 'weak'), point(b, 'mastered'))).toMatchObject({ status: 'active', stage: 5, next_review: '2026-12-14' });
    expect(await play(env, 2, point(b, 'mastered'))).toMatchObject({ status: 'active', stage: 5, next_review: '2027-01-13' });
    env.addRedo('2026-12-20', a, 'mastered');
    expect(env.metadata()).toMatchObject({ stage: 5, next_review: '2027-01-13', review_count: 2 });
    expect(await play(env, 3, point(b, 'mastered'))).toMatchObject({ status: 'archived', next_review: null });
  });

  it('is archived with a partly right point, and with a wrong one that left the block', async () => {
    const env = await at(5); expect(await play(env, 1, point(a, 'partial'), point(b, 'mastered'))).toMatchObject({ status: 'archived' });
    const renamed = await at(5); await play(renamed, 1, point(a, 'weak'), point(b, 'mastered'));
    renamed.store.set(`${design}Blocks.md`, renamed.store.text(`${design}Blocks.md`)!.replace(`- ${a}:`, '- renamed-point:'));
    expect(await play(renamed, 2, point(b, 'mastered'))).toMatchObject({ status: 'archived' });
  });

  it('asks for a new preview when a redo changed what the pass does', async () => {
    const env = await at(5); await play(env, 1, point(a, 'weak'), point(b, 'mastered'));
    env.time.now = Date.parse('2026-12-14T02:00:00Z'); const { preview_id } = await env.preview(next(2, point(b, 'mastered')));
    env.addRedo('2026-12-14', a, 'mastered');
    expect(await env.commit(preview_id)).toMatchObject({ state: 'outdated' });
  });
});

describe('the order of the next round', () => {
  it('has open wrong points, then partly right ones, then the order used so far', async () => {
    const env = on(); expect(await env.finish(attempt([point(c, 'partial'), point(a, 'mastered'), point(d, 'weak')]))).toMatchObject({ stage: 1 });
    expect(await env.order()).toEqual([d, c, b, a]);
    // A later round that had no room for them does not push them back.
    env.time.now += 24 * 60 * 60 * 1000; await env.finish(attempt([point(b, 'mastered')], { attempt_id: 'round-2', completed_on: '2026-11-15' }));
    expect(await env.order()).toEqual([d, c, a, b]);
  });

  it.each([['on', setting], ['removed', undefined]])('sees the result of a redo while the setting is %s', async (_name, value) => {
    const env = on(); await env.finish(attempt([point(a, 'weak'), point(b, 'mastered'), point(c, 'partial')])); expect(await env.order()).toEqual([a, c, d, b]);
    env.addRedo('2026-11-14', a, 'mastered'); env.set(value);
    // The corrected point has no round that answered it right, so it comes back before the others that were right.
    expect(await env.order()).toEqual([c, d, a, b]);
    expect((await env.points()).find(({ id }) => id === a)).toMatchObject({ examined: 1, last_result: 'mastered', last_examined: '2026-11-14' });
    env.addRedo('2026-11-14', a, 'weak'); expect((await env.order())[0]).toBe(a);
  });

  it('keeps the order of records older than the notes', async () => {
    const env = on(); await env.practice().add(attempt([point(a, 'mastered')]).topic);
    env.edit({ review_count: 1, attempt_ids: ['old'] }, round(1, '2026-11-10', [point(c, 'weak'), point(a, 'mastered')]));
    expect(await env.order()).toEqual([c, b, d, a]);
  });
});

describe('a redo between rounds', () => {
  const first = round(1, '2026-11-14', [point(a, 'weak'), point(b, 'mastered')], [note(a)], 'Mine.'), second = round(2, '2026-11-20', [point(b, 'mastered')], []);
  const plain = first + second, redone = first + redo('2026-11-17', a, 'mastered', 'Scenario.') + second + redo('2026-11-21', b, 'weak');

  it('changes nothing that is read from the rounds', () => {
    const rounds = (body: string, redos: number) => parseHistory(body, redos).map(({ date, round, passed, result, unmet, placement }) => ({ date, round, passed, result, unmet, placement }));
    expect(rounds(redone, 2)).toEqual(rounds(plain, 0));
    for (const [passed, rest] of [[true, plain], [false, first]] as const) {
      const ids = { review_count: parseHistory(rest, 0).length };
      expect(latestPassed(ids, rest)).toBe(passed); expect(latestPassed({ ...ids, redo_ids: ['r'] }, rest + redo('2026-11-21', b, 'mastered'))).toBe(passed);
    }
    const dives = [{ id: 'one', title: 'One' }], asked = plain.replaceAll('#### Points', '#### Deep Dives').replaceAll(a, 'one'), withRedo = redone.replaceAll('#### Points', '#### Deep Dives').replaceAll(a, 'one');
    expect(deepDiveRotation(dives, parseHistory(withRedo, 2))).toEqual(deepDiveRotation(dives, parseHistory(asked, 0)));
  });

  it('is listed with its result, and does not count as a round', async () => {
    expect(examinedRounds('Points', parseRecords(redone, 2)).map(({ answers, redo: again }) => [answers.length, again])).toEqual([[2, undefined], [1, true], [1, undefined], [1, true]]);
    const env = on(); await env.finish(attempt([point(a, 'weak'), point(b, 'mastered')]));
    env.addRedo('2026-11-14', a, 'mastered');
    const { coverage } = await env.finish(attempt([point(b, 'mastered')], { attempt_id: 'round-2' })) as unknown as { coverage: { tables: { covered: number; rows: object[] }[] } };
    expect(coverage.tables[0]).toMatchObject({ covered: 2, rows: [{ id: b, examined: 2, this_round: true }, { id: a, examined: 1, last_result: 'mastered', this_round: false }, {}, {}] });
    expect(await env.practice().reviewProgress(item)).toMatchObject({ stage: 2, retry: false });
    expect(await env.practice().roundResult(item, 'round-1')).toMatchObject({ round: 1, passed: true, review_count: 2 });
  });
});

describe('a replay', () => {
  it('gives every sequence of rounds and redos its recorded result', async () => {
    // Every mix of four rounds after the item reached the last stage, with and without a right redo after each wrong answer.
    const kinds = { right: ['mastered', 'mastered'], wrong: ['weak', 'mastered'], partly: ['partial', 'mastered'], 'all wrong': ['weak', 'weak'], redone: ['weak', 'mastered'] } satisfies Record<string, Result[]>;
    type Kind = keyof typeof kinds;
    const mix: Kind[] = ['right', 'wrong', 'partly', 'all wrong'], reached = Array.from({ length: 5 }, (): Kind => 'right');
    const rules = { schedule: rule(KEEP_STAGE), criteria: [{ id: 'points_answered', rule: 'r' }], redo: { afterDays: 3, minutes: 5, targets: async () => [a, b] } };
    const memory = { text: '' }; await itemsIn(memory, today, rules).add({ id: item, domain: 'sd-blocks', title: 'T', prompt: 'p' });
    let held = 0, replayed = 0;
    const after = sequences<Kind>({ text: memory.text, due: today }, async ({ text, due }, kind, number) => {
      const note = { text }, points = results(...kinds[kind]), met = kind !== 'all wrong';
      const { next_review } = await itemsIn(note, due, rules).record({ id: item, revision: 'r', attempt_id: `a-${number}`, completed_on: due,
        criteria: [{ id: 'points_answered', met, evidence: 'e' }], details: section(points), examined: { answers: points, notes: [] } });
      if (next_review && number >= 5 && met && /state: wrong/u.test(note.text)) held++;
      return { text: kind === 'redone' ? withRedo(note.text, due, a, 'mastered') : note.text, due: next_review };
    });
    for (let code = 0; code < 4 ** 4; code++) for (const corrected of [false, true]) {
      const last = Array.from({ length: 4 }, (_, at) => mix[Math.floor(code / 4 ** at) % 4]!).map(kind => corrected && kind === 'wrong' ? 'redone' : kind);
      const { row } = migrateReview(item, (await after([...reached, ...last])).text, policy());
      expect(row, `${code} ${corrected}`).toMatchObject({ changed: false, after: row.before }); expect(row.error).toBeUndefined(); replayed++;
    }
    expect(replayed).toBe(512);
    expect(held).toBeGreaterThan(0);
  });

  it('archives where the record did, although the point that was wrong is still in the history', async () => {
    const env = await at(5); await env.finish(attempt(results('weak', 'mastered')));
    const body = env.text(); expect(body).toContain('**Passed** · Next review 2026-12-14');
    env.store.set(itemPath(item), body); env.store.set(`${design}Blocks.md`, env.store.text(`${design}Blocks.md`)!.replace(`- ${a}:`, '- renamed-point:'));
    env.time.now = Date.parse('2026-12-14T02:00:00Z'); await env.finish(attempt([point(b, 'mastered')], { attempt_id: 'round-2', completed_on: '2026-12-14' }));
    // Five passes before these rounds, so that the replay reaches the last stage as the item did.
    const early = Array.from({ length: 5 }, (_, at) => round(at + 1, `2026-10-0${at + 1}`, [point(b, 'mastered')], [])).join('');
    const text = env.text().replace('## Practice history\n', `## Practice history\n${early}`).replace(/· Round 2(?=\n\n\*\*Passed\*\* · Archived)/u, '· Round 7').replace(/(### 2026-11-14 · Round) 1/u, '$1 6').replace('review_count: 2', 'review_count: 7');
    expect(migrateReview(item, text, policy()).row).toMatchObject({ changed: false, after: { status: 'archived', archived_on: '2026-12-14' } });
  });
});
