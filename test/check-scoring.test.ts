import { describe, expect, it } from 'vitest';
import { Closeout } from '../src/closeout.js';
import { CloseoutDrafts } from '../src/closeout-drafts.js';
import { type CloseoutInput, closeoutPreviewSchema } from '../src/closeout-schema.js';
import { parseFrontmatter } from '../src/frontmatter.js';
import { NoteError } from '../src/paths.js';
import { finishRoundSchema, Practice, recordReviewSchema } from '../src/practice.js';
import { PracticeNotes } from '../src/practice-note.js';
import { parseHistory } from '../src/srs/history.js';
import { blockRound, clock, design, index, itemPath, prefix, reviewCanvas, scene, today, VaultStore } from './closeout-fixtures.js';
import { runtimeSettings } from './runtime-fixtures.js';

type Points = NonNullable<NonNullable<CloseoutInput['attempt']>['points']>;
type Answers = Record<string, 'yes' | 'no'>;
const checksPath = `${design}Block Checks.md`, blockItem = 'sdb-parcel-lockers';
const section = (point: string, checks: number, body = '') => `## parcel-lockers / ${point}\nneeds: Need of ${point}\n${Array.from({ length: checks }, (_, at) => `- c${at + 1}: Wording ${at + 1} of ${point}\n`).join('')}${body}advice:\n- Advice of ${point}\n\n`;
const checksFile = `# Checks\n\n${section('reserve-a-locker', 2)}${section('expired-pickup-code', 2)}${section('unasked-full-lockers', 3)}## parcel-lockers / door-left-open\nchecks: none\n`;

/** An invented vault that can also fail to read a path. */
class FailingStore extends VaultStore {
  failing?: string;
  override async read(...input: Parameters<VaultStore['read']>) {
    if (this.failing && input[0].includes(this.failing)) throw new NoteError('note_unavailable');
    return super.read(...input);
  }
}

/** Every call gets its own service, as every request does. */
function setup(file: string | undefined = checksFile, writesEnabled = true) {
  const store = new FailingStore(), time = { now: clock().getTime() };
  if (file !== undefined) store.set(checksPath, file);
  const settings = runtimeSettings({ prefix, practice: { enabled: true, writesEnabled, timeZone: 'Australia/Brisbane' } });
  const practice = () => new Practice(store, index, settings, new AbortController().signal, { writer: store, now: () => new Date(time.now) });
  const open = (points?: string[], attempt_id = 'round-1') => practice().blockTemplate({ block: 'parcel-lockers', attempt_id, scenario: 'A neutral scenario.', points });
  const stage = async () => ({ path: reviewCanvas, revision: null, snapshot: (await practice().stageCanvas(reviewCanvas, scene())).snapshot });
  const preview = (input: CloseoutInput) => {
    const signal = new AbortController().signal, drafts = new CloseoutDrafts(new PracticeNotes(store, prefix, signal, settings.limits.practiceNoteBytes, store));
    return new Closeout(practice(), drafts, signal, () => time.now).preview(closeoutPreviewSchema(2_000_000).parse(input));
  };
  const save = async (preview_id: string) => {
    const signal = new AbortController().signal, drafts = new CloseoutDrafts(new PracticeNotes(store, prefix, signal, settings.limits.practiceNoteBytes, store));
    const commit = () => new Closeout(practice(), drafts, signal, () => time.now).commit({ preview_id });
    while ((await commit()).state === 'partial');
    // Once everything is saved, a repeated call returns the result.
    return commit();
  };
  const finish = (input: CloseoutInput) => practice().finishRound(finishRoundSchema.parse({ topic: input.topic, attempt: input.attempt }));
  const record = async (input: CloseoutInput) => {
    await practice().add(input.topic);
    return practice().record(recordReviewSchema.parse({ ...input.attempt, id: input.topic.id, revision: store.revision(itemPath(blockItem)) }));
  };
  const item = () => parseFrontmatter(store.text(itemPath(blockItem))!)!;
  const order = async () => ((await practice().review(blockItem)) as unknown as { block: { points: { id: string }[] } }).block.points.map(point => point.id);
  return { store, time, practice, open, stage, preview, save, finish, record, item, order };
}

const judged = (id: string, answers: Answers) => ({ id, checks: Object.entries(answers).map(([check, result]) => ({ id: check, result, evidence: `Seen for ${id} ${check}` })) });
const own = (id: string, result: 'mastered' | 'partial' | 'weak') => ({ id, result, evidence: `Own judgment of ${id}` });
const all: Answers = { c1: 'yes', c2: 'yes' }, some: Answers = { c1: 'yes', c2: 'no' }, none: Answers = { c1: 'no', c2: 'no' };

/** A round as part 2 of the rules will send it: no result for a checked point and no `points_answered`. */
function round(points: Points, unmet: string[] = [], change: Partial<Omit<CloseoutInput, 'message' | 'attempt'>> = {}, attempt: Partial<NonNullable<CloseoutInput['attempt']>> = {}): CloseoutInput {
  const base = blockRound(undefined, unmet, { canvas_unavailable: true });
  return { ...base, ...change, attempt: { ...base.attempt!, criteria: base.attempt!.criteria.filter(item => item.id !== 'points_answered'), ...attempt, points },
    message: { ...base.message, results: points.map(point => ({ id: point.id, name: point.id.replaceAll('-', ' ') })), criteria: base.message.criteria.filter(item => item.id !== 'points_answered') } };
}
const two = ['reserve-a-locker', 'expired-pickup-code'], three = [...two, 'door-left-open'];

describe('opening a round', () => {
  it('locks points and checks privately and answers the same whether or not there are checks', async () => {
    const withChecks = setup(), without = setup(undefined), answer = await withChecks.open(three);
    expect(answer).toMatchObject({ saved: false, locked: true, canvas: { path: reviewCanvas } });
    expect(answer).toEqual(await without.open(three));
    expect(JSON.stringify(answer)).not.toMatch(/Wording|Need|Advice|check|reserve|c1/iu);
    expect(withChecks.store.writes).toHaveLength(1); expect(withChecks.store.writes[0]).toMatch(/^Learning\/Practice\/\.canvas-reviews\/rounds\/[a-f0-9]{64}\.md$/u);
  });

  it('keeps the lock when the file changes, the day changes or the canvas opens again', async () => {
    const env = setup(); await env.open(two);
    env.store.set(checksPath, checksFile.replaceAll('Wording', 'Changed')); env.time.now += 24 * 60 * 60 * 1000;
    expect(await env.open([...two].reverse())).toMatchObject({ locked: true, canvas: { path: reviewCanvas } });
    await expect(env.open(three)).rejects.toMatchObject({ code: 'round_points_locked' });
    const { points } = await env.practice().blockChecks({ block: 'parcel-lockers', attempt_id: 'round-1', canvas_unavailable: true });
    expect(JSON.stringify(points)).toContain('Wording'); expect(JSON.stringify(points)).not.toContain('Changed');
  });

  it('opens a locked attempt again without points at the canvas the lock belongs to', async () => {
    const env = setup(); await env.open(two); env.time.now += 24 * 60 * 60 * 1000;
    expect(await env.open()).toMatchObject({ locked: true, canvas: { path: reviewCanvas } });
    await env.stage();
    expect(await env.practice().blockChecks({ block: 'parcel-lockers', attempt_id: 'round-1', canvas_unavailable: false })).toMatchObject({ locked: true });
  });

  it('writes nothing without points, and locks nothing while writes are disabled', async () => {
    const env = setup(); expect(await env.open()).not.toHaveProperty('locked'); expect(env.store.writes).toEqual([]);
    const off = setup(checksFile, false); expect(await off.open(two)).toMatchObject({ locked: false }); expect(off.store.writes).toEqual([]);
    await expect(env.open(['nothing'])).rejects.toMatchObject({ code: 'block_points_mismatch' });
  });
});

describe('the checks of a round', () => {
  const ask = { block: 'parcel-lockers', attempt_id: 'round-1', canvas_unavailable: false };
  it('come only once the answer is submitted, and only for the examined points', async () => {
    const env = setup(); await env.open(['reserve-a-locker', 'door-left-open']);
    const early = await env.practice().blockChecks(ask).catch((error: { code: string; guidance: string }) => error);
    expect(early).toMatchObject({ code: 'answer_not_submitted' }); expect(JSON.stringify(early)).not.toMatch(/Wording|reserve/u);
    await env.stage();
    expect(await env.practice().blockChecks(ask)).toEqual({ block: 'parcel-lockers', attempt_id: 'round-1', locked: true, advice: { 'reserve-a-locker': ['Advice of reserve-a-locker'] },
      points: [{ id: 'reserve-a-locker', needs: 'Need of reserve-a-locker', checks: [{ id: 'c1', text: 'Wording 1 of reserve-a-locker' }, { id: 'c2', text: 'Wording 2 of reserve-a-locker' }] }, { id: 'door-left-open', checks: [] }] });
  });
  it('are none for a round that started without a lock', async () => {
    const env = setup(); await env.open();
    expect(await env.practice().blockChecks(ask)).toEqual({ block: 'parcel-lockers', attempt_id: 'round-1', locked: false, points: [] });
  });
  it('cannot be read as a practice note', async () => {
    await expect(setup().practice().readNote(checksPath)).rejects.toMatchObject({ code: 'block_checks_private' });
  });
});

describe('a round scored by fixed checks', () => {
  it.each<[string, Points, string[], boolean, string]>([
    ['every point mastered', [judged(two[0]!, all), judged(two[1]!, all)], [], true, 'All 2 points mastered'],
    ['one partial', [judged(two[0]!, all), judged(two[1]!, some)], [], true, '1 of 2 points mastered, 1 partial (one is allowed)'],
    ['one partial without a check', [judged(two[0]!, all), own('door-left-open', 'partial')], [], true, '1 of 2 points mastered, 1 partial (one is allowed)'],
    ['two partial', [judged(two[0]!, some), judged(two[1]!, some)], [], false, '0 of 2 points mastered, 2 partial'],
    ['a weak point', [judged(two[0]!, all), judged(two[1]!, none)], [], false, '1 of 2 points mastered, 1 weak'],
    ['a weak point without a check', [judged(two[0]!, all), own('door-left-open', 'weak')], [], false, '1 of 2 points mastered, 1 weak'],
    ['only one point, partial', [judged(two[0]!, some)], [], false, '0 of 1 points mastered, 1 partial'],
    ['help', [judged(two[0]!, all), judged(two[1]!, all)], ['no_substantive_help'], false, 'All 2 points mastered'],
    ['too much time', [judged(two[0]!, all), judged(two[1]!, some)], ['within_time_limit'], false, '1 of 2 points mastered, 1 partial (one is allowed)'],
  ])('with %s gives the same record from the card, the text flow and a plain review', async (_name, points, unmet, passed, text) => {
    const input = round(points, unmet), envs = [setup(), setup(), setup()] as const;
    for (const env of envs) await env.open(points.map(point => point.id));
    const [card, chat, review] = envs, shown = await card.preview(input);
    expect(shown.card).toMatchObject({ heading: passed ? 'pass' : 'fail', criteria: [{}, {}, { text }] });
    expect(await card.save(shown.preview_id)).toMatchObject({ state: 'saved', result: { passed } });
    const observations = /#### Feedback\n\n([\s\S]*)\n$/u.exec(card.item().body)![1]!, said = { ...input, attempt: { ...input.attempt!, observations } as typeof input.attempt };
    await chat.finish(said); expect(await review.record(said)).toMatchObject({ passed });
    expect(chat.item()).toEqual(card.item()); expect(review.item().body).toBe(card.item().body);
    expect(parseHistory(card.item().body, 0)).toMatchObject([{ passed }]);
  });

  it('records results and counts only, never a check or its evidence', async () => {
    const env = setup(); await env.open(three);
    await env.finish(round([judged(two[0]!, all), judged(two[1]!, some), own('door-left-open', 'mastered')]));
    const text = env.store.text(itemPath(blockItem))!;
    expect(text).toContain('#### Points\n\n- mastered `reserve-a-locker`: 2 of 2 fixed checks met\n- partial `expired-pickup-code`: 1 of 2 fixed checks met\n- mastered `door-left-open`: Own judgment of door-left-open\n');
    expect(text).toContain('- Met `points_answered`: 2 of 3 points mastered, 1 partial (one is allowed).'); expect(text).not.toMatch(/Wording|Seen for|Advice|Need of/u);
  });

  it('decides points_answered itself, whatever the call says', async () => {
    const env = setup(); await env.open(two);
    const input = round([judged(two[0]!, all), judged(two[1]!, all)]);
    input.attempt!.criteria.push({ id: 'points_answered', met: false, evidence: 'My own view' });
    await env.finish(input); expect(env.item().metadata).toMatchObject({ last_result: 'passed' }); expect(env.item().body).not.toContain('My own view');
  });

  const [a, b] = [judged(two[0]!, all), judged(two[1]!, all)];
  it.each<[string, Points, RegExp]>([
    ['a point scored by the coach', [a, own(two[1]!, 'mastered')], /expired-pickup-code is scored by its checks.*expired-pickup-code needs checks.*c1, c2/u],
    ['a result beside the checks', [a, { ...b, result: 'mastered' }], /leave out its own result and evidence/u],
    ['a missing check', [a, judged(two[1]!, { c1: 'yes' })], /expired-pickup-code is missing c2/u],
    ['an unknown check', [a, judged(two[1]!, { ...all, c7: 'yes' })], /expired-pickup-code has no check c7/u],
    ['a repeated check', [a, { ...b, checks: [...b.checks, b.checks[0]!] }], /expired-pickup-code repeats c1/u],
    ['a check without evidence', [a, { ...b, checks: [b.checks[0]!, { ...b.checks[1]!, evidence: ' ' }] }], /expired-pickup-code needs evidence for c2/u],
    ['a missing point', [a], /points is missing expired-pickup-code/u],
    ['a point that was not examined', [a, b, own('door-left-open', 'mastered')], /does not examine door-left-open/u],
    ['a repeated point', [a, b, b], /points repeats expired-pickup-code/u],
  ])('is refused with %s on every path, and the error names what to correct', async (_name, points, message) => {
    const env = setup(); await env.open(two); await env.practice().add(round([a, b]).topic); env.store.writes = [];
    for (const path of [env.preview, env.finish, env.record]) {
      const error = await path(round(points)).catch((failure: { code: string; guidance: string }) => failure) as { code: string; guidance: string };
      expect(error).toMatchObject({ code: 'block_judgment_invalid' }); expect(error.guidance).toMatch(message); expect(error.guidance).not.toMatch(/Wording|Seen for/u);
    }
    expect(env.store.writes).toEqual([]);
  });

  it('never takes ask as a final answer', () => {
    const ask = round([{ id: two[0]!, checks: [{ id: 'c1', result: 'ask' as 'yes', evidence: 'e' }] }]);
    expect(finishRoundSchema.safeParse({ topic: ask.topic, attempt: ask.attempt }).success).toBe(false);
  });

  it('stops rather than using the coach\'s own result when the lock cannot be read', async () => {
    const env = setup(); await env.open(two); env.store.failing = '/rounds/';
    for (const path of [env.preview, env.finish]) await expect(path(blockRound(undefined, [], { canvas_unavailable: true }))).rejects.toMatchObject({ code: 'note_unavailable' });
    expect(env.store.text(itemPath(blockItem))).toBeUndefined();
  });

  it('returns a recorded round unchanged on a retry, and shows no other result for it', async () => {
    const env = setup(); await env.open(two); const input = round([a, b]);
    await env.finish(input); const text = env.store.text(itemPath(blockItem));
    await env.finish(input); expect(env.store.text(itemPath(blockItem))).toBe(text);
    expect((await env.preview(input)).card).toMatchObject({ heading: 'pass', buttons: { dispute: false } });
    await expect(env.preview(round([a, judged(two[1]!, none)]))).rejects.toMatchObject({ code: 'attempt_already_recorded' });
  });
});

describe('a recorded round', () => {
  const [first, second, open] = three as [string, string, string];
  const saved = async () => { const env = setup(); await env.open(three); await env.finish(round([judged(first, some), judged(second, all), own(open, 'mastered')])); return env; };
  it.each([
    ['a check now makes a point better', [judged(first, all), judged(second, all), own(open, 'mastered')]],
    ['another point is the partial one', [judged(first, all), judged(second, some), own(open, 'mastered')]],
    ['a point without checks changes', [judged(first, all), judged(second, all), own(open, 'partial')]],
  ])('is not shown with other results although it still passes: %s', async (_, points) => {
    const env = await saved();
    await expect(env.preview(round(points))).rejects.toMatchObject({ code: 'attempt_already_recorded' });
  });
  it('is shown again with the same results in any order', async () => {
    const env = await saved();
    expect((await env.preview(round([own(open, 'mastered'), judged(second, all), judged(first, some)]))).card).toMatchObject({ heading: 'pass' });
  });
});

describe('the next round', () => {
  it('starts with the point that a pass left partial, even before points never asked, once', async () => {
    const env = setup(); await env.open(two);
    await env.finish(round([judged(two[0]!, all), judged(two[1]!, some)]));
    expect(await env.order()).toEqual(['expired-pickup-code', 'door-left-open', 'unasked-full-lockers', 'reserve-a-locker']);
    env.time.now += 24 * 60 * 60 * 1000; await env.open(['door-left-open'], 'round-2');
    await env.finish(round([own('door-left-open', 'mastered')], [], {}, { attempt_id: 'round-2', completed_on: '2026-11-15', criteria: blockRound(undefined).attempt!.criteria }));
    expect(await env.order()).toEqual(['unasked-full-lockers', 'expired-pickup-code', 'reserve-a-locker', 'door-left-open']);
  });
  it('starts with the points missed in a fail, weak before partial', async () => {
    const env = setup(); await env.open(two);
    await env.finish(round([judged(two[0]!, all), judged(two[1]!, some)], ['within_time_limit']));
    expect(await env.order()).toEqual(['expired-pickup-code', 'door-left-open', 'unasked-full-lockers', 'reserve-a-locker']);
    const both = setup(); await both.open(two);
    await both.finish(round([judged(two[0]!, some), judged(two[1]!, none)]));
    expect(await both.order()).toEqual(['expired-pickup-code', 'reserve-a-locker', 'door-left-open', 'unasked-full-lockers']);
  });
  it('counts the partial point in the coverage like any other', async () => {
    const env = setup(); await env.open(two);
    expect(await env.finish(round([judged(two[0]!, all), judged(two[1]!, some)]))).toMatchObject({ coverage: { status: 'ready', tables: [{ covered: 2, total: 4,
      rows: [{ id: 'reserve-a-locker', last_result: 'mastered' }, { id: 'expired-pickup-code', last_result: 'partial', this_round: true }, {}, {}] }] } });
  });
});

describe('a round without fixed checks', () => {
  const usual = (unmet: string[] = []) => blockRound(undefined, unmet, { canvas_unavailable: true });
  it.each<[string, (env: ReturnType<typeof setup>) => Promise<unknown>, string | undefined]>([
    ['without a lock, although the file has its points', env => env.open(), checksFile],
    ['whose lock found no file', env => env.open(two), undefined],
    ['whose points have none in the file', env => env.open(two), checksFile.replaceAll('parcel-lockers /', 'offline-copies /')],
  ])('%s is judged and recorded exactly as before', async (_name, open, file) => {
    for (const unmet of [[], ['points_answered']]) {
      const before = setup(undefined), after = setup(file ?? ''); if (file === undefined) after.store.files.delete(prefix + checksPath);
      await before.open(); await open(after);
      const shown = await after.preview(usual(unmet));
      expect({ ...shown, preview_id: '' }).toEqual({ ...await before.preview(usual(unmet)), preview_id: '' }); expect(shown.card).toMatchObject({ notice: null, buttons: { dispute: false } });
      expect(await after.finish(usual(unmet))).toEqual(await before.finish(usual(unmet))); expect(after.item()).toEqual(before.item());
    }
    const env = setup(file ?? ''); await open(env); const wrong = usual(['points_answered']); wrong.attempt!.criteria = usual().attempt!.criteria;
    await expect(env.finish(wrong)).rejects.toMatchObject({ code: 'points_answered_mismatch' });
  });

  it('names a point that lacks its judgment or has checks it cannot have', async () => {
    const env = setup(); await env.open();
    await expect(env.finish(round([judged(two[0]!, all), { id: two[1]!, evidence: 'e' }]))).rejects.toMatchObject({ code: 'block_judgment_invalid',
      guidance: expect.stringMatching(/reserve-a-locker has no fixed checks.*reserve-a-locker needs result and evidence; expired-pickup-code needs result and evidence/u) });
  });

  it.each<[string, (env: ReturnType<typeof setup>) => void, RegExp]>([
    ['unreadable', env => { env.store.failing = 'Block Checks'; }, /could not be read/u],
    ['malformed for every point', env => { env.store.set(checksPath, '## parcel lockers\n- c1: Wording\n'); }, /had errors.*reserve a locker, expired pickup code/u],
  ])('goes on when the file is %s, and says so', async (_name, breakFile, notice) => {
    const env = setup(); breakFile(env); expect(await env.open(two)).toEqual(await setup().open(two));
    expect(await env.practice().blockChecks({ block: 'parcel-lockers', attempt_id: 'round-1', canvas_unavailable: true })).toMatchObject({ points: [{ checks: [] }, { checks: [] }], notice: expect.stringMatching(notice) });
    const shown = await env.preview(usual()); expect(shown.card.notice).toMatch(notice); expect(shown.closing_message).toMatch(notice);
    expect(await env.finish(usual())).toMatchObject({ verified: true, scoring_notice: expect.stringMatching(notice) });
    expect(JSON.stringify(shown)).not.toContain('Wording');
  });

  it('scores the sound points when only one section is malformed', async () => {
    const env = setup(section('reserve-a-locker', 2) + section('expired-pickup-code', 2, '- c2: Wording again\n')); await env.open(two);
    const shown = await env.preview(round([judged(two[0]!, some), own(two[1]!, 'mastered')]));
    expect(shown.card).toMatchObject({ heading: 'pass', notice: expect.stringContaining('expired pickup code'), results: [{ result: 'partial', checks: [{ met: true }, { met: false }] }, { result: 'mastered' }] });
    expect(shown.card.results[1]).not.toHaveProperty('checks');
  });
});

describe('the closing message of a checked round', () => {
  it('shows every check of the examined points and nothing of the others', async () => {
    const env = setup(); await env.open(three);
    const { card, closing_message } = await env.preview(round([judged(two[0]!, all), judged(two[1]!, some), own('door-left-open', 'mastered')]));
    expect(card.results).toEqual([
      { id: two[0], name: 'reserve a locker', result: 'mastered', checks: ['c1', 'c2'].map((id, at) => ({ id, text: `Wording ${at + 1} of ${two[0]}`, met: true, evidence: `Seen for ${two[0]} ${id}` })) },
      { id: two[1], name: 'expired pickup code', result: 'partial', checks: ['c1', 'c2'].map((id, at) => ({ id, text: `Wording ${at + 1} of ${two[1]}`, met: at === 0, evidence: `Seen for ${two[1]} ${id}` })) },
      { id: 'door-left-open', name: 'door left open', result: 'mastered' }]);
    expect(closing_message).toContain('**Checks: expired pickup code**\n- ✅ Yes `c1` Wording 1 of expired-pickup-code\n  - Evidence: Seen for expired-pickup-code c1\n- ❌ No `c2` Wording 2 of expired-pickup-code\n');
    expect(closing_message).toContain('2 of 3 points mastered, 1 partial (one is allowed) ✅'); expect(JSON.stringify([card, closing_message])).not.toMatch(/unasked|Advice|Need of/u);
  });

  it('refuses rows that do not match the scored points', async () => {
    const env = setup(); await env.open(two); const input = round([judged(two[0]!, all), judged(two[1]!, some)]);
    const rows = (results: CloseoutInput['message']['results']) => env.preview({ ...input, message: { ...input.message, results } });
    await expect(rows([{ name: 'One' }, { name: 'Two' }])).rejects.toMatchObject({ code: 'results_mismatch', guidance: expect.stringContaining('reserve-a-locker, expired-pickup-code') });
    await expect(rows([{ id: two[0]!, name: 'One' }, { id: two[1]!, name: 'Two', result: 'mastered' }])).rejects.toMatchObject({ code: 'results_mismatch', guidance: expect.stringContaining('as partial') });
  });
});

describe('an appeal', () => {
  const start = async () => { const env = setup(); await env.open(two); const first = await env.preview(round([judged(two[0]!, some), judged(two[1]!, some)])); return { env, first }; };
  const appeal = { point: two[1]!, check: 'c2' };
  const again = (points: Points, change = {}, attempt = {}) => round(points, [], { appeal, ...change }, attempt);
  const fixed = { ...judged(two[1]!, all), checks: judged(two[1]!, all).checks.map(check => check.id === 'c2' ? { ...check, evidence: 'The second arrow' } : check) };

  it('changes one check, recomputes the round and ends the earlier card', async () => {
    const { env, first } = await start(); expect(first.card.heading).toBe('fail');
    const next = await env.preview(again([judged(two[0]!, some), fixed]));
    expect(next.card).toMatchObject({ heading: 'pass', results: [{ result: 'partial' }, { result: 'mastered', checks: [{ id: 'c1' }, { id: 'c2', met: true, evidence: 'The second arrow', mark: 'Judged again: was no' }] }] });
    expect(next.card.results[0]!.checks!.some(check => check.mark)).toBe(false); expect(next.closing_message).toContain('(Judged again: was no)');
    expect(await env.save(first.preview_id)).toMatchObject({ state: 'replaced' }); expect(await env.save(next.preview_id)).toMatchObject({ state: 'saved', result: { passed: true, completed_on: today } });
  });
  it('says so when the check stays as it was', async () => {
    const { env } = await start(); expect((await env.preview(again([judged(two[0]!, some), judged(two[1]!, some)]))).card.results[1]!.checks![1]).toMatchObject({ met: false, mark: 'Judged again: still no' });
  });
  it.each<[string, CloseoutInput, RegExp]>([
    ['another check changes too', again([judged(two[0]!, all), fixed]), /reserve-a-locker\/c2/u],
    ['another check keeps its answer but gets other evidence', again([{ ...judged(two[0]!, some), checks: judged(two[0]!, some).checks.map(check => ({ ...check, evidence: check.id === 'c1' ? 'Other words' : check.evidence })) }, fixed]), /reserve-a-locker\/c1/u],
    ['the date moves', again([judged(two[0]!, some), fixed], {}, { completed_on: '2026-11-13' }), new RegExp(today, 'u')],
    ['it names no shown check', again([judged(two[0]!, some), fixed], { appeal: { point: two[1]!, check: 'c5' } }), /did not show/u],
  ])('is refused when %s', async (_name, input, message) => {
    const { env, first } = await start(); await expect(env.preview(input)).rejects.toMatchObject({ code: 'appeal_mismatch', guidance: expect.stringMatching(message) });
    expect(await env.save(first.preview_id)).toMatchObject({ state: 'saved' });
  });
  it('needs an earlier preview', async () => {
    const env = setup(); await env.open(two); await expect(env.preview(again([judged(two[0]!, some), fixed]))).rejects.toMatchObject({ code: 'appeal_mismatch' });
  });
  it('marks every other change in a new preview without an appeal', async () => {
    const { env } = await start(), reworded = { ...judged(two[1]!, some), checks: judged(two[1]!, some).checks.map(check => ({ ...check, evidence: 'Other words' })) };
    expect((await env.preview(round([judged(two[0]!, all), reworded]))).card.results).toMatchObject([{ checks: [{ id: 'c1' }, { mark: 'Changed: was no' }] }, { checks: [{ mark: 'New evidence text' }, { mark: 'New evidence text' }] }]);
  });
});
