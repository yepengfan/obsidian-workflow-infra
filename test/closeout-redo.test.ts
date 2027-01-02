import { describe, expect, it } from 'vitest';
import type { CloseoutInput } from '../src/closeout-schema.js';
import { NoteError } from '../src/paths.js';
import { addDays } from '../src/srs/schedule.js';
import { design, itemPath, scene, today } from './closeout-fixtures.js';
import { a, attempt, b, item, note, noteLines, type Point, point, type Result, setting, setup } from './redo-fixtures.js';
import { KEEP_STAGE } from './schedule-fixtures.js';

const c = 'door-left-open', d = 'unasked-full-lockers', due = '2026-11-17', scenario = 'A parcel waits in a locker.', light = ['no_substantive_help', 'within_time_limit'];
const { answered, right, gap, remember } = note(a), mistake = { answered, right, gap, remember };
const names: Record<string, string> = { [a]: 'Reserve a locker', [b]: 'Expired pickup code', [c]: 'Door left open' };
type Env = ReturnType<typeof setup>;

/** An item at the given stage, so a pass moves it on by one. */
async function at(stage: number, value: object | null = setting) {
  const env = setup(value ?? undefined, { recordedOnly: light, onFail: KEEP_STAGE });
  await env.practice().add(attempt([point(a, 'mastered')]).topic); env.edit({ stage });
  return env;
}
type Change = { attempt?: Partial<NonNullable<CloseoutInput['attempt']>>; message?: Partial<CloseoutInput['message']> };
/** A round as the chat sends it while the module keeps mistake notes. */
function round(points: Point[], change: Change = {}): CloseoutInput {
  const base = attempt(points, { criteria: light.map(id => ({ id, met: true, evidence: 'e' })), mistakes: points.filter(entry => entry.result !== 'mastered').map(entry => note(entry.id)), ...change.attempt });
  return { ...base, message: { ...base.message, results: points.map(({ id }) => ({ id, name: names[id]! })), criteria: [{ id: light[0]!, text: 'No help' }, { id: light[1]!, text: '18 of 20 min' }], fix_next_time: [], ...change.message } };
}
const mixed = [point(a, 'weak'), point(b, 'mastered'), point(c, 'partial')];

/** The redo of a wrong point, as the chat sends it. */
function redo(target: string, result: Result, change: Partial<NonNullable<CloseoutInput['redo']>> = {}): CloseoutInput {
  const { topic, notes, primer, continues } = attempt([]);
  return { topic, notes, primer, continues, canvas_unavailable: true, message: { results: [{ id: target, name: names[target]! }], criteria: [], fix_next_time: [] },
    redo: { attempt_id: 'redo-1', completed_on: due, minutes: 4, scenario, point: point(target, result), ...(result === 'mastered' ? {} : { mistake }), ...change } };
}
/** The day of the redo, three days after a round that left `mix`. */
async function played(mix = mixed, stage = 3) {
  const env = await at(stage); await env.finish(round(mix)); env.time.now = Date.parse(`${due}T02:00:00Z`); return env;
}
const saveAll = async (env: Env, id: string) => { let status = await env.commit(id); while (status.state === 'partial' && !status.failed) status = await env.commit(id); return status; };
const files = (env: Env) => Object.fromEntries([...env.store.files].filter(([key]) => !key.includes('.canvas-reviews/')));

describe('the card of a round with mistake notes', () => {
  it('shows the notes the record then holds, when each point is asked again, and no list of fixes', async () => {
    const env = await at(3), { card, closing_message, preview_id } = await env.preview(round(mixed, { message: { fix_next_time: ['End the old code.'] } }));
    expect(card).toMatchObject({ heading: 'pass', mistake_notes: true, fix_next_time: [], schedule: { state: 'next', next_review: addDays(today, 14) },
      results: [{ name: 'Reserve a locker', result: 'weak', mistake: { note: mistake, redo: due, first: false } }, { result: 'mastered' }, { result: 'partial', mistake: { redo: null, first: true } }],
      criteria: [{ text: 'No help', met: true }, { text: '18 of 20 min', met: true, mark: 'time' }], files: [{ label: 'Review record with 2 mistake notes' }] });
    expect(card.results[1]).not.toHaveProperty('mistake');
    expect(closing_message.split('\n\n').slice(0, 5)).toEqual([`### ✅ PASS · Parcel Lockers · next review ${addDays(today, 14)}`,
      '| Item | Result |\n| --- | --- |\n| Reserve a locker | ❌ Wrong |\n| Expired pickup code | ✅ Right |\n| Door left open | ➖ Partly right |',
      `**Reserve a locker: One door, one code.**\n- The gap: Two codes opened one door.\n- Your answer: Kept the old code.\n- What is right: A new code ends the old one.\n- redo on ${due}`,
      '**Door left open: One door, one code.**\n- The gap: Two codes opened one door.\n- Your answer: Kept the old code.\n- What is right: A new code ends the old one.\n- asked first next time',
      'No help ✅ · 18 of 20 min']);
    expect(closing_message).not.toMatch(/Fix next time|mastered|weak|partial/iu);
    expect(await saveAll(env, preview_id)).toMatchObject({ state: 'saved' });
    expect(env.text()).toContain(`##### \`${a}\` · wrong · redo ${due}\n\n${noteLines}`); expect(env.text()).not.toMatch(/Fix next time|End the old code/u);
  });

  it('says that a point has no note, when an old chat sent none, and saves the round', async () => {
    const env = await at(3), { card, closing_message, preview_id } = await env.preview(round(mixed, { attempt: { mistakes: undefined } }));
    expect(card.results[0]).toMatchObject({ mistake: { note: null, redo: due } }); expect(card.files).toMatchObject([{ label: 'Review record' }]);
    expect(closing_message).toContain(`**Reserve a locker**\n- No note was written.\n- redo on ${due}`);
    expect(await saveAll(env, preview_id)).toMatchObject({ state: 'saved' }); expect(env.metadata().open_points).toMatchObject([{ id: a, due }, { id: c }]);
  });

  it.each<[string, number, Point[], object[]]>([
    ['first next time when the next round comes first', 1, [point(a, 'weak'), point(b, 'mastered')], [{ redo: null, first: true }]],
    ['first next time when every point was wrong', 3, [point(a, 'weak'), point(b, 'weak')], [{ redo: null, first: true }, { redo: null, first: true }]],
    ['on no day when the pass archives the item', 5, [point(a, 'partial'), point(b, 'mastered')], [{ redo: null, first: false }]],
    ['on its redo date when it keeps the item at the last step', 5, [point(a, 'weak'), point(b, 'mastered')], [{ redo: due, first: false }]],
  ])('asks a missed point again %s', async (_name, stage, points, expected) => {
    const env = await at(stage), { card, closing_message } = await env.preview(round(points));
    expect(card.results.flatMap(row => row.mistake ?? [])).toMatchObject(expected);
    expect([closing_message.includes('asked first next time'), closing_message.includes(`redo on ${due}`)]).toEqual([expected.some(entry => 'first' in entry && entry.first), expected.some(entry => 'redo' in entry && entry.redo)]);
  });

  it('gives help and overtime that are only recorded no cross, and a judged criterion its own', async () => {
    const criteria = light.map(id => ({ id, met: false, evidence: 'e' })), message = { criteria: [{ id: light[0]!, text: 'One hint' }, { id: light[1]!, text: '23 of 20 min, only recorded' }] };
    const env = await at(3), { card, closing_message } = await env.preview(round(mixed, { attempt: { criteria }, message }));
    expect(card).toMatchObject({ heading: 'pass', criteria: [{ text: 'One hint, only recorded', mark: 'recorded' }, { text: '23 of 20 min, only recorded', mark: 'time' }] });
    expect(closing_message).toContain('\n\nOne hint, only recorded · 23 of 20 min, only recorded\n\n');
    const judged = setup(setting, { onFail: KEEP_STAGE }), { card: failed } = await judged.preview(round(mixed, { attempt: { criteria }, message: { criteria: [{ id: light[0]!, text: 'One hint' }, { id: light[1]!, text: '23 of 20 min' }] } }));
    expect(failed).toMatchObject({ heading: 'fail', criteria: [{ text: 'One hint', met: false }, { text: '23 of 20 min', met: false }] }); expect(failed.criteria.some(entry => entry.mark)).toBe(false);
  });

  it('names the reflection beside the notes, and uses the same words for a round that is not graded', async () => {
    const env = await at(3); expect((await env.preview(round(mixed, { attempt: { reflection: 'Mine' } }))).card.files).toMatchObject([{ label: 'Review record with 2 mistake notes and your reflection' }]);
    const { card, closing_message } = await env.preview({ ...round(mixed), attempt: undefined, ungraded: { attempt_id: 'round-9' }, message: { results: [{ name: 'One', result: 'mastered' }, { name: 'Two', result: 'not_assessed' }], criteria: [], fix_next_time: [] } });
    expect(card).toMatchObject({ heading: 'not_graded', mistake_notes: true }); expect(closing_message).toContain('| One | ✅ Right |\n| Two | ➖ Not assessed |');
  });

  it('needs the id of every row, and refuses a result that differs from the points', async () => {
    const env = await at(3);
    for (const results of [[{ name: 'One' }], mixed.map(entry => ({ id: entry.id, name: entry.id, result: 'mastered' as const }))]) await expect(env.preview(round(mixed, { message: { results } }))).rejects.toMatchObject({ code: 'results_mismatch' });
    await expect(env.preview(round(mixed, { attempt: { mistakes: [note(b)] } }))).rejects.toMatchObject({ code: 'mistakes_mismatch' });
  });

  it('shows the saved notes of a round that is recorded, and hides its own once the chat saved others', async () => {
    const env = await at(3), { preview_id } = await env.preview(round(mixed)), other = { ...note(a), remember: 'Another line.' };
    await env.finish(round(mixed, { attempt: { mistakes: [other] } }));
    expect(await env.status(preview_id)).toMatchObject({ recorded: true, mistakes_differ: true });
    expect((await env.preview(round(mixed))).card.results).toMatchObject([{ mistake: { note: { ...mistake, answered: 'Kept the old code.', remember: 'Another line.' }, redo: due } }, {}, { mistake: { note: null, first: true } }]);
    const same = await at(3), shown = await same.preview(round(mixed)); await same.finish(round(mixed));
    expect(await same.status(shown.preview_id)).toMatchObject({ recorded: true }); expect(await same.status(shown.preview_id)).not.toHaveProperty('mistakes_differ');
  });

  it('is as before without the setting, and still saves a card from before it was switched on', async () => {
    const env = await at(3, null), input = round([point(a, 'mastered'), point(b, 'mastered')], { attempt: { criteria: [...light, 'points_answered'].map(id => ({ id, met: true, evidence: 'e' })) },
      message: { criteria: [...light, 'points_answered'].map(id => ({ id, text: id })), results: [{ name: 'One', result: 'mastered' }, { name: 'Two', result: 'mastered' }], fix_next_time: ['Go on.'] } });
    const { card, preview_id } = await env.preview(input);
    expect(card).toMatchObject({ fix_next_time: ['Go on.'], results: [{ result: 'mastered' }, {}] }); expect(JSON.stringify(card)).not.toMatch(/mistake|"mark"/u);
    env.set(setting); expect(await saveAll(env, preview_id)).toMatchObject({ state: 'saved' }); expect(env.text()).toContain('Fix next time:\n- Go on.');
  });
});

describe('the card of a redo', () => {
  it('corrects the point and leaves the block as it is', async () => {
    const env = await played(), before = env.metadata(), { card, closing_message, preview_id } = await env.preview(redo(a, 'mastered'));
    expect(card).toMatchObject({ heading: 'redo', attempt_id: 'redo-1', completed_on: due, schedule: { state: 'unchanged', next_review: addDays(today, 14) }, redo: { result: 'mastered', redo: null, first: false, left: 0, stage: 4 },
      results: [{ id: a, name: 'Reserve a locker', result: 'mastered' }], criteria: [{ text: 'No help', met: true }, { text: '4 of 5 min', met: true, mark: 'time' }], best_solution: null, reflection: null,
      files: [{ key: 'record', label: 'Review record', change: 'updated' }], buttons: { save: 'Save record', reflection: false, changes: true, dispute: false, finish: false } });
    expect(closing_message).toBe(`### ✅ REDO · RIGHT · Parcel Lockers\n\nCorrected, no redo left\n\nBlock unchanged: stage 4, next review ${addDays(today, 14)}\n\n| Item | Result |\n| --- | --- |\n| Reserve a locker | ✅ Right |\n\nNo help ✅ · 4 of 5 min\n\n**📝 To save**: Review record (updated), no canvas`);
    expect(env.metadata()).toEqual(before);
    await env.commit(preview_id); const status = await env.commit(preview_id);
    expect(status).toMatchObject({ state: 'saved', recorded: true, result: { recorded: true, outcome: { result: 'mastered', stage: 4, next_review: addDays(today, 14) }, missed: [], left: 0, completed_on: due } });
    expect(status).not.toHaveProperty('progress'); expect(JSON.stringify(status)).not.toMatch(/coverage/u);
    expect(env.metadata()).toMatchObject({ stage: 4, review_count: 1, redo_ids: ['redo-1'], open_points: [{ id: c }] });
  });

  it('leaves the same record as practice_finish_redo', async () => {
    for (const result of ['mastered', 'partial', 'weak'] as const) {
      const byCard = await played(), byText = await played(), input = redo(a, result);
      await saveAll(byCard, (await byCard.preview(input)).preview_id); await byText.finishRedo({ id: item, ...input.redo });
      expect(files(byCard)).toEqual(files(byText));
    }
  });

  it.each<[string, Result, object, number, object, string]>([
    ['wrong again', 'weak', {}, 3, { redo: '2026-11-20', first: false }, '### ❌ REDO · WRONG · Parcel Lockers\n\nRedo again on 2026-11-20\n\nBlock unchanged: stage 4'],
    ['partly right', 'partial', {}, 3, { redo: null, first: true }, '### ➖ REDO · PARTLY RIGHT · Parcel Lockers\n\nAsked first in the next round\n\nBlock unchanged: stage 4'],
    ['wrong when the next round comes first', 'weak', {}, 1, { redo: null, first: true }, '### ❌ REDO · WRONG · Parcel Lockers\n\nAsked first in the next round\n\nBlock unchanged: stage 2'],
    ['wrong without a note', 'weak', { mistake: undefined }, 3, { redo: '2026-11-20' }, '**Reserve a locker**\n- No note was written.\n- redo on 2026-11-20'],
    ['right with help, which makes it partly right, and too slow', 'mastered', { point: { ...point(a, 'mastered'), helped: true }, minutes: 7, mistake }, 3, { first: true }, 'With help · 7 of 5 min, only recorded'],
  ])('tells what is next for a point answered %s', async (_name, result, change, stage, expected, text) => {
    const env = await played(mixed, stage), { card, closing_message, preview_id } = await env.preview(redo(a, result, change));
    expect(card.redo).toMatchObject(expected); expect(closing_message).toContain(text);
    expect(card.files[0]!.label).toBe(card.results[0]!.mistake?.note ? 'Review record with 1 mistake note' : 'Review record');
    await saveAll(env, preview_id); expect((await env.status(preview_id)).result).toMatchObject({ missed: [{ ...expected, id: a }] });
  });

  it('counts the redos that are left, without saying of what', async () => {
    const env = await played([point(a, 'weak'), point(b, 'weak'), point(c, 'mastered')]), { card, closing_message } = await env.preview(redo(a, 'mastered'));
    expect(card.redo).toMatchObject({ left: 1 }); expect(closing_message).toContain('Corrected, 1 redo left'); expect(JSON.stringify([card, closing_message])).not.toMatch(/expired/iu);
  });

  it('opens its own canvas, judges the locked checks, and judges a disputed one again', async () => {
    const env = await played(); env.store.set(`${design}Block Checks.md`, `## parcel-lockers / ${a}\n- c1: Wording one\n- c2: Wording two\n`);
    const open = (change: object = {}) => env.practice().blockTemplate({ block: 'parcel-lockers', attempt_id: 'redo-1', scenario, points: [a], redo: true, ...change });
    const { canvas, locked } = await open() as { canvas: { path: string; drawing: { elements: { text: string }[] } }; locked: boolean };
    expect(locked).toBe(true); expect(canvas.drawing.elements.map(element => element.text)).toEqual(['Redo: Parcel Lockers\nOne point, 5 minutes. Stage and next review date do not change.', expect.stringContaining(scenario)]);
    for (const points of [undefined, [a, b]]) await expect(open({ points, attempt_id: 'redo-2' })).rejects.toThrow('exactly one point');
    env.set(undefined); await expect(open()).rejects.toMatchObject({ code: 'redos_not_enabled' }); env.set(setting);
    const { snapshot } = await env.practice().stageCanvas(canvas.path, scene()), drawn = { canvas: { path: canvas.path, snapshot, revision: null }, canvas_unavailable: false };
    const judged = (first: 'yes' | 'no') => ({ ...redo(a, 'weak', { point: { id: a, checks: [{ id: 'c1', result: first, evidence: 'Seen' }, { id: 'c2', result: 'no', evidence: 'Not seen' }] } }), ...drawn });
    const first = await env.preview(judged('no')); expect(first.card).toMatchObject({ redo: { result: 'weak' }, files: [{ label: 'Review canvas' }, {}], buttons: { save: 'Save', dispute: true } });
    const again = await env.preview({ ...judged('yes'), appeal: { point: a, check: 'c1' } });
    expect(again.card).toMatchObject({ redo: { result: 'partial' }, results: [{ checks: [{ mark: 'Judged again: was no' }, { met: false }] }] });
    expect(await saveAll(env, again.preview_id)).toMatchObject({ state: 'saved', saved: ['canvas', 'record'] });
    expect(env.text()).toContain(`- partial \`${a}\`: 1 of 2 fixed checks met\n`); expect(env.text()).not.toMatch(/Wording|Seen/u);
  });

  it('marks a changed result in the words of the card', async () => {
    const env = await played(); await env.preview(redo(a, 'weak')); const { card } = await env.preview(redo(a, 'mastered'));
    expect(card.results).toMatchObject([{ result: 'mastered', mark: 'Was wrong' }]);
  });
});

describe('a redo that cannot be saved from its card', () => {
  it.each<[string, (input: CloseoutInput) => CloseoutInput, string]>([
    ['a round beside it', input => ({ ...input, attempt: round(mixed).attempt }), 'provide_attempt_or_ungraded'],
    ['no word of its canvas', input => ({ ...input, canvas_unavailable: false }), 'canvas_required'],
    ['a best solution', input => ({ ...input, message: { ...input.message, best_solution: { markdown: 'x', shown: true } } }), 'redo_mismatch'],
    ['a list of fixes', input => ({ ...input, message: { ...input.message, fix_next_time: ['x'] } }), 'redo_mismatch'],
    ['a first lesson', input => ({ ...input, primer: true }), 'redo_mismatch'],
    ['the row of another point', input => ({ ...input, message: { ...input.message, results: [{ id: b, name: 'B' }] } }), 'results_mismatch'],
    ['two rows', input => ({ ...input, message: { ...input.message, results: [{ id: a, name: 'A' }, { id: b, name: 'B' }] } }), 'results_mismatch'],
    ['a point without a redo', () => redo(c, 'mastered'), 'redo_not_open'],
    ['a note on a right answer', () => redo(a, 'mastered', { mistake }), 'mistakes_mismatch'],
    ['another title', input => ({ ...input, topic: { ...input.topic, title: 'Other' } }), 'review_id_conflict'],
    ['a future date', () => redo(a, 'mastered', { completed_on: '2026-11-18' }), 'review_date_is_in_future'],
  ])('refuses %s and stores nothing', async (_name, change, code) => {
    const env = await played(), before = files(env), stored = env.store.files.size;
    await expect(env.preview(change(redo(a, 'mastered')))).rejects.toMatchObject({ code });
    expect(files(env)).toEqual(before); expect(env.store.files.size).toBe(stored);
  });

  it('is refused without the setting', async () => {
    const env = await played(); env.set(undefined); await expect(env.preview(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'redos_not_enabled' });
  });

  it.each<[string, (env: Env) => Promise<unknown> | void]>([
    ['the point was answered right on another device', env => env.finishRedo({ id: item, ...redo(a, 'mastered', { attempt_id: 'other' }).redo })],
    ['a round moved the block', env => env.finish(round([point(d, 'mastered')], { attempt: { attempt_id: 'round-2', completed_on: due }, message: { results: [{ id: d, name: 'D' }] } }))],
    ['the block was archived', env => env.edit({ status: 'archived', next_review: null })],
    ['the setting was removed', env => env.set(undefined)],
    ['the redo date would differ', env => env.set({ ...setting, after_days: 5 })],
  ])('asks for a new preview when %s', async (_name, change) => {
    const env = await played(), { preview_id } = await env.preview(redo(a, 'weak')); await change(env); const before = files(env);
    expect(await env.commit(preview_id)).toMatchObject({ state: 'outdated', saved: [], recorded: false }); expect(files(env)).toEqual(before);
  });

  it.each<[string, (env: Env) => Promise<unknown>, object]>([
    ['a round', env => env.finish(round([point(d, 'mastered')], { attempt: { attempt_id: 'redo-1', completed_on: due }, message: { results: [{ id: d, name: 'D' }] } })), { attempt_ids: ['round-1', 'redo-1'] }],
    ['the redo of another point', env => env.finishRedo({ id: item, ...redo(b, 'mastered').redo }), { redo_ids: ['redo-1'] }],
  ])('does not say that it is recorded once its attempt id is used by %s', async (_name, change, ids) => {
    const env = await played([point(a, 'weak'), point(b, 'weak'), point(c, 'mastered')]), { preview_id } = await env.preview(redo(a, 'weak')); await change(env);
    const before = files(env); expect(env.metadata()).toMatchObject(ids);
    const open = await env.status(preview_id); expect(open).toMatchObject({ recorded: false }); expect(open).not.toHaveProperty('mistakes_differ');
    expect(await env.commit(preview_id)).toMatchObject({ state: 'outdated', saved: [], recorded: false }); expect(files(env)).toEqual(before);
    await expect(env.preview(redo(a, 'weak'))).rejects.toMatchObject({ code: 'attempt_already_recorded' });
  });

  it('asks for a new preview when the other device is first by a moment', async () => {
    const env = await played(), { preview_id } = await env.preview(redo(a, 'mastered')); let raced = false;
    env.store.beforePut = async path => { if (path === itemPath(item) && !raced) { raced = true; await env.finishRedo({ id: item, ...redo(a, 'mastered', { attempt_id: 'other' }).redo }); } };
    expect(await env.commit(preview_id)).toMatchObject({ state: 'outdated' }); expect(env.metadata().redo_ids).toEqual(['other']);
  });

  it('keeps the redo of another point saved meanwhile', async () => {
    const env = await played([point(a, 'weak'), point(b, 'weak'), point(c, 'mastered')]), { preview_id } = await env.preview(redo(a, 'mastered'));
    await env.finishRedo({ id: item, ...redo(b, 'mastered', { attempt_id: 'other' }).redo });
    expect(await saveAll(env, preview_id)).toMatchObject({ state: 'saved' }); expect(env.metadata()).toMatchObject({ redo_ids: ['other', 'redo-1'] }); expect(env.metadata()).not.toHaveProperty('open_points');
  });

  it.each(['before', 'after'] as const)('is saved once by a second try when the first failed %s the write', async when => {
    const env = await played(), { preview_id } = await env.preview(redo(a, 'weak')); let failed = false;
    const fail = (path: string) => { if (path === itemPath(item) && !failed) { failed = true; throw new NoteError('note_unavailable'); } };
    if (when === 'before') env.store.beforePut = fail; else env.store.afterPut = fail;
    expect(await env.commit(preview_id)).toMatchObject({ state: 'ready', failed: { key: 'record', retry: true } });
    expect(await saveAll(env, preview_id)).toMatchObject({ state: 'saved' }); expect(env.metadata()).toMatchObject({ redo_ids: ['redo-1'], open_points: [{ id: c }, { id: a, due: '2026-11-20' }] });
    expect(env.text().match(/ · Redo /gu)).toHaveLength(1);
  });

  it('says that the chat saved it already, and whether with another note', async () => {
    const same = await played(), input = redo(a, 'weak'), first = await same.preview(input); await same.finishRedo({ id: item, ...input.redo });
    const status = await same.status(first.preview_id); expect(status).toMatchObject({ recorded: true }); expect(status).not.toHaveProperty('mistakes_differ');
    expect(await saveAll(same, first.preview_id)).toMatchObject({ state: 'saved' }); expect(same.metadata().redo_ids).toEqual(['redo-1']);
    expect((await same.preview(input)).card).toMatchObject({ redo: { redo: '2026-11-20', stage: 4 }, buttons: { dispute: false }, results: [{ mistake: { note: { remember } } }] });
    await expect(same.preview(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'attempt_already_recorded' });
    for (const change of [{ mistake: undefined }, { point: point(a, 'mastered'), mistake: undefined }]) {
      const other = await played(), shown = await other.preview(input); await other.finishRedo({ id: item, ...input.redo, ...change });
      expect(await other.status(shown.preview_id)).toMatchObject({ recorded: true, mistakes_differ: true });
    }
  });
});
