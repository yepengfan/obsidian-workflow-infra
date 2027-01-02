import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { Closeout } from '../src/closeout.js';
import { CloseoutDrafts } from '../src/closeout-drafts.js';
import { type CloseoutInput, closeoutPreviewSchema } from '../src/closeout-schema.js';
import { parseFrontmatter } from '../src/frontmatter.js';
import { finishRoundSchema, Practice, recordReviewSchema } from '../src/practice.js';
import { PracticeNotes } from '../src/practice-note.js';
import { escapeRedos, holdsReflection, parseHistory, parseRecords, renderEntry, renderRedo } from '../src/srs/history.js';
import { missedInRedo, missedInRound, type MistakeNote, openPoints, renderMistakes } from '../src/srs/mistakes.js';
import { blockRound, clock, design, index, itemPath, practiceModule, prefix, today, VaultStore } from './closeout-fixtures.js';
import { runtimeSettings } from './runtime-fixtures.js';

type Result = 'mastered' | 'partial' | 'weak';
type Point = { id: string; result: Result; evidence: string };
const point = (id: string, result: Result): Point => ({ id, result, evidence: `Judged ${id}` });
const note = (id: string): MistakeNote => ({ id, answered: 'Kept the\nold code.', right: 'A new code ends the old one.', gap: 'Two codes opened one door.', remember: 'One door, one code.' });
const noteLines = '- You: Kept the old code.\n- Right: A new code ends the old one.\n- Gap: Two codes opened one door.\n- Remember: One door, one code.\n';
const section = (points: Point[]) => `#### Points\n\n${points.map(item => `- ${item.result} \`${item.id}\`: ${item.evidence}`).join('\n')}\n`;

/** One round of an invented history; `notes` left out means it was recorded before mistake notes. */
function round(number: number, date: string, points: Point[], notes?: MistakeNote[], reflection?: string) {
  const missed = notes && missedInRound(points, date, 3), passed = points.every(item => item.result === 'mastered');
  return renderEntry({ date, round: number, passed, nextReview: '2026-12-30', criteria: [{ id: 'points_answered', met: passed, evidence: 'e' }], reflection,
    details: section(points) + (missed?.length ? '\n' + renderMistakes(missed, notes!) : '') });
}
const redo = (date: string, target: string, result: Result, submission?: string) => renderRedo({ date, target, minutes: 4, result, evidence: '2 of 2 fixed checks met', submission,
  ...(result === 'mastered' ? {} : { mistakes: renderMistakes(missedInRedo([{ id: target, result }], date, 3), [note(target)]) }) });
const [a, b] = ['reserve-a-locker', 'expired-pickup-code'] as const;

describe('the format of mistake notes and redos', () => {
  it('writes a round with the heading of each state, and a missing note as a heading alone', () => {
    expect(round(1, '2026-11-14', [point(a, 'weak'), point(b, 'partial'), point('door-left-open', 'mastered')], [note(a)])).toContain(
      `#### Mistakes\n\n##### \`${a}\` · wrong · redo 2026-11-17\n\n${noteLines}\n##### \`${b}\` · partly right · first next time\n`);
    expect(round(1, '2026-11-14', [point(a, 'weak'), point(b, 'weak')], [])).toContain(
      `#### Mistakes\n\n##### \`${a}\` · wrong · first next time\n\n##### \`${b}\` · wrong · first next time\n`);
    expect(round(1, '2026-11-14', [point(a, 'mastered')], [])).not.toContain('Mistakes');
  });

  it('writes a redo as its own record', () => {
    expect(redo('2026-11-17', a, 'mastered', 'A small scenario.')).toBe(`\n\n### 2026-11-17 · Redo ${a}\n\n**Right** · 4 min · stage and next review unchanged\n\n#### Redo result\n\n- mastered \`${a}\`: 2 of 2 fixed checks met\n\n#### Submission\n\nA small scenario.\n`);
    expect(redo('2026-11-17', a, 'weak')).toContain(`**Wrong** · 4 min · stage and next review unchanged\n\n#### Redo result\n\n- weak \`${a}\`: 2 of 2 fixed checks met\n\n#### Mistakes\n\n##### \`${a}\` · wrong · redo 2026-11-20\n\n${noteLines}`);
    expect(redo('2026-11-17', a, 'partial')).toContain(`##### \`${a}\` · partly right · first next time\n`);
  });

  it('reads rounds and redos back in order, and a redo ends the text of the round before it', () => {
    const body = '# T\n\n## Practice history\n' + round(1, '2026-11-14', [point(a, 'weak'), point(b, 'mastered')], [note(a)], 'Mine.') + redo('2026-11-17', a, 'mastered') + round(2, '2026-11-17', [point(b, 'mastered')], []);
    expect(parseRecords(body, 1)).toMatchObject([{ round: 1, unmet: ['points_answered'] }, { target: a, date: '2026-11-17', minutes: 4 }, { round: 2, passed: true }]);
    expect(parseHistory(body, 1).map(entry => entry.round)).toEqual([1, 2]);
    expect(holdsReflection(parseHistory(body, 1)[0]!, 'Mine.')).toBe(true);
  });

  it('reads a criterion that is only recorded as neither met nor unmet', () => {
    const body = round(1, '2026-11-14', [point(a, 'mastered')], []).replace('- Met `points_answered`', '- Recorded `within_time_limit`: 23 of 20 minutes\n- Met `points_answered`');
    expect(parseHistory(body)).toMatchObject([{ passed: true, unmet: [] }]);
  });

  it('refuses records whose dates go back', () => {
    expect(() => parseRecords(round(1, '2026-11-14', [point(a, 'weak')], []) + redo('2026-11-13', a, 'mastered'), 1)).toThrow('invalid_practice_history');
  });
});

describe('the state of a point', () => {
  const state = (...entries: string[]) => openPoints(parseRecords(entries.join(''), entries.filter(entry => entry.includes(' · Redo ')).length));
  const wrong = round(1, '2026-11-14', [point(a, 'weak'), point(b, 'mastered')], [note(a)]);

  it.each<[string, string[], object[]]>([
    ['one wrong point has a date', [wrong], [{ id: a, state: 'wrong', due: '2026-11-17' }]],
    ['all wrong points have none', [round(1, '2026-11-14', [point(a, 'weak'), point(b, 'weak')], [])], [{ id: a, state: 'wrong' }, { id: b, state: 'wrong' }]],
    ['one wrong and one partly right', [round(1, '2026-11-14', [point(a, 'weak'), point(b, 'partial')], [])], [{ id: a, state: 'wrong', due: '2026-11-17' }, { id: b, state: 'partly right' }]],
    ['a right redo closes it', [wrong, redo('2026-11-17', a, 'mastered')], []],
    ['a partly right redo takes the date away', [wrong, redo('2026-11-17', a, 'partial')], [{ id: a, state: 'partly right' }]],
    ['a wrong redo moves the date', [wrong, redo('2026-11-18', a, 'weak')], [{ id: a, state: 'wrong', due: '2026-11-21' }]],
    ['a later round closes it', [wrong, round(2, '2026-11-15', [point(a, 'mastered')], [])], []],
    ['a round that did not ask it leaves it open', [wrong, round(2, '2026-11-15', [point(b, 'mastered')], [])], [{ id: a, state: 'wrong', due: '2026-11-17' }]],
    ['records older than the notes open nothing', [round(1, '2026-11-14', [point(a, 'weak'), point(b, 'partial')]), round(2, '2026-11-15', [point(a, 'partial')])], []],
    ['a miss recorded without notes changes nothing', [wrong, round(2, '2026-11-15', [point(a, 'partial')])], [{ id: a, state: 'wrong', due: '2026-11-17' }]],
    ['a legacy record holds only learner text', [`\n### 2026-11-13 · Round 1\n\n**assisted** · x\n\n${section([point(a, 'weak')])}\n${renderMistakes(missedInRound([point(a, 'weak')], today, 3), [])}`], []],
  ])('%s', (_name, entries, expected) => { expect(state(...entries)).toEqual(expected); });

  it('never comes from learner text', () => {
    const copied = `${section([point(b, 'weak')])}\n${renderMistakes([{ id: b, state: 'wrong', due: '2026-11-17' }], [note(b)])}`;
    expect(state(round(1, '2026-11-14', [point(a, 'mastered')], [], copied))).toEqual([]);
    expect(state(wrong, redo('2026-11-17', a, 'mastered', copied))).toEqual([]);
  });
});

describe('learner text that looks like a redo', () => {
  const copied = `Notes:${redo('2026-11-14', a, 'mastered')}`;

  it('is not read as one in a record older than every redo', () => {
    const old = round(1, '2026-11-14', [point(a, 'weak'), point(b, 'mastered')], [note(a)], copied);
    expect(parseRecords(old, 0)).toMatchObject([{ round: 1 }]);
    expect(openPoints(parseRecords(old, 0))).toMatchObject([{ id: a, state: 'wrong' }]);
    expect(parseRecords(old + redo('2026-11-18', b, 'partial'), 1)).toMatchObject([{ round: 1 }, { target: b }]);
  });

  it('is escaped in later records and still counts as the same reflection', () => {
    const escaped = escapeRedos(copied), body = round(1, '2026-11-14', [point(a, 'weak')], [], escaped) + redo('2026-11-17', a, 'mastered', copied);
    expect(escaped).toBe(copied.replace('### ', '\\### '));
    expect(parseRecords(body, 2)).toMatchObject([{ round: 1 }, { target: a, date: '2026-11-17' }]);
    expect(holdsReflection(parseHistory(body, 1)[0]!, copied)).toBe(true);
    expect(holdsReflection(parseHistory(body, 1)[0]!, 'Notes:')).toBe(false);
  });

  it.each(['### 2026-11-14 · Redo lease', '### 2026-11-14 · Round 2\n\n**Passed** · x', 'Text ### 2026-11-14 · Redo lease\n\n**Right** · x'])('leaves %j as it is', text => {
    expect(escapeRedos(text)).toBe(text);
  });
});

const item = 'sdb-parcel-lockers', setting = { after_days: 3, minutes: 5, domains: ['sd-blocks'] };
/** Every call gets its own service, as every request does. `redoSetting` undefined leaves the manifest as it is today. */
function setup(redoSetting?: unknown) {
  const store = new VaultStore(), time = { now: clock().getTime() }, signal = new AbortController().signal, original = store.text(practiceModule)!;
  const set = (value?: unknown) => {
    const { metadata, body } = parseFrontmatter(original)!;
    store.set(practiceModule, value === undefined ? original : `---\n${stringify({ ...metadata, redo: value })}---\n${body}`);
  };
  set(redoSetting);
  const settings = runtimeSettings({ prefix, practice: { enabled: true, writesEnabled: true, timeZone: 'Australia/Brisbane' } });
  const practice = () => new Practice(store, index, settings, signal, { writer: store, now: () => new Date(time.now) });
  const finish = (input: CloseoutInput) => practice().finishRound(finishRoundSchema.parse({ topic: input.topic, attempt: input.attempt }));
  const record = async (input: CloseoutInput) => {
    await practice().add(input.topic);
    return practice().record(recordReviewSchema.parse({ ...input.attempt, id: input.topic.id, revision: store.revision(itemPath(item)) }));
  };
  const card = async (input: CloseoutInput) => {
    const closeout = () => new Closeout(practice(), new CloseoutDrafts(new PracticeNotes(store, prefix, signal, settings.limits.practiceNoteBytes, store)), signal, () => time.now);
    const { preview_id } = await closeout().preview(closeoutPreviewSchema(2_000_000).parse(input));
    let status = await closeout().commit({ preview_id });
    while (status.state === 'partial') status = await closeout().commit({ preview_id });
    return status;
  };
  const points = async () => ((await practice().review(item)) as unknown as { block: { points: Record<string, unknown>[] } }).block.points;
  return { store, time, set, practice, finish, record, card, points, text: () => store.text(itemPath(item))!, metadata: () => parseFrontmatter(store.text(itemPath(item))!)!.metadata };
}
const attempt = (points: Point[], change: Partial<NonNullable<CloseoutInput['attempt']>> = {}) => {
  const input = blockRound(undefined, points.every(entry => entry.result === 'mastered') ? [] : ['points_answered'], { canvas_unavailable: true });
  return { ...input, attempt: { ...input.attempt!, ...change, points }, message: { ...input.message, results: points.map(({ id, result }) => ({ name: id, result })) } };
};
const oneWrong = [point(a, 'weak'), point(b, 'mastered')];

describe('a round of a module with redos', () => {
  it('saves the notes and the open points in the same write, from the text flow, a review and the card', async () => {
    const input = attempt([point(a, 'weak'), point(b, 'partial'), point('door-left-open', 'mastered')], { mistakes: [note(a)], reflection: 'Mine.' });
    const envs = [setup(setting), setup(setting), setup(setting)] as const;
    await envs[0].finish(input); await envs[1].record(input); expect(await envs[2].card(input)).toMatchObject({ state: 'saved' });
    for (const env of envs) {
      expect(env.metadata()).toMatchObject({ review_count: 1, attempt_ids: ['round-1'], open_points: [{ id: a, state: 'wrong', due: '2026-11-17' }, { id: b, state: 'partly right' }] });
      expect(env.metadata()).not.toHaveProperty('redo_ids');
      expect(env.text()).toContain(`door-left-open\n\n#### Mistakes\n\n##### \`${a}\` · wrong · redo 2026-11-17\n\n${noteLines}\n##### \`${b}\` · partly right · first next time\n\n#### My reflection\n\nMine.\n`);
      expect(env.store.writes.filter(path => path === itemPath(item))).toHaveLength(2);
    }
    expect(envs[1].text()).toBe(envs[0].text());
  });

  it('returns the state of each point with the review, and the setting with the workflow', async () => {
    const env = setup(setting); await env.finish(attempt([...oneWrong, point('door-left-open', 'partial')]));
    expect(Object.fromEntries((await env.points()).map(({ id, open }) => [id, open]))).toEqual({ [a]: { state: 'wrong', redo: '2026-11-17' }, [b]: null, 'door-left-open': { state: 'partly right', redo: null }, 'unasked-full-lockers': null });
    expect(await env.practice().review(item)).not.toHaveProperty('open_points');
    for (const domain of ['sd-blocks', undefined] as const) expect(await env.practice().workflow(domain)).toMatchObject({ redo: { 'sd-blocks': { after_days: 3, minutes: 5 } } });
    expect(await env.practice().workflow('algorithm')).not.toHaveProperty('redo');
  });

  it('removes the property once nothing is open', async () => {
    const env = setup(setting); await env.finish(attempt(oneWrong));
    await env.finish(attempt([point(a, 'mastered')], { attempt_id: 'round-2' }));
    expect(env.metadata()).not.toHaveProperty('open_points');
  });

  it('refuses a note for a point that was not missed, before any write', async () => {
    const env = setup(setting);
    for (const mistakes of [[note(b)], [note(a), note(a)], [note('nothing')]]) {
      for (const call of [env.finish, env.card]) await expect(call(attempt(oneWrong, { mistakes }))).rejects.toMatchObject({ code: 'mistakes_mismatch', guidance: expect.stringContaining(`In this round: ${a}.`) as string });
    }
    expect(env.store.writes).toEqual([]);
  });

  it('keeps a recorded round as it is when it is sent again with other notes', async () => {
    const env = setup(setting); await env.finish(attempt(oneWrong, { mistakes: [note(a)] }));
    const saved = env.text(); await env.finish(attempt(oneWrong, { mistakes: [] })); expect(env.text()).toBe(saved);
  });

  it('does not list a point that left the block', async () => {
    const env = setup(setting); await env.finish(attempt(oneWrong));
    env.store.set(`${design}Blocks.md`, env.store.text(`${design}Blocks.md`)!.replace(`- ${a}:`, '- renamed-point:'));
    await env.finish(attempt([point(b, 'partial')], { attempt_id: 'round-2' }));
    expect(env.metadata()).toMatchObject({ open_points: [{ id: b, state: 'partly right' }] });
  });

  it('goes on from the saved copy when the history cannot be read back, and survives a broken copy', async () => {
    const env = setup(setting); await env.finish(attempt(oneWrong));
    env.store.set(itemPath(item), env.text().replace('· Round 1', '· Round 7'));
    await env.finish(attempt([point(b, 'partial')], { attempt_id: 'round-2' }));
    expect(env.metadata()).toMatchObject({ open_points: [{ id: a, state: 'wrong', due: '2026-11-17' }, { id: b, state: 'partly right' }] });
    const broken = setup(setting); await broken.finish(attempt(oneWrong));
    broken.store.set(itemPath(item), broken.text().replace('state: wrong', 'state: 7'));
    expect((await broken.points()).find(({ id }) => id === a)).toMatchObject({ open: { state: 'wrong', redo: '2026-11-17' } });
  });

  it('escapes learner text that looks like a redo and still recognises it on the card', async () => {
    const reflection = `Notes:${redo(today, a, 'mastered')}`.trimEnd(), env = setup(setting);
    await env.finish(attempt(oneWrong, { reflection }));
    expect(env.text()).toContain(`\\### ${today} · Redo ${a}`);
    expect(await env.practice().recordHoldsReflection(item, 'round-1', reflection)).toBe(true);
  });

  it.each([null, {}, { ...setting, after_days: 0 }, { ...setting, minutes: 1.5 }, { ...setting, domains: 'sd-blocks' }, { ...setting, extra: 1 }])('refuses the setting %j', async value => {
    await expect(setup(value).practice().workflow('sd-blocks')).rejects.toMatchObject({ code: 'invalid_practice_config' });
  });
});

/** The note this round left before the server knew redos. */
const GOLDEN = `---
id: sdb-parcel-lockers
domain: sd-blocks
title: Parcel Lockers
status: active
prompt: Draw the handover.
concept_ids: []
review_count: 1
stage: 0
last_review: 2026-11-14
next_review: 2026-11-15
attempt_ids:
  - round-1
last_result: failed
unmet_criteria:
  - points_answered
attempt_sessions:
  round-1: standalone
---
# Parcel Lockers

## Practice history


### 2026-11-14 · Round 1

**Failed** · Next review 2026-11-15

#### Pass criteria

- Met \`no_substantive_help\`: Private evidence for no_substantive_help
- Met \`within_time_limit\`: Private evidence for within_time_limit
- Not met \`points_answered\`: Private evidence for points_answered

#### Points

- weak \`reserve-a-locker\`: Judged reserve-a-locker
- partial \`expired-pickup-code\`: Judged expired-pickup-code

#### My reflection

Mine.

### 2026-11-14 · Redo reserve-a-locker

**Right** · 4 min · stage and next review unchanged

#### Redo result

- mastered \`reserve-a-locker\`: 2 of 2 fixed checks met
`;

describe('a module without redos', () => {
  const input = attempt([point(a, 'weak'), point(b, 'partial')], { reflection: `Mine.${redo(today, a, 'mastered')}`.trimEnd() });

  it.each([['no setting', undefined], ['a setting for another module', { ...setting, domains: ['algorithm'] }]])('writes and returns the same with %s, and ignores mistakes', async (_name, value) => {
    const env = setup(value), plain = setup();
    const results = [await env.finish({ ...input, attempt: { ...input.attempt, mistakes: [note(a), note('nothing')] } }), await plain.finish(input)];
    expect(results[0]).toEqual(results[1]); expect(env.text()).toBe(plain.text());
    expect(env.text()).not.toMatch(/Mistakes|open_points|redo_ids|\\###/u);
    expect(await env.practice().review(item)).toEqual(await plain.practice().review(item)); expect(JSON.stringify(await env.points())).not.toContain('"open"');
    expect(await env.practice().workflow('sd-blocks')).toEqual(await plain.practice().workflow('sd-blocks')); expect(await env.practice().workflow('sd-blocks')).not.toHaveProperty('redo');
  });

  it('writes exactly the record it wrote before redos existed', async () => {
    const env = setup(); await env.finish(input);
    expect(env.text()).toBe(GOLDEN);
  });

  it('still closes a point once the setting is gone, and opens none', async () => {
    const env = setup(setting); await env.finish(attempt([...oneWrong, point('door-left-open', 'partial')]));
    env.set();
    await env.finish(attempt([point(a, 'mastered'), point(b, 'weak')], { attempt_id: 'round-2' }));
    expect(env.metadata()).toMatchObject({ open_points: [{ id: 'door-left-open', state: 'partly right' }] }); expect(env.text().match(/#### Mistakes/gu)).toHaveLength(1);
  });
});
