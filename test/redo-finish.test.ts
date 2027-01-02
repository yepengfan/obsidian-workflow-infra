import type { AttributeValue, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { stringify } from 'yaml';
import { DynamoReviewIndex } from '../src/dynamo-review-index.js';
import { DynamoIndexTable } from '../src/index-store.js';
import { indexKey } from '../src/indexer.js';
import { NoteError } from '../src/paths.js';
import { queuedRedo } from '../src/srs/mistakes.js';
import { addDays } from '../src/srs/schedule.js';
import { design, itemPath, practiceModule, prefix, today, VaultStore } from './closeout-fixtures.js';
import { startLambda } from './lambda-harness.js';
import { a, attempt, b, item, note, noteLines, type Point, point, type Result, round, setting, setup } from './redo-fixtures.js';
import { KEEP_STAGE } from './schedule-fixtures.js';

const c = 'door-left-open', due = '2026-11-17', scenario = 'A parcel waits in a locker.';
const { answered, right, gap, remember } = note(a), mistake = { answered, right, gap, remember };
const redo = (target: string, result: Result, change: object = {}) => ({ id: item, attempt_id: 'redo-1', completed_on: due, minutes: 4, scenario, point: point(target, result), ...change });

/** An index that holds a row as it was when `reindex` last ran, through the indexer and the query as they are deployed. */
function table() {
  const rows = new Map<string, Record<string, AttributeValue>>();
  const client = { send: async ({ input }: { input: { Item?: Record<string, AttributeValue> } }) => {
    if (!input.Item) return { Items: [...rows.values()] };
    rows.set(input.Item.item_id!.S!, input.Item); return {};
  } } as unknown as DynamoDBClient;
  const reviews = new DynamoReviewIndex(client);
  return { rows, activeReviews: reviews.activeReviews.bind(reviews), reindex: (store: VaultStore) => indexKey({ prefix, rows: new DynamoIndexTable(client), now: () => new Date(0), log: () => {},
    source: { get: async key => ({ text: store.files.get(key)!, etag: store.tag(key) }) } }, prefix + itemPath(item)) };
}
/** An item at stage 4 after a round on 14 November, so its next review is 28 November, seen on the day of the redo. */
async function played(mix: Point[] = [point(a, 'weak'), point(b, 'mastered'), point(c, 'partial')], value: unknown = setting) {
  const index = table(), env = setup(value, { onFail: KEEP_STAGE, activeReviews: index.activeReviews });
  await env.practice().add(attempt([point(a, 'mastered')]).topic); env.edit({ stage: 3 });
  await env.finish(attempt(mix));
  const on = (day: string) => { env.time.now = Date.parse(`${day}T02:00:00Z`); };
  const reindex = () => index.reindex(env.store), queue = () => env.practice().reviews({ domain: 'sd-blocks' });
  on(due); await reindex();
  return { ...env, on, reindex, queue, rows: index.rows };
}
const entry = (change = {}) => ({ id: item, title: 'Parcel Lockers', due, points: 1, minutes: 5, ...change });

describe('finishing a redo', () => {
  it.each<[Result, string, object | null, string]>([
    ['mastered', 'Right', null, ''],
    ['partial', 'Partly right', { state: 'partly right', redo: null }, `\n#### Mistakes\n\n##### \`${a}\` · partly right · first next time\n\n${noteLines}`],
    ['weak', 'Wrong', { state: 'wrong', redo: '2026-11-20' }, `\n#### Mistakes\n\n##### \`${a}\` · wrong · redo 2026-11-20\n\n${noteLines}`],
  ])('records a %s answer in one write, and leaves the stage, the dates and the rounds alone', async (result, word, open, mistakes) => {
    const env = await played(), before = env.text(), { open_points, ...metadata } = env.metadata(), writes = env.store.writes.length;
    const saved = await env.finishRedo(redo(a, result, result === 'mastered' ? {} : { mistake }));
    expect(saved).toEqual({ id: item, domain: 'sd-blocks', title: 'Parcel Lockers', status: 'active', stage: 4, review_count: 1, last_review: today, next_review: '2026-11-28',
      attempt_id: 'redo-1', recorded: true, verified: true, result, open });
    expect(env.store.writes.slice(writes)).toEqual([itemPath(item)]);
    const partly = (open_points as object[])[1]!, { open_points: now, ...rest } = env.metadata();
    expect(rest).toEqual({ ...metadata, redo_ids: ['redo-1'] });
    expect(now).toEqual(result === 'mastered' ? [partly] : result === 'partial' ? [partly, { id: a, state: 'partly right', date: due }] : [partly, { id: a, state: 'wrong', date: due, due: '2026-11-20' }]);
    const body = (text: string) => text.slice(text.indexOf('\n---\n', 4));
    expect(body(env.text())).toBe(`${body(before)}\n\n### ${due} · Redo ${a}\n\n**${word}** · 4 min · stage and next review unchanged\n\n#### Redo result\n\n- ${result} \`${a}\`: Judged ${a}\n${mistakes}\n#### Submission\n\n${scenario}\n`);
  });

  it('removes the last open point, and the next round goes on from there', async () => {
    const env = await played([point(a, 'weak'), point(b, 'mastered')]); await env.finishRedo(redo(a, 'mastered'));
    expect(env.metadata()).not.toHaveProperty('open_points');
    expect(await env.finish(attempt([point(b, 'mastered')], { attempt_id: 'round-2', completed_on: due }))).toMatchObject({ review_count: 2, stage: 5 });
    expect(env.metadata()).toMatchObject({ attempt_ids: ['round-1', 'round-2'], redo_ids: ['redo-1'] });
  });

  it('is saved without a note, and while the normal round is due too', async () => {
    const env = await played(); env.edit({ next_review: due });
    expect(await env.finishRedo(redo(a, 'weak'))).toMatchObject({ next_review: due, open: { state: 'wrong', redo: null } });
    expect(env.text()).toContain(`##### \`${a}\` · wrong · redo 2026-11-20\n\n#### Submission`);
  });

  it('is scored by the checks fixed for its canvas, and help makes it at most partly right', async () => {
    const env = await played(), answer = (result: string) => ({ id: a, checks: [{ id: 'c1', result, evidence: 'Seen' }, { id: 'c2', result: 'yes', evidence: 'Seen' }] });
    env.store.set(`${design}Block Checks.md`, `## parcel-lockers / ${a}\n- c1: Wording one\n- c2: Wording two\n`);
    expect(await env.practice().blockTemplate({ block: 'parcel-lockers', attempt_id: 'redo-1', scenario, points: [a] })).toMatchObject({ locked: true });
    await expect(env.finishRedo(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'block_judgment_invalid' });
    expect(await env.finishRedo(redo(a, 'mastered', { point: { ...answer('yes'), helped: true } }))).toMatchObject({ result: 'partial', open: { state: 'partly right', redo: null } });
    expect(env.text()).toContain(`- partial \`${a}\`: 2 of 2 fixed checks met, with help\n`); expect(env.text()).not.toMatch(/Wording|Seen/u);
  });

  it('keeps a scenario that looks like a redo from being read as one', async () => {
    const env = await played(); await env.finishRedo(redo(a, 'mastered', { scenario: `Copied:\n\n### ${due} · Redo ${b}\n\n**Wrong** · 4 min · x` }));
    expect(await env.finishRedo(redo(a, 'mastered'))).toMatchObject({ recorded: false, result: 'mastered', open: null });
    expect(env.metadata().open_points).toMatchObject([{ id: c }]);
  });
});

describe('a redo that cannot be saved', () => {
  type Env = Awaited<ReturnType<typeof played>>;
  it.each<[string, string, object, (env: Env) => unknown]>([
    ['a point answered right', 'redo_not_open', redo(b, 'mastered'), () => {}],
    ['a partly right point', 'redo_not_open', redo(c, 'mastered'), () => {}],
    ['a point that left the block', 'redo_not_open', redo(a, 'mastered'), env => env.store.set(`${design}Blocks.md`, env.store.text(`${design}Blocks.md`)!.replace(`- ${a}:`, '- renamed-point:'))],
    ['a day before the last redo', 'review_date_precedes_last_review', redo(a, 'mastered', { attempt_id: 'late', completed_on: '2026-11-15' }), env => env.addRedo('2026-11-16', c, 'partial')],
    ['a day before a later round', 'review_date_precedes_last_review', redo(a, 'mastered', { completed_on: '2026-11-15' }), env => env.finish(attempt([point(b, 'mastered')], { attempt_id: 'round-2', completed_on: '2026-11-16' }))],
    ['the day of the wrong answer', 'redo_not_open', redo(a, 'mastered', { completed_on: today }), () => {}],
    ['a day to come', 'review_date_is_in_future', redo(a, 'mastered', { completed_on: '2026-11-18' }), () => {}],
    ['an archived item', 'review_archived', redo(a, 'mastered'), env => env.edit({ status: 'archived', next_review: null })],
    ['a note on a right answer', 'mistakes_mismatch', redo(a, 'mastered', { mistake }), () => {}],
    ['the attempt of a round', 'attempt_already_recorded', redo(a, 'mastered', { attempt_id: 'round-1' }), () => {}],
    ['a history that cannot be read', 'invalid_practice_history', redo(a, 'mastered'), env => env.store.set(itemPath(item), env.text().replace('· Round 1', '· Round 7'))],
    ['a module without redos', 'redos_not_enabled', redo(a, 'mastered'), env => env.set()],
  ])('is refused for %s, and nothing is written', async (_name, code, input, change) => {
    const env = await played(); await change(env); const before = env.text(), writes = env.store.writes.length;
    await expect(env.finishRedo(input)).rejects.toMatchObject({ code });
    expect(env.text()).toBe(before); expect(env.store.writes).toHaveLength(writes);
  });

  it('is refused when every point of the round was wrong, since the whole round comes first', async () => {
    const env = await played([point(a, 'weak'), point(b, 'weak')]);
    await expect(env.finishRedo(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'redo_not_open', guidance: expect.stringContaining('first in the next round') as string });
    expect(await env.queue()).toMatchObject({ redos: [] });
  });
});

describe('saving a redo twice', () => {
  it('adds nothing for the same attempt, also after a later round, and after the setting was removed', async () => {
    const env = await played(), input = redo(a, 'weak', { mistake }), first = await env.finishRedo(input), saved = env.text();
    expect(await env.finishRedo({ ...input, point: point(a, 'mastered'), mistake: undefined })).toEqual({ ...first, recorded: false }); expect(env.text()).toBe(saved);
    env.set(); expect(await env.finishRedo(input)).toEqual({ ...first, recorded: false, open: { state: 'wrong', redo: null } });
    env.set(setting); env.on('2026-11-20'); await env.finish(attempt([point(a, 'mastered')], { attempt_id: 'round-2', completed_on: '2026-11-20' }));
    expect(await env.finishRedo(input)).toMatchObject({ recorded: false, result: 'weak', open: null, review_count: 2 });
  });

  it('returns the redo when only the answer of the first save was lost', async () => {
    const env = await played(); env.store.afterPut = () => { env.store.afterPut = undefined; throw new NoteError('note_unavailable'); };
    await expect(env.finishRedo(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'note_unavailable' });
    expect(await env.finishRedo(redo(a, 'mastered'))).toMatchObject({ recorded: false, result: 'mastered' });
    expect(env.metadata().redo_ids).toEqual(['redo-1']);
  });

  it('refuses one attempt for two points, and for a redo and a round', async () => {
    const env = await played([point(a, 'weak'), point(b, 'mastered'), point(c, 'weak')]); await env.finishRedo(redo(a, 'mastered'));
    await expect(env.finishRedo(redo(c, 'mastered'))).rejects.toMatchObject({ code: 'attempt_already_recorded' });
    const again = attempt([point(c, 'mastered')], { attempt_id: 'redo-1', completed_on: due });
    for (const call of [env.finish, env.record, env.preview]) await expect(call(again)).rejects.toMatchObject({ code: 'attempt_already_recorded' });
    expect(env.metadata()).toMatchObject({ review_count: 1, redo_ids: ['redo-1'] });
  });

  it('refuses a round that ended before the last redo, so the history stays in date order', async () => {
    const env = await played(); await env.finishRedo(redo(a, 'mastered'));
    for (const call of [env.finish, env.preview]) await expect(call(attempt([point(b, 'mastered')], { attempt_id: 'round-2', completed_on: '2026-11-16' }))).rejects.toMatchObject({ code: 'review_date_precedes_last_review' });
  });
});

describe('two devices', () => {
  /** Runs `other` after the next save has read the note and before it is written. */
  const first = (env: Awaited<ReturnType<typeof played>>, other: () => unknown) => { env.store.beforePut = async () => { env.store.beforePut = undefined; await other(); }; };

  it.each<Result>(['mastered', 'weak'])('refuses the second redo of a point after the first was saved as %s', async result => {
    const env = await played(); first(env, () => env.finishRedo(redo(a, result, { attempt_id: 'other' })));
    await expect(env.finishRedo(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'redo_not_open' });
    expect(env.metadata().redo_ids).toEqual(['other']);
  });

  it('keeps both redos of two points, and a changed date', async () => {
    const env = await played([point(a, 'weak'), point(b, 'mastered'), point(c, 'weak')]);
    first(env, async () => { await env.finishRedo(redo(c, 'mastered', { attempt_id: 'other' })); env.edit({ next_review: '2026-11-25' }); });
    expect(await env.finishRedo(redo(a, 'mastered'))).toMatchObject({ recorded: true, open: null, next_review: '2026-11-25' });
    expect(env.metadata()).toMatchObject({ redo_ids: ['other', 'redo-1'] }); expect(env.metadata()).not.toHaveProperty('open_points');
  });

  it('records one redo for one attempt sent twice', async () => {
    const env = await played(); first(env, () => env.finishRedo(redo(a, 'mastered')));
    expect(await env.finishRedo(redo(a, 'mastered'))).toMatchObject({ recorded: false, result: 'mastered' }); expect(env.metadata().redo_ids).toEqual(['redo-1']);
  });

  it('gives up when the note keeps changing', async () => {
    const env = await played(); let n = 0; env.store.beforePut = () => { env.edit({ note: n++ }); };
    await expect(env.finishRedo(redo(a, 'mastered'))).rejects.toMatchObject({ code: 'revision_conflict' }); expect(n).toBe(3);
  });
});

describe('the queue', () => {
  it('lists a redo beside its review, without a stage or the name of the point', async () => {
    const env = await played(), queue = await env.queue();
    expect(queue).toMatchObject({ date: due, redos: [entry()], upcoming: [{ id: item, stage: 4, next_review: '2026-11-28' }], overdue: [], today: [] });
    expect(JSON.stringify(queue)).not.toMatch(/reserve|locker-|expired|redo_first|redo_due/u);
  });

  it('merges it into the normal round by the date of that round', async () => {
    const env = await played();
    for (const [next, merged] of [[today, true], [due, true], ['2026-11-18', true], ['2026-11-19', false]] as const) {
      env.edit({ next_review: next }); await env.reindex();
      const queue = await env.queue(), review = [...queue.overdue, ...queue.today, ...queue.upcoming][0]!;
      expect(queue.redos).toEqual(merged ? [] : [entry()]); expect(review.redo_first).toBe(merged ? 1 : undefined);
    }
    env.edit({ next_review: '2026-11-28' }); await env.reindex(); env.on('2026-11-28');
    expect(await env.queue()).toMatchObject({ redos: [], today: [{ id: item, redo_first: 1 }] });
  });

  it('counts the points due by then, and one less after each save', async () => {
    const env = await played([point(a, 'weak'), point(b, 'mastered'), point(c, 'weak')]);
    expect(await env.queue()).toMatchObject({ redos: [entry({ points: 2, minutes: 10 })] });
    await env.finishRedo(redo(a, 'weak')); await env.reindex();
    expect(await env.queue()).toMatchObject({ redos: [entry()] });
    env.on('2026-11-20'); expect(await env.queue()).toMatchObject({ redos: [entry({ points: 2, minutes: 10 })] });
  });

  it('does not offer a saved redo again while the index still has the old row', async () => {
    const env = await played(); await env.finishRedo(redo(a, 'mastered'));
    expect(env.rows.get(item)).toMatchObject({ redo_due: { S: due } }); expect(await env.queue()).toMatchObject({ redos: [], upcoming: [{ id: item }] });
  });

  it('works with a row written before the index held redos', async () => {
    const env = await played(); delete env.rows.get(item)!.redo_due;
    expect(await env.queue()).toMatchObject({ redos: [], upcoming: [{ id: item }] });
    // Once the round is due its note is read anyway.
    env.edit({ next_review: due }); await env.reindex(); delete env.rows.get(item)!.redo_due;
    expect(await env.queue()).toMatchObject({ redos: [], today: [{ id: item, redo_first: 1 }] });
  });

  it('leaves out a point or a block that is gone, and an archived item', async () => {
    for (const [from, to] of [[`- ${a}:`, '- renamed-point:'], ['## parcel-lockers', '## renamed-lockers']] as const) {
      const env = await played(), path = `${design}Blocks.md`; env.store.set(path, env.store.text(path)!.replace(from, to).replace('| parcel-lockers |', `| ${to.startsWith('##') ? 'renamed-lockers' : 'parcel-lockers'} |`));
      expect(await env.queue()).toMatchObject({ redos: [], upcoming: [{ id: item }] });
    }
    const archived = await played(); archived.edit({ status: 'archived', next_review: null }); expect(await archived.queue()).toMatchObject({ redos: [], upcoming: [] });
  });

  it('is as before without the setting, and reads no more notes', async () => {
    const env = await played(); env.set(); const reads: string[] = [], read = env.store.read.bind(env.store);
    env.store.read = async (...input) => { reads.push(input[0]); return read(...input); };
    expect(await env.queue()).toEqual({ date: due, time_zone: 'Australia/Brisbane', domain: 'sd-blocks', overdue: [], today: [], unstarted: [], complete: true,
      upcoming: [{ id: item, domain: 'sd-blocks', title: 'Parcel Lockers', status: 'active', review_count: 1, stage: 4, last_review: today, next_review: '2026-11-28' }] });
    expect(reads).not.toContain(prefix + itemPath(item));
  });

  it('sorts the redos of several items by date', async () => {
    const env = await played(), other = 'sdb-offline-copies';
    env.store.set(itemPath(other), env.text().replaceAll(item, other).replace('title: Parcel Lockers', 'title: Offline Copies').replaceAll(a, 'stale-copies').replaceAll(due, '2026-11-16'));
    env.rows.set(other, { ...env.rows.get(item)!, id: { S: other }, redo_due: { S: '2026-11-16' } });
    expect(await env.queue()).toMatchObject({ redos: [entry({ id: other, title: 'Offline Copies', due: '2026-11-16' }), entry()] });
  });

  it('counts only wrong points with a date, from the earliest on', () => {
    const open = (date: string, state: 'wrong' | 'partly right' = 'wrong') => ({ id: date, state, date: today, ...(state === 'wrong' ? { due: date } : {}) });
    expect(queuedRedo([open('2026-11-20'), open('2026-11-17'), open('2026-11-18'), open(today, 'partly right')], '2026-11-28', '2026-11-18', 5)).toEqual({ due, merged: false, points: 2, minutes: 10 });
    expect(queuedRedo([open('2026-11-20'), open('2026-11-17')], null, today, 5)).toEqual({ due, merged: false, points: 1, minutes: 5 });
    expect(queuedRedo([open(today, 'partly right')], null, today, 5)).toBeNull();
  });
});

describe('a redo through the built Lambda', () => {
  const store = new VaultStore(), now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date()), past = addDays(now, -3);
  let lambda: Awaited<ReturnType<typeof startLambda>>, client: Client;
  beforeAll(async () => {
    store.set(practiceModule, store.text(practiceModule)!.replace('---\n', `---\nredo: ${JSON.stringify(setting)}\n`));
    store.set(itemPath(item), `---\n${stringify({ id: item, domain: 'sd-blocks', title: 'Parcel Lockers', status: 'active', prompt: 'Draw the handover.', stage: 4, review_count: 1, last_review: past, next_review: addDays(now, 11),
      attempt_ids: ['round-1'], open_points: [{ id: a, state: 'wrong', date: past, due: now }] })}---\n# Parcel Lockers\n\n## Practice history\n${round(1, past, [point(a, 'weak'), point(b, 'mastered')], [note(a)])}`);
    lambda = await startLambda(store); client = await lambda.client();
  }, 30_000);
  afterAll(async () => { await client.close(); await lambda.close(); });

  it('needs the write scope, is saved once and explains a refusal', async () => {
    const input = redo(a, 'mastered', { completed_on: now }), call = (from = client, change = {}) => from.callTool({ name: 'practice_finish_redo', arguments: { ...input, ...change } });
    const reader = await lambda.client(`openid ${lambda.resource}/read`); expect((await call(reader)).isError).toBe(true); await reader.close(); expect(store.writes).toEqual([]);
    expect((await call()).structuredContent).toMatchObject({ recorded: true, result: 'mastered', open: null, stage: 4, next_review: addDays(now, 11) });
    expect((await call()).structuredContent).toMatchObject({ recorded: false });
    expect((await call(client, { attempt_id: 'redo-2' })).content).toMatchObject([{ text: 'redo_not_open: Nothing was saved. This point is not open any more. It may have been answered right on another device.' }]);
    expect(store.writes).toEqual([itemPath(item)]);
  });
});
