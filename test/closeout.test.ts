import { describe, expect, it } from 'vitest';
import { Closeout } from '../src/closeout.js';
import { CloseoutDrafts } from '../src/closeout-drafts.js';
import type { CloseoutInput } from '../src/closeout-schema.js';
import { closeoutPreviewSchema } from '../src/closeout-schema.js';
import { NoteError } from '../src/paths.js';
import { Practice } from '../src/practice.js';
import { PracticeNotes } from '../src/practice-note.js';
import { parseFrontmatter } from '../src/frontmatter.js';
import { migrateReview } from '../src/review-migration.js';
import { algorithm, algorithmRound, blockRound, clock, design, designRound, index, itemPath, practiceModule, prefix, progressPath, reviewCanvas, scene, sessionCanvas, today, ungradedRound, VaultStore } from './closeout-fixtures.js';
import { runtimeSettings } from './runtime-fixtures.js';
import { KEEP_STAGE, rule, STEP_BACK, withOnFail } from './schedule-fixtures.js';

const settings = runtimeSettings({ prefix, practice: { enabled: true, writesEnabled: true, timeZone: 'Australia/Brisbane' } });

/** Every call gets its own service, as every request does. */
function setup(store = new VaultStore()) {
  const time = { now: clock().getTime() };
  const service = (signal = new AbortController().signal) => {
    const practice = new Practice(store, index, settings, signal, { writer: store, now: () => new Date(time.now) });
    const drafts = new CloseoutDrafts(new PracticeNotes(store, prefix, signal, settings.limits.practiceNoteBytes, store));
    return { practice, closeout: new Closeout(practice, drafts, signal, () => time.now) };
  };
  const stage = async (path: string, text?: string) => ({ path, revision: null, snapshot: (await service().practice.stageCanvas(path, scene(text))).snapshot });
  const preview = (input: CloseoutInput) => service().closeout.preview(closeoutPreviewSchema(2_000_000).parse(input));
  const commit = (preview_id: string, verdict?: 'accepted' | 'not_accepted', signal?: AbortSignal) => service(signal).closeout.commit({ preview_id, verdict });
  const status = (preview_id: string) => service().closeout.status({ preview_id });
  const saveAll = async (preview_id: string, verdict?: 'accepted') => {
    let result = await commit(preview_id, verdict);
    for (let turn = 0; turn < 10 && result.state === 'partial' && !result.failed; turn++) result = await commit(preview_id);
    return result;
  };
  const item = (id: string) => parseFrontmatter(store.text(itemPath(id))!)!;
  /** Writes since the last call, without the previews themselves. */
  const written = () => { const paths = store.writes.filter(path => !path.includes('.canvas-reviews/')); store.writes = []; return paths; };
  const draft = () => [...store.files].find(([key]) => key.includes('.canvas-reviews/closeout/'))![1];
  return { store, time, service, stage, preview, commit, status, saveAll, item, written, draft };
}
const blockItem = 'sdb-parcel-lockers', card = `${algorithm}Patterns/Sliding Window.md`, log = `${algorithm}Log/${today}.md`;

describe('closeout preview', () => {
  it('works out the result and date, names every file and writes no note', async () => {
    const env = setup(), before = new Map(env.store.files);
    const canvas = await env.stage(reviewCanvas);
    const result = await env.preview(blockRound(canvas, ['points_answered']));
    expect(result.card).toMatchObject({ heading: 'fail', title: 'Parcel Lockers', schedule: { state: 'next', next_review: '2026-11-15' },
      criteria: [{ text: 'No help', met: true }, { text: 'Time 18/20 min', met: true }, { met: false }],
      files: [{ key: 'canvas', label: 'Review canvas', change: 'new' }, { key: 'record', label: 'Review record', change: 'new' }], buttons: { save: 'Save', reflection: true, changes: true, finish: false } });
    expect(result.status).toEqual({ state: 'ready', saved: [], recorded: false });
    expect(result.closing_message).toMatch(/^### ❌ FAIL · Parcel Lockers · next review 2026-11-15\n/u);
    expect(result.closing_message).toContain('**📝 To save**: Review canvas (new), Review record (new)');
    expect(env.written()).toEqual([]);
    for (const [path, text] of before) expect(env.store.files.get(path)).toBe(text);
  });

  it('never names what was not asked, before or in the preview of a recorded round', async () => {
    const env = setup(), canvas = await env.stage(reviewCanvas), input = blockRound(canvas);
    const first = await env.preview(input);
    expect(JSON.stringify([first, await env.status(first.preview_id)])).not.toMatch(/unasked|secret|coverage/iu);
    const design = await env.preview(designRound(env.store, await env.stage(sessionCanvas)));
    expect(JSON.stringify([design, await env.status(design.preview_id), await env.commit(design.preview_id)])).not.toMatch(/unasked|secret|coverage/iu);
    await env.saveAll(first.preview_id);
    expect(JSON.stringify(await env.preview(input))).not.toMatch(/unasked|secret|coverage/iu);
    expect(JSON.stringify((await env.status(first.preview_id)).block_signals ?? [])).not.toMatch(/unasked/u);
  });

  it.each<[string, (env: ReturnType<typeof setup>) => Promise<CloseoutInput>, string]>([
    ['both kinds of round', async env => ({ ...blockRound(await env.stage(reviewCanvas)), ungraded: { attempt_id: 'round-1' } }), 'provide_attempt_or_ungraded'],
    ['a block round without word of its canvas', async () => blockRound(undefined), 'canvas_required'],
    ['points that differ from the shown results', async env => blockRound(await env.stage(reviewCanvas), [], { message: { results: [{ name: 'One', result: 'weak' }, { name: 'Two', result: 'mastered' }] } }), 'results_mismatch'],
    ['a graded point that was not assessed', async env => blockRound(await env.stage(reviewCanvas), [], { message: { results: [{ name: 'One', result: 'not_assessed' }] } }), 'results_mismatch'],
    ['a criterion without its text', async env => blockRound(await env.stage(reviewCanvas), [], { message: { criteria: [] } }), 'criteria_mismatch'],
    ['a hidden best solution after a pass', async env => designRound(env.store, await env.stage(sessionCanvas), [], { message: { best_solution: { markdown: 'x', shown: false } } }), 'best_solution_must_be_shown'],
    ['a hidden best solution of a block', async env => blockRound(await env.stage(reviewCanvas), ['points_answered'], { message: { best_solution: { markdown: 'x', shown: false } } }), 'best_solution_must_be_shown'],
    ['no best solution', async env => blockRound(await env.stage(reviewCanvas), [], { message: { best_solution: undefined } }), 'best_solution_required'],
    ['a passing algorithm without a verdict', async env => algorithmRound(env.store, undefined), 'verdict_mismatch'],
    ['a verdict that cannot change a fail', async env => algorithmRound(env.store, 'awaiting', ['no_substantive_help']), 'verdict_mismatch'],
    ['a primer without the taught criterion', async env => blockRound(await env.stage(reviewCanvas), [], { primer: true }), 'primer_mismatch'],
    ['an ungraded round with every point assessed', async env => ungradedRound(await env.stage(reviewCanvas), { message: { results: [{ name: 'One', result: 'mastered' }] } }), 'ungraded_round_mismatch'],
    ['an unknown point', async env => blockRound(await env.stage(reviewCanvas), [], { attempt: { points: [{ id: 'nothing', result: 'mastered', evidence: 'e' }, { id: 'door-left-open', result: 'mastered', evidence: 'e' }] } }), 'block_points_mismatch'],
    ['a future date', async env => blockRound(await env.stage(reviewCanvas), [], { attempt: { completed_on: '2026-11-15' } }), 'review_date_is_in_future'],
    ['a stale note revision', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: card, revision: '"old"', edits: [{ old: 'a', replacement: 'b' }] }] }), 'revision_conflict'],
    ['an edit without its anchor', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: card, revision: env.store.revision(card), edits: [{ old: 'missing', replacement: 'b' }] }] }), 'edit_anchor_not_unique'],
    ['a new note over an existing one', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: card, content: 'other' }] }), 'note_already_exists'],
    ['a note that is both new and updated', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: card, content: 'x', revision: 'y' }] }), 'invalid_note_change'],
    ['one file twice', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: log, content: 'x' }, { path: log, content: 'y' }] }), 'duplicate_path'],
    ['a note of another domain', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: `${design}Patterns/A.md`, content: 'x' }] }), 'invalid_path'],
    ['the review record as a note', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: itemPath('longest-tram-ride'), content: 'x' }] }), 'invalid_path'],
    ['a path outside practice', async env => algorithmRound(env.store, 'accepted', [], { notes: [{ path: `${algorithm}AGENTS.md`, content: 'x' }] }), 'invalid_path'],
    ['a canvas reviewed again', async env => { const canvas = await env.stage(reviewCanvas); await env.stage(reviewCanvas, 'Newer'); return blockRound(canvas); }, 'canvas_review_superseded'],
    ['a session note that closes itself', async env => designRound(env.store, await env.stage(sessionCanvas), [], { notes: [{ path: progressPath, revision: env.store.revision(progressPath), edits: [{ old: 'system-design/wip', replacement: 'system-design/done' }] }] }), 'use_practice_finish_round'],
  ])('refuses %s and stores nothing', async (_name, input, code) => {
    const env = setup(), value = await input(env);
    await expect(env.preview(value)).rejects.toMatchObject({ code });
    expect([...env.store.files.keys()].some(key => key.includes('closeout/'))).toBe(false);
  });
});

describe('closeout save', () => {
  it('saves a System Design round in order, one step per call, exactly as previewed', async () => {
    const env = setup();
    env.store.set(itemPath('sdb-offline-copies'), `---\nid: sdb-offline-copies\ndomain: sd-blocks\ntitle: Offline Copies\nstatus: active\nprompt: p\nreview_count: 1\nstage: 3\nlast_review: 2026-11-01\nnext_review: 2026-12-20\nattempt_ids: [x]\n---\n`);
    const input = designRound(env.store, await env.stage(sessionCanvas)), { preview_id, card: shown } = await env.preview(input);
    expect(shown.files.map(file => file.label)).toEqual(['Canvas', 'Progress note', 'Pattern card: Versioned Files', 'Review record', 'Session and profile']);
    expect(shown.buttons.save).toBe('Save & continue');
    const steps = [];
    for (let turn = 0; turn < 5; turn++) { const result = await env.commit(preview_id); steps.push([result.state, result.saved.at(-1), env.written()]); }
    expect(steps.map(([state, key]) => [state, key])).toEqual([['partial', 'canvas'], ['partial', 'note-1'], ['partial', 'note-2'], ['partial', 'record'], ['saved', 'complete']]);
    expect(steps[0]![2]).toEqual([sessionCanvas]); expect(steps[1]![2]).toEqual([progressPath]); expect(steps[2]![2]).toEqual([`${design}Patterns/Versioned Files.md`]);
    expect(steps[3]![2]).toContain(itemPath('museum-audio-guide')); expect(steps[4]![2]).toContain(`${design}Profile.md`);
    const session = env.store.text(progressPath)!;
    expect(session).toContain('- Private learning'); expect(session).toContain('system-design/done'); expect(session).not.toContain('confirmed_registration');
    const { metadata, body } = env.item('museum-audio-guide');
    expect(metadata).toMatchObject({ review_count: 1, stage: 1, next_review: '2026-11-15', attempt_ids: ['museum-1'] });
    expect(body).toContain('Fix next time:\n- Give each recording a new name.\n\nBest solution:\n\nPrivate best solution');
    const status = await env.status(preview_id);
    expect(status).toMatchObject({ state: 'saved', recorded: true, block_signals: [{ block: 'offline-copies', result: 'pulled_forward' }], result: { passed: true, round: 1, next_review: '2026-11-15', completed_on: today, coverage: { status: 'ready' } } });
    const { coverage } = status.result as unknown as { coverage: { tables: { kind: string; covered: number; total: number }[] } };
    expect(coverage.tables).toMatchObject([{ kind: 'deep_dives', covered: 1, total: 2 }, { kind: 'core_blocks', covered: 1, total: 1 }]);
  });

  it('gives the same record as practice_finish_round', async () => {
    const card = setup(), text = setup(), input = blockRound(await card.stage(reviewCanvas), ['points_answered']);
    await card.saveAll((await card.preview(input)).preview_id);
    await text.service().practice.finishRound({ topic: input.topic, attempt: { ...input.attempt!, observations: 'Fix next time:\n- Cancel the old code when creating the new one.\n\nBest solution:\n\n' + input.message.best_solution!.markdown } });
    expect(card.store.text(itemPath(blockItem))).toBe(text.store.text(itemPath(blockItem)));
  });

  it.each([['canvas', reviewCanvas], ['record', itemPath(blockItem)]])('stops at a failed %s, says what is missing and continues with only that', async (key, path) => {
    const env = setup(), { preview_id } = await env.preview(blockRound(await env.stage(reviewCanvas)));
    env.store.beforePut = target => { if (target === path) throw new NoteError('note_unavailable'); };
    let result = await env.commit(preview_id);
    if (key === 'record') { expect(result).toMatchObject({ state: 'partial', saved: ['canvas'] }); result = await env.commit(preview_id); }
    expect(result).toMatchObject({ saved: key === 'record' ? ['canvas'] : [], recorded: false, failed: { key, code: 'note_unavailable', retry: true } });
    expect(env.store.text(itemPath(blockItem))).toBeUndefined();
    env.store.beforePut = undefined; env.written(); env.time.now += 24 * 60 * 60 * 1000;
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' });
    expect(env.written().includes(reviewCanvas)).toBe(key === 'canvas');
    // The retry a day later keeps the day the round ended.
    expect(env.item(blockItem).metadata).toMatchObject({ review_count: 1, last_review: today, attempt_ids: ['round-1'] });
  });

  it.each(['canvas', 'note', 'record', 'receipt'])('counts a %s write whose answer was lost as saved, without writing it again', async lost => {
    const env = setup(), input = lost === 'note' ? algorithmRound(env.store, 'accepted') : blockRound(await env.stage(reviewCanvas));
    const { preview_id } = await env.preview(input);
    const target = { canvas: reviewCanvas, note: card, record: itemPath(blockItem), receipt: 'closeout/' }[lost]!;
    const controller = new AbortController(); let writes = 0;
    env.store.afterPut = path => {
      if (!path.includes(target) || ++writes < (lost === 'receipt' || lost === 'record' ? 2 : 1)) return;
      env.store.afterPut = undefined; controller.abort(); throw new NoteError('timeout');
    };
    let result = await env.commit(preview_id, undefined, controller.signal);
    if (lost === 'record') result = await env.commit(preview_id, undefined, controller.signal);
    expect(result.failed).toMatchObject({ code: 'timeout', retry: true });
    env.written();
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' });
    if (lost !== 'receipt') expect(env.written()).not.toContain(target);
    expect(env.item(input.topic.id).metadata).toMatchObject({ review_count: 1 });
  });

  it('records once when Save is clicked twice at the same time', async () => {
    for (const domain of ['block', 'design', 'algorithm'] as const) {
      const env = setup();
      const input = domain === 'block' ? blockRound(await env.stage(reviewCanvas)) : domain === 'design' ? designRound(env.store, await env.stage(sessionCanvas)) : algorithmRound(env.store, 'awaiting');
      const { preview_id } = await env.preview(input), verdict = domain === 'algorithm' ? 'accepted' as const : undefined;
      const click = async () => {
        let result = await env.commit(preview_id, verdict);
        for (let turn = 0; turn < 20 && result.state !== 'saved'; turn++) { expect(result.failed?.retry ?? true).toBe(true); result = await env.commit(preview_id, verdict); }
        return result.state;
      };
      expect(await Promise.all([click(), click(), click()])).toEqual(['saved', 'saved', 'saved']);
      expect(env.item(input.topic.id).metadata).toMatchObject({ review_count: 1, attempt_ids: [input.attempt!.attempt_id] });
      expect(await env.commit(preview_id)).toMatchObject({ state: 'saved', result: { round: 1 } });
      expect(env.item(input.topic.id).metadata.review_count).toBe(1);
    }
  });

  it('leaves an edit made elsewhere untouched and carries saved files into the new preview', async () => {
    const env = setup(), input = algorithmRound(env.store, 'accepted', [], {});
    input.notes.reverse();
    const { preview_id } = await env.preview(input);
    expect(await env.commit(preview_id)).toMatchObject({ saved: ['note-1'] });
    const edited = env.store.text(card)! + '\nMy own line\n'; env.store.set(card, edited);
    expect(await env.commit(preview_id)).toMatchObject({ state: 'partial', saved: ['note-1'], failed: { key: 'note-2', code: 'revision_conflict', retry: false } });
    expect(env.store.text(card)).toBe(edited); expect(env.store.text(itemPath('longest-tram-ride'))).toBeUndefined();
    const updated = { ...input, notes: [input.notes[0]!, { ...input.notes[1]!, revision: env.store.revision(card) }] };
    await expect(env.preview(updated)).rejects.toMatchObject({ code: 'closeout_saving' });
    env.time.now += 16_000;
    const next = await env.preview(updated);
    expect(next.status).toMatchObject({ state: 'partial', saved: ['note-1'] });
    expect(await env.commit(preview_id)).toMatchObject({ state: 'replaced' }); expect(await env.status(preview_id)).toMatchObject({ state: 'replaced' });
    env.written();
    expect(await env.saveAll(next.preview_id)).toMatchObject({ state: 'saved' });
    expect(env.written()).not.toContain(log); expect(env.store.text(card)).toContain('My own line');
  });

  it('ends the earlier preview when a new one is made, and none can overlap a running save', async () => {
    const env = setup(), canvas = await env.stage(reviewCanvas), first = await env.preview(blockRound(canvas)), second = await env.preview(blockRound(canvas, ['points_answered']));
    expect(await env.commit(first.preview_id)).toMatchObject({ state: 'replaced', saved: [] }); expect(env.written()).toEqual([]);
    let during: unknown;
    env.store.beforePut = async path => { if (path === reviewCanvas) { env.store.beforePut = undefined; during = await env.preview(blockRound(canvas)).catch(error => error.code); } };
    await env.commit(second.preview_id);
    expect(during).toBe('closeout_saving');
    expect(await env.saveAll(second.preview_id)).toMatchObject({ state: 'saved' });
    expect(env.item(blockItem).metadata).toMatchObject({ last_result: 'failed' });
  });

  it('refuses a result or date that changed since the preview', async () => {
    const env = setup(), { preview_id } = await env.preview(blockRound(await env.stage(reviewCanvas)));
    const other = blockRound(undefined, [], { attempt: { attempt_id: 'other' } });
    await env.service().practice.finishRound({ topic: other.topic, attempt: other.attempt! });
    env.written();
    expect(await env.commit(preview_id)).toMatchObject({ state: 'outdated', saved: [] });
    expect(env.written()).toEqual([]); expect(env.item(blockItem).metadata).toMatchObject({ review_count: 1 });
  });

  it('refuses a changed outcome also when it changes just before the record', async () => {
    const env = setup(), { preview_id } = await env.preview(blockRound(await env.stage(reviewCanvas)));
    await env.commit(preview_id);
    const other = blockRound(undefined, [], { attempt: { attempt_id: 'other' } }).attempt!, topic = blockRound(undefined).topic;
    const service = env.service(), expected = (await service.practice.expectedRound(topic, blockRound(undefined).attempt!)).outcome;
    await env.service().practice.finishRound({ topic, attempt: other });
    await expect(service.practice.recordRound({ topic, attempt: blockRound(undefined).attempt! }, expected)).rejects.toMatchObject({ code: 'round_outcome_changed' });
    expect(env.item(blockItem).metadata).toMatchObject({ review_count: 1 });
  });

  it('keeps an unsaved preview for 7 days, but always finishes a save that has started', async () => {
    const week = 7 * 24 * 60 * 60 * 1000 + 1;
    const idle = setup(), unsaved = await idle.preview(blockRound(await idle.stage(reviewCanvas)));
    idle.time.now += week;
    expect(await idle.commit(unsaved.preview_id)).toMatchObject({ state: 'expired' }); expect(idle.written()).toEqual([]);
    const begun = setup(), started = await begun.preview(blockRound(await begun.stage(reviewCanvas)));
    await begun.commit(started.preview_id); begun.time.now += week;
    expect(await begun.saveAll(started.preview_id)).toMatchObject({ state: 'saved' });
    expect(begun.item(blockItem).metadata).toMatchObject({ last_review: today });
  });

  it('does not record again a round that was saved in chat meanwhile', async () => {
    const env = setup(), input = blockRound(await env.stage(reviewCanvas)), { preview_id } = await env.preview(input);
    await env.service().practice.finishRound({ topic: input.topic, attempt: input.attempt! });
    expect(await env.status(preview_id)).toMatchObject({ state: 'ready', recorded: true });
    const record = env.store.text(itemPath(blockItem));
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' });
    expect(env.store.text(itemPath(blockItem))).toBe(record);
    expect(await env.preview(input)).toMatchObject({ status: { state: 'saved', recorded: true } });
  });

  it('keeps only a receipt after the save', async () => {
    const env = setup(), { preview_id } = await env.preview(designRound(env.store, await env.stage(sessionCanvas)));
    expect(env.draft()).toContain('Private');
    await env.saveAll(preview_id);
    expect(env.draft()).not.toMatch(/Private|Museum Audio|Fix|recording/u);
    expect([...env.store.files.keys()].find(key => key.includes('closeout/'))).toMatch(/closeout\/[a-f0-9]{64}\.md$/u);
  });
});

describe('closeout rules', () => {
  it('saves an Algorithm attempt only with the Accepted verdict', async () => {
    const env = setup(), result = await env.preview(algorithmRound(env.store, 'awaiting', [], { continues: true }));
    expect(result.card).toMatchObject({ heading: 'pending', buttons: { save: 'Accepted - save & continue', not_accepted: true, show_solution: false }, best_solution: { show: 'after_save' } });
    expect(result.closing_message).toContain('⏳ PASS once Accepted'); expect(result.closing_message).not.toContain('return best');
    await expect(env.commit(result.preview_id)).rejects.toMatchObject({ code: 'verdict_required' });
    expect(env.written()).toEqual([]);
    expect(await env.saveAll(result.preview_id, 'accepted')).toMatchObject({ state: 'saved' });
    const { body } = env.item('longest-tram-ride');
    expect(body).toContain('Best solution shown after saving'); expect(body).toContain('The learner reported Accepted when saving.'); expect(body).not.toContain('return best');
  });

  it('needs no verdict for the missing files of an attempt that is already recorded', async () => {
    const env = setup(), input = algorithmRound(env.store, 'awaiting');
    await env.service().practice.finishRound({ topic: input.topic, attempt: input.attempt! });
    const record = env.store.text(itemPath('longest-tram-ride')), result = await env.preview(input);
    expect(result.card).toMatchObject({ heading: 'pass', buttons: { save: 'Save', not_accepted: false, reflection: false } });
    // The record is never rewritten, so a reflection that comes too late must not look saved.
    expect((await env.preview({ ...input, attempt: { ...input.attempt!, reflection: 'Too late' } })).card.files.at(-1)).toEqual({ key: 'record', label: 'Review record', change: 'updated' });
    expect(await env.saveAll((await env.preview(input)).preview_id)).toMatchObject({ state: 'saved' });
    expect(env.store.text(card)).toContain('Longest Tram Ride'); expect(env.store.text(itemPath('longest-tram-ride'))).toBe(record);
  });

  it('cannot be rejected once it was recorded in chat, and then saves the rest without a verdict', async () => {
    const env = setup(), input = algorithmRound(env.store, 'awaiting'), { preview_id } = await env.preview(input);
    await env.service().practice.finishRound({ topic: input.topic, attempt: input.attempt! });
    const record = env.store.text(itemPath('longest-tram-ride'));
    await expect(env.commit(preview_id, 'not_accepted')).rejects.toMatchObject({ code: 'attempt_already_recorded' });
    expect(await env.status(preview_id)).toMatchObject({ state: 'ready', recorded: true });
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' });
    expect(env.store.text(itemPath('longest-tram-ride'))).toBe(record);
  });

  it('closes a preview the judge did not accept, so an old card cannot save it', async () => {
    const env = setup(), { preview_id } = await env.preview(algorithmRound(env.store, 'awaiting'));
    expect(await env.commit(preview_id, 'not_accepted')).toMatchObject({ state: 'closed' });
    expect(await env.commit(preview_id, 'accepted')).toMatchObject({ state: 'closed' }); expect(await env.status(preview_id)).toMatchObject({ state: 'closed' });
    expect(env.written()).toEqual([]);
    expect(await env.preview(algorithmRound(env.store, 'accepted'))).toMatchObject({ status: { state: 'ready' } });
  });

  it.each([[false, 'Best solution not viewed'], [true, 'return best']])('records whether a held-back solution was opened: %s', async (opened, text) => {
    const env = setup(), result = await env.preview(algorithmRound(env.store, undefined, ['tests_pass']));
    expect(result.card).toMatchObject({ heading: 'fail', best_solution: { show: 'on_request' }, buttons: { show_solution: true } });
    expect(result.closing_message).not.toContain('return best');
    await env.saveAll(opened ? result.solution_preview_id! : result.preview_id);
    expect(env.item('longest-tram-ride').body).toContain(text);
    // Both ids stay good for looking at the saved round.
    expect(await env.status(result.preview_id)).toMatchObject({ state: 'saved' }); expect(await env.status(result.solution_preview_id!)).toMatchObject({ state: 'saved' });
  });

  it('saves only the canvas of a round that cannot be graded', async () => {
    const env = setup(), result = await env.preview(ungradedRound(await env.stage(reviewCanvas)));
    expect(result.card).toMatchObject({ heading: 'not_graded', schedule: { state: 'unchanged', next_review: null }, criteria: [], best_solution: null,
      buttons: { save: 'Save canvas', reflection: false, changes: false, finish: true } });
    expect(await env.saveAll(result.preview_id)).toMatchObject({ state: 'saved', recorded: false });
    expect(env.written()).toEqual([reviewCanvas]); expect((await env.status(result.preview_id)).result).toBeUndefined();
    const without = await env.preview(ungradedRound(undefined, { canvas_unavailable: true }));
    expect(without.card.buttons).toMatchObject({ save: null, finish: true });
  });

  it('shows a primer as learned, and a missing canvas as a record only', async () => {
    const env = setup(), result = await env.preview(blockRound(undefined, ['no_substantive_help'], { primer: true, canvas_unavailable: true, continues: true }));
    expect(result.card).toMatchObject({ heading: 'learned', criteria: [{ text: 'Taught in this session', met: null }], buttons: { save: 'Save record & continue' }, files: [{ key: 'record' }] });
    expect(result.closing_message).not.toContain('❌'); expect(result.closing_message).toContain('no canvas');
    expect(await env.saveAll(result.preview_id)).toMatchObject({ state: 'saved' });
  });

  it('places a familiar block, once', async () => {
    const env = setup(), input = blockRound(await env.stage(reviewCanvas), [], { attempt: { placement: true } }), result = await env.preview(input);
    expect(result.card.schedule).toEqual({ state: 'next', next_review: '2026-11-28' });
    await env.saveAll(result.preview_id);
    expect(env.item(blockItem).metadata).toMatchObject({ stage: 4, next_review: '2026-11-28' });
    await expect(env.preview(blockRound(undefined, [], { canvas_unavailable: true, attempt: { attempt_id: 'round-2', placement: true } }))).rejects.toMatchObject({ code: 'placement_requires_first_attempt' });
  });

  it('offers no record for an archived item, and says when a pass archives one', async () => {
    const env = setup(), note = (status: string, next: string | null) => env.store.set(itemPath(blockItem), `---\nid: ${blockItem}\ndomain: sd-blocks\ntitle: Parcel Lockers\nstatus: ${status}\nprompt: p\nreview_count: 5\nstage: 5\nlast_review: 2026-10-01\nnext_review: ${next}\nattempt_ids: []\n---\n`);
    note('active', '2026-11-14');
    expect((await env.preview(blockRound(await env.stage(reviewCanvas)))).card).toMatchObject({ schedule: { state: 'archives', next_review: null } });
    note('archived', null);
    const result = await env.preview(blockRound(await env.stage(reviewCanvas)));
    expect(result.card).toMatchObject({ schedule: { state: 'archived' }, files: [{ key: 'canvas' }], buttons: { save: 'Save', reflection: false } });
    const record = env.store.text(itemPath(blockItem));
    expect(await env.saveAll(result.preview_id)).toMatchObject({ state: 'saved', recorded: false });
    expect(env.store.text(itemPath(blockItem))).toBe(record);
    expect((await env.preview(blockRound(undefined, [], { canvas_unavailable: true, attempt: { attempt_id: 'round-2' } }))).card.buttons.save).toBeNull();
  });

});

describe('the learner\'s reflection', () => {
  const words = '  First **line**, <b>not bold</b> | 🧭\n\n- a list line\n```\n### Not a heading\n````\n#### Feedback\nlast line  ';
  const round = async (env: ReturnType<typeof setup>, reflection?: string) => blockRound(await env.stage(reviewCanvas), [], { attempt: { reflection } });
  /** The same attempt saved by the text flow. */
  const inChat = ({ topic, attempt }: CloseoutInput, reflection?: string) => ({ topic, attempt: { ...attempt!, reflection, observations: 'Saved in chat' } });

  it('is shown exactly as it is recorded, before the save and after it', async () => {
    const env = setup(), result = await env.preview(await round(env, words));
    expect(result.card).toMatchObject({ reflection: words }); expect(result.card.files.at(-1)!.label).toBe('Review record with your reflection');
    expect(await env.saveAll(result.preview_id)).not.toHaveProperty('reflection_differs');
    expect(env.item(blockItem).body).toContain(`\n#### My reflection\n\n${result.card.reflection}\n\n#### Feedback\n`);
    // The receipt that stays holds no word of it.
    expect(env.draft()).not.toMatch(/reflection|First|list line/u); expect(JSON.stringify(await env.status(result.preview_id))).not.toMatch(/First|list line/u);
  });

  it('stands above the files in the text, in a fence that none of its lines can close', async () => {
    const env = setup(), { closing_message } = await env.preview(await round(env, words));
    expect(closing_message).toContain(`\n\n**💭 Your reflection**\n\n\`\`\`\`\`text\n${words}\n\`\`\`\`\`\n\n**📝 To save**: `);
    expect((await env.preview(await round(env, 'One line.'))).closing_message).toContain('\n\n```text\nOne line.\n```\n\n**📝 To save**');
  });

  it('is left out when there is none, or when it will not be recorded', async () => {
    const env = setup(), none = await env.preview(await round(env));
    expect(none.card.reflection).toBeNull(); expect(none.closing_message).not.toContain('reflection');
    expect((await env.preview(ungradedRound(await env.stage(reviewCanvas)))).card.reflection).toBeNull();
    env.store.set(itemPath(blockItem), `---\nid: ${blockItem}\ndomain: sd-blocks\ntitle: Parcel Lockers\nstatus: archived\nprompt: p\nstage: 5\nreview_count: 0\nnext_review: null\nlast_review: null\n---\n`);
    const archived = await env.preview(await round(env, words));
    expect(archived.card).toMatchObject({ schedule: { state: 'archived' }, reflection: null }); expect(archived.closing_message).not.toContain('First');
  });

  it.each<[string, string | undefined, boolean]>([['the same words', words, false], ['other words', 'Something else', true], ['more words', `${words}\nand more`, true], ['none', undefined, true]])('tells an open card when chat recorded the attempt with %s', async (_name, recorded, differs) => {
    const env = setup(), input = await round(env, words), { preview_id } = await env.preview(input);
    await env.service().practice.finishRound(inChat(input, recorded));
    const seen = { recorded: true, ...(differs ? { reflection_differs: true } : {}) }, hidden = (status: object) => 'reflection_differs' in status;
    const open = await env.status(preview_id); expect(open).toMatchObject(seen); expect(hidden(open)).toBe(differs);
    // From the first file on, and for good once everything is saved.
    const first = await env.commit(preview_id); expect(first).toMatchObject({ saved: ['canvas'] }); expect(hidden(first)).toBe(differs);
    await env.saveAll(preview_id);
    const saved = await env.status(preview_id); expect(saved).toMatchObject({ state: 'saved', ...seen }); expect(hidden(saved)).toBe(differs);
    // A new preview of the recorded attempt shows only what its record holds.
    const again = await env.preview({ ...input, canvas: undefined, canvas_unavailable: true });
    expect(again.card.reflection).toBe(differs ? null : words); expect(again.card.files.at(-1)!.label).toBe(differs ? 'Review record' : 'Review record with your reflection');
  });

  it('stays shown when the answer to the write of the record was lost', async () => {
    const env = setup(), { preview_id } = await env.preview(await round(env, words)); let lost = false;
    env.store.afterPut = path => { if (!lost && path === itemPath(blockItem) && env.store.text(path)!.includes('My reflection')) { lost = true; throw new NoteError('note_unavailable'); } };
    await env.commit(preview_id); expect(await env.commit(preview_id)).toMatchObject({ failed: { key: 'record', retry: true } });
    const saved = await env.saveAll(preview_id); expect(lost).toBe(true); expect(saved).toMatchObject({ state: 'saved' }); expect(saved).not.toHaveProperty('reflection_differs');
  });

  it('hides it when the history of a record made in chat cannot be read back', async () => {
    const env = setup(), input = await round(env, words), { preview_id } = await env.preview(input);
    await env.service().practice.finishRound(inChat(input, words));
    env.store.set(itemPath(blockItem), env.store.text(itemPath(blockItem))!.replace('\u00b7 Round 1', '\u00b7 Round 7'));
    expect(await env.status(preview_id)).toMatchObject({ recorded: true, reflection_differs: true });
  });

  it('saves a preview that was stored before the card could show it', async () => {
    const env = setup(), { preview_id } = await env.preview(await round(env, words)), key = [...env.store.files.keys()].find(name => name.includes('canvas-reviews/closeout/'))!;
    const old = JSON.parse(env.store.files.get(key)!) as { content: { card: { reflection?: string } } }; delete old.content.card.reflection; env.store.files.set(key, JSON.stringify(old));
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' }); expect(env.item(blockItem).body).toContain(words);
  });
});

describe('review progress after the save', () => {
  const module = practiceModule, steps = [1, 3, 7, 14, 30];
  const note = (status: string, stage: number, next: string | null) => `---\nid: ${blockItem}\ndomain: sd-blocks\ntitle: Parcel Lockers\nstatus: ${status}\nprompt: p\nreview_count: 1\nstage: ${stage}\nlast_review: 2026-10-01\nnext_review: ${next}\nattempt_ids: [earlier]\n---\n## Practice history\n\n\n### 2026-10-01 \u00b7 Round 1\n\n**independent** \u00b7 Next review 2026-11-20\n`;
  const saved = async (env: ReturnType<typeof setup>, input: CloseoutInput) => { const { preview_id } = await env.preview(input); await env.saveAll(preview_id); return env.status(preview_id); };

  it.each<[string, number | null, string[], object, { stage: number; retry?: boolean; placed?: boolean; archived?: boolean }]>([
    ['a first pass', null, [], {}, { stage: 1 }],
    ['an early pass, which counts like any other', 2, [], {}, { stage: 3 }],
    ['a fail that steps back', 4, ['points_answered'], {}, { stage: 3, retry: true }],
    ['a fail that stays before the first step', null, ['points_answered'], {}, { stage: 0, retry: true }],
    ['a passed placement', null, [], { placement: true }, { stage: 4, placed: true }],
    ['a pass that archives the item', 5, [], {}, { stage: 5, archived: true }],
  ])('tells the step after %s', async (_name, stage, unmet, attempt, expected) => {
    const env = setup(); if (stage !== null) env.store.set(itemPath(blockItem), note('active', stage, '2026-11-20'));
    const status = await saved(env, blockRound(await env.stage(reviewCanvas), unmet, { attempt }));
    expect(status).toMatchObject({ state: 'saved', result: { stage: expected.stage } });
    expect(status.progress).toEqual({ steps, archived: false, retry: false, placed: false, next_pass: expected.archived ? null : 'moves_up', ...expected });
  });

  it('tells it without a result for an item that was archived already, and for a round that is not graded', async () => {
    const archived = setup(); archived.store.set(itemPath(blockItem), note('archived', 5, null));
    const extra = await saved(archived, blockRound(await archived.stage(reviewCanvas)));
    expect(extra).toMatchObject({ state: 'saved', recorded: false, progress: { stage: 5, archived: true } }); expect(extra).not.toHaveProperty('result');
    const ungraded = setup(); ungraded.store.set(itemPath(blockItem), note('active', 2, '2026-11-20'));
    expect(await saved(ungraded, ungradedRound(await ungraded.stage(reviewCanvas)))).toMatchObject({ state: 'saved', progress: { stage: 2, retry: false } });
    const unknown = setup();
    expect(await saved(unknown, ungradedRound(await unknown.stage(reviewCanvas)))).not.toHaveProperty('progress');
  });

  it('takes the steps from the schedule as it is now, and never shows them before the save', async () => {
    const env = setup(), { preview_id, ...preview } = await env.preview(blockRound(await env.stage(reviewCanvas)));
    expect(preview.status).not.toHaveProperty('progress'); expect(await env.status(preview_id)).not.toHaveProperty('progress');
    expect(await env.commit(preview_id)).not.toHaveProperty('progress');
    await env.saveAll(preview_id);
    env.store.set(module, env.store.text(module)!.replace('intervals: [1, 3, 7, 14, 30]', 'intervals: [2, 5, 14]'));
    expect(await env.status(preview_id)).toMatchObject({ progress: { steps: [2, 5, 14], stage: 1 } });
  });

  it.each([['fails', (): Promise<never> => Promise.reject(new NoteError('note_unavailable'))], ['never answers', () => new Promise<never>(() => {})]])('keeps the saved result when reading the schedule %s', async (_name, failure) => {
    const env = setup(), { preview_id } = await env.preview(blockRound(await env.stage(reviewCanvas)));
    await env.saveAll(preview_id);
    const read = env.store.read.bind(env.store);
    env.store.read = (key, ...rest) => key.endsWith(module) ? failure() : read(key, ...rest);
    const status = await env.status(preview_id);
    expect(status).toMatchObject({ state: 'saved', result: { round: 1, coverage: { status: 'ready' } } }); expect(status).not.toHaveProperty('progress');
  });
});

describe('the card and the record over several rounds', () => {
  const DAY = 24 * 60 * 60 * 1000, steps = [1, 3, 7, 14, 30], wait = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;
  const on = (env: ReturnType<typeof setup>, settings: typeof KEEP_STAGE) => env.store.set(practiceModule, withOnFail(env.store.text(practiceModule)!, settings));
  const settings = { 'keeps its stage': KEEP_STAGE, 'steps back': STEP_BACK };
  /** Saves one round per letter from the card, each on the day it is due: P passes, F fails and L is a primer. */
  async function play(env: ReturnType<typeof setup>, results: string) {
    const seen = [];
    for (const letter of results) {
      const before = env.store.text(itemPath(blockItem)) ? env.item(blockItem).metadata : undefined, count = Number(before?.review_count ?? 0), date = String(before?.next_review ?? today);
      env.time.now = Date.parse(`${date}T02:00:00Z`);
      const change = { canvas_unavailable: true, attempt: { attempt_id: `round-${count + 1}`, completed_on: date } };
      const preview = await env.preview(blockRound(undefined, { P: [], F: ['points_answered'], L: ['no_substantive_help'] }[letter], letter === 'L' ? { ...change, primer: true } : change));
      await env.saveAll(preview.preview_id);
      const { metadata } = env.item(blockItem), { progress, result } = await env.status(preview.preview_id), archived = metadata.status === 'archived';
      // What the card showed before the save, what is recorded and what it shows after the save are one and the same.
      expect(preview.card.schedule).toMatchObject({ state: archived ? 'archives' : 'next', next_review: metadata.next_review });
      expect(preview.closing_message.split('\n')[0]).toContain(archived ? 'this pass archives it' : `next review ${String(metadata.next_review)}`);
      expect(result).toMatchObject({ passed: letter === 'P', stage: metadata.stage, next_review: metadata.next_review, status: metadata.status, coverage: { status: 'ready' } });
      expect(progress).toMatchObject({ stage: metadata.stage, archived, retry: letter !== 'P' });
      seen.push({ stage: metadata.stage, wait: archived ? 'archived' : wait(date, String(metadata.next_review)), note: preview.card.schedule.note, text: preview.closing_message, next_pass: progress!.next_pass });
    }
    return seen;
  }

  describe.each(Object.entries(settings))('where a fail %s', (_name, onFail) => {
    it.each([0, 1, 2, 3, 4, 5].flatMap(stage => ['P', 'F', 'FF', 'FP', 'FPP', 'FFPP', 'FPFPP'].map(then => 'P'.repeat(stage) + then)).concat('LP', 'LFPP'))('agree after %s, and a replay gives the same', async results => {
      const env = setup(); on(env, onFail);
      // No round follows the one that archives the item.
      const played = []; for (const letter of results) { played.push(...await play(env, letter)); if (env.item(blockItem).metadata.status === 'archived') break; }
      for (const [index, round] of played.entries()) {
        const passed = results[index] === 'P', before = played[index - 1], promised = index ? before!.next_pass : 'moves_up';
        if (passed) expect({ moves_up: round.stage === Number(before?.stage ?? 0) + 1, repeats: round.stage === 5 && round.wait === 30 && before?.stage === 5, archives: round.wait === 'archived' }).toMatchObject({ [promised!]: true });
        else expect(round.wait).toBe(onFail === STEP_BACK ? 1 : Math.min(3, steps[Math.max(Number(round.stage), 1) - 1]!));
        // Only a pass that repeats the last step says why it does not archive.
        expect(round.note !== undefined).toBe(passed && promised === 'repeats'); expect(round.text.includes('repeats the last step')).toBe(round.note !== undefined);
      }
      const { row } = migrateReview(blockItem, env.store.text(itemPath(blockItem))!, { schedule: rule(onFail), placementStages: { 'sd-blocks': 4 },
        criteria: { algorithm: [], 'system-design': [], 'sd-blocks': [] } });
      expect(row).toMatchObject({ changed: false }); expect(row.error).toBeUndefined(); expect(row.entries.map(entry => entry.stage)).toEqual(played.map(round => round.stage));
    });
  });

  it('repeats the last step once after a fail there, and says so in the preview, the text and the saved card', async () => {
    const env = setup(); on(env, KEEP_STAGE);
    const played = await play(env, 'PPPPPFP');
    expect(played.slice(-3).map(({ stage, wait, next_pass }) => [stage, wait, next_pass])).toEqual([[5, 30, 'archives'], [5, 3, 'repeats'], [5, 30, 'archives']]);
    expect(played.at(-1)!.text.split('\n\n').slice(0, 2)).toEqual([expect.stringMatching(/^### \u2705 PASS \u00b7 Parcel Lockers \u00b7 next review \d{4}-\d\d-\d\d$/u),
      'The round before this one failed, so this pass repeats the last step. The next pass archives the item.']);
    expect(env.item(blockItem).metadata).toMatchObject({ status: 'active', stage: 5 }); expect(env.item(blockItem).metadata).not.toHaveProperty('archived_on');
    expect(await play(env, 'P')).toMatchObject([{ stage: 5, wait: 'archived', next_pass: null }]);
  });

  it('goes on after a fail from before the settings changed, and finds the result of an old item in its history', async () => {
    const env = setup(); await play(env, 'PPPPPF'); expect(env.item(blockItem).metadata).toMatchObject({ stage: 4 });
    on(env, KEEP_STAGE);
    expect((await play(env, 'PP')).map(({ stage, wait, note }) => [stage, wait, note])).toEqual([[5, 30, undefined], [5, 'archived', undefined]]);
    const old = setup(); on(old, KEEP_STAGE); await play(old, 'PPPPPF');
    old.store.set(itemPath(blockItem), old.store.text(itemPath(blockItem))!.replace(/^last_result: .*\n/mu, ''));
    expect(await play(old, 'P')).toMatchObject([{ stage: 5, wait: 30 }]);
  });

  it('retries a failed placement the next day, and places a familiar block as before', async () => {
    for (const [unmet, next_review] of [[['points_answered'], '2026-11-15'], [[], '2026-11-28']] as const) {
      const env = setup(); on(env, KEEP_STAGE);
      const { card, preview_id } = await env.preview(blockRound(undefined, [...unmet], { canvas_unavailable: true, attempt: { placement: true } }));
      await env.saveAll(preview_id);
      expect(card.schedule).toEqual({ state: 'next', next_review }); expect(env.item(blockItem).metadata).toMatchObject({ next_review });
    }
  });

  it('counts an early retry, and schedules the next one from that day', async () => {
    const env = setup(); on(env, KEEP_STAGE); await play(env, 'PPPPPF');
    const { last_review } = env.item(blockItem).metadata, attempt = { attempt_id: 'early', completed_on: String(last_review) };
    env.time.now = Date.parse(`${attempt.completed_on}T05:00:00Z`);
    const { card, preview_id } = await env.preview(blockRound(undefined, [], { canvas_unavailable: true, attempt })); await env.saveAll(preview_id);
    expect(wait(attempt.completed_on, card.schedule.next_review!)).toBe(30); expect(env.item(blockItem).metadata).toMatchObject({ status: 'active', stage: 5, next_review: card.schedule.next_review });
  });

  it('records nothing when the settings change a previewed result, and still saves a preview stored before the card knew the note', async () => {
    const ready = async () => { const env = setup(); on(env, KEEP_STAGE); await play(env, 'PPPPPF'); const date = String(env.item(blockItem).metadata.next_review); env.time.now = Date.parse(`${date}T02:00:00Z`);
      return { env, ...await env.preview(blockRound(undefined, [], { canvas_unavailable: true, attempt: { attempt_id: 'retry', completed_on: date } })) }; };
    const changed = await ready(), record = changed.env.store.text(itemPath(blockItem)); on(changed.env, STEP_BACK);
    expect(await changed.env.commit(changed.preview_id)).toMatchObject({ state: 'outdated', saved: [] }); expect(changed.env.store.text(itemPath(blockItem))).toBe(record);
    const { env, preview_id } = await ready(), key = [...env.store.files.keys()].find(name => name.includes('canvas-reviews/closeout/') && env.store.files.get(name)!.includes(preview_id))!;
    const old = JSON.parse(env.store.files.get(key)!) as { content: { card: { schedule: { note?: string } } } }; expect(old.content.card.schedule.note).toBeDefined(); delete old.content.card.schedule.note;
    env.store.files.set(key, JSON.stringify(old));
    expect(await env.saveAll(preview_id)).toMatchObject({ state: 'saved' }); expect(env.item(blockItem).metadata).toMatchObject({ stage: 5, status: 'active' });
  });
});
