import { createHash } from 'node:crypto';
import LZString from 'lz-string';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import bundle from '../workflows/practice.json' with { type: 'json' };
import reviewAttempts from './fixtures/review-attempts.json' with { type: 'json' };
import stepBackAttempts from './fixtures/review-attempts-step-back.json' with { type: 'json' };
import { parseHistory } from '../src/srs/history.js';
import { Practice, finishRoundSchema, recordReviewSchema, validatePracticeWritePath } from '../src/practice.js';
import { parseObservations, renderProfile, type StoredObservation } from '../src/design-profile.js';
import { NoteError } from '../src/paths.js';
import type { NoteStore, NoteWriter, WriteCondition } from '../src/note-store.js';
import { parseFrontmatter } from '../src/frontmatter.js';
import { reviewSummarySchema } from '../src/practice-schema.js';
import { practiceSkill, registerPracticeTools } from '../src/practice-tools.js';
import type { IndexedReview, ReviewIndex, SessionIndex } from '../src/review-index.js';
import { owner, runtimeSettings } from './runtime-fixtures.js';
import { STEP_BACK, withOnFail } from './schedule-fixtures.js';

const root = 'Vault/';
const items = root + 'Learning/Practice/Review/Items/';
const configPath = root + 'system/modules/practice-review/module.md';
const moduleText = withOnFail(bundle.documents['system/modules/practice-review/module.md'].text, STEP_BACK);
const moduleNote = parseFrontmatter(moduleText)!;
const configuredConsumers = z.record(z.string(), z.record(z.string(), z.unknown())).parse(moduleNote.metadata.consumers);
const configuredLimits = Object.fromEntries(Object.entries(configuredConsumers).map(([domain, consumer]) => [domain, z.number().parse(consumer.time_limit)]));
const mockMinutes = configuredLimits['system-design']!;
/** The module note with the System Design consumer entry changed; null removes the entry. */
function withDesignConsumer(change: Record<string, unknown> | null) {
  const consumers: Record<string, unknown> = { ...configuredConsumers };
  if (change === null) delete consumers['system-design'];
  else consumers['system-design'] = { ...configuredConsumers['system-design'], ...change };
  return `---\n${stringify({ ...moduleNote.metadata, consumers })}---\n${moduleNote.body}`;
}
function withMockMinutes(minutes?: number | string) {
  return withDesignConsumer({ time_limit: minutes });
}

const now = () => new Date('2026-11-14T02:00:00Z');
const settings = (writesEnabled = true) => runtimeSettings({ practice: { enabled: true, writesEnabled, timeZone: 'Australia/Brisbane' } });
const item = { id: 'lc-1071', domain: 'algorithm' as const, title: 'GCD of strings', status: 'active' as const,
  review_count: 0, stage: 0, last_review: null as string | null, next_review: null as string | null };
/** A module's own module.md as imported, with its guard and pass criteria. */
const domainModule = (domain: 'algorithm' | 'system-design' | 'sd-blocks') => bundle.documents[`system/modules/${domain}/module.md`].text;
const sd = root + 'Learning/Practice/System-Design/';
const blockMapPath = sd + 'Blocks.md';
/** Notes the fixture block map links, relative to the System Design folder. */
const blockNotes = ['Design Patterns/Dealing with Contention', 'Key Technologies/Redis', 'Patterns/Key Generation', 'Question Breakdowns/Ticketmaster'];
const blockMapText = `---\ntags: [system-design/blocks]\n---\n# Building blocks\n\nFree text before the first block.\n\n` +
  '## dealing-with-contention\nnote: [[Design Patterns/Dealing with Contention]]\ncards: [[Patterns/Key Generation]]\n' +
  '- conditional-write: Conditional writes guard the contested row\n- pessimistic-lock: Lock scope and duration\n' +
  '- occ: A version column detects conflicts\n- high-contention: Queue or lock when conflicts dominate\n\n' +
  '## redis\nnote: [[Key Technologies/Redis]]\n- cache-aside: Who fills the cache\n- ttl: Expiry and staleness\n- atomic-ops: Atomic counters and scripts\n- hot-keys: Hot key mitigation\n\n' +
  '## Problems\n\n| problem | note | core | uses |\n| --- | --- | --- | --- |\n| ticketmaster | [[Question Breakdowns/Ticketmaster]] | dealing-with-contention | redis |\n';
/** Folders the block map check lists to confirm its links; listing them reads no learner record. */
const blockFolders = [...new Set(blockNotes.map(note => sd + note.slice(0, note.lastIndexOf('/') + 1)))].sort();
const recordLists = (store: PracticeStore) => store.lists.filter(list => !blockFolders.includes(list.prefix));
const disable = (store: PracticeStore, ...domains: string[]) => {
  for (const domain of domains) store.files.set(root + `system/modules/${domain}/module.md`, '---\nenabled: false\n---\n');
};
class PracticeStore implements NoteStore, NoteWriter {
  files = new Map<string, string>([[configPath, moduleText],
    ...(['algorithm', 'system-design', 'sd-blocks'] as const).map(domain => [root + `system/modules/${domain}/module.md`, domainModule(domain)] as [string, string]),
    [blockMapPath, blockMapText], ...blockNotes.map(note => [`${sd}${note}.md`, `# ${note}\n`] as [string, string])]);
  reads: string[] = []; writes: string[] = []; lists: { prefix: string; limit: number }[] = []; serial = 0;
  beforePut?: (key: string) => void;
  tag(key: string) { return '"' + createHash('sha256').update(this.files.get(key) ?? '').digest('hex') + '"'; }
  async list(prefix: string, limit: number, cursor: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted(); this.lists.push({ prefix, limit });
    const matching = [...this.files.keys()].filter(key => key.startsWith(prefix));
    const folders = [...new Set(matching.flatMap(key => {
      const slash = key.indexOf('/', prefix.length);
      return slash < 0 ? [] : [key.slice(0, slash + 1)];
    }))];
    const keys = [...folders, ...matching.filter(key => !key.slice(prefix.length).includes('/'))].sort();
    const start = Number(cursor ?? 0); const page = keys.slice(start, start + limit);
    return { folders: page.filter(key => key.endsWith('/')), notes: page.filter(key => !key.endsWith('/')).map(key => ({ key, size: Buffer.byteLength(this.files.get(key)!) })), next: keys.length > start + limit ? String(start + limit) : undefined };
  }
  async read(key: string, offset: number, length: number, etag: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted(); this.reads.push(key);
    if (!this.files.has(key) || (etag && etag !== this.tag(key))) throw new NoteError('note_unavailable');
    const data = Buffer.from(this.files.get(key)!); return { bytes: data.subarray(offset, offset + length), total: data.length, etag: this.tag(key) };
  }
  async put(key: string, text: string, condition: WriteCondition, signal: AbortSignal) {
    signal.throwIfAborted(); this.beforePut?.(key);
    // Practice saves are always conditional; an unconditional write is a defect.
    if (condition === 'any') throw Error('unconditional practice write');
    if (typeof condition === 'object' ? !this.files.has(key) || this.tag(key) !== condition.revision : this.files.has(key)) throw new NoteError('revision_conflict');
    this.files.set(key, text); this.writes.push(key); return this.tag(key);
  }
}
/** An index built from the fixture notes. snapshot() freezes it to model indexer lag. */
class FileIndex implements ReviewIndex {
  frozen?: IndexedReview[]; queries: string[] = []; failure?: Error;
  constructor(private readonly store: PracticeStore) {}
  sessions: Awaited<ReturnType<SessionIndex['unfinishedSessions']>> = [];
  async pendingFinalizations() { return []; }
  async unfinishedSessions() { return this.sessions; }
  finished: { folder: string; topic: string }[] = [];
  async finishedSessions() { return this.finished; }
  current() {
    return [...this.store.files].filter(([key]) => key.startsWith(items) && !key.slice(items.length).includes('/')).flatMap(([key, text]) => {
      const row = reviewSummarySchema.safeParse(parseFrontmatter(text)?.metadata);
      return row.success ? [{ ...row.data, revision: this.store.tag(key) }] : [];
    });
  }
  snapshot() { this.frozen = this.current(); }
  async activeReviews(domain: string, signal: AbortSignal) {
    signal.throwIfAborted(); this.queries.push(domain);
    if (this.failure) throw this.failure;
    return (this.frozen ?? this.current()).filter(row => row.domain === domain && row.status === 'active');
  }
}
function setup(writes = true) {
  const store = new PracticeStore(), index = new FileIndex(store);
  const practice = new Practice(store, index, settings(writes), AbortSignal.timeout(10000), { now, writer: store });
  return { store, practice, index };
}
const request = { id: item.id, domain: item.domain, title: item.title, prompt: 'Given two strings, find their greatest common divisor.', review_focus: 'Private post-attempt cue' };
const designRequest = { id: 'sysd-url-shortener', domain: 'system-design' as const, title: 'Design a URL shortener',
  prompt: 'Design a service that creates short links and redirects requests. Agree on scale and requirements.', review_focus: 'Compare collision handling after submission.' };
async function seeded() { const env = setup(); await env.practice.add(request); return env; }
/** Every criterion of a module, met unless listed in `unmet`. */
function criteria(domain: 'algorithm' | 'system-design' | 'sd-blocks', unmet: string[] = []) {
  const ids = { algorithm: ['no_substantive_help', 'tests_pass'], 'system-design': ['no_substantive_help', 'within_time_limit', 'all_steps_done', 'core_blocks_partial'],
    'sd-blocks': ['no_substantive_help', 'within_time_limit', 'points_answered'] }[domain];
  return ids.map(id => ({ id, met: !unmet.includes(id), evidence: unmet.includes(id) ? `Missed ${id}.` : `Observed ${id}.` }));
}
function attempt(revision: string, extra: object = {}) { return recordReviewSchema.parse({ id: item.id, revision,
  attempt_id: 'attempt-001', criteria: criteria('algorithm'), reflection: 'I checked string concatenation first.', completed_on: '2026-11-14', ...extra }); }

describe('practice storage behavior', () => {
  it('routes each domain to its own live mapping, time limit and guard', async () => {
    const { store, practice } = setup();
    const workflow = await practice.workflow('system-design');
    expect(workflow).toMatchObject({ selected_domain: 'system-design', time_limits: { 'system-design': mockMinutes } });
    expect(workflow.time_limits).not.toHaveProperty('algorithm');
    expect(workflow.entry).toContain('# System Design practice'); expect(workflow.entry).not.toContain('{{');
    expect(workflow.documents).toContain('.agents/skills/sysd-solve/SKILL.md');
    expect(workflow.documents).not.toContain('.agents/skills/algo-solve/SKILL.md');
    // The guard reads both module notes; the System Design module then reads its own for its roadmap setting, and the plan it names.
    expect(store.reads).toEqual([configPath, root + 'system/modules/system-design/module.md', root + 'system/modules/system-design/module.md',
      root + 'Learning/Plans/SYSD/00_plan.md']);
    const overrideMinutes = mockMinutes > 1 ? mockMinutes - 1 : mockMinutes + 1;
    store.files.set(configPath, withMockMinutes(overrideMinutes));
    await expect(practice.workflow('system-design')).resolves.toMatchObject({ time_limits: { 'system-design': overrideMinutes } });
    const path = 'Learning/Practice/System-Design/Log/2026-11-14.md';
    disable(store, 'algorithm', 'sd-blocks');
    await practice.createNote(path, '# Design log\n');
    await expect(practice.workflow()).resolves.toMatchObject({ status: 'ready', selected_domain: 'system-design' });
    store.files.set(root + 'system/modules/system-design/module.md', '---\nenabled: false\n---\n');
    await expect(practice.designTemplate({ topic: 'URL shortener', short_topic: 'URL-Shortener' })).rejects.toThrow('domain_module_disabled');
    await expect(practice.readNote(path)).rejects.toThrow('domain_module_disabled');
    await expect(practice.add(designRequest)).rejects.toThrow('domain_module_disabled');
    await expect(practice.instruction('.agents/skills/sysd-solve/SKILL.md', 0)).rejects.toThrow('domain_module_disabled');
    expect(store.writes).toEqual([root + path]);
  });
  it('fails closed for a changed or missing System Design mapping without blocking Algorithm', async () => {
    const { store, practice } = setup();
    store.files.set(configPath, moduleText.replace('.agents/skills/sysd-solve/SKILL.md', 'unexpected.md'));
    await expect(practice.workflow('system-design')).rejects.toThrow('mapping_changed');
    await expect(practice.workflow('algorithm')).resolves.toMatchObject({ status: 'ready', selected_domain: 'algorithm' });
    store.files.set(configPath, withMockMinutes());
    await expect(practice.workflow('system-design')).rejects.toThrow('invalid_review_time_limit');
    await expect(practice.workflow('algorithm')).resolves.toMatchObject({ status: 'ready', selected_domain: 'algorithm' });
    store.files.set(configPath, withMockMinutes('invalid'));
    await expect(practice.workflow('system-design')).rejects.toThrow('invalid_review_time_limit');
    await expect(practice.workflow('algorithm')).resolves.toMatchObject({ status: 'ready', selected_domain: 'algorithm' });
    expect(store.writes).toHaveLength(0);
  });
  it('returns one domain\'s complete queue from the index without listing S3', async () => {
    const { store, practice, index } = setup();
    await practice.add(request);
    for (let i = 0; i < 21; i++) await practice.add({ ...designRequest, id: `sysd-${String(i).padStart(2, '0')}` });
    const design = await practice.reviews({ domain: 'system-design' });
    expect(design.complete).toBe(true); expect(design).not.toHaveProperty('nextCursor');
    expect(design.unstarted.map(row => row.id)).toEqual(Array.from({ length: 21 }, (_, i) => `sysd-${String(i).padStart(2, '0')}`));
    expect((await practice.reviews({ domain: 'algorithm' })).unstarted.map(row => row.id)).toEqual([item.id]);
    expect(index.queries).toEqual(['system-design', 'algorithm']); expect(store.lists).toEqual([]);
    store.files.set(root + 'system/modules/system-design/module.md', '---\nenabled: false\n---\n');
    await expect(practice.reviews({ domain: 'system-design' })).rejects.toThrow('domain_module_disabled');
    await expect(practice.review('sysd-00')).rejects.toThrow('domain_module_disabled');
    await expect(practice.record(attempt(store.tag(items + 'sysd-00.md'), { id: 'sysd-00' }))).rejects.toThrow('domain_module_disabled');
  });
  it('returns canonical workflow definitions and honors live module guards', async () => {
    const { store, practice } = setup(); const result = await practice.workflow('algorithm');
    expect(result.domains).toEqual(['algorithm', 'system-design', 'sd-blocks']); expect(result.selected_domain).toBe('algorithm');
    expect(result.source_commit).toBe(bundle.sourceCommit); expect(result.schedule.intervals).toEqual([1, 3, 7, 14, 30]);
    expect(result.pass_criteria.algorithm!.map(criterion => criterion.id)).toEqual(['no_substantive_help', 'tests_pass']);
    for (const path of ['.agents/skills/algo-solve/SKILL.md', '.agents/skills/sysd-solve/SKILL.md', '.agents/skills/sd-blocks/SKILL.md'] as const) {
      let document = await practice.instruction(path, 0);
      let text = document.text;
      while (document.next_offset !== undefined) {
        expect(document.complete).toBe(false);
        document = await practice.instruction(path, document.next_offset); text += document.text;
      }
      expect(document.complete).toBe(true); expect(text).toBe(bundle.documents[path].text);
    }
    expect(store.writes).toHaveLength(0);
    store.files.set(configPath, moduleText.replace('enabled: true', 'enabled: false'));
    await expect(practice.workflow()).rejects.toThrow('practice_module_disabled');
  });
  it('reports a module note without a valid consumers table as invalid configuration', async () => {
    const { store, practice } = setup();
    const legacy: Record<string, unknown> = { ...moduleNote.metadata, practice_flows: {}, review_time_limits: {} };
    delete legacy.consumers;
    store.files.set(configPath, `---\n${stringify(legacy)}---\n${moduleNote.body}`);
    await expect(practice.workflow()).rejects.toThrow('invalid_practice_config');
    await expect(practice.workflow('algorithm')).rejects.toThrow('invalid_practice_config');
    await expect(practice.reviews({ domain: 'algorithm' })).rejects.toThrow('invalid_practice_config');
    expect(store.writes).toEqual([]);
  });
  it('rejects changed mappings and disabled domains before domain actions', async () => {
    const { store, practice } = setup();
    store.files.set(configPath, moduleText.replace('.agents/skills/algo-solve/SKILL.md', 'elsewhere.md'));
    await expect(practice.add(request)).rejects.toThrow('mapping_changed'); expect(store.writes).toHaveLength(0);
    store.files.set(configPath, moduleText); store.files.set(root + 'system/modules/algorithm/module.md', '---\nenabled: false\n---\n');
    await expect(practice.add(request)).rejects.toThrow('domain_module_disabled');
  });
  it('adds a create-only unstarted review, without replacing an existing item', async () => {
    const { store, practice } = setup(); expect(await practice.add(request)).toMatchObject({ created: true, next_review: null, review_count: 0 });
    const first = store.files.get(items + item.id + '.md');
    expect(await practice.add(request)).toMatchObject({ created: false }); expect(store.files.get(items + item.id + '.md')).toBe(first);
    await expect(practice.add({ ...request, title: 'Different object' })).rejects.toThrow('review_id_conflict');
  });
  it('keeps cold prompts free of old solutions, focus and reflections', async () => {
    const { practice } = await seeded(); const prompt = await practice.review(item.id);
    await practice.record(attempt(prompt.revision));
    const cold = await practice.review(item.id); expect(cold).not.toHaveProperty('history');
    expect(JSON.stringify(cold)).not.toContain('Private post-attempt cue'); expect(JSON.stringify(cold)).not.toContain('concatenation');
    expect((await practice.review(item.id, true)).history).toContain('Private post-attempt cue');
  });
  it('preserves the original body and unknown frontmatter while recording exactly once', async () => {
    const { store, practice } = await seeded(); const path = items + item.id + '.md';
    store.files.set(path, store.files.get(path)!.replace('domain: algorithm', 'domain: algorithm\ncustom_field: retained') + '\n历史记录\n');
    const before = await practice.review(item.id), oldBody = store.files.get(path)!.split('---\n').slice(2).join('---\n');
    const payload = attempt(before.revision);
    expect(await practice.record(payload)).toMatchObject({ recorded: true, review_count: 1, next_review: '2026-11-15' });
    const saved = store.files.get(path)!; expect(saved).toContain(oldBody); expect(saved).toContain('custom_field: retained');
    expect(saved).toContain(payload.reflection); expect(saved).toContain('历史记录');
    expect(await practice.record(payload)).toMatchObject({ recorded: false, review_count: 1 }); expect(store.files.get(path)).toBe(saved);
  });
  it('archives a pass at the top stage, records it and removes it from the queue', async () => {
    const { store, practice } = await seeded(); const path = items + item.id + '.md';
    store.files.set(path, store.files.get(path)!.replace('stage: 0', 'stage: 5').replace('review_count: 0', 'review_count: 5')
      .replace('last_review: null', 'last_review: 2026-10-15').replace('next_review: null', 'next_review: 2026-11-14'));
    const prompt = await practice.review(item.id);
    expect(await practice.record(attempt(prompt.revision))).toMatchObject({ recorded: true, passed: true, status: 'archived', next_review: null, stage: 5, review_count: 6 });
    const saved = parse(store.files.get(path)!.split('---\n')[1]!);
    expect(saved).toMatchObject({ status: 'archived', archived_on: '2026-11-14', next_review: null, last_review: '2026-11-14' });
    expect(store.files.get(path)).toContain('**Passed** · Archived');
    await expect(practice.review(item.id)).rejects.toThrow('review_archived');
    const queue = await practice.reviews({ domain: 'algorithm' });
    expect([...queue.overdue, ...queue.today, ...queue.unstarted, ...queue.upcoming]).toHaveLength(0);
  });
  it('rejects a stage above the bundled schedule top without writing', async () => {
    const { store, practice } = await seeded(); const path = items + item.id + '.md';
    store.files.set(path, store.files.get(path)!.replace('stage: 0', 'stage: 6').replace('review_count: 0', 'review_count: 6')
      .replace('last_review: null', 'last_review: 2026-10-15').replace('next_review: null', 'next_review: 2026-11-14'));
    const before = store.files.get(path); const prompt = await practice.review(item.id);
    await expect(practice.record(attempt(prompt.revision))).rejects.toThrow('invalid_review_stage');
    expect(store.files.get(path)).toBe(before);
  });
  it('rejects stale writes and preserves a concurrent Obsidian edit', async () => {
    const { store, practice } = await seeded(); const prompt = await practice.review(item.id);
    store.beforePut = key => { store.files.set(key, store.files.get(key)! + '\nUser edit\n'); store.beforePut = undefined; };
    await expect(practice.record(attempt(prompt.revision))).rejects.toThrow('revision_conflict');
    expect(store.files.get(items + item.id + '.md')).toContain('User edit');
    expect((await practice.review(item.id)).review_count).toBe(0);
  });
  it.each([false, true])('keeps multi-day System Design checkpoints separate from scheduling (existing review: %s)', async existing => {
    const store = new PracticeStore();
    let day = '2026-11-12';
    // Each request can construct a fresh service over persisted notes, like Lambda.
    const session = () => new Practice(store, new FileIndex(store), settings(), AbortSignal.timeout(10000),
      { writer: store, now: () => new Date(day + 'T02:00:00Z') });
    if (existing) {
      day = '2026-11-11';
      await session().add(designRequest);
      const review = await session().review(designRequest.id);
      await session().record(attempt(review.revision, { id: designRequest.id, criteria: criteria('system-design'), completed_on: day }));
      day = '2026-11-12';
    }
    const draft = await session().designTemplate({ topic: 'Design a URL shortener', short_topic: 'URL-Shortener' });
    for (const file of draft.files) await session().createNote(file.path, file.content);
    const reviewPath = items + designRequest.id + '.md', before = store.files.get(reviewPath);
    const progress = draft.files[0]!;
    let previous = 'Start Step 1: Requirements.';
    for (const [date, next] of [['2026-11-13', 'Resume Step 2: Core Entities.'], ['2026-11-14', 'Resume Step 6: Deep Dives.']]) {
      day = date!;
      const checkpoint = await session().readNote(progress.path);
      await session().updateNote(progress.path, checkpoint.revision, [{ old: previous, replacement: next! }]);
      previous = next!;
      expect(store.files.get(root + progress.path)).toContain('started: 2026-11-12');
      expect(store.files.get(reviewPath)).toBe(before);
      if (existing) expect(await session().review(designRequest.id)).toMatchObject({ next_review: '2026-11-12', review_count: 1 });
      else expect([...store.files.keys()].filter(key => key.startsWith(items))).toEqual([]);
    }
    // The round ends on the 14th; confirmation/save happens on the 15th.
    day = '2026-11-15';
    if (!existing) await session().add(designRequest);
    const completed = await session().review(designRequest.id);
    const payload = attempt(completed.revision, { id: designRequest.id, completed_on: '2026-11-14',
      criteria: criteria('system-design'), attempt_id: 'multi-day-design', reflection: 'I separated the redirect path from analytics.' });
    const saved = await session().record(payload);
    expect(saved).toMatchObject({ last_review: '2026-11-14', next_review: existing ? '2026-11-17' : '2026-11-15',
      review_count: existing ? 2 : 1, recorded: true });
    expect(await session().record(payload)).toMatchObject({ recorded: false, next_review: saved.next_review });
  });
  it('records the actual completion date on a later save and rejects future dates', async () => {
    const { practice } = await seeded(); const prompt = await practice.review(item.id);
    expect(await practice.record(attempt(prompt.revision, { completed_on: '2026-11-12' }))).toMatchObject({ last_review: '2026-11-12', next_review: '2026-11-13' });
    await expect(practice.record(attempt((await practice.review(item.id)).revision, { attempt_id: 'future', completed_on: '2026-11-15' }))).rejects.toThrow('future');
  });
  it('confirms due rows against their notes while the index lags a save', async () => {
    const { store, practice, index } = await seeded();
    await practice.add({ ...request, id: 'lc-2000', title: 'Later problem' });
    const later = items + 'lc-2000.md';
    store.files.set(later, store.files.get(later)!.replace('next_review: null', 'next_review: 2026-12-01'));
    index.snapshot();
    const recorded = await practice.record(attempt((await practice.review(item.id)).revision));
    expect(recorded).toMatchObject({ next_review: '2026-11-15' });
    store.reads = [];
    const queue = await practice.reviews({ domain: 'algorithm' });
    // The stale unstarted row is replaced by the saved note; it is not due again.
    expect(queue.unstarted).toEqual([]);
    expect(queue.upcoming.map(row => [row.id, row.next_review])).toEqual([[item.id, '2026-11-15'], ['lc-2000', '2026-12-01']]);
    // Only the unconfirmed row's note is read, besides the module guards.
    expect(store.reads.filter(key => key.startsWith(items))).toEqual([items + item.id + '.md']);
  });
  it('orders due work by date then ID and reports an unavailable index', async () => {
    const { store, practice, index } = setup();
    for (const [id, due] of [['lc-3', '2026-11-14'], ['lc-1', '2026-11-14'], ['lc-2', '2026-11-10'], ['lc-4', null]] as const) {
      await practice.add({ ...request, id });
      if (due) store.files.set(items + id + '.md', store.files.get(items + id + '.md')!.replace('next_review: null', `next_review: ${due}`));
    }
    const queue = await practice.reviews({ domain: 'algorithm' });
    expect(queue.overdue.map(row => row.id)).toEqual(['lc-2']);
    expect(queue.today.map(row => row.id)).toEqual(['lc-1', 'lc-3']);
    expect(queue.unstarted.map(row => row.id)).toEqual(['lc-4']);
    index.failure = Error('ProvisionedThroughputExceededException');
    await expect(practice.reviews({ domain: 'algorithm' })).rejects.toThrow('review_index_unavailable');
  });
  it('keeps cancellation distinct from an unavailable index', async () => {
    const store = new PracticeStore(), index = new FileIndex(store), controller = new AbortController();
    const practice = new Practice(store, index, settings(), controller.signal, { now });
    index.activeReviews = async () => { controller.abort(new Error('client cancelled')); throw controller.signal.reason; };
    await expect(practice.reviews({ domain: 'algorithm' })).rejects.toThrow('client cancelled');
  });
  it('skips other domains in a mixed queue and refuses to read or record their attempts', async () => {
    const { store, practice } = await seeded();
    const algorithmNote = store.files.get(items + item.id + '.md')!;
    for (const domain of ['behavioral']) {
      const id = `other-${domain}`;
      store.files.set(items + id + '.md', algorithmNote.replace('id: lc-1071', `id: ${id}`).replace('domain: algorithm', `domain: ${domain}`));
      await expect(practice.review(id)).rejects.toThrow('unsupported_practice_domain');
      await expect(practice.record(attempt(store.tag(items + id + '.md'), { id }))).rejects.toThrow('unsupported_practice_domain');
    }
    const queue = await practice.reviews({ domain: 'algorithm' });
    expect(queue.complete).toBe(true); expect(queue.unstarted.map(item => item.id)).toEqual([item.id]);
    expect(store.writes).toEqual([items + item.id + '.md']);
  });
  it('discovers every domain without reading learner data or selecting a default', async () => {
    const { store, practice } = setup();
    const workflow = await practice.workflow();
    expect(workflow).toMatchObject({ status: 'overview', availability: 'complete', selected_domain: null,
      available_domains: [{ domain: 'algorithm', label: 'Algorithm' }, { domain: 'system-design', label: 'System Design' }, { domain: 'sd-blocks', label: 'SD Blocks' }],
      unavailable_domains: [], time_limits: { algorithm: configuredLimits.algorithm, 'system-design': mockMinutes, 'sd-blocks': configuredLimits['sd-blocks'] },
      placement_intervals: { 'sd-blocks': 14 }, writes_enabled: true });
    expect([...store.reads].sort()).toEqual([configPath, blockMapPath, ...(['algorithm', 'system-design', 'sd-blocks'] as const).map(domain => root + `system/modules/${domain}/module.md`)].sort());
    expect(store.lists.map(list => list.prefix).sort()).toEqual(blockFolders); expect(store.writes).toEqual([]);
    expect(workflow).not.toHaveProperty('blocks');
    expect(workflow.documents).toContain('.agents/skills/practice/SKILL.md');
    for (const path of ['.agents/skills/sysd-solve/SKILL.md', '.agents/skills/algo-solve/SKILL.md', 'Learning/Practice/Review/Flows/behavioral.md']) {
      expect(workflow.documents).not.toContain(path);
    }
    expect((await practice.instruction('.agents/skills/practice/SKILL.md', 0)).text).toBe(bundle.documents['.agents/skills/practice/SKILL.md'].text);
    await expect(practice.instruction('Learning/Practice/Review/Flows/behavioral.md', 0)).rejects.toThrow('unknown_practice_instruction');
  });
  it.each(['algorithm', 'system-design', 'sd-blocks'] as const)('auto-enters the sole confirmed enabled domain %s', async domain => {
    const { store, practice } = setup();
    const disabled = (['algorithm', 'system-design', 'sd-blocks'] as const).filter(other => other !== domain);
    disable(store, ...disabled);
    expect(await practice.workflow()).toMatchObject({ status: 'ready', availability: 'complete', selected_domain: domain,
      available_domains: [{ domain }], unavailable_domains: disabled.map(other => ({ domain: other, status: 'disabled', reason: 'domain_module_disabled' })) });
    if (domain !== 'sd-blocks') expect(store.lists).toEqual([]);
    expect(store.writes).toEqual([]);
  });
  it.each([
    { name: 'no pass criteria', change: (text: string) => text.replace(/^pass_criteria:\n(?: {2}.*\n)+/mu, '') },
    { name: 'an unknown shared criterion', change: (text: string) => text.replace('  - no_substantive_help\n', '  - no_hints\n') },
    { name: 'a repeated criterion', change: (text: string) => text.replace('  - within_time_limit\n', '  - within_time_limit\n  - within_time_limit\n') },
    { name: 'a criterion without a rule', change: (text: string) => text.replace(/( {2}- id: all_steps_done\n) {4}rule: .*\n/u, '$1') },
  ])('reports a module with $name as unavailable before any domain action', async ({ change }) => {
    const { store, practice } = setup(), path = root + 'system/modules/system-design/module.md';
    const changed = change(domainModule('system-design'));
    expect(changed).not.toBe(domainModule('system-design'));
    store.files.set(path, changed);
    expect(await practice.workflow()).toMatchObject({ availability: 'partial',
      unavailable_domains: [{ domain: 'system-design', status: 'unavailable', reason: 'invalid_pass_criteria' }] });
    await expect(practice.add(designRequest)).rejects.toThrow('invalid_pass_criteria');
    expect(store.writes).toEqual([]);
  });
  it('treats a disabled consumer entry as switched off without reading that module', async () => {
    const { store, practice } = setup();
    store.files.set(configPath, withDesignConsumer({ enabled: false }));
    expect(await practice.workflow()).toMatchObject({ status: 'overview', availability: 'complete', selected_domain: null,
      available_domains: [{ domain: 'algorithm' }, { domain: 'sd-blocks' }],
      unavailable_domains: [{ domain: 'system-design', status: 'disabled', reason: 'consumer_disabled' }] });
    expect(store.reads).not.toContain(root + 'system/modules/system-design/module.md');
    await expect(practice.workflow('system-design')).rejects.toThrow('consumer_disabled');
    await expect(practice.reviews({ domain: 'system-design' })).rejects.toThrow('consumer_disabled');
    expect(store.writes).toEqual([]);
  });
  it.each([
    { guard: undefined, reason: 'note_unavailable' },
    { guard: '# Missing frontmatter', reason: 'invalid_practice_note' },
    { guard: '---\nenabled: [\n---\n', reason: 'invalid_practice_note' },
    { guard: '---\nenabled: "false"\n---\n', reason: 'invalid_domain_module' },
    { guard: '---\nname: module\n---\n', reason: 'invalid_domain_module' },
  ])('keeps unreadable/invalid guard $reason distinct from disabled without auto-entry', async ({ guard, reason }) => {
    const { store, practice } = setup(), path = root + 'system/modules/system-design/module.md';
    if (guard === undefined) store.files.delete(path); else store.files.set(path, guard);
    expect(await practice.workflow()).toMatchObject({ status: 'overview', availability: 'partial', selected_domain: null,
      available_domains: [{ domain: 'algorithm' }, { domain: 'sd-blocks' }], unavailable_domains: [{ domain: 'system-design', status: 'unavailable', reason }] });
    expect(recordLists(store)).toEqual([]); expect(store.writes).toEqual([]);
  });
  it.each([
    { config: moduleText.replace('.agents/skills/sysd-solve/SKILL.md', 'unexpected.md'), reason: 'workflow_mapping_changed_refresh_required' },
    { config: withMockMinutes(), reason: 'invalid_review_time_limit' },
    { config: withDesignConsumer(null), reason: 'consumer_not_registered' },
    { config: withDesignConsumer({ module: 'algorithm' }), reason: 'invalid_consumer_config' },
    { config: withDesignConsumer({ enabled: 'yes' }), reason: 'invalid_consumer_config' },
    { config: withDesignConsumer({ extra: true }), reason: 'invalid_consumer_config' },
  ])('reports invalid mappings and limits as partial: $reason', async ({ config, reason }) => {
    const { store, practice } = setup(); store.files.set(configPath, config);
    expect(await practice.workflow()).toMatchObject({ status: 'overview', availability: 'partial', selected_domain: null,
      unavailable_domains: [{ domain: 'system-design', status: 'unavailable', reason }] });
    await expect(practice.workflow('system-design')).rejects.toThrow(reason);
  });
  it('returns unavailable without queue reads when every domain is disabled or unknown', async () => {
    const { store, practice } = setup();
    disable(store, 'algorithm', 'system-design', 'sd-blocks');
    expect(await practice.workflow()).toMatchObject({ status: 'unavailable', availability: 'complete', selected_domain: null,
      available_domains: [], unavailable_domains: [{ status: 'disabled' }, { status: 'disabled' }, { status: 'disabled' }] });
    store.files.delete(root + 'system/modules/algorithm/module.md');
    expect(await practice.workflow()).toMatchObject({ status: 'unavailable', availability: 'partial', available_domains: [] });
    expect(store.lists).toEqual([]); expect(store.writes).toEqual([]);
  });
  it('reports invalid UTF-8 and storage timeouts as unavailable without masking cancellation', async () => {
    const { store, practice } = setup(), read = store.read.bind(store);
    store.read = async (...args) => args[0].includes('/system-design/')
      ? { bytes: Buffer.from([255]), total: 1, etag: 'revision' } : read(...args);
    expect(await practice.workflow()).toMatchObject({ status: 'overview', availability: 'partial', selected_domain: null,
      unavailable_domains: [{ domain: 'system-design', status: 'unavailable', reason: 'invalid_utf8' }] });
    store.read = async (...args) => { if (args[0].includes('/system-design/')) throw new NoteError('timeout'); return read(...args); };
    expect(await practice.workflow()).toMatchObject({ availability: 'partial', unavailable_domains: [{ reason: 'timeout' }] });
  });
  it('does not turn cancellation or unexpected storage failures into partial availability', async () => {
    const store = new PracticeStore(), controller = new AbortController(), original = store.read.bind(store);
    const practice = new Practice(store, new FileIndex(store), settings(), controller.signal);
    store.read = async (...args) => {
      if (args[0].includes('/algorithm/')) { controller.abort(new Error('cancel discovery')); controller.signal.throwIfAborted(); }
      return original(...args);
    };
    await expect(practice.workflow()).rejects.toThrow('cancel discovery');
    const healthy = setup(), read = healthy.store.read.bind(healthy.store);
    healthy.store.read = async (...args) => { if (args[0].includes('/algorithm/')) throw new Error('unexpected failure'); return read(...args); };
    await expect(healthy.practice.workflow()).rejects.toThrow('unexpected failure');
    expect(recordLists(store)).toEqual([]); expect(recordLists(healthy.store)).toEqual([]);
  });
  it('does not permit private record changes when writes are disabled', async () => {
    const { store, practice } = setup(false); await expect(practice.add(request)).rejects.toThrow('writes_disabled'); expect(store.writes).toHaveLength(0);
  });
  it.each(['system/modules/algorithm/module.md', 'WeRead/a.md', 'Learning/Practice/Algorithm/Patterns/AGENTS.md',
    'Learning/Practice/Algorithm/Patterns/../AGENTS.md', 'Learning/Practice/Review/Items/lc-1.md',
    'Learning/Practice/System-Design/Patterns/Guide.md', 'Learning/Practice/System-Design/Solutions/URL-Shortener/AGENTS.md',
    'Learning/Practice/System-Design/Core Concepts/queues.md', 'Learning/Practice/System-Design/Key Technologies/Redis.md',
    'Learning/Practice/System-Design/Design Patterns/Caching.md', 'Learning/Practice/System-Design/Attachments/diagram.excalidraw.md',
    'Learning/Practice/System-Design/Solutions/progress.md', 'Learning/Practice/System-Design/Solutions/URL-Shortener/nested/progress.md',
    'Learning/Practice/System-Design/Solutions/URL-Shortener/notes.md', 'Learning/Practice/System-Design/Solutions/URL-Shortener/drawing.json.md',
    'Templates/SD Log.md'])('rejects ordinary edits to %s', path => {
    expect(() => validatePracticeWritePath(path)).toThrow();
  });
  it.each(['System-Design/Patterns/Caching.md', 'System-Design/Insights/Read bottleneck.md', 'System-Design/Log/2026-11-14.md',
    'System-Design/Solutions/URL-Shortener-2026-11-14/progress.md', 'System-Design/Solutions/URL-Shortener-2026-11-14/URL-Shortener.excalidraw.md'])('permits conditional data edits to %s', async relative => {
    const { practice } = setup(), path = 'Learning/Practice/' + relative;
    await practice.createNote(path, '# Human note\n');
    const note = await practice.readNote(path);
    await practice.updateNote(path, note.revision, [{ old: '# Human note', replacement: '# Human note\nNew learning' }]);
    expect((await practice.readNote(path)).text).toBe('# Human note\nNew learning\n');
  });
  it('updates only unique anchors and refuses stale or ambiguous note edits', async () => {
    const { store, practice } = setup(); const path = 'Learning/Practice/Algorithm/Log/2026-11-14.md';
    await practice.createNote(path, '# Log\n\nExisting human words.\n'); const read = await practice.readNote(path);
    await practice.updateNote(path, read.revision, [{ old: 'Existing human words.', replacement: 'Existing human words.\nNew observation.' }]);
    expect(store.files.get(root + path)).toContain('Existing human words.');
    await expect(practice.updateNote(path, read.revision, [{ old: '# Log', replacement: '# Wrong' }])).rejects.toThrow('revision_conflict');
    await expect(practice.updateNote(path, (await practice.readNote(path)).revision, [{ old: 'Missing', replacement: 'Wrong' }])).rejects.toThrow('anchor_not_unique');
  });

});

it('offers saved checkpoints on fresh practice entry even with empty queues', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { index, store } = setup();
  const options = settings();
  const handler = createFetchHandler(options, { skills: [practiceSkill(options, index)], store, writer: store, verify: async () => owner });
  const client = new Client({ name: 'resume-practice-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => handler(new Request(input, init)),
    }));
    const enter = async (args = {}) => (await client.callTool({ name: 'practice', arguments: args })).structuredContent;
    const ended = { folder: 'Learning/Practice/System-Design/Solutions/Dropbox-2026-11-23/', topic: 'Dropbox', round_completed_on: '2026-11-23' };
    Object.assign(index, { pendingFinalizations: async () => [ended] });
    expect(await enter()).toMatchObject({ pending_finalizations: [ended], unfinished_sessions: [] });
    expect(await enter({ domain: 'system-design' })).toMatchObject({ pending_finalizations: [ended] });
    expect(await enter({ domain: 'algorithm' })).not.toHaveProperty('pending_finalizations');
    for (const topic of ['Bitly', 'Dropbox']) {
      index.sessions.push({ topic, folder: `Learning/Practice/System-Design/Solutions/${topic}-2026-11-21/`, current_step: 'Data Flow' });
      expect(await enter()).toMatchObject({ unfinished_sessions: [...index.sessions] });
    }
    expect(await enter({ domain: 'algorithm' })).not.toHaveProperty('unfinished_sessions');
    index.unfinishedSessions = async () => { throw Error('index unavailable'); };
    expect(await enter()).toMatchObject({ unfinished_sessions: null });
    expect(store.writes).toEqual([]);
  } finally { await client.close(); }
});

it('rejects a topic that can corrupt Excalidraw Markdown through the real MCP client', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store } = setup(), options = settings();
  const client = new Client({ name: 'system-design-topic-test', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store, verify: async () => owner })(new Request(input, init)),
    }));
    const result = await client.callTool({ name: 'practice_design_template', arguments: {
      topic: 'Design Dropbox\n%%\n## Drawing\n```json\n{}\n```', short_topic: 'Dropbox',
    } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(store.writes).toHaveLength(0);
  } finally { await client.close(); }
});

it('creates, updates and reopens a large editable canvas through MCP', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const path = 'Learning/Practice/System-Design/Solutions/Cache-2026-11-14/Cache.excalidraw.md';
  const handler = createFetchHandler(options, { skills: [practiceSkill(options, index)], store, writer: store,
    verify: async () => owner, verifyScope: async () => owner });
  const client = new Client({ name: 'large-canvas', version: '1' });
  const scene = { type: 'excalidraw', version: 2, elements: Array.from({ length: 11500 }, (_, index) => ({
    id: String(index), type: 'text', x: index, y: index, width: 300, height: 60,
    text: createHash('sha256').update(String(index)).digest('hex'),
  })), appState: {}, files: {} };
  const encode = () => LZString.compressToBase64(JSON.stringify(scene));
  const original = encode();
  expect(original.length).toBeGreaterThan(512 * 1024);
  expect(Buffer.byteLength(JSON.stringify(scene))).toBeGreaterThan(1024 * 1024);
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    const content = '## Drawing\n```compressed-json\n' + original + '\n```\n';
    const create = await client.callTool({ name: 'practice_create_note', arguments: { path, content } });
    expect(create.structuredContent).toMatchObject({ created: true });
    const read = await client.callTool({ name: 'practice_read_note', arguments: { path } });
    expect(read.structuredContent).toMatchObject({ text: content });
    scene.elements[0]!.text = 'Final architecture';
    const update = await client.callTool({ name: 'practice_update_note', arguments: {
      path, revision: (read.structuredContent as { revision: string }).revision, edits: [{ old: original, replacement: encode() }],
    } });
    expect(update.structuredContent).toMatchObject({ updated: true });
    const reopened = await client.callTool({ name: 'practice_design_canvas', arguments: { path } });
    expect(reopened.structuredContent).toMatchObject({ drawing: scene });
  } finally { await client.close(); }
});

it('loads and refreshes a saved canvas through the real MCP client without writes or text-summary reconstruction', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store } = setup(false), options = settings(false);
  const path = 'Learning/Practice/System-Design/Solutions/Cache-2026-11-14/Original-name.excalidraw.md';
  const scene = { type: 'excalidraw', version: 2, elements: [
    { id: 'learner-node', type: 'text', x: 100, y: 200, width: 240, height: 30, text: 'Learner cache design' },
  ], files: {} };
  const putScene = () => store.files.set(root + path, `## Text Elements\nStale summary ^old\n\n%%\n## Drawing\n\`\`\`compressed-json\n${LZString.compressToBase64(JSON.stringify(scene))}\n\`\`\`\n%%\n`);
  putScene();
  const client = new Client({ name: 'system-design-canvas-test', version: '1' }); client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store, verify: async () => owner })(new Request(input, init)),
    }));
    const tool = (await client.listTools()).tools.find(tool => tool.name === 'practice_design_canvas');
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    const workflow = await client.callTool({ name: 'practice', arguments: { domain: 'system-design' } });
    const entry = (workflow.structuredContent as { entry: string }).entry;
    expect(entry).toContain('before the first interview');
    expect(entry).toContain('Before every coaching turn');
    expect(entry).toContain('Review canvas');
    const uri = 'ui://practice/design-canvas-v17.html';
    expect(tool?._meta?.ui).toEqual({ resourceUri: uri });
    const resource = await client.readResource({ uri });
    expect(resource.contents[0]).toMatchObject({ mimeType: 'text/html;profile=mcp-app', text: expect.stringContaining('Review canvas') });
    expect(resource.contents[0]).toMatchObject({ text: expect.stringContaining('aria-label="Elapsed time">00:00</span>') });
    const earlierCanvas = await client.readResource({ uri: 'ui://practice/design-canvas-v1.html' });
    expect(earlierCanvas.contents[0]).toEqual({ ...resource.contents[0], uri: 'ui://practice/design-canvas-v1.html' });
    expect(entry).toContain('not a substitute for');
    const first = await client.callTool({ name: 'practice_design_canvas', arguments: { path } });
    expect(first.structuredContent).toMatchObject({ path, encoding: 'compressed-json', drawing: scene });
    const revision = (first.structuredContent as { revision: string }).revision;
    scene.elements[0]!.text = 'Revised learner cache design'; putScene();
    const latest = await client.callTool({ name: 'practice_design_canvas', arguments: { path } });
    expect(latest.structuredContent).toMatchObject({ drawing: scene });
    expect((latest.structuredContent as { revision: string }).revision).not.toBe(revision);
    for (const denied of ['Learning/Practice/Algorithm/Log/2026-11-14.md', path.replace('Original-name.excalidraw.md', 'progress.md'),
      'Learning/Practice/System-Design/Attachments/Old.excalidraw.md']) {
      expect((await client.callTool({ name: 'practice_design_canvas', arguments: { path: denied } })).isError).toBe(true);
    }
    store.files.set(root + 'system/modules/system-design/module.md', '---\nenabled: false\n---\n');
    expect((await client.callTool({ name: 'practice_design_canvas', arguments: { path } })).isError).toBe(true);
    expect(store.writes).toHaveLength(0);
    expect(store.lists).toHaveLength(0);
  } finally { await client.close(); }
});

it('supports a System Design session and review through the real MCP client without changing Algorithm records', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { AuthError } = await import('../src/auth.js');
  const { store, practice } = await seeded(), options = settings();
  const algorithm = store.files.get(items + item.id + '.md');
  const client = new Client({ name: 'system-design-user-test', version: '1' });
  client.onerror = () => {};
  let writable = false;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store, verify: async () => owner,
        verifyScope: async () => { if (!writable) throw new AuthError(401); return owner; } })(new Request(input, init)),
    }));
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const firstRound = 'e8c1dc3a-7cdd-4c93-a420-16278c975ba1';
    const secondRound = 'e8c1dc3a-7cdd-4c93-a420-16278c975ba2';
    const workflow = await call('practice', { domain: 'system-design' });
    expect(workflow.structuredContent).toMatchObject({ selected_domain: 'system-design', time_limits: { 'system-design': mockMinutes } });
    const instructions = await call('practice_instruction', { path: '.agents/skills/sysd-solve/SKILL.md' });
    expect(instructions.isError).not.toBe(true);
    expect(instructions.structuredContent).toMatchObject({ source_commit: bundle.sourceCommit });
    const draft = await call('practice_design_template', { topic: 'Design a URL shortener', short_topic: 'URL-Shortener' });
    const template = z.object({ saved: z.literal(false), files: z.array(z.object({ path: z.string(), content: z.string() })) }).parse(draft.structuredContent);
    expect(store.writes).toHaveLength(1);
    expect((await call('practice_create_note', template.files[0]!)).isError).toBe(true);
    expect(store.writes).toHaveLength(1);
    writable = true;
    for (const file of template.files) {
      expect((await call('practice_create_note', file)).structuredContent).toMatchObject({ created: true });
      const previous = store.files.get(root + file.path);
      expect((await call('practice_create_note', file)).isError).toBe(true);
      expect(store.files.get(root + file.path)).toBe(previous);
    }
    const progress = template.files[0]!;
    const read = await call('practice_read_note', { path: progress.path });
    const revision = z.object({ revision: z.string() }).parse(read.structuredContent).revision;
    const edits = [{ old: 'Start Step 1: Requirements.', replacement: 'Resume Step 2: Core Entities.' }];
    expect((await call('practice_update_note', { path: progress.path, revision, edits })).structuredContent).toMatchObject({ updated: true });
    expect((await call('practice_update_note', { path: progress.path, revision, edits })).isError).toBe(true);
    expect((await call('practice_add_review', designRequest)).structuredContent).toMatchObject({ domain: 'system-design', created: true });
    const roundTopic = { ...designRequest, id: 'sysd-dropbox-closeout', title: 'Dropbox' };
    const finish = { topic: roundTopic, progress_path: progress.path, attempt: {
      attempt_id: 'closeout-round', criteria: criteria('system-design', ['no_substantive_help']), reflection: 'Chunk uploads can resume.', completed_on: '2026-11-14' } };
    const writesBeforeFinish = store.writes.length;
    expect((await call('practice_finish_round', { topic: roundTopic, attempt: finish.attempt })).isError).toBe(true);
    expect((await call('practice_finish_round', finish)).isError).toBe(true);
    expect(store.writes).toHaveLength(writesBeforeFinish);
    const dropboxDraft = await call('practice_design_template', { topic: 'Dropbox', short_topic: 'Dropbox' });
    const dropboxProgress = z.object({ files: z.array(z.object({ path: z.string(), content: z.string() })) }).parse(dropboxDraft.structuredContent).files[0]!;
    expect((await call('practice_create_note', dropboxProgress)).isError).not.toBe(true);
    finish.progress_path = dropboxProgress.path;
    const unfinished = await call('practice_read_note', { path: progress.path });
    expect((await call('practice_update_note', { path: progress.path, revision: z.object({ revision: z.string() }).parse(unfinished.structuredContent).revision,
      edits: [{ old: 'system-design/wip', replacement: 'system-design/done' }] })).isError).toBe(true);
    store.beforePut = key => {
      if (key === root + finish.progress_path && store.files.get(items + roundTopic.id + '.md')?.includes('closeout-round')) {
        throw new NoteError('note_unavailable');
      }
    };
    expect((await call('practice_finish_round', finish)).isError).toBe(true);
    expect(store.files.get(root + finish.progress_path)).toContain('system-design/wip');
    delete store.beforePut;
    for (let retry = 0; retry < 2; retry++) {
      expect((await call('practice_finish_round', finish)).structuredContent).toMatchObject({ verified: true, review_count: 1, next_review: '2026-11-15' });
    }
    expect((await call('practice_read_note', { path: finish.progress_path })).structuredContent).toMatchObject({ text: expect.stringContaining('system-design/done') });
    const algorithmFinish = { topic: { ...request, id: 'lc-closeout' }, attempt: { ...finish.attempt, criteria: criteria('algorithm'), attempt_id: 'algorithm-closeout' } };
    for (let retry = 0; retry < 2; retry++) {
      expect((await call('practice_finish_round', algorithmFinish)).structuredContent).toMatchObject({ verified: true, review_count: 1 });
    }
    const prompt = await call('practice_review', { id: designRequest.id });
    expect(JSON.stringify(prompt.structuredContent)).not.toContain('collision handling');
    const reviewRevision = z.object({ revision: z.string() }).parse(prompt.structuredContent).revision;
    const payload = { ...attempt(reviewRevision), criteria: criteria('system-design'), id: designRequest.id, attempt_id: secondRound, reflection: 'The redirect read path drives the latency target.', submission: 'My design and tradeoffs.' };
    expect((await call('practice_record_review', payload)).structuredContent).toMatchObject({ recorded: true, domain: 'system-design', next_review: '2026-11-15' });
    expect((await call('practice_record_review', payload)).structuredContent).toMatchObject({ recorded: false, review_count: 1 });
    const row = async (id: string) => (await call('practice_review', { id })).structuredContent;
    const second = await row(designRequest.id);
    expect(second).toMatchObject({ stage: 1, next_review: '2026-11-15' }); expect(second).not.toHaveProperty('coaching_mode');
    const secondAttempt = { ...payload, criteria: criteria('system-design', ['no_substantive_help']), attempt_id: firstRound,
      revision: z.object({ revision: z.string() }).parse(second).revision };
    expect((await call('practice_record_review', secondAttempt)).structuredContent).toMatchObject({ recorded: true, passed: false, stage: 0, next_review: '2026-11-15' });
    expect((await call('practice_record_review', secondAttempt)).structuredContent).toMatchObject({ recorded: false, review_count: 2 });
    expect(await row(designRequest.id)).toMatchObject({ stage: 0, review_count: 2 });
    const dropbox = { ...designRequest, id: 'sysd-dropbox', title: 'Design Dropbox' };
    await call('practice_add_review', dropbox);
    expect(await row(dropbox.id)).toMatchObject({ stage: 0, next_review: null });
    const feedback = await call('practice_review', { id: designRequest.id, phase: 'feedback' });
    expect(feedback.structuredContent).toMatchObject({ history: expect.stringContaining(payload.reflection) });
    expect((await call('practice_reviews', { domain: 'system-design' })).structuredContent).toMatchObject({ domain: 'system-design', complete: true });
    expect(store.files.get(items + item.id + '.md')).toBe(algorithm);
    for (const path of ['Learning/Practice/System-Design/Patterns/AGENTS.md', 'Learning/Practice/System-Design/Core Concepts/Caching.md']) {
      expect((await call('practice_create_note', { path, content: '# Not allowed' })).isError).toBe(true);
      expect(store.files.has(root + path)).toBe(false);
    }
    expect((await practice.workflow()).selected_domain).toBeNull();
  } finally { await client.close(); }
});

it('exposes and executes the workflow through the real stateless MCP SDK client', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { AuthError } = await import('../src/auth.js');
  const store = new PracticeStore(), logs: unknown[] = [];
  let writableToken = false;
  const options = settings();
  const client = new Client({ name: 'practice-user-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(options.resource), {
    fetch: async (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store,
      verify: async () => owner, verifyScope: async () => { if (!writableToken) throw new AuthError(401); return owner; },
      log: event => logs.push(event),
    })(new Request(input, init)),
  });
  client.onerror = () => {};
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    expect(tools.some(tool => tool.name === 'practice')).toBe(true);
    expect(tools.map(tool => tool.name)).not.toContain('practice_create_design_session');
    for (const domain of ['behavioral']) {
      for (const name of ['practice', 'practice_reviews', 'practice_add_review']) {
        expect((await client.callTool({ name, arguments: { ...(name === 'practice_add_review' ? request : {}), domain } })).isError).toBe(true);
      }
    }
    expect(store.writes).toHaveLength(0);
    expect(tools.find(tool => tool.name === 'practice_record_review')?._meta?.securitySchemes)
      .toEqual([{ type: 'oauth2', scopes: ['openid', options.scope, `${options.resource}/write`] }]);
    const workflow = await client.callTool({ name: 'practice', arguments: {} });
    expect(workflow.structuredContent).toMatchObject({ status: 'overview', selected_domain: null, source_commit: bundle.sourceCommit });
    const verdictMeta = tools.find(tool => tool.name === 'practice_confirm_verdict')?._meta;
    expect(verdictMeta).not.toHaveProperty('ui');
    expect(verdictMeta).not.toHaveProperty('openai/outputTemplate');
    const previewId = async (preview: string) => {
      const card = await client.callTool({ name: 'practice_confirm_verdict', arguments: {
        id: item.id, attempt_id: 'e8c1dc3a-7cdd-4c93-a420-16278c975ba1', preview,
      } });
      return z.object({ preview_id: z.string().regex(/^[a-f0-9]{64}$/u) }).parse(card.structuredContent).preview_id;
    };
    expect(await previewId('Time: 1 min')).not.toBe(await previewId('Time: 2 min'));
    const denied = await client.callTool({ name: 'practice_add_review', arguments: request });
    expect(denied.isError).toBe(true); expect(denied._meta?.['mcp/www_authenticate']).toContain('/write'); expect(store.writes).toHaveLength(0);
    writableToken = true;
    expect((await client.callTool({ name: 'practice_add_review', arguments: request })).structuredContent).toMatchObject({ created: true });
    const prompt = await client.callTool({ name: 'practice_review', arguments: { id: item.id } });
    const revision = z.object({ revision: z.string() }).parse(prompt.structuredContent).revision;
    const saved = await client.callTool({ name: 'practice_record_review', arguments: attempt(revision) });
    expect(saved.structuredContent).toMatchObject({ recorded: true, review_count: 1 });
    expect((await client.callTool({ name: 'practice_record_review', arguments: attempt(revision) })).structuredContent).toMatchObject({ recorded: false });
    expect((await client.callTool({ name: 'practice_record_review', arguments: { ...attempt(revision), reflection: '' } })).isError).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(request.prompt); expect(JSON.stringify(logs)).not.toContain('concatenation');
  } finally { await client.close(); }
});

it.each([
  { date: '0000-01-01', valid: false },
  { date: '0000-02-29', valid: false },
  { date: '1900-02-29', valid: false },
  { date: '0001-01-01', valid: true },
  { date: '2000-02-29', valid: true },
  { date: '2024-02-29', valid: true },
])('validates calendar date $date through MCP before persisting', async ({ date, valid }) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, practice } = await seeded(), options = settings();
  const revision = (await practice.review(item.id)).revision;
  const before = new Map(store.files), writesBefore = [...store.writes];
  const client = new Client({ name: 'practice-date-test', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: async (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store, verify: async () => owner,
        verifyScope: async () => owner })(new Request(input, init)),
    }));
    const review = await client.callTool({ name: 'practice_record_review',
      arguments: { ...attempt(revision), completed_on: date } });
    if (!valid) {
      expect(review.isError).toBe(true);
      expect(store.files).toEqual(before); expect(store.writes).toEqual(writesBefore);
    } else {
      expect(review.isError).not.toBe(true);
      expect(review.structuredContent).toMatchObject({ recorded: true, last_review: date });
      expect(parse(store.files.get(items + item.id + '.md')!.split('---\n')[1]!))
        .toMatchObject({ last_review: date, next_review: date.endsWith('02-29') ? date.slice(0, 4) + '-03-01' : '0001-01-02' });

    }
  } finally { await client.close(); }
});

it('keeps write tools out of the read-only practice catalog', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const store = new PracticeStore(), options = settings(false);
  const client = new Client({ name: 'practice-read-test', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: async (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, writer: store, verify: async () => owner })(new Request(input, init)),
    }));
    const tools = (await client.listTools()).tools;
    expect(tools.map(tool => tool.name)).toContain('practice_review');
    expect(tools.map(tool => tool.name)).not.toContain('practice_complete_design_round');
    expect(tools).toHaveLength(13); expect(tools.every(tool => tool.annotations?.readOnlyHint)).toBe(true);
    expect((await client.callTool({ name: 'practice_design_template', arguments: { topic: 'Design Dropbox', short_topic: 'Dropbox' } })).structuredContent).toMatchObject({ saved: false });
    expect((await client.callTool({ name: 'practice_add_review', arguments: request })).isError).toBe(true); expect(store.writes).toHaveLength(0);
  } finally { await client.close(); }
});

it('requires an explicit writer capability even when the reader also implements put', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const store = new PracticeStore(), options = settings();
  const client = new Client({ name: 'read-capability-test', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, verify: async () => owner,
        verifyScope: async () => owner })(new Request(input, init)),
    }));
    const response = await client.callTool({ name: 'practice_add_review', arguments: request });
    expect(response.isError).toBe(true);
    expect(response.content).toEqual([{ type: 'text', text: 'practice_writes_disabled' }]);
    expect(store.writes).toHaveLength(0);
  } finally { await client.close(); }
});

it('starts generic practice with an overview through the real MCP client, then reads each domain queue in one call', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const store = new PracticeStore(), options = settings();
  for (let index = 0; index < 23; index++) {
    const domain = index % 2 ? 'system-design' : 'algorithm';
    const id = `mixed-${String(index).padStart(2, '0')}`;
    store.files.set(items + id + '.md', '---\n' + JSON.stringify({ ...item, id, domain, prompt: 'Neutral prompt',
      next_review: index % 3 ? '2001-01-02' : '2001-01-01' }) + '\n---\nPrivate old solution');
  }
  const before = new Map(store.files);
  const client = new Client({ name: 'practice-overview-user', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), {
      fetch: (input, init) => createFetchHandler(options, { skills: [practiceSkill(options, new FileIndex(store))], store, verify: async () => owner })(new Request(input, init)),
    }));
    const tools = (await client.listTools()).tools;
    expect(tools.find(tool => tool.name === 'practice_reviews')?.inputSchema.required).toContain('domain');
    expect((await client.callTool({ name: 'practice_reviews', arguments: {} })).isError).toBe(true);
    expect(store.reads).toEqual([]); expect(store.lists).toEqual([]);
    const overview = await client.callTool({ name: 'practice', arguments: {} });
    expect(overview.structuredContent).toMatchObject({ status: 'overview', availability: 'complete', selected_domain: null,
      available_domains: [{ domain: 'algorithm', label: 'Algorithm' }, { domain: 'system-design', label: 'System Design' }, { domain: 'sd-blocks', label: 'SD Blocks' }] });
    expect(store.reads).toHaveLength(5); expect(recordLists(store)).toEqual([]);
    expect(JSON.stringify(overview.structuredContent)).not.toContain('Private old solution');
    for (const domain of ['algorithm', 'system-design']) {
      const result = await client.callTool({ name: 'practice_reviews', arguments: { domain } });
      const queue = z.object({ domain: z.string(), complete: z.literal(true), overdue: z.array(z.object({ domain: z.string(), next_review: z.string(), id: z.string() })) }).parse(result.structuredContent);
      expect(queue.overdue).toHaveLength(domain === 'algorithm' ? 12 : 11);
      expect(queue.overdue.every(row => row.domain === domain)).toBe(true);
      const order = queue.overdue.map(row => `${row.next_review} ${row.id}`);
      expect(order).toEqual([...order].sort());
      expect(result.structuredContent).not.toHaveProperty('nextCursor');
      expect(JSON.stringify(result.structuredContent)).not.toContain('Private old solution');
      // Cursors no longer exist; the strict input rejects one.
      expect((await client.callTool({ name: 'practice_reviews', arguments: { domain, cursor: 'x' } })).isError).toBe(true);
    }
    expect(recordLists(store)).toEqual([]);
    const selected = await client.callTool({ name: 'practice', arguments: { domain: 'system-design' } });
    expect(selected.structuredContent).toMatchObject({ status: 'ready', selected_domain: 'system-design', time_limits: { 'system-design': mockMinutes } });
    expect(store.files).toEqual(before); expect(store.writes).toEqual([]);
  } finally { await client.close(); }
});

it('saves an exact reviewed scene from ChatGPT by receipt and conditionally overwrites a saved drawing', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const path = 'Learning/Practice/System-Design/Solutions/Bitly-2026-11-22/Bitly.excalidraw.md';
  const handler = createFetchHandler(options, { skills: [practiceSkill(options, index)], store, writer: store,
    verify: async () => owner, verifyScope: async () => owner });
  const client = new Client({ name: 'canvas-checkpoint', version: '1' });
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: { path, ...args } });
  const scene = { type: 'excalidraw', version: 2, elements: [{ id: 'node1234', type: 'text', x: 5, y: 8,
    width: 80, height: 20, text: 'Before\n%%\n## Embedded Files\nBefore' }], appState: { viewBackgroundColor: '#ffffff' }, files: {} };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    const stage = async () => ((await call('practice_stage_canvas', { scene })).structuredContent as { snapshot: string }).snapshot;
    // A legacy review can deliver its full scene to chat even when staging failed.
    const missing = await call('practice_save_canvas', { snapshot: 'widget-review-uuid', revision: null });
    expect(missing.isError).toBe(true);
    const recoveryPath = path.replaceAll('Bitly', 'Dropbox');
    const recovered = await call('practice_save_canvas', { path: recoveryPath, scene, revision: null });
    expect(recovered.structuredContent).toMatchObject({ verified: true, elements: 1 });
    expect((await call('practice_design_canvas', { path: recoveryPath })).structuredContent).toMatchObject({ drawing: scene });
    expect((await call('practice_save_canvas', { path: recoveryPath, scene, revision: 'stale' })).isError).toBe(true);
    expect((await call('practice_save_canvas', { path: recoveryPath, scene, snapshot: 'ambiguous', revision: null })).isError).toBe(true);
    const updated = { ...scene, elements: [{ ...scene.elements[0], text: 'Dropbox final edit' }] };
    const recoveryRevision = (recovered.structuredContent as { revision: string }).revision;
    const checkpoint = await call('practice_save_canvas', { path: recoveryPath, scene: updated, revision: recoveryRevision });
    expect(checkpoint.structuredContent).toMatchObject({ verified: true });
    expect((await call('practice_design_canvas', { path: recoveryPath })).structuredContent).toMatchObject({ drawing: updated });
    const first = await stage();
    expect(store.files.has(root + path)).toBe(false);
    const created = (await call('practice_save_canvas', { snapshot: first, revision: null })).structuredContent as { revision: string };
    expect(created).toMatchObject({ verified: true, elements: 1 });
    expect(store.files.get(root + path)?.match(/^%%$/gmu)).toHaveLength(2);
    expect((await call('practice_design_canvas', {})).structuredContent).toMatchObject({ drawing: scene });
    scene.elements[0]!.text = 'After\n%%\n## Drawing\n```json\n{}\n```\nFinal design';
    const next = await stage();
    expect((await call('practice_save_canvas', { snapshot: first, revision: created.revision })).isError).toBe(true);
    expect((await call('practice_save_canvas', { snapshot: next, revision: null })).isError).toBe(true);
    expect((await call('practice_save_canvas', { snapshot: next, revision: 'old' })).isError).toBe(true);
    expect((await call('practice_save_canvas', { snapshot: next, revision: created.revision })).structuredContent).toMatchObject({ verified: true });
    expect((await call('practice_design_canvas', {})).structuredContent).toMatchObject({ drawing: scene });
    expect(store.files.get(root + path)).toContain('Final design ^node1234');
    expect(store.files.get(root + path)).not.toContain('Before');
    expect(store.files.get(root + path)?.match(/^%%$/gmu)).toHaveLength(2);
  } finally { await client.close(); }
});

const samples = { 'keeps the stage after a fail': reviewAttempts, 'steps back after a fail': stepBackAttempts };
it.each(['practice_record_review', 'practice_finish_round'].flatMap(name => Object.entries(samples).map(([rule, sample]) => [name, rule, sample] as const)))('executes the shared attempt sample through %s, where the schedule %s, with duplicate and concurrent registration', async (name, _rule, reviewAttempts) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  store.files.set(configPath, withOnFail(moduleText, reviewAttempts.schedule));
  let day = reviewAttempts.attempts[0]!.date;
  const practice = new Practice(store, index, options, AbortSignal.timeout(10000),
    { writer: store, now: () => new Date(day + 'T02:00:00Z') });
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner,
    verifyScope: async () => owner, skills: [{ instructions: '', scopes: [],
      register: ({ server, result }) => registerPracticeTools(server, practice, options, result, async () => {}) }] });
  const client = new Client({ name: 'design-round-sample', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    await client.callTool({ name: 'practice_add_review', arguments: designRequest });
    let count = 0;
    const steps: { date: string; attempt_id: string; unmet: string[]; stage: number; next_review: string | null; status: string }[] = reviewAttempts.attempts;
    for (const step of steps) {
      day = step.date;
      const attempt = { attempt_id: step.attempt_id, criteria: reviewAttempts.criteria.map(id =>
        ({ id, met: !step.unmet.includes(id), evidence: step.unmet.includes(id) ? `Missed ${id}.` : `Observed ${id}.` })),
        completed_on: day, ...(step.attempt_id === 'r1' ? {} : { reflection: 'My actual reflection.' }),
        ...(name === 'practice_finish_round' && step.attempt_id === 'r1' ? { concept_observations: [{
          observation_id: 'sample-cache', concept_id: 'cache.expiry', performance: 'weak',
          summary: 'Left the cache unbounded.', anchor: 'Assessment' }] } : {}),
      };
      const review = await practice.review(designRequest.id);
      expect(review).not.toHaveProperty('coaching_mode');
      const progress_path = `Learning/Practice/System-Design/Solutions/${step.attempt_id}/progress.md`;
      const checkpoint = reviewAttempts.checkpoints.find(entry => entry.attempt_id === step.attempt_id);
      if (checkpoint) {
        day = checkpoint.paused_on;
        const before = store.files.get(items + designRequest.id + '.md');
        expect((await client.callTool({ name: 'practice_create_note', arguments: { path: progress_path,
          content: '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'], round_id: checkpoint.attempt_id,
            started: day }) + '---\nResume the active round.' } })).isError).not.toBe(true);
        const saved = await client.callTool({ name: 'practice_read_note', arguments: { path: progress_path } });
        const revision = z.object({ revision: z.string() }).parse(saved.structuredContent).revision;
        expect((await client.callTool({ name: 'practice_update_note', arguments: { path: progress_path, revision,
          edits: [{ old: 'Resume the active round.', replacement: 'Paused at the end of the day. Resume Deep Dives.' }] } })).isError).not.toBe(true);
        expect(store.files.get(items + designRequest.id + '.md')).toBe(before);
        day = checkpoint.resumed_on;
        const resumed = await client.callTool({ name: 'practice_read_note', arguments: { path: progress_path } });
        const note = parseFrontmatter(z.object({ text: z.string() }).parse(resumed.structuredContent).text)!;
        expect(note.metadata).toMatchObject({ round_id: step.attempt_id, started: checkpoint.paused_on, tags: ['system-design/wip'] });
        expect(note.body).toBe('Paused at the end of the day. Resume Deep Dives.');
        expect(store.files.get(items + designRequest.id + '.md')).toBe(before);
        expect(await practice.review(designRequest.id)).toEqual(review);
      }
      if (name === 'practice_finish_round' && !checkpoint) await practice.createNote(progress_path,
        '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
      const args = name === 'practice_finish_round' ? { topic: designRequest, attempt, progress_path } :
        { ...attempt, id: designRequest.id, revision: review.revision };
      const results = await Promise.all([client.callTool({ name, arguments: args }), client.callTool({ name, arguments: args })]);
      expect(results.some(result => !result.isError)).toBe(true);
      count++;
      expect(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.metadata).toMatchObject({
        review_count: count, stage: step.stage, next_review: step.next_review, status: step.status,
        last_result: step.unmet.length ? 'failed' : 'passed', unmet_criteria: step.unmet,
      });
      if (name === 'practice_finish_round' && step.attempt_id === 'r1') {
        const profile = store.files.get(root + 'Learning/Practice/System-Design/Profile.md')!;
        expect(parseObservations(profile).map(row => row.observation_id)).toEqual(['sample-cache']);
      }
      if (name === 'practice_finish_round') expect(parseFrontmatter(store.files.get(root + progress_path)!)!.metadata.tags).toEqual(['system-design/done']);
      const retry = await client.callTool({ name, arguments: args });
      expect(retry.isError).not.toBe(true);
      expect(retry.structuredContent).toMatchObject({ review_count: count });
    }
    expect(await practice.reviews({ domain: 'system-design' })).toMatchObject({ overdue: [], today: [], upcoming: [], unstarted: [] });
    await expect(practice.review(designRequest.id)).rejects.toThrow('review_archived');
    const history = parseHistory(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.body, 0);
    expect(history[0]!.text).not.toContain('#### My reflection');
    expect(history[1]!.text).toContain('#### My reflection\n\nMy actual reflection.');
    expect(history.map(entry => [entry.date, entry.passed, entry.unmet])).toEqual(reviewAttempts.attempts.map(step => [step.date, !step.unmet.length, step.unmet]));
  } finally { await client.close(); }
});

it.each(['practice_record_review', 'practice_finish_round'])('accepts only a judgment of every declared criterion through %s', async name => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, practice, index } = setup(), options = settings();
  await practice.add(designRequest);
  const progress_path = 'Learning/Practice/System-Design/Solutions/criteria/progress.md';
  await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  const review = await practice.review(designRequest.id);
  const base = { attempt_id: 'criteria-contract', reflection: 'My actual answer.', completed_on: '2026-11-14' };
  const payload = (judgment: object) => name === 'practice_finish_round' ?
    { topic: designRequest, attempt: { ...base, ...judgment }, progress_path } :
    { ...base, ...judgment, id: designRequest.id, revision: review.revision };
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner,
    verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
  const client = new Client({ name: 'criteria-contract', version: '1' });
  client.onerror = () => {};
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    const before = new Map(store.files), writes = [...store.writes];
    const full = criteria('system-design', ['within_time_limit']);
    for (const invalid of [{ outcome: 'independent' }, { criteria: full, outcome: 'independent' }, { criteria: full.slice(1) },
      { criteria: [...full, { id: 'fast', met: true, evidence: 'Quick.' }] }, { criteria: [...full.slice(1), full[1]] },
      { criteria: criteria('algorithm') }, { criteria: full.map(item => ({ ...item, evidence: ' ' })) }]) {
      expect((await client.callTool({ name, arguments: payload(invalid) })).isError).toBe(true);
      expect(store.files).toEqual(before);
      expect(store.writes).toEqual(writes);
    }
    const registered = await client.callTool({ name, arguments: payload({ criteria: full }) });
    expect(registered.isError).not.toBe(true);
    expect(registered.structuredContent).toMatchObject({ stage: 0, review_count: 1, next_review: '2026-11-15' });
    const history = await practice.review(designRequest.id, true);
    expect(history.history).toContain('**Failed** · Next review 2026-11-15');
    expect(history.history).toContain('- Not met `within_time_limit`: Missed within_time_limit.');
    expect(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.metadata).toMatchObject({ last_result: 'failed', unmet_criteria: ['within_time_limit'] });
    expect((await client.callTool({ name, arguments: payload({ criteria: full }) })).structuredContent).toMatchObject({ review_count: 1 });
  } finally { await client.close(); }
});

it('persists assessment observations and replaces Profile.md from a normal finish', async () => {
  const { store, practice } = setup();
  const progress = 'Learning/Practice/System-Design/Solutions/profile-round/progress.md';
  await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  const observation = { observation_id: 'cache-expiry-01', concept_id: 'cache.expiry', performance: 'partial' as const, learner: true,
    summary: 'Bounded cache lifetime by the link expiry.', anchor: 'Assessment', evidence_order: 1 };
  const finished = await practice.finishRound({ topic: designRequest, progress_path: progress, attempt: {
    criteria: criteria('system-design'), attempt_id: 'profile-r1', reflection: 'My actual answer.', completed_on: '2026-11-14', concept_observations: [observation] } });
  expect(finished).toMatchObject({ verified: true, review_count: 1, stage: 1 });
  expect(store.files.get(root + progress)).toContain('observation_id: cache-expiry-01');
  const profile = 'Learning/Practice/System-Design/Profile.md';
  expect(store.files.get(root + profile)).toContain('Current: partial');
  const later = 'Learning/Practice/System-Design/Solutions/profile-round-2/progress.md';
  await practice.createNote(later, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  await practice.finishRound({ topic: designRequest, progress_path: later, attempt: {
    criteria: criteria('system-design'), attempt_id: 'profile-r2', reflection: 'A later answer.', completed_on: '2026-11-14', concept_observations: [{
      ...observation, observation_id: 'cache-expiry-02', evidence_order: 2, performance: 'weak', summary: 'Left the cache unbounded.' }] } });
  const text = store.files.get(root + profile)!;
  expect(text).toContain('Current: weak');
  expect(text).toContain('Contrary evidence: 2026-11-14 cache-expiry-01 partial');
  expect(() => validatePracticeWritePath(profile)).toThrow('invalid_path');
  expect(() => validatePracticeWritePath('Learning/Practice/System-Design/AGENTS.md')).toThrow('invalid_path');
});

it.each(['assessment', 'profile'])('keeps %s write failures pending and retries without advancing twice', async failure => {
  const { store, practice } = setup();
  const progress = 'Learning/Practice/System-Design/Solutions/recovery/progress.md';
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  store.files.set(profile, 'Existing profile');
  const payload = { topic: designRequest, progress_path: progress, attempt: {
    criteria: criteria('system-design'), attempt_id: 'recovery', reflection: 'Actual answer.', completed_on: '2026-11-14', concept_observations: [{
      observation_id: 'recovery-evidence', concept_id: 'cache.expiry', performance: 'weak' as const, learner: true,
      summary: 'Left the cache unbounded.', anchor: 'Assessment' }] } };
  store.beforePut = key => {
    if (key === profile && failure === 'profile' || key === root + progress && failure === 'assessment' &&
      parseFrontmatter(store.files.get(items + designRequest.id + '.md') ?? '')?.metadata.review_count === 1) throw new NoteError('note_unavailable');
  };
  await expect(practice.finishRound(payload)).rejects.toThrow('note_unavailable');
  const pending = parseFrontmatter(store.files.get(root + progress)!)!.metadata;
  expect(pending).toMatchObject({ tags: ['system-design/wip'], confirmed_registration: { topic: payload.topic, attempt: payload.attempt } });
  expect(store.files.get(profile)).toBe('Existing profile');
  delete store.beforePut;
  expect(await practice.finishRound(payload)).toMatchObject({ verified: true, stage: 1, review_count: 1 });
  const done = parseFrontmatter(store.files.get(root + progress)!)!.metadata;
  expect(done.tags).toEqual(['system-design/done']);
  expect(done).not.toHaveProperty('confirmed_registration');
  expect(parseObservations(store.files.get(profile)!)).toHaveLength(1);
});

it('rejects standalone evidence before recording any state', async () => {
  const { practice, store } = setup();
  await practice.add(designRequest);
  const before = new Map(store.files);
  await expect(practice.record({ id: designRequest.id, revision: (await practice.review(designRequest.id)).revision,
    criteria: criteria('system-design'), attempt_id: 'unsupported', completed_on: '2026-11-14', reflection: 'Actual answer.', concept_observations: [{
      observation_id: 'unsupported', concept_id: 'cache.expiry', performance: 'weak', learner: true,
      summary: 'No expiry.', anchor: 'Assessment' }] })).rejects.toThrow('use_practice_finish_round_for_evidence');
  expect(store.files).toEqual(before);
});

it('rebuilds lost profiles and corrected old assessments with date ordering and distinct-attempt repetition', async () => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const observation: StoredObservation = { observation_id: 'newer', attempt_id: 'a2', date: '2026-11-14',
    concept_id: 'cache.expiry', performance: 'mastered', summary: 'Bounded lifetime.', anchor: 'Assessment', learner: true };
  const save = (folder: string, rows: StoredObservation[]) => store.files.set(root + `Learning/Practice/System-Design/Solutions/${folder}/progress.md`,
    '---\ntopic: Cache\n---\n## Assessment\n\n```practice-observations\n' + stringify(rows) + '```\n');
  const old = { ...observation, observation_id: 'older', attempt_id: 'a1', date: '2026-11-10', performance: 'weak' as const, error_id: 'cache.no-expiry', summary: 'No expiry.' };
  save('A-newer', [observation]); save('Z-older', [old, { ...old, observation_id: 'older-duplicate' }]);
  await practice.rebuildDesignProfile();
  const original = store.files.get(profile)!;
  expect(original).toContain('Current: mastered. Bounded lifetime.');
  expect(original).toContain('Contrary evidence: 2026-11-10');
  expect(original).not.toContain('Repeated error:');
  store.files.delete(profile);
  await practice.rebuildDesignProfile();
  expect(store.files.get(profile)).toBe(original);
  save('Z-older', [{ ...old, summary: 'Corrected assessment.' }]);
  await practice.rebuildDesignProfile();
  expect(parseObservations(store.files.get(profile)!).find(row => row.observation_id === 'older')?.summary).toBe('Corrected assessment.');
  save('B-repeated', [{ ...old, observation_id: 'repeated', attempt_id: 'a3', date: '2026-11-12', summary: 'Corrected assessment.' }]);
  await practice.rebuildDesignProfile();
  expect(store.files.get(profile)).toContain('Repeated error: cache.no-expiry. Corrected assessment.');
  expect(store.files.get(profile)).toContain('Current: mastered. Bounded lifetime.');
  expect(renderProfile([old, observation])).toBe(renderProfile([observation, old]));
  expect(parseObservations(renderProfile([{ ...old, date: observation.date }, observation])).map(row => row.observation_id)).toEqual(['older', 'newer']);
});

it('preserves a concurrent profile replacement during assessment rebuilding', async () => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  store.files.set(profile, 'Original');
  store.beforePut = key => {
    if (key === profile) { store.files.set(profile, 'Concurrent profile'); delete store.beforePut; }
  };
  await expect(practice.rebuildDesignProfile()).rejects.toThrow('revision_conflict');
  expect(store.files.get(profile)).toBe('Concurrent profile');
});

it('registers question concepts and delivers an in-scope evidence-backed outline through MCP', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const observation: StoredObservation = { observation_id: 'cache-answer', attempt_id: 'prior-round', date: '2026-11-10',
    concept_id: 'cache.expiry', performance: 'mastered', summary: 'Bounded cache lifetime.', anchor: 'Answer-1', learner: true };
  store.files.set(root + 'Learning/Practice/System-Design/Solutions/prior/progress.md',
    '---\ntopic: Prior\n---\n## Assessment\n```practice-observations\n' + stringify([observation,
      { ...observation, observation_id: 'out-of-scope', concept_id: 'stream.order', performance: 'weak' }]) + '```\n');
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner,
    verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
  const client = new Client({ name: 'outline-contract', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    const concepts = ['cache.expiry', 'cache.eviction'];
    const added = await client.callTool({ name: 'practice_add_review', arguments: { ...designRequest, concept_ids: concepts } });
    expect(added.structuredContent).toMatchObject({ concept_ids: concepts });
    const review = await client.callTool({ name: 'practice_review', arguments: { id: designRequest.id } });
    expect(review.structuredContent).toMatchObject({ concept_ids: concepts });
    const outline = await client.callTool({ name: 'practice_design_outline', arguments: { id: designRequest.id } });
    expect(outline.structuredContent).toMatchObject({ problem_concepts: concepts, follow_ups: [
      { concept_id: 'cache.eviction', kind: 'probe', performance: 'uncovered', evidence: [] },
      { concept_id: 'cache.expiry', kind: 'variant', performance: 'mastered', evidence: [observation] },
    ] });
    expect((await client.callTool({ name: 'practice_design_outline', arguments: { concept_ids: concepts } })).structuredContent).toEqual(outline.structuredContent);
  } finally { await client.close(); }
});

it('recovers and retries MCP closeout while preserving canonical ordering, corrections and legacy concepts', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner,
    verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
  const client = new Client({ name: 'canonical-closeout', version: '1' });
  const profile = 'Learning/Practice/System-Design/Profile.md';
  const concepts = ['cache.expiry'];
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const evidence = (observation_id: string, evidence_order: number, performance: 'weak' | 'mastered') => ({
    observation_id, evidence_order, concept_id: concepts[0]!, error_id: 'cache.no-expiry', performance,
    summary: performance === 'weak' ? 'No expiry.' : 'Bounded cache lifetime.', anchor: 'Assessment', learner: true,
  });
  const earlier = evidence('earlier-answer', 1, 'weak');
  const later = evidence('later-answer', 2, 'mastered');
  const progress = 'Learning/Practice/System-Design/Solutions/A-newer/progress.md';
  const prior = 'Learning/Practice/System-Design/Solutions/Z-older/progress.md';
  const finish = { topic: { ...designRequest, concept_ids: concepts }, progress_path: progress, attempt: {
    criteria: criteria('system-design'), attempt_id: 'a-later', completed_on: '2026-11-14', reflection: 'Actual answer.', concept_observations: [later],
  } };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    expect((await call('practice_add_review', designRequest)).isError).not.toBe(true);
    const key = items + designRequest.id + '.md';
    const legacy = parseFrontmatter(store.files.get(key)!)!;
    delete legacy.metadata.concept_ids;
    store.files.set(key, '---\n' + stringify({ ...legacy.metadata, custom_field: 'retained' }) + '---\n' + legacy.body);
    const review = await call('practice_review', { id: designRequest.id });
    const revision = z.object({ revision: z.string() }).parse(review.structuredContent).revision;
    const beforeRecord = new Map(store.files);
    expect((await call('practice_record_review', { ...finish.attempt, id: designRequest.id, revision })).isError).toBe(true);
    expect(store.files).toEqual(beforeRecord);
    for (const path of [prior, progress]) expect((await call('practice_create_note', { path,
      content: '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n',
    })).isError).not.toBe(true);
    expect((await call('practice_finish_round', { topic: designRequest, progress_path: prior, attempt: {
      ...finish.attempt, attempt_id: 'z-earlier', concept_observations: [earlier],
    } })).isError).not.toBe(true);
    const existingProfile = store.files.get(root + profile);
    store.beforePut = path => { if (path === root + profile) throw new NoteError('note_unavailable'); };
    expect((await call('practice_finish_round', finish)).isError).toBe(true);
    expect(parseFrontmatter(store.files.get(root + progress)!)!.metadata).toMatchObject({ tags: ['system-design/wip'], confirmed_registration: { topic: finish.topic, attempt: finish.attempt } });
    expect(store.files.get(root + profile)).toBe(existingProfile);
    delete store.beforePut;
    expect((await call('practice_finish_round', finish)).structuredContent).toMatchObject({ verified: true, review_count: 2 });
    expect(parseFrontmatter(store.files.get(key)!)!.metadata).toMatchObject({ concept_ids: concepts, custom_field: 'retained' });
    const snapshot = store.files.get(root + profile)!;
    expect(snapshot).toContain('Current: mastered. Bounded cache lifetime.');
    expect(parseObservations(snapshot).map(row => [row.observation_id, row.evidence_order])).toEqual([['earlier-answer', 1], ['later-answer', 2]]);
    expect(snapshot).toContain('Contrary evidence:');
    expect((await call('practice_design_outline', { id: designRequest.id })).structuredContent).toMatchObject({
      problem_concepts: concepts, follow_ups: [{ concept_id: concepts[0], performance: 'mastered', kind: 'variant' }],
    });
    store.files.delete(root + profile);
    expect((await call('practice_rebuild_design_profile', {})).isError).not.toBe(true);
    expect(store.files.get(root + profile)).toBe(snapshot);
    store.files.set(root + profile, 'Stale profile');
    expect((await call('practice_rebuild_design_profile', {})).isError).not.toBe(true);
    expect(store.files.get(root + profile)).toBe(snapshot);
    const read = await call('practice_read_note', { path: progress });
    const correctedRevision = z.object({ revision: z.string() }).parse(read.structuredContent).revision;
    expect((await call('practice_update_note', { path: progress, revision: correctedRevision, edits: [
      { old: 'performance: mastered', replacement: 'performance: weak' },
      { old: 'summary: Bounded cache lifetime.', replacement: 'summary: No expiry.' },
    ] })).isError).not.toBe(true);
    expect((await call('practice_rebuild_design_profile', {})).isError).not.toBe(true);
    const corrected = new Map(store.files);
    expect(store.files.get(root + profile)).toContain('Repeated error: cache.no-expiry. No expiry.');
    expect((await call('practice_finish_round', finish)).structuredContent).toMatchObject({ verified: true, review_count: 2 });
    expect(store.files).toEqual(corrected);
    expect((await call('practice_design_outline', { id: designRequest.id })).structuredContent).toMatchObject({
      follow_ups: [{ performance: 'weak', kind: 'probe' }],
    });
  } finally { await client.close(); }
});


it('retains legacy same-day session and saved observation order without ordering by attempt IDs', async () => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const observation: StoredObservation = { observation_id: 'first', attempt_id: 'z-first', date: '2026-11-14',
    concept_id: 'cache.expiry', performance: 'weak', error_id: 'cache.no-expiry', summary: 'No expiry.', anchor: 'Assessment', learner: true };
  const save = (folder: string, rows: StoredObservation[]) => store.files.set(root + `Learning/Practice/System-Design/Solutions/${folder}/progress.md`,
    '---\ntopic: Cache\n---\n## Assessment\n```practice-observations\n' + stringify(rows) + '```\n');
  save('Z-last', [{ ...observation, observation_id: 'last', attempt_id: 'a-last', performance: 'mastered', summary: 'Bounded lifetime.' }]);
  save('A-first', [observation, { ...observation, observation_id: 'second', attempt_id: 'b-second' }]);
  await practice.rebuildDesignProfile();
  const snapshot = store.files.get(profile)!;
  expect(parseObservations(snapshot).map(row => row.observation_id)).toEqual(['first', 'second', 'last']);
  expect(snapshot).toContain('Current: mastered. Bounded lifetime.');
  expect(snapshot).toContain('Repeated error: cache.no-expiry. No expiry.');
  const outline = await practice.outline({ concept_ids: ['cache.expiry'] });
  expect(outline.follow_ups[0]).toMatchObject({ performance: 'mastered', kind: 'variant' });
  expect(outline.follow_ups[0]!.evidence.map(row => row.observation_id)).toEqual(['first', 'second', 'last']);
});

it('identifies repeated error IDs across distinct finishes with different summaries', async () => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const base = { concept_id: 'cache.expiry', error_id: 'cache.no-expiry', performance: 'weak', anchor: 'Assessment' };
  const finish = async (id: string, observations: object[]) => {
    const progress_path = `Learning/Practice/System-Design/Solutions/${id}/progress.md`;
    await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    return practice.finishRound(finishRoundSchema.parse({ topic: designRequest, progress_path, attempt: {
      criteria: criteria('system-design'), attempt_id: id, completed_on: '2026-11-14', reflection: 'Actual learner answer.', concept_observations: observations,
    } }));
  };
  await finish('error-first', [
    { ...base, observation_id: 'error-1a', summary: 'Left the redirect cache unbounded.', evidence_order: 1 },
    { ...base, observation_id: 'error-1b', summary: 'No expiration for stale links.', evidence_order: 2 },
  ]);
  expect(store.files.get(profile)).not.toContain('Repeated error:');
  await finish('error-second', [
    { ...base, observation_id: 'error-2', performance: 'partial', summary: 'Kept expired destinations in the cache.', evidence_order: 3 },
  ]);
  const repeated = store.files.get(profile)!;
  expect(repeated).toContain('Repeated error: cache.no-expiry.');
  expect(repeated).toContain('Evidence: error-1a, error-1b, error-2.');
  expect(repeated).toContain('Current: partial. Kept expired destinations in the cache.');
  expect(repeated).toContain('Contrary evidence:');
  expect(parseObservations(repeated).map(row => row.error_id)).toEqual(['cache.no-expiry', 'cache.no-expiry', 'cache.no-expiry']);
  await finish('error-third', [{ ...base, observation_id: 'error-3', performance: 'mastered', summary: 'Bounded cache lifetime.', evidence_order: 4 }]);
  expect(store.files.get(profile)).toContain('Current: mastered. Bounded cache lifetime.');
  expect(store.files.get(profile)).toContain('Repeated error: cache.no-expiry.');
  expect(store.files.get(profile)).toContain('Contrary evidence:');
});

it('preserves answer dates and same-day evidence order through late finish and canonical rebuild', async () => {
  const { store, index } = setup();
  const practice = new Practice(store, index, settings(), AbortSignal.timeout(10000),
    { writer: store, now: () => new Date('2026-11-30T02:00:00Z') });
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const base = { concept_id: 'cache.expiry', performance: 'weak', summary: 'No expiry.', anchor: 'Assessment' };
  const finish = async (id: string, attempt_id: string, completed_on: string, observations: object[], saved: object[] = []) => {
    const progress_path = `Learning/Practice/System-Design/Solutions/${id}/progress.md`;
    await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n' +
      (saved.length ? '```practice-observations\n' + stringify(saved) + '```\n' : ''));
    return practice.finishRound(finishRoundSchema.parse({ topic: { ...designRequest, id }, progress_path, attempt: {
      attempt_id, completed_on, criteria: criteria('system-design'), reflection: 'Actual learner answer.', concept_observations: observations,
    } }));
  };
  await finish('recent-question', 'z-earlier-order', '2026-11-25', [
    { ...base, observation_id: 'recent', date: '2026-11-25', performance: 'mastered', summary: 'Recent bounded cache answer.' },
    { ...base, concept_id: 'shard.routing', observation_id: 'order-1', date: '2026-11-24', evidence_order: 1 },
  ]);
  await finish('late-question', 'a-later-order', '2026-11-26', [
    { ...base, observation_id: 'late', date: '2026-11-20' },
    { ...base, concept_id: 'shard.routing', observation_id: 'order-2', date: '2026-11-24', evidence_order: 2,
      performance: 'mastered', summary: 'Later same-day routing answer.' },
    { ...base, concept_id: 'answer.citation', observation_id: 'dated-answer', date: '2026-11-21', summary: 'Answer day differs from completion.' },
    { ...base, concept_id: 'canonical.date', observation_id: 'canonical-answer', summary: 'Preserved canonical answer date.' },
  ], [
    { ...base, concept_id: 'legacy.order', observation_id: 'z-legacy-first', attempt_id: 'a-later-order' },
    { ...base, concept_id: 'legacy.order', observation_id: 'a-legacy-second', attempt_id: 'a-later-order', performance: 'partial' },
    { ...base, concept_id: 'canonical.date', observation_id: 'canonical-answer', attempt_id: 'a-later-order', date: '2026-11-19' },
  ]);
  const snapshot = store.files.get(profile)!;
  expect(snapshot).toContain('Current: mastered. Recent bounded cache answer.');
  expect(snapshot).toContain('Evidence: 2026-11-25 recent.');
  expect(snapshot).toContain('Current: mastered. Later same-day routing answer.');
  expect(snapshot).toContain('Evidence: 2026-11-21 dated-answer.');
  expect(snapshot).toContain('Evidence: 2026-11-19 canonical-answer.');
  const rows = parseObservations(snapshot);
  expect(rows.find(row => row.observation_id === 'late')?.date).toBe('2026-11-20');
  expect(rows.filter(row => row.concept_id === 'shard.routing').map(row => row.observation_id)).toEqual(['order-1', 'order-2']);
  const historical = rows.filter(row => row.concept_id === 'legacy.order');
  expect(historical.map(row => row.observation_id)).toEqual(['z-legacy-first', 'a-legacy-second']);
  for (const row of historical) {
    expect(row.date).toBe('2026-11-26');
    expect(row).not.toHaveProperty('evidence_order');
  }
  const outline = await practice.outline({ concept_ids: ['cache.expiry', 'shard.routing'] });
  expect(outline.follow_ups.map(row => row.performance)).toEqual(['mastered', 'mastered']);
  await practice.rebuildDesignProfile();
  expect(store.files.get(profile)).toBe(snapshot);
});

it('rejects generic profile writes while retaining dedicated rebuild ownership', async () => {
  const { practice, store } = setup();
  const profile = 'Learning/Practice/System-Design/Profile.md';
  await expect(practice.createNote(profile, 'Manual profile')).rejects.toThrow('invalid_path');
  expect(store.files.has(root + profile)).toBe(false);
  await practice.rebuildDesignProfile();
  const before = store.files.get(root + profile)!;
  await expect(practice.updateNote(profile, store.tag(root + profile), [
    { old: '# System Design profile', replacement: '# Manual profile' },
  ])).rejects.toThrow('invalid_path');
  expect(store.files.get(root + profile)).toBe(before);
  await expect(practice.createNote('Learning/Practice/System-Design/AGENTS.md', 'Guide')).rejects.toThrow('invalid_path');
});

it.each([
  { date: '2026-02-30' },
  { performance: 'excellent' },
])('rejects malformed canonical evidence %j before rebuild or pending finish writes', async invalid => {
  const { practice, store } = setup();
  const progress = 'Learning/Practice/System-Design/Solutions/invalid-evidence/progress.md';
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  const observation = { observation_id: 'invalid-evidence', concept_id: 'cache.expiry', performance: 'weak' as const,
    summary: 'No expiration.', anchor: 'Assessment' };
  const payload = finishRoundSchema.parse({ topic: designRequest, progress_path: progress, attempt: {
    criteria: criteria('system-design'), attempt_id: 'invalid-evidence', completed_on: '2026-11-14', reflection: 'Actual answer.', concept_observations: [observation],
  } });
  store.files.set(profile, 'Existing profile');
  store.beforePut = key => { if (key === profile) throw new NoteError('note_unavailable'); };
  await expect(practice.finishRound(payload)).rejects.toThrow('note_unavailable');
  delete store.beforePut;
  const pending = parseFrontmatter(store.files.get(root + progress)!)!;
  const malformed = { ...observation, attempt_id: payload.attempt.attempt_id, date: '2026-11-14', ...invalid };
  store.files.set(root + progress, '---\n' + stringify(pending.metadata) + '---\n## Assessment\n```practice-observations\n' +
    stringify([malformed]) + '```\n');
  const before = new Map(store.files);
  const writeCount = store.writes.length;
  await expect(practice.rebuildDesignProfile()).rejects.toThrow();
  expect(store.files).toEqual(before);
  await expect(practice.finishRound(payload)).rejects.toThrow();
  expect(store.files).toEqual(before);
  expect(store.writes).toHaveLength(writeCount);
  expect(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.metadata.review_count).toBe(1);
});

it('repeats error IDs across concepts and distinct attempts without mixing conclusions', async () => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const base = { error_id: 'missing-failure-recovery', performance: 'weak', anchor: 'Assessment' };
  const finish = async (id: string, observations: object[]) => {
    const progress_path = `Learning/Practice/System-Design/Solutions/${id}/progress.md`;
    await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    await practice.finishRound(finishRoundSchema.parse({ topic: designRequest, progress_path, attempt: {
      criteria: criteria('system-design'), attempt_id: id, completed_on: '2026-11-14', reflection: 'Actual learner answer.', concept_observations: observations,
    } }));
  };
  await finish('routing-errors', [
    { ...base, observation_id: 'routing-error', evidence_order: 1, concept_id: 'shard.routing', summary: 'Lost routing after a shard failure.' },
    { ...base, observation_id: 'queue-first', evidence_order: 2, concept_id: 'queue.delivery', summary: 'No recovery after delivery failure.' },
  ]);
  expect(store.files.get(profile)).not.toContain('Repeated error:');
  await finish('queue-errors', [
    { ...base, observation_id: 'queue-error', evidence_order: 3, concept_id: 'queue.delivery', summary: 'Dropped messages on consumer failure.' },
  ]);
  const text = store.files.get(profile)!;
  expect(text).toContain('Repeated error: missing-failure-recovery.');
  expect(text).toContain('Evidence: routing-error, queue-first, queue-error.');
  expect(text).toContain('## shard.routing\n\nCurrent: weak. Lost routing after a shard failure.');
  expect(text).toContain('## queue.delivery\n\nCurrent: weak. Dropped messages on consumer failure.');
});

it.each([
  { label: 'undated valid evidence', overrides: {}, valid: true },
  { label: 'invalid answer date', overrides: { date: '2026-02-30' }, valid: false },
  { label: 'invalid performance', overrides: { performance: 'excellent' }, valid: false },
])('handles $label on first finish before writing state', async ({ overrides, valid }) => {
  const { practice, store } = setup();
  const progress_path = 'Learning/Practice/System-Design/Solutions/first-evidence/progress.md';
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const observation = { observation_id: 'first-evidence', attempt_id: 'first-evidence', concept_id: 'cache.expiry',
    performance: 'weak', summary: 'No expiration.', anchor: 'Assessment', ...overrides };
  await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) +
    '---\n## Assessment\n```practice-observations\n' + stringify([observation]) + '```\n');
  store.files.set(profile, 'Existing profile');
  const payload = finishRoundSchema.parse({ topic: designRequest, progress_path, attempt: {
    criteria: criteria('system-design'), attempt_id: 'first-evidence', completed_on: '2026-11-14', reflection: 'Actual answer.',
  } });
  const before = new Map(store.files);
  const writeCount = store.writes.length;
  if (!valid) {
    await expect(practice.finishRound(payload)).rejects.toThrow();
    expect(store.files).toEqual(before);
    expect(store.writes).toHaveLength(writeCount);
    return;
  }
  await expect(practice.finishRound(payload)).resolves.toMatchObject({ verified: true, review_count: 1 });
  const saved = parseFrontmatter(store.files.get(root + progress_path)!)!;
  expect(saved.metadata).toMatchObject({ round_completed_on: '2026-11-14', tags: ['system-design/done'] });
  expect(parseObservations(saved.body)).toMatchObject([{ observation_id: 'first-evidence', date: '2026-11-14' }]);
  expect(parseObservations(store.files.get(profile)!)).toMatchObject([{ observation_id: 'first-evidence', date: '2026-11-14' }]);
});

it.each([
  { label: 'valid undated evidence', overrides: {}, valid: true },
  { label: 'explicit invalid date', overrides: { date: '2026-02-30' }, valid: false },
  { label: 'explicit invalid performance', overrides: { performance: 'excellent' }, valid: false },
])('handles another unfinished session with $label', async ({ overrides, valid }) => {
  const { practice, store } = setup();
  const profile = root + 'Learning/Practice/System-Design/Profile.md';
  const progress_path = 'Learning/Practice/System-Design/Solutions/current-session/progress.md';
  const otherPath = 'Learning/Practice/System-Design/Solutions/other-session/progress.md';
  const observation = { observation_id: 'current-answer', attempt_id: 'current-session', concept_id: 'cache.expiry',
    performance: 'weak', summary: 'No expiration.', anchor: 'Assessment' };
  const assessment = (rows: object[]) => '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) +
    '---\n## Assessment\n```practice-observations\n' + stringify(rows) + '```\n';
  await practice.createNote(progress_path, assessment([observation]));
  await practice.createNote(otherPath, assessment([{ ...observation, observation_id: 'other-answer', attempt_id: 'other-session', ...overrides }]));
  store.files.set(profile, 'Existing profile');
  const before = new Map(store.files);
  const writeCount = store.writes.length;
  const payload = finishRoundSchema.parse({ topic: designRequest, progress_path, attempt: {
    criteria: criteria('system-design'), attempt_id: 'current-session', completed_on: '2026-11-14', reflection: 'Actual answer.',
  } });
  if (!valid) {
    await expect(practice.finishRound(payload)).rejects.toThrow();
    await expect(practice.outline({ concept_ids: ['cache.expiry'] })).rejects.toThrow();
    await expect(practice.rebuildDesignProfile()).rejects.toThrow();
    expect(store.files).toEqual(before);
    expect(store.writes).toHaveLength(writeCount);
    return;
  }
  expect(await practice.rebuildDesignProfile()).toMatchObject({ rebuilt: true, observations: 0 });
  expect((await practice.outline({ concept_ids: ['cache.expiry'] })).follow_ups[0]).toMatchObject({ performance: 'uncovered', evidence: [] });
  expect(await practice.finishRound(payload)).toMatchObject({ verified: true, review_count: 1 });
  const saved = parseFrontmatter(store.files.get(root + progress_path)!)!;
  expect(saved.metadata).toMatchObject({ round_completed_on: '2026-11-14', tags: ['system-design/done'] });
  expect(parseObservations(saved.body)).toMatchObject([{ observation_id: 'current-answer', date: '2026-11-14' }]);
  const outline = await practice.outline({ concept_ids: ['cache.expiry'] });
  expect(outline.follow_ups[0]).toMatchObject({ performance: 'weak', evidence: [{ observation_id: 'current-answer', date: '2026-11-14' }] });
  expect(await practice.rebuildDesignProfile()).toMatchObject({ rebuilt: true, observations: 1 });
  expect(parseObservations(store.files.get(profile)!)).toMatchObject([{ observation_id: 'current-answer', date: '2026-11-14' }]);
  expect(store.files.get(root + otherPath)).toBe(before.get(root + otherPath));
});

it('points MCP clients to sections that the imported practice guides define', () => {
  const guide = (path: string) => (bundle.documents as Record<string, { text: string }>)[path]!.text;
  const shared = guide('Learning/Practice/Review/AGENTS.md');
  for (const text of [bundle.adapter, bundle.entry, bundle.overview]) expect(text).toContain('**Closing message** in');
  for (const heading of ['## What the learner must read', '## Closing message', '### Closeout card', '### Dispute a check', '## Interactive entry']) expect(shared).toContain(`\n${heading}\n`);
  for (const label of ['**Canvas unavailable**', '`⏸ NOT GRADED`', '`reflection`', '`next`', '`retry`', '`accepted, save`',
    'Best solution not viewed', 'Best solution shown after saving']) expect(shared).toContain(label);
  expect(guide('.agents/skills/algo-solve/SKILL.md')).toContain('\n## Close the attempt\n');
  for (const heading of ['## Fixed checks', '## Judge the attempt', '## Close and save']) expect(guide('.agents/skills/sd-blocks/SKILL.md')).toContain(`\n${heading}\n`);
  expect(guide('.agents/skills/sysd-solve/SKILL.md')).toContain('\n## Phase 2 - ');
});

it.each(['system-design', 'sd-blocks'] as const)('stores the %s best solution, with its drawing and code, exactly as sent through MCP', async domain => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner, verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
  const client = new Client({ name: 'best-solution', version: '1' });
  const observations = ['**⚠️ Fix next time**', '', '- Retry after a lost race.', '', '**💡 Best solution**', '',
    '```text', 'Client ──▶ API ──▶ Postgres', '            │         ▲', '            └─▶ Redis ┘  (hold, TTL 10 min)', '', '### not a heading', '```', '',
    '```sql', 'UPDATE seats', "   SET holder = $1, version = version + 1", ' WHERE id = $2 AND version = $3;  -- 0 rows: retry', '```', '',
    'Yours locks the row, which is the better choice when most requests conflict.', '', 'Source: [[Dealing with Contention]]; the TTL is my own judgment.'].join('\n');
  const progress_path = 'Learning/Practice/System-Design/Solutions/best/progress.md';
  store.files.set(root + progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
  const round = { attempt_id: 'best-solution', completed_on: '2026-11-14', criteria: criteria(domain), observations };
  const input = domain === 'system-design'
    ? { topic: designRequest, progress_path, attempt: { ...round, concept_observations: [{ observation_id: 'best', concept_id: 'contention.lock', block: 'dealing-with-contention', performance: 'mastered', summary: 's', anchor: 'a' }], problem: 'ticketmaster' } }
    : { topic: { id: 'sdb-dealing-with-contention', domain, title: 'Dealing with Contention', prompt: 'Review it in a fresh scenario.' },
      attempt: { ...round, points: [{ id: 'occ', result: 'mastered', evidence: 'Drew a version check.' }] } };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (request, init) => handler(new Request(request, init)) }));
    const finished = await client.callTool({ name: 'practice_finish_round', arguments: input });
    expect(finished.structuredContent).toMatchObject({ verified: true, review_count: 1 });
    expect(store.files.get(items + input.topic.id + '.md')!.split('\n#### Feedback\n\n')[1]).toBe(observations + '\n');
  } finally { await client.close(); }
});

it('triages, finishes a primer of and rotates a block with 14 points through MCP', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createFetchHandler } = await import('../src/handler.js');
  const { store, index } = setup(), options = settings();
  const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner, verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
  const client = new Client({ name: 'large-block', version: '1' });
  const added = Array.from({ length: 10 }, (_, index) => `extra-${index + 1}`);
  store.files.set(blockMapPath, blockMapText.replace('- hot-keys: Hot key mitigation\n', match => match + added.map(id => `- ${id}: More about ${id}\n`).join('')));
  const call = async (name: string, input: object) => {
    const response = await client.callTool({ name, arguments: { ...input } });
    if (response.isError) throw Error(JSON.stringify(response.content));
    return response.structuredContent;
  };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (request, init) => handler(new Request(request, init)) }));
    expect(await call('practice', { domain: 'sd-blocks' })).toMatchObject({ status: 'ready', blocks: [{ points: 4 }, { id: 'redis', points: 14, item: null }] });
    expect(await call('practice_block_template', { block: 'redis', attempt_id: 'primer', scenario: 'Draw the read path.' })).toMatchObject({ saved: false });
    // A primer teaches every point, but its drawing check judges only two of them.
    expect(await call('practice_finish_round', { topic: { id: 'sdb-redis', domain: 'sd-blocks', title: 'Redis', prompt: 'Review it in a fresh scenario.' },
      attempt: { attempt_id: 'primer', completed_on: '2026-11-14', criteria: criteria('sd-blocks', ['no_substantive_help']),
        points: ['cache-aside', 'extra-10'].map(id => ({ id, result: 'mastered', evidence: 'Drew it.' })) } })).toMatchObject({ verified: true, stage: 0, review_count: 1 });
    const review = await call('practice_review', { id: 'sdb-redis' }) as { block: { points: { id: string }[] } };
    expect(review.block.points.map(point => point.id)).toEqual(['ttl', 'atomic-ops', 'hot-keys', ...added.slice(0, -1), 'cache-aside', 'extra-10']);
  } finally { await client.close(); }
});

describe('SD Blocks', () => {
  const id = 'sdb-dealing-with-contention';
  const topic = { id, domain: 'sd-blocks' as const, title: 'Dealing with Contention', prompt: 'Review the Dealing with Contention building block in a fresh scenario.' };
  const points = [{ id: 'occ', result: 'mastered' as const, evidence: 'Drew a version check.' }, { id: 'high-contention', result: 'mastered' as const, evidence: 'Queued bids.' }];
  const blockAttempt = (extra: object = {}) => ({ attempt_id: 'block-1', criteria: criteria('sd-blocks'), reflection: 'I reached for a version column.',
    completed_on: '2026-11-14', points, ...extra });
  const rotation = async (practice: Practice) => {
    const review = await practice.review(id) as unknown as { block: { points: { id: string; examined: number; last_result: string | null }[] } };
    return review.block.points.map(point => [point.id, point.examined, point.last_result]);
  };

  it('lists every block with its item and adds only its own entry adaptations', async () => {
    const { practice } = setup();
    const workflow = await practice.workflow('sd-blocks');
    expect(workflow).toMatchObject({ selected_domain: 'sd-blocks', time_limits: { 'sd-blocks': configuredLimits['sd-blocks'] }, placement_intervals: { 'sd-blocks': 14 },
      pass_criteria: { 'sd-blocks': [{ id: 'no_substantive_help' }, { id: 'within_time_limit' }, { id: 'points_answered' }] },
      blocks: [{ id: 'dealing-with-contention', title: 'Dealing with Contention', note: 'Learning/Practice/System-Design/Design Patterns/Dealing with Contention.md',
        points: 4, item_id: id, item: null }, { id: 'redis', title: 'Redis', points: 4, item_id: 'sdb-redis', item: null }] });
    expect(workflow.documents).toEqual(expect.arrayContaining(['.agents/skills/sd-blocks/SKILL.md', 'Learning/Practice/Review/Content/sd-blocks.md']));
    expect(workflow.entry).toContain('## MCP adaptations for SD Blocks');
    expect(workflow.entry).not.toContain('## MCP adaptations for System Design');
    expect((await practice.workflow('algorithm')).entry).not.toContain('## MCP adaptations');
    expect((await practice.workflow('system-design')).entry).not.toContain('## MCP adaptations for SD Blocks');
  });

  it('places a familiar block, records its points and rotates the points of the next review', async () => {
    const { store, practice } = setup();
    expect(await practice.finishRound({ topic, attempt: blockAttempt({ placement: true }) }))
      .toMatchObject({ verified: true, review_count: 1, stage: 4, next_review: '2026-11-28' });
    const text = store.files.get(items + id + '.md')!;
    expect(text).toContain('**Passed** · Placement · Next review 2026-11-28');
    expect(text).toContain('#### Points\n\n- mastered `occ`: Drew a version check.\n- mastered `high-contention`: Queued bids.\n\n#### My reflection');
    expect(await rotation(practice)).toEqual([['conditional-write', 0, null], ['pessimistic-lock', 0, null], ['occ', 1, 'mastered'], ['high-contention', 1, 'mastered']]);
    expect(await practice.finishRound({ topic, attempt: blockAttempt({ attempt_id: 'block-2', criteria: criteria('sd-blocks', ['points_answered']),
      points: [{ id: 'occ', result: 'weak', evidence: 'Forgot the retry.' }, { id: 'conditional-write', result: 'partial', evidence: 'Guard unclear.' }] }) }))
      .toMatchObject({ review_count: 2, stage: 3, next_review: '2026-11-15' });
    expect(await rotation(practice)).toEqual([['occ', 2, 'weak'], ['conditional-write', 1, 'partial'], ['pessimistic-lock', 0, null], ['high-contention', 1, 'mastered']]);
    expect(((await practice.workflow('sd-blocks')) as unknown as { blocks: unknown }).blocks).toMatchObject([{ item: { id, status: 'active', stage: 3, next_review: '2026-11-15' } }, { item: null }]);
    await expect(practice.finishRound({ topic, attempt: blockAttempt({ attempt_id: 'block-3', placement: true }) })).rejects.toThrow('placement_requires_first_attempt');
  });

  it('examines the points mastered fewest times first', async () => {
    const { practice } = setup();
    const round = (attempt_id: string, results: Record<string, 'mastered' | 'partial' | 'weak'>) => practice.finishRound({ topic, attempt: blockAttempt({ attempt_id,
      criteria: criteria('sd-blocks', Object.values(results).every(result => result === 'mastered') ? [] : ['points_answered']),
      points: Object.entries(results).map(([point, result]) => ({ id: point, result, evidence: 'e' })) }) });
    await round('one', { occ: 'mastered', 'high-contention': 'weak' });
    await round('two', { occ: 'mastered', 'high-contention': 'partial' });
    await round('three', { 'high-contention': 'mastered', 'pessimistic-lock': 'mastered', 'conditional-write': 'mastered' });
    // Same round and count fall back to the map's order; `occ` is mastered twice, so it waits although it was examined longest ago.
    expect(await rotation(practice)).toEqual([['conditional-write', 1, 'mastered'], ['pessimistic-lock', 1, 'mastered'], ['high-contention', 3, 'mastered'], ['occ', 2, 'mastered']]);
  });

  it('orders same-day reviews by their recorded order', async () => {
    const { practice } = setup();
    const weak = (point: string) => ({ id: point, result: 'weak' as const, evidence: 'e' });
    const failed = criteria('sd-blocks', ['points_answered']);
    await practice.finishRound({ topic, attempt: blockAttempt({ criteria: failed, points: [weak('pessimistic-lock')] }) });
    await practice.finishRound({ topic, attempt: blockAttempt({ attempt_id: 'block-2', criteria: failed, points: [weak('conditional-write')] }) });
    // Only the later one is the latest round; the earlier miss keeps its place after the points never examined.
    expect(await rotation(practice)).toEqual([['conditional-write', 1, 'weak'], ['occ', 0, null], ['high-contention', 0, null], ['pessimistic-lock', 1, 'weak']]);
  });

  describe('the points missed in the latest round', () => {
    type Result = 'mastered' | 'partial' | 'weak';
    const env = () => {
      const { store } = setup(); let day = '2026-11-14';
      const practice = () => new Practice(store, new FileIndex(store), settings(), AbortSignal.timeout(10000), { writer: store, now: () => new Date(day + 'T02:00:00Z') });
      const round = (on: string, results: Record<string, Result>, extra: object = {}) => {
        day = on;
        return practice().finishRound({ topic, attempt: blockAttempt({ attempt_id: `block-${on}`, completed_on: on, criteria: criteria('sd-blocks', Object.values(results).every(result => result === 'mastered') ? [] : ['points_answered']),
          points: Object.entries(results).map(([point, result]) => ({ id: point, result, evidence: 'e' })), ...extra }) });
      };
      const rows = async () => (await practice().review(id) as unknown as { block: { points: { id: string; last_result: Result | null; last_examined: string | null }[] } }).block.points;
      return { store, round, rows, order: async () => (await rows()).map(row => row.id) };
    };

    it('come first, weak before partial, each in the usual order, whatever the order they were sent in', async () => {
      const both = env(); await both.round('2026-11-14', { 'high-contention': 'partial', occ: 'weak' });
      expect(await both.order()).toEqual(['occ', 'high-contention', 'conditional-write', 'pessimistic-lock']);
      const weak = env(); await weak.round('2026-11-14', { 'high-contention': 'weak', 'pessimistic-lock': 'weak', occ: 'mastered' });
      expect(await weak.order()).toEqual(['pessimistic-lock', 'high-contention', 'conditional-write', 'occ']);
    });

    it('count after a primer like after any other round', async () => {
      const primer = (unmet: string[]) => ({ criteria: criteria('sd-blocks', ['no_substantive_help', ...unmet]) });
      const missed = env(); await missed.round('2026-11-14', { occ: 'partial', 'pessimistic-lock': 'mastered' }, primer(['points_answered']));
      expect(await missed.order()).toEqual(['occ', 'conditional-write', 'high-contention', 'pessimistic-lock']);
      const mastered = env(); await mastered.round('2026-11-14', { occ: 'mastered', 'pessimistic-lock': 'mastered' }, primer([]));
      expect(await mastered.order()).toEqual(['conditional-write', 'high-contention', 'pessimistic-lock', 'occ']);
    });

    it('keep their result and date when a later round does not examine them, and then lose their place', async () => {
      const { round, rows } = env();
      await round('2026-11-12', { occ: 'weak', 'high-contention': 'partial' });
      // The newest last_examined with a weak or partial result is how the coach recognises them.
      expect((await rows()).slice(0, 2)).toMatchObject([{ id: 'occ', last_result: 'weak', last_examined: '2026-11-12' }, { id: 'high-contention', last_result: 'partial', last_examined: '2026-11-12' }]);
      await round('2026-11-14', { 'conditional-write': 'mastered' });
      expect(await rows()).toMatchObject([{ id: 'pessimistic-lock', last_result: null, last_examined: null }, { id: 'occ', last_result: 'weak', last_examined: '2026-11-12' },
        { id: 'high-contention', last_result: 'partial', last_examined: '2026-11-12' }, { id: 'conditional-write', last_result: 'mastered', last_examined: '2026-11-14' }]);
    });

    it('do not change when a recorded attempt is sent again with other results', async () => {
      const { round, order } = env(), results: Record<string, Result> = { occ: 'weak', 'pessimistic-lock': 'mastered' };
      await round('2026-11-14', results);
      await round('2026-11-14', { occ: 'mastered', 'pessimistic-lock': 'weak' });
      expect(await order()).toEqual(['occ', 'conditional-write', 'high-contention', 'pessimistic-lock']);
    });

    it('leave out a point that is no longer in the map', async () => {
      const { store, round, order } = env();
      await round('2026-11-14', { occ: 'weak', 'high-contention': 'partial' });
      store.files.set(blockMapPath, blockMapText.replace('- occ: ', '- version-check: '));
      expect(await order()).toEqual(['high-contention', 'conditional-write', 'pessimistic-lock', 'version-check']);
    });
  });

  it.each([[[], 'passed'], [['points_answered'], 'failed']])('tells the latest result with the prompt of a review (unmet: %j)', async (unmet, result) => {
    const { store, practice } = setup(), key = items + id + '.md';
    await practice.add(topic); expect(await practice.review(id)).toMatchObject({ last_result: null });
    await practice.finishRound({ topic, attempt: blockAttempt({ criteria: criteria('sd-blocks', unmet), points: unmet.length ? [{ ...points[0], result: 'weak' }] : points }) });
    const review = await practice.review(id); expect(review).toMatchObject({ last_result: result }); expect(review).not.toHaveProperty('history');
    // An old item has no saved result, so its history tells.
    store.files.set(key, store.files.get(key)!.replace(/^last_result: .*\n/mu, '')); expect(await practice.review(id)).toMatchObject({ last_result: result });
  });

  it('reads the notes its map links while System Design is off, and nothing else of System Design', async () => {
    const { store, practice } = setup();
    disable(store, 'system-design');
    for (const note of [...blockNotes.map(note => `Learning/Practice/System-Design/${note}.md`), 'Learning/Practice/System-Design/Blocks.md']) {
      await expect(practice.readNote(note)).resolves.toMatchObject({ path: note });
    }
    store.files.set(sd + 'Solutions/Bitly/progress.md', '# progress\n');
    await expect(practice.readNote('Learning/Practice/System-Design/Solutions/Bitly/progress.md')).rejects.toThrow('domain_module_disabled');
    disable(store, 'sd-blocks');
    await expect(practice.readNote('Learning/Practice/System-Design/Key Technologies/Redis.md')).rejects.toThrow('domain_module_disabled');
  });

  it('records an ordinary first attempt and reports an archived item from its note', async () => {
    const { store, practice } = setup();
    expect(await practice.finishRound({ topic, attempt: blockAttempt({ criteria: criteria('sd-blocks', ['no_substantive_help']) }) }))
      .toMatchObject({ stage: 0, next_review: '2026-11-15' });
    store.files.set(items + id + '.md', store.files.get(items + id + '.md')!.replace('status: active', 'status: archived'));
    expect(((await practice.workflow('sd-blocks')) as unknown as { blocks: unknown }).blocks).toMatchObject([{ item: { id, status: 'archived' } }, { item: null }]);
  });

  it.each([
    { name: 'no points', attempt: { points: undefined }, error: 'block_points_required' },
    { name: 'a point of another block', attempt: { points: [{ id: 'ttl', result: 'mastered', evidence: 'e' }] }, error: 'block_points_mismatch' },
    { name: 'a repeated point', attempt: { points: [points[0], points[0]] }, error: 'block_points_mismatch' },
  ])('refuses an attempt with $name before creating its item', async ({ attempt, error }) => {
    const { store, practice } = setup();
    await expect(practice.finishRound({ topic, attempt: blockAttempt(attempt) })).rejects.toThrow(error);
    expect(store.writes).toEqual([]);
  });

  it.each([
    { name: 'met with a partial point', criteria: criteria('sd-blocks'), points: [{ id: 'occ', result: 'mastered' as const, evidence: 'e' }, { id: 'conditional-write', result: 'partial' as const, evidence: 'e' }] },
    { name: 'unmet with every point mastered', criteria: criteria('sd-blocks', ['points_answered']), points },
  ])('refuses points_answered $name before creating its item', async ({ criteria: judged, points: results }) => {
    const { store, practice } = setup();
    const attempt = blockAttempt({ criteria: judged, points: results });
    await expect(practice.finishRound({ topic, attempt })).rejects.toThrow('points_answered_mismatch');
    expect(store.writes).toEqual([]);
  });

  it('returns a recorded attempt on retry even after its block changed in the map', async () => {
    const { store, practice } = setup();
    const first = await practice.finishRound({ topic, attempt: blockAttempt({ placement: true }) });
    const writes = store.writes.length;
    store.files.set(blockMapPath, blockMapText.replace('- occ: ', '- version-check: '));
    expect(await practice.finishRound({ topic, attempt: blockAttempt({ placement: true }) })).toMatchObject({ verified: true, review_count: 1, stage: first.stage });
    const note = await practice.review(id) as { revision: string };
    expect(await practice.record({ ...blockAttempt({ placement: true }), id, revision: note.revision })).toMatchObject({ recorded: false, review_count: 1 });
    expect(store.writes.length).toBe(writes);
  });

  it('keeps points and placements to the modules that declare them, and items to blocks of the map', async () => {
    const { store, practice } = await seeded();
    await expect(practice.record(attempt(store.tag(items + item.id + '.md'), { points }))).rejects.toThrow('unsupported_practice_domain');
    await expect(practice.record(attempt(store.tag(items + item.id + '.md'), { placement: true }))).rejects.toThrow('placement_not_supported');
    for (const unknown of ['sdb-kafka', 'dealing-with-contention']) {
      await expect(practice.add({ ...topic, id: unknown })).rejects.toThrow('unknown_block');
    }
    expect(store.writes).toEqual([items + item.id + '.md']);
  });

  it('makes SD Blocks unavailable for a missing or invalid map and lists each error', async () => {
    const { store, practice } = setup();
    store.files.delete(blockMapPath);
    expect(await practice.workflow()).toMatchObject({ availability: 'partial', unavailable_domains: [{ domain: 'sd-blocks', status: 'unavailable', reason: 'block_map_missing' }] });
    await expect(practice.workflow('sd-blocks')).rejects.toThrow('block_map_missing');
    store.files.set(blockMapPath, blockMapText.replace('- hot-keys: Hot key mitigation\n', ''));
    expect(await practice.workflow()).toMatchObject({ unavailable_domains: [{ domain: 'sd-blocks', reason: 'invalid_block_map', errors: ['line 16: block "redis" has 3 points; it needs 4 to 20'] }] });
    store.files.set(blockMapPath, blockMapText); store.files.delete(sd + 'Key Technologies/Redis.md');
    expect(await practice.workflow()).toMatchObject({ unavailable_domains: [{ domain: 'sd-blocks', reason: 'invalid_block_map', errors: ['linked note does not exist: Key Technologies/Redis'] }] });
    await expect(practice.reviews({ domain: 'sd-blocks' })).rejects.toThrow('invalid_block_map');
    await expect(practice.finishRound({ topic, attempt: blockAttempt() })).rejects.toThrow('invalid_block_map');
    await expect(practice.workflow('algorithm')).resolves.toMatchObject({ status: 'ready' });
    expect(store.writes).toEqual([]);
  });

  it('drafts and saves one canvas per review under its block folder only', async () => {
    const { store, practice } = setup();
    const draft = await practice.blockTemplate({ block: 'redis', attempt_id: 'block-9', scenario: 'A flash sale reads one product page.\nDraw the read path.' });
    const path = 'Learning/Practice/System-Design/Blocks/Reviews/redis/2026-11-14-block-9.excalidraw.md';
    expect(draft).toMatchObject({ saved: false, canvas: { path } });
    for (const field of draft.canvas.drawing.elements) expect(field).toMatchObject({ autoResize: true, text: field.originalText });
    expect(draft.canvas.drawing.elements.map(element => element.text)).toEqual(['Block review: Redis', 'Scenario\nA flash sale reads one product page.\nDraw the read path.']);
    expect(store.writes).toEqual([]);
    expect(await practice.saveCanvas(path, { scene: draft.canvas.drawing }, null)).toMatchObject({ path, verified: true });
    expect(await practice.designCanvas(path)).toMatchObject({ path, drawing: draft.canvas.drawing });
    await expect(practice.blockTemplate({ block: 'kafka', attempt_id: 'block-9', scenario: 'x' })).rejects.toThrow('unknown_block');
    for (const denied of ['Learning/Practice/System-Design/Blocks/Other.excalidraw.md', 'Learning/Practice/System-Design/Blocks/Reviews/redis/notes.md',
      'Learning/Practice/System-Design/Blocks.md']) {
      await expect(practice.saveCanvas(denied, { scene: draft.canvas.drawing }, null)).rejects.toThrow('invalid_path');
    }
    expect(() => validatePracticeWritePath('Learning/Practice/System-Design/Blocks.md')).toThrow('invalid_path');
    expect(validatePracticeWritePath(path)).toBe('sd-blocks');
    expect(await practice.readNote('Learning/Practice/System-Design/Blocks.md')).toMatchObject({ text: blockMapText });
    disable(store, 'sd-blocks');
    await expect(practice.designCanvas(path)).rejects.toThrow('domain_module_disabled');
  });
});

describe('block signals from System Design rounds', () => {
  const block = 'sdb-dealing-with-contention';
  const observe = (id: string, blockId: string | undefined, performance: 'mastered' | 'partial' | 'weak' | 'uncovered', learner = true) =>
    ({ observation_id: id, concept_id: 'contention.' + id, ...(blockId ? { block: blockId } : {}), performance, learner, summary: `Answered ${performance}.`, anchor: 'Assessment' });
  const enroll = (practice: Practice) => practice.finishRound({ topic: { id: block, domain: 'sd-blocks', title: 'Dealing with Contention',
    prompt: 'Review the Dealing with Contention building block in a fresh scenario.' }, attempt: { attempt_id: 'block-1', criteria: criteria('sd-blocks'),
    reflection: 'Version column.', completed_on: '2026-11-13', placement: true, points: [{ id: 'occ', result: 'mastered', evidence: 'e' }] } });
  const round = async (practice: Practice, folder: string, attempt: object) => {
    const progress = `Learning/Practice/System-Design/Solutions/${folder}/progress.md`;
    try { await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n'); }
    catch (error) { if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error; }
    return practice.finishRound({ topic: designRequest, progress_path: progress, attempt: { criteria: criteria('system-design'), attempt_id: folder,
      reflection: 'My answer.', completed_on: '2026-11-14', ...attempt } });
  };
  const weakRound = { problem: 'ticketmaster', criteria: criteria('system-design', ['core_blocks_partial']),
    concept_observations: [observe('lock', 'dealing-with-contention', 'weak'), observe('cache', 'redis', 'partial'), observe('hint', 'redis', 'weak', false)] };

  it('brings a weakly answered block forward, reports blocks without items and is idempotent on retry', async () => {
    const { store, practice } = setup();
    expect(await enroll(practice)).toMatchObject({ stage: 4, next_review: '2026-11-27' });
    expect(await round(practice, 'contention-r1', weakRound)).toMatchObject({ verified: true, block_signals: [
      { block: 'dealing-with-contention', item_id: block, result: 'pulled_forward' }, { block: 'redis', item_id: 'sdb-redis', result: 'not_enrolled' }] });
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ status: 'active', stage: 4, next_review: '2026-11-15' });
    expect(await round(practice, 'contention-r1', weakRound)).toMatchObject({ review_count: 1, block_signals: [{ result: 'unchanged' }, { result: 'not_enrolled' }] });
    const profile = store.files.get(root + 'Learning/Practice/System-Design/Profile.md')!;
    expect(profile).toContain('## Block: dealing-with-contention\n\n### contention.lock\n\nCurrent: weak.');
    expect(profile).toContain('## Block: redis\n\n### contention.cache');
  });

  it('reactivates an archived block at the stage it reached', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    const path = items + block + '.md';
    store.files.set(path, store.files.get(path)!.replace('status: active', 'status: archived\narchived_on: 2026-11-13').replace('next_review: 2026-11-27', 'next_review: null'));
    expect(await round(practice, 'contention-r2', weakRound)).toMatchObject({ block_signals: [{ block: 'dealing-with-contention', result: 'reactivated' }, { result: 'not_enrolled' }] });
    const metadata = parseFrontmatter(store.files.get(path)!)!.metadata;
    expect(metadata).toMatchObject({ status: 'active', stage: 4, next_review: '2026-11-15' });
    expect(metadata).not.toHaveProperty('archived_on');
  });

  it('leaves an unstarted block, and one reviewed after the round, unchanged', async () => {
    const { store, practice } = setup();
    await practice.add({ id: block, domain: 'sd-blocks', title: 'Dealing with Contention', prompt: 'p' });
    expect(await round(practice, 'unstarted', weakRound)).toMatchObject({ block_signals: [{ result: 'unchanged' }, { result: 'not_enrolled' }] });
    const later = setup();
    await enroll(later.practice);
    expect(await round(later.practice, 'earlier', { ...weakRound, completed_on: '2026-11-12' })).toMatchObject({ block_signals: [{ result: 'unchanged' }, { result: 'not_enrolled' }] });
    expect(parseFrontmatter(later.store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
    expect(store.files.get(items + block + '.md')).toContain('review_count: 0');
  });

  it('keeps a block reviewed on the round\'s day, since dates cannot order the two', async () => {
    const { store, practice } = setup();
    await practice.finishRound({ topic: { id: block, domain: 'sd-blocks', title: 'Dealing with Contention', prompt: 'p' }, attempt: { attempt_id: 'same-day',
      criteria: criteria('sd-blocks'), reflection: 'r', completed_on: '2026-11-14', placement: true, points: [{ id: 'occ', result: 'mastered', evidence: 'e' }] } });
    expect(await round(practice, 'same-day-round', weakRound)).toMatchObject({ block_signals: [{ block: 'dealing-with-contention', result: 'unchanged' }, { result: 'not_enrolled' }] });
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-28' });
  });

  it('never moves an item of another domain that holds the block item id', async () => {
    const { store, practice } = setup();
    await practice.finishRound({ topic: { id: block, domain: 'algorithm', title: 'Contention', prompt: 'Solve it.' }, attempt: { attempt_id: 'algo-1',
      criteria: criteria('algorithm'), reflection: 'r', completed_on: '2026-11-14' } });
    const before = store.files.get(items + block + '.md');
    expect(await round(practice, 'collision', weakRound)).toMatchObject({ block_signals: [{ block: 'dealing-with-contention', result: 'not_enrolled' }, { result: 'not_enrolled' }] });
    expect(store.files.get(items + block + '.md')).toBe(before);
  });

  it('signals a retry from the recorded round, not from its payload', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    const mastered = { problem: 'ticketmaster', concept_observations: [observe('lock', 'dealing-with-contention', 'mastered')] };
    expect(await round(practice, 'retry', mastered)).not.toHaveProperty('block_signals');
    expect(await round(practice, 'retry', { ...weakRound, concept_observations: [observe('lock2', 'dealing-with-contention', 'weak'), observe('queue', 'kafka', 'weak')] }))
      .toMatchObject({ verified: true, review_count: 1 });
    expect(await round(practice, 'retry', mastered)).not.toHaveProperty('block_signals');
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
  });

  it('sends no signal while SD Blocks is off, and none for mastered or untagged answers', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    expect(await round(practice, 'mastered', { problem: 'ticketmaster', concept_observations: [observe('lock', 'dealing-with-contention', 'mastered'), observe('free', undefined, 'weak')] }))
      .not.toHaveProperty('block_signals');
    disable(store, 'sd-blocks');
    expect(await round(practice, 'off', weakRound)).toMatchObject({ block_signals: [{ block: 'dealing-with-contention', result: 'sd_blocks_unavailable' }, { result: 'sd_blocks_unavailable' }] });
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
  });

  it.each([
    { name: 'core blocks met with a weak core block', attempt: { ...weakRound, criteria: criteria('system-design') }, error: 'core_blocks_mismatch' },
    { name: 'core blocks met without a core block observation', attempt: { problem: 'ticketmaster', concept_observations: [observe('cache', 'redis', 'mastered')] }, error: 'core_blocks_mismatch' },
    { name: 'core blocks unmet with every core block answered', attempt: { problem: 'ticketmaster', criteria: criteria('system-design', ['core_blocks_partial']),
      concept_observations: [observe('lock', 'dealing-with-contention', 'partial')] }, error: 'core_blocks_mismatch' },
    { name: 'a problem missing from the map', attempt: { problem: 'bitly' }, error: 'unknown_problem' },
    { name: 'an observation of an unknown block', attempt: { concept_observations: [observe('queue', 'kafka', 'weak')] }, error: 'unknown_block' },
  ])('refuses $name before any write', async ({ attempt, error }) => {
    const { store, practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/refused/progress.md';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const writes = store.writes.length;
    await expect(practice.finishRound({ topic: designRequest, progress_path: progress, attempt: { criteria: criteria('system-design'), attempt_id: 'refused',
      reflection: 'r', completed_on: '2026-11-14', ...attempt } })).rejects.toThrow(error);
    expect(store.writes.length).toBe(writes);
  });

  it.each([
    { name: 'met with a weak concept', met: true, observations: [observe('lock', undefined, 'weak')], error: 'core_blocks_mismatch' },
    { name: 'missing coverage alone cannot register a failure', met: false, observations: [], error: 'core_assessment_incomplete' },
    { name: 'met without an answer for a concept', met: true, observations: [], error: 'core_blocks_mismatch' },
    { name: 'unmet with every concept answered', met: false, observations: [observe('lock', undefined, 'partial')], error: 'core_blocks_mismatch' },
    { name: 'met with every concept answered', met: true, observations: [observe('lock', undefined, 'mastered'), observe('hint', undefined, 'weak', false)] },
  ])('without a problem row, checks core blocks against the concepts: $name', async ({ met, observations, error }) => {
    const { practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/concepts/progress.md';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const finish = practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.lock'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design', met ? [] : ['core_blocks_partial']), attempt_id: 'concepts', reflection: 'r', completed_on: '2026-11-14', concept_observations: observations } });
    if (error) await expect(finish).rejects.toThrow(error);
    else await expect(finish).resolves.toMatchObject({ verified: true, review_count: 1 });
  });

  it('records a standalone review of a concept-bearing item without checking evidence it cannot carry', async () => {
    const { store, practice } = setup();
    await practice.add({ ...designRequest, concept_ids: ['contention.lock'] });
    const recorded = await practice.record({ id: designRequest.id, revision: store.tag(items + designRequest.id + '.md'), attempt_id: 'standalone',
      criteria: criteria('system-design'), reflection: 'r', completed_on: '2026-11-14' });
    expect(recorded).toMatchObject({ recorded: true, passed: true });
  });

  it('judges core coverage on the evidence as stored: saved observations count and repeated ids are refused', async () => {
    const { store, practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/stored/progress.md';
    const saved = '```practice-observations\n' + stringify([{ ...observe('lock', undefined, 'mastered'), attempt_id: 'stored' }]) + '```\n';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n\n' + saved);
    const finish = (observations: object[]) => practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.lock'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design'), attempt_id: 'stored', reflection: 'r', completed_on: '2026-11-14', concept_observations: observations as never } });
    const writes = store.writes.length;
    await expect(finish([observe('cache', 'redis', 'partial'), observe('cache', 'redis', 'weak')])).rejects.toThrow('duplicate_observation_id');
    expect(store.writes.length).toBe(writes);
    await expect(finish([])).resolves.toMatchObject({ verified: true, review_count: 1 });
  });

  it('judges core coverage on the saved evidence that survives a repeated id', async () => {
    const { practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/repeated/progress.md';
    // The later copy of a repeated id wins when the assessment is stored, and it belongs to another attempt.
    const saved = '```practice-observations\n' + stringify([{ ...observe('lock', undefined, 'mastered'), attempt_id: 'repeated' },
      { ...observe('lock', undefined, 'weak'), attempt_id: 'other' }]) + '```\n';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n\n' + saved);
    await expect(practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.lock'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design'), attempt_id: 'repeated', reflection: 'r', completed_on: '2026-11-14', concept_observations: [] } }))
      .rejects.toThrow('core_blocks_mismatch');
  });

  it('can replay an exact registration confirmed before the coverage rule changed', async () => {
    const { practice, store } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/legacy-confirmed/progress.md';
    const topic = { ...designRequest, concept_ids: ['contention.lock'] };
    const attempt = { criteria: criteria('system-design', ['core_blocks_partial']), attempt_id: 'legacy-confirmed',
      completed_on: '2026-11-14', concept_observations: [] };
    await practice.add(topic);
    const pending = '---\n' + stringify({ topic: topic.title, tags: ['system-design/wip'],
      round_id: attempt.attempt_id, review_item_id: topic.id, round_completed_on: attempt.completed_on,
      confirmed_registration: { topic, attempt } }) + '---\n## Assessment\n';
    await expect(practice.createNote(progress, pending)).rejects.toThrow('use_practice_finish_round');
    store.files.set(root + progress, pending); // Server checkpoint left by an older deployment.
    await expect(practice.finishRound({ topic, attempt, progress_path: progress })).resolves.toMatchObject({ verified: true, review_count: 1 });
  });

  it('rechecks against the concept list a concurrent first finish stored', async () => {
    const { store, practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/race/progress.md';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const add = practice.add.bind(practice);
    // Another finish registers the item with its own concepts between this finish's preflight and its registration.
    practice.add = async topic => { await add({ ...topic, concept_ids: ['contention.queue'] }); return add(topic); };
    await expect(practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.lock'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design'), attempt_id: 'race', reflection: 'r', completed_on: '2026-11-14', concept_observations: [observe('lock', undefined, 'mastered')] } }))
      .rejects.toThrow('core_blocks_mismatch');
    expect(store.files.get(items + designRequest.id + '.md')).not.toContain('race');
    // The session is not bound yet, so the corrected judgment can be finished.
    expect(parseFrontmatter(store.files.get(root + progress)!)!.metadata).not.toHaveProperty('confirmed_registration');
    practice.add = add;
    await expect(practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.queue'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design'), attempt_id: 'race', reflection: 'r', completed_on: '2026-11-14',
      concept_observations: [{ ...observe('lock', undefined, 'mastered'), concept_id: 'contention.queue' }] } })).resolves.toMatchObject({ verified: true, review_count: 1 });
  });

  it('lets only the finish that claims an unbound session register an item', async () => {
    const { store, practice } = setup();
    const progress = 'Learning/Practice/System-Design/Solutions/claim/progress.md';
    await practice.createNote(progress, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const put = store.put.bind(store);
    let raced = false;
    // Another finish with another item id claims the session between this finish's read and its claim.
    store.put = async (key, text, condition, signal) => {
      if (!raced && key === root + progress) {
        raced = true;
        store.files.set(key, store.files.get(key)!.replace('tags:', 'round_id: other\nreview_item_id: sysd-other\ntags:'));
      }
      return put(key, text, condition, signal);
    };
    await expect(practice.finishRound({ topic: { ...designRequest, concept_ids: ['contention.lock'] }, progress_path: progress, attempt: {
      criteria: criteria('system-design'), attempt_id: 'claim', reflection: 'r', completed_on: '2026-11-14', concept_observations: [observe('lock', undefined, 'mastered')] } }))
      .rejects.toThrow('revision_conflict');
    expect(store.files.has(items + designRequest.id + '.md')).toBe(false);
  });

  it('refuses a recorded attempt id from a session it was not recorded from', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    await round(practice, 'reused', { problem: 'ticketmaster', concept_observations: [observe('lock', 'dealing-with-contention', 'mastered')] });
    const fresh = 'Learning/Practice/System-Design/Solutions/fresh/progress.md';
    await practice.createNote(fresh, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const before = store.files.get(root + fresh);
    await expect(practice.finishRound({ topic: designRequest, progress_path: fresh, attempt: { criteria: criteria('system-design', ['core_blocks_partial']),
      attempt_id: 'reused', reflection: 'r', completed_on: '2026-11-14', problem: 'ticketmaster', concept_observations: [observe('lock2', 'dealing-with-contention', 'weak')] } }))
      .rejects.toThrow('attempt_already_recorded');
    expect(store.files.get(root + fresh)).toBe(before);
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
  });

  it('lets only the session that records a raced attempt id store evidence or send signals', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    const notePath = (folder: string) => `Learning/Practice/System-Design/Solutions/${folder}/progress.md`;
    for (const folder of ['race-a', 'race-b']) {
      await practice.createNote(notePath(folder), '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    }
    const finish = (folder: string, performance: 'mastered' | 'weak') => practice.finishRound({ topic: designRequest, progress_path: notePath(folder), attempt: {
      criteria: criteria('system-design', performance === 'weak' ? ['core_blocks_partial'] : []), attempt_id: 'raced', reflection: 'r', completed_on: '2026-11-14',
      problem: 'ticketmaster', concept_observations: [observe(folder, 'dealing-with-contention', performance)] } });
    const add = practice.add.bind(practice);
    // Session A records the same attempt id after B has passed its own checks and claimed its note.
    practice.add = async topic => { practice.add = add; await finish('race-a', 'mastered'); return add(topic); };
    await expect(finish('race-b', 'weak')).rejects.toThrow('attempt_already_recorded');
    await expect(finish('race-b', 'weak')).rejects.toThrow('attempt_already_recorded');
    // B's payload sits in its confirmed registration, but its assessment stores no evidence.
    expect(store.files.get(root + notePath('race-b'))).not.toContain('```practice-observations');
    expect(store.files.get(root + notePath('race-a'))).toContain('```practice-observations');
    expect(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.metadata).toMatchObject({ review_count: 1, attempt_sessions: { raced: notePath('race-a') } });
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
  });

  it('refuses a session whose attempt id a standalone review recorded meanwhile', async () => {
    const { store, practice } = setup();
    await enroll(practice);
    const fresh = 'Learning/Practice/System-Design/Solutions/standalone-race/progress.md';
    await practice.createNote(fresh, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    const add = practice.add.bind(practice);
    // A standalone review records the same attempt id after this finish has passed its checks and claimed its note.
    practice.add = async topic => {
      practice.add = add;
      const created = await add(topic);
      await practice.record({ id: designRequest.id, revision: store.tag(items + designRequest.id + '.md'), attempt_id: 'raced',
        criteria: criteria('system-design'), reflection: 'r', completed_on: '2026-11-14' });
      return created;
    };
    await expect(practice.finishRound({ topic: designRequest, progress_path: fresh, attempt: { criteria: criteria('system-design', ['core_blocks_partial']),
      attempt_id: 'raced', reflection: 'r', completed_on: '2026-11-14', problem: 'ticketmaster',
      concept_observations: [observe('lock', 'dealing-with-contention', 'weak')] } })).rejects.toThrow('attempt_already_recorded');
    expect(parseFrontmatter(store.files.get(items + designRequest.id + '.md')!)!.metadata).toMatchObject({ attempt_sessions: { raced: 'standalone' } });
    expect(store.files.get(root + fresh)).not.toContain('```practice-observations');
    expect(parseFrontmatter(store.files.get(items + block + '.md')!)!.metadata).toMatchObject({ next_review: '2026-11-27' });
  });

  it('reports a block item id held by an unregistered domain as not enrolled', async () => {
    const { store, practice } = setup();
    await practice.finishRound({ topic: { id: block, domain: 'algorithm', title: 'Contention', prompt: 'Solve it.' }, attempt: { attempt_id: 'algo-1',
      criteria: criteria('algorithm'), reflection: 'r', completed_on: '2026-11-13' } });
    store.files.set(items + block + '.md', store.files.get(items + block + '.md')!.replace('domain: algorithm', 'domain: behavioral'));
    const before = store.files.get(items + block + '.md');
    expect(await round(practice, 'retired', weakRound)).toMatchObject({ verified: true, block_signals: [{ block: 'dealing-with-contention', result: 'not_enrolled' }, { result: 'not_enrolled' }] });
    expect(store.files.get(items + block + '.md')).toBe(before);
  });

  it('keeps the problem to System Design', async () => {
    const { store, practice } = await seeded();
    await expect(practice.record(attempt(store.tag(items + item.id + '.md'), { problem: 'ticketmaster' }))).rejects.toThrow('unsupported_practice_domain');
    await expect(practice.finishRound({ topic: { id: block, domain: 'sd-blocks', title: 'Dealing with Contention', prompt: 'p' }, attempt: { attempt_id: 'b', criteria: criteria('sd-blocks'),
      reflection: 'r', completed_on: '2026-11-14', problem: 'ticketmaster', points: [{ id: 'occ', result: 'mastered', evidence: 'e' }] } })).rejects.toThrow('unsupported_practice_domain');
  });
});

describe('the deep dives of a System Design problem', () => {
  const note = sd + 'Question Breakdowns/Ticketmaster.md';
  const breakdown = '# Tickets\n## High-Level Design\n### 1) Users can book\n## Potential Deep Dives\n### 1) Alpha?\n### 2) Beta?\n### 3) Gamma?\n## Bonus Deep Dives\n### 4) Delta?\n### 5) Epsilon?\n';
  const itemKey = items + designRequest.id + '.md';
  type Result = 'mastered' | 'partial' | 'weak';
  const dive = (id: string, result: Result) => ({ id, result, evidence: `Answered ${id}.` });
  const env = () => { const all = setup(); all.store.files.set(note, breakdown); return all; };
  const finish = async (practice: Practice, folder: string, attempt: object) => {
    const progress_path = `Learning/Practice/System-Design/Solutions/${folder}/progress.md`;
    try { await practice.createNote(progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n'); }
    catch (error) { if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error; }
    return practice.finishRound(finishRoundSchema.parse({ topic: designRequest, progress_path, attempt: { criteria: criteria('system-design'), attempt_id: folder,
      reflection: 'My answer.', completed_on: '2026-11-14', problem: 'ticketmaster',
      concept_observations: [{ observation_id: folder, concept_id: 'contention.lock', block: 'dealing-with-contention', performance: 'mastered', summary: 's', anchor: 'a' }], ...attempt } }));
  };
  const order = async (practice: Practice) => ((await practice.outline({ id: designRequest.id, problem: 'ticketmaster' })) as unknown as { deep_dives: { id: string; asked: number; last_result: string | null }[] })
    .deep_dives.map(row => `${row.id} ${row.asked} ${row.last_result}`);

  it('orders them over several rounds from the item\'s history, under an item id unlike the problem id', async () => {
    const { practice, store } = env();
    expect(await practice.outline({ concept_ids: [], problem: 'ticketmaster' })).toEqual({ problem_concepts: [], follow_ups: [],
      deep_dives: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map(name => ({ id: name.toLowerCase(), title: name + '?', asked: 0, last_result: null, last_asked: null })) });
    // Weak and partial answers do not fail the round.
    expect(await finish(practice, 'one', { completed_on: '2026-11-12', deep_dives: [dive('alpha', 'mastered'), dive('beta', 'partial'), dive('gamma', 'weak')] }))
      .toMatchObject({ verified: true, review_count: 1, stage: 1 });
    expect(store.files.get(itemKey)).toContain('#### Deep Dives\n\n- mastered `alpha`: Answered alpha.\n- partial `beta`: Answered beta.\n- weak `gamma`: Answered gamma.\n\n#### My reflection');
    expect(await order(practice)).toEqual(['delta 0 null', 'epsilon 0 null', 'gamma 1 weak', 'beta 1 partial', 'alpha 1 mastered']);
    await finish(practice, 'two', { completed_on: '2026-11-13', deep_dives: [dive('delta', 'weak'), dive('epsilon', 'mastered'), dive('gamma', 'weak')] });
    expect(await order(practice)).toEqual(['gamma 2 weak', 'delta 1 weak', 'beta 1 partial', 'alpha 1 mastered', 'epsilon 1 mastered']);
    // A round that asks none keeps the order.
    await finish(practice, 'three', {});
    await finish(practice, 'four', { deep_dives: [] });
    expect(store.files.get(itemKey)!.match(/#### Deep Dives/gu)).toHaveLength(2);
    expect(await practice.outline({ id: designRequest.id, problem: 'ticketmaster' })).toMatchObject({ deep_dives: [
      { id: 'gamma', asked: 2, last_result: 'weak', last_asked: '2026-11-13' }, { id: 'delta', last_asked: '2026-11-13' }, { id: 'beta', last_asked: '2026-11-12' }, {}, {}] });
    // A changed title counts as never asked.
    store.files.set(note, breakdown.replace('Alpha?', 'Alpha and more?'));
    expect((await order(practice))[0]).toBe('alpha-and-more 0 null');
  });

  it('asks the deep dives mastered fewest times first', async () => {
    const { practice } = env();
    await finish(practice, 'one', { deep_dives: [dive('alpha', 'mastered'), dive('beta', 'weak')] });
    await finish(practice, 'two', { deep_dives: [dive('alpha', 'mastered'), dive('beta', 'partial'), dive('gamma', 'mastered')] });
    await finish(practice, 'three', { deep_dives: [dive('beta', 'mastered'), dive('delta', 'mastered'), dive('epsilon', 'mastered')] });
    expect(await order(practice)).toEqual(['gamma 1 mastered', 'beta 3 mastered', 'delta 1 mastered', 'epsilon 1 mastered', 'alpha 2 mastered']);
  });

  it('returns none for a problem without a row or deep dives, and omits the field without a problem', async () => {
    const { practice, store } = env();
    await practice.add(designRequest);
    expect(await practice.outline({ id: designRequest.id, problem: designRequest.id })).toMatchObject({ deep_dives: [] });
    expect(await practice.outline({ id: designRequest.id })).not.toHaveProperty('deep_dives');
    store.files.set(note, '# Tickets\n');
    expect(await practice.outline({ id: designRequest.id, problem: 'ticketmaster' })).toMatchObject({ deep_dives: [] });
    expect(await finish(practice, 'plain', {})).toMatchObject({ verified: true, review_count: 1 });
  });

  it.each([
    { name: 'an unknown id', attempt: { deep_dives: [dive('alpha', 'weak'), dive('users-can-book', 'weak')] }, error: 'deep_dives_mismatch' },
    { name: 'a repeated id', attempt: { deep_dives: [dive('alpha', 'weak'), dive('alpha', 'mastered')] }, error: 'deep_dives_mismatch' },
    { name: 'deep dives without a problem', attempt: { problem: undefined, deep_dives: [dive('alpha', 'weak')] }, error: 'deep_dives_require_problem' },
  ])('refuses $name before registering anything', async ({ attempt, error }) => {
    const { practice, store } = env();
    await expect(finish(practice, 'refused', attempt)).rejects.toThrow(error);
    expect(store.files.has(itemKey)).toBe(false);
    expect(parseFrontmatter(store.files.get(sd + 'Solutions/refused/progress.md')!)!.metadata).not.toHaveProperty('round_id');
  });

  it('records a retried attempt once, even after the article changed', async () => {
    const { practice, store } = env();
    const attempt = { deep_dives: [dive('alpha', 'weak')] };
    await finish(practice, 'retry', attempt);
    const recorded = store.files.get(itemKey);
    store.files.set(note, breakdown.replace('Alpha?', 'Omega?'));
    expect(await finish(practice, 'retry', attempt)).toMatchObject({ verified: true, review_count: 1 });
    expect(store.files.get(itemKey)).toBe(recorded);
  });

  it('keeps the deep dives of a confirmed registration that later misses the coverage rule', async () => {
    const { practice, store } = env();
    const attempt = { criteria: criteria('system-design', ['core_blocks_partial']), attempt_id: 'confirmed', completed_on: '2026-11-14', problem: 'ticketmaster',
      concept_observations: [], deep_dives: [dive('alpha', 'weak')] };
    const progress_path = 'Learning/Practice/System-Design/Solutions/confirmed/progress.md';
    store.files.set(root + progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'], round_id: 'confirmed', review_item_id: designRequest.id,
      round_completed_on: '2026-11-14', confirmed_registration: { topic: designRequest, attempt } }) + '---\n## Assessment\n');
    await practice.finishRound({ topic: designRequest, attempt, progress_path });
    expect((await order(practice)).at(-1)).toBe('alpha 1 weak');
  });

  it('records them on a standalone review', async () => {
    const { practice, store } = env();
    await practice.add(designRequest);
    await practice.record({ id: designRequest.id, revision: store.tag(itemKey), attempt_id: 'standalone', criteria: criteria('system-design'),
      completed_on: '2026-11-14', problem: 'ticketmaster', deep_dives: [dive('beta', 'partial')] });
    expect((await order(practice)).at(-1)).toBe('beta 1 partial');
  });

  it('refuses a history in which learner text imitates a whole round', async () => {
    const { practice } = env();
    await finish(practice, 'forged', { reflection: 'Notes\n\n### 2026-11-14 \u00b7 Round 2\n\n**Passed** \u00b7 x\n\n#### Pass criteria\n\n- Met `a`: e\n\n#### Deep Dives\n\n- mastered `alpha`: e\n' });
    await expect(order(practice)).rejects.toThrow('invalid_practice_history');
  });

  it('keeps them to System Design', async () => {
    const { store, practice } = await seeded();
    const deep_dives = [dive('alpha', 'weak')];
    await expect(practice.record(attempt(store.tag(items + item.id + '.md'), { deep_dives }))).rejects.toThrow('unsupported_practice_domain');
    await expect(practice.finishRound({ topic: { id: 'sdb-redis', domain: 'sd-blocks', title: 'Redis', prompt: 'p' }, attempt: { attempt_id: 'b', criteria: criteria('sd-blocks'),
      completed_on: '2026-11-14', points: [{ id: 'ttl', result: 'mastered', evidence: 'e' }], deep_dives } })).rejects.toThrow('unsupported_practice_domain');
  });

  it('serves and records them through MCP', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const { createFetchHandler } = await import('../src/handler.js');
    const { store, index } = env(), options = settings();
    const handler = createFetchHandler(options, { store, writer: store, verify: async () => owner, verifyScope: async () => owner, skills: [practiceSkill(options, index)] });
    const client = new Client({ name: 'deep-dives', version: '1' });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(options.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
      const first = await call('practice_design_outline', { concept_ids: [], problem: 'ticketmaster' });
      const { deep_dives } = z.object({ deep_dives: z.array(z.object({ id: z.string() })) }).parse(first.structuredContent);
      const progress_path = 'Learning/Practice/System-Design/Solutions/mcp/progress.md';
      store.files.set(root + progress_path, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
      const finished = await call('practice_finish_round', { topic: designRequest, progress_path, attempt: { attempt_id: 'mcp', completed_on: '2026-11-14', criteria: criteria('system-design'), problem: 'ticketmaster',
        concept_observations: [{ observation_id: 'mcp', concept_id: 'contention.lock', block: 'dealing-with-contention', performance: 'mastered', summary: 's', anchor: 'a' }],
        deep_dives: deep_dives.slice(0, 3).map(row => dive(row.id, 'mastered')) } });
      expect(finished.structuredContent).toMatchObject({ verified: true });
      const next = await call('practice_design_outline', { id: designRequest.id, problem: 'ticketmaster' });
      expect(next.structuredContent).toMatchObject({ deep_dives: [{ id: 'delta', asked: 0 }, { id: 'epsilon', asked: 0 }, { id: 'alpha', asked: 1, last_result: 'mastered', last_asked: '2026-11-14' }, {}, {}] });
    } finally { await client.close(); }
  });
});

describe('the pre-problem check and the roadmap', () => {
  const contention = 'sdb-dealing-with-contention';
  const blockReview = (practice: Practice, attempt_id: string, completed_on: string, passed: boolean, placement = false) =>
    practice.finishRound({ topic: { id: contention, domain: 'sd-blocks', title: 'Dealing with Contention',
      prompt: 'Review the Dealing with Contention building block in a fresh scenario.' }, attempt: { attempt_id, reflection: 'Version column.', completed_on,
      criteria: criteria('sd-blocks', passed ? [] : ['points_answered']), ...(placement ? { placement: true } : {}),
      points: [{ id: 'occ', result: passed ? 'mastered' : 'weak', evidence: 'e' }] } });
  const sdModule = root + 'system/modules/system-design/module.md';
  const plan = 'Learning/Plans/SYSD/00_plan.md';
  const withRoadmap = (store: PracticeStore, setting: unknown, roadmap?: unknown) => {
    const note = parseFrontmatter(domainModule('system-design'))!;
    store.files.set(sdModule, `---\n${stringify({ ...note.metadata, roadmap: setting })}---\n${note.body}`);
    if (roadmap !== undefined) store.files.set(root + plan, `---\n${stringify({ plan: 'SYSD', roadmap })}---\n# Plan\n`);
  };
  const roadmap = [{ phase: 'Baseline', title: 'Bitly', focus: 'Scaling Reads', aliases: ['bitly', 'url shortener'] },
    { phase: 'Patterns', title: 'Ticketmaster', focus: 'Dealing with Contention', aliases: ['ticketmaster'] }];

  it('reports each block of a problem with its review and gap, by id or breakdown title', async () => {
    const { practice } = setup();
    const before = await practice.designPreflight({ breakdown: 'Ticketmaster' });
    expect(before).toEqual({ problem: 'ticketmaster', note: 'Learning/Practice/System-Design/Question Breakdowns/Ticketmaster.md', sd_blocks: 'available', core_gaps: 1, blocks: [
      { id: 'dealing-with-contention', title: 'Dealing with Contention', role: 'core', item_id: contention, review: null, gap: 'not_enrolled' },
      { id: 'redis', title: 'Redis', role: 'uses', item_id: 'sdb-redis', review: null, gap: 'not_enrolled' }] });
    await blockReview(practice, 'placed', '2026-11-13', true, true);
    expect(await practice.designPreflight({ problem: 'ticketmaster' })).toMatchObject({ core_gaps: 0, blocks: [
      { id: 'dealing-with-contention', review: { status: 'active', stage: 4, next_review: '2026-11-27', last_passed: true }, gap: null }, { id: 'redis', gap: 'not_enrolled' }] });
    expect(await practice.designPreflight({ breakdown: 'Question Breakdowns/ticketmaster.md' })).toMatchObject({ problem: 'ticketmaster' });
  });

  it('counts a block whose latest review failed, but not an archived one', async () => {
    const { store, practice } = setup();
    await blockReview(practice, 'placed', '2026-11-13', true, true);
    await blockReview(practice, 'failed', '2026-11-14', false);
    expect(await practice.designPreflight({ problem: 'ticketmaster' })).toMatchObject({ core_gaps: 1, blocks: [
      { id: 'dealing-with-contention', review: { status: 'active', last_passed: false }, gap: 'last_failed' }, { gap: 'not_enrolled' }] });
    const key = items + contention + '.md';
    store.files.set(key, store.files.get(key)!.replace('status: active', 'status: archived'));
    expect(await practice.designPreflight({ problem: 'ticketmaster' })).toMatchObject({ core_gaps: 0, blocks: [{ review: { status: 'archived' }, gap: null }, {}] });
  });

  it('treats an item id held by another domain as no review', async () => {
    const { store, practice } = setup();
    await practice.finishRound({ topic: { id: contention, domain: 'algorithm', title: 'Contention', prompt: 'Solve it.' }, attempt: { attempt_id: 'algo-1',
      criteria: criteria('algorithm'), reflection: 'r', completed_on: '2026-11-13' } });
    expect(store.files.get(items + contention + '.md')).toContain('domain: algorithm');
    expect(await practice.designPreflight({ problem: 'ticketmaster' })).toMatchObject({ core_gaps: 1, blocks: [{ review: null, gap: 'not_enrolled' }, {}] });
  });

  it('returns no blocks for a problem without a row, and no reviews while SD Blocks is unusable', async () => {
    const { store, practice } = setup();
    expect(await practice.designPreflight({ breakdown: 'Design Twitter' })).toEqual({ problem: null, note: null, sd_blocks: null, blocks: [], core_gaps: null });
    expect(await practice.designPreflight({ problem: 'twitter' })).toMatchObject({ problem: null, blocks: [] });
    disable(store, 'sd-blocks');
    expect(await practice.designPreflight({ problem: 'ticketmaster' })).toEqual({ problem: 'ticketmaster', note: expect.any(String), sd_blocks: 'unavailable', core_gaps: null, blocks: [
      { id: 'dealing-with-contention', title: 'Dealing with Contention', role: 'core', item_id: contention, review: null, gap: null },
      { id: 'redis', title: 'Redis', role: 'uses', item_id: 'sdb-redis', review: null, gap: null }] });
    expect(store.reads.filter(key => key.startsWith(items))).toEqual([]);
  });

  it('refuses a check without exactly one name, or while System Design is off', async () => {
    const { store, practice } = setup();
    await expect(practice.designPreflight({})).rejects.toThrow('Provide either problem or breakdown');
    await expect(practice.designPreflight({ problem: 'ticketmaster', breakdown: 'Ticketmaster' })).rejects.toThrow('Provide either problem or breakdown');
    disable(store, 'system-design');
    await expect(practice.designPreflight({ problem: 'ticketmaster' })).rejects.toThrow();
  });

  it('offers the first roadmap problem without a finished session, with its check', async () => {
    const { store, practice, index } = setup();
    withRoadmap(store, plan, roadmap);
    index.finished = [{ folder: 'f/', topic: 'Design a URL Shortener (Bitly)' }];
    index.sessions = [{ folder: 'w/', topic: 'Ticketmaster', current_step: null }];
    const workflow = await practice.workflow('system-design');
    expect(workflow).toMatchObject({ unfinished_sessions: index.sessions, roadmap: { status: 'ready', plan, completed: 1, total: 2, next: {
      phase: 'Patterns', title: 'Ticketmaster', focus: 'Dealing with Contention', preflight: { problem: 'ticketmaster', core_gaps: 1 } } } });
    index.finished.push({ folder: 'g/', topic: 'Design Ticketmaster' });
    expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { completed: 2, next: null } });
    // A problem matches its title when it lists no aliases.
    withRoadmap(store, plan, [{ title: 'Payment System' }]);
    index.finished = [{ folder: 'h/', topic: 'Design a Payment System' }];
    expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { completed: 1, total: 1, next: null } });
    expect(await practice.workflow()).not.toHaveProperty('roadmap');
    // Saved sessions come only with the combined overview and System Design, and the roadmap only with System Design.
    expect(await practice.workflow()).toMatchObject({ unfinished_sessions: index.sessions });
    for (const other of ['algorithm', 'sd-blocks'] as const) {
      const entry = await practice.workflow(other);
      expect(entry).not.toHaveProperty('roadmap'); expect(entry).not.toHaveProperty('unfinished_sessions');
    }
  });

  it('reports the next problem without a row, or with an unusable map, instead of failing', async () => {
    const { store, practice } = setup();
    withRoadmap(store, plan, [{ title: 'Payment System' }]);
    expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { next: { title: 'Payment System', preflight: { problem: null, blocks: [] } } } });
    // The map is loaded once per request, so the broken one is read by a new request.
    const broken = setup();
    withRoadmap(broken.store, plan, roadmap.slice(1));
    broken.store.files.set(blockMapPath, '## broken\n');
    expect(await broken.practice.workflow('system-design')).toMatchObject({ roadmap: { status: 'ready', next: { title: 'Ticketmaster', preflight: { error: 'invalid_block_map' } } } });
  });

  it('reports a missing or invalid roadmap without failing the workflow', async () => {
    const { store, practice } = setup();
    withRoadmap(store, undefined);
    expect(await practice.workflow('system-design')).toMatchObject({ roadmap: null });
    withRoadmap(store, plan);
    expect(await practice.workflow('system-design')).toMatchObject({ selected_domain: 'system-design', roadmap: { status: 'unavailable', plan, reason: 'note_unavailable' } });
    for (const invalid of [[], [{ phase: 'No title' }], 'Bitly']) {
      withRoadmap(store, plan, invalid);
      expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { status: 'unavailable', plan, reason: 'invalid_roadmap' } });
    }
    withRoadmap(store, plan);
    const read = store.read.bind(store);
    store.read = async (...args) => args[0] === root + plan ? { bytes: Buffer.from([255]), total: 1, etag: 'revision' } : read(...args);
    expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { status: 'unavailable', plan, reason: 'invalid_utf8' } });
    store.read = read;
    for (const text of ['# Plan without frontmatter\n', '---\nroadmap: [unclosed\n---\n# Plan\n']) {
      store.files.set(root + plan, text);
      expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { status: 'unavailable', plan, reason: 'invalid_roadmap' } });
    }
    for (const setting of [42, 'Learning/Plans/SYSD/00_plan', '../outside.md', '/absolute.md']) {
      withRoadmap(store, setting, roadmap);
      expect(await practice.workflow('system-design')).toMatchObject({ roadmap: { status: 'unavailable', plan: null, reason: 'invalid_roadmap' } });
    }
  });
});

describe('coverage after a saved round', () => {
  const breakdown = sd + 'Question Breakdowns/Ticketmaster.md';
  const blockId = 'sdb-dealing-with-contention', blockKey = items + blockId + '.md', designKey = items + designRequest.id + '.md';
  const blockTopic = { id: blockId, domain: 'sd-blocks' as const, title: 'Dealing with Contention', prompt: 'Review the building block in a fresh scenario.' };
  const progressPath = (folder: string) => `Learning/Practice/System-Design/Solutions/${folder}/progress.md`;
  type Performance = 'mastered' | 'partial' | 'weak' | 'uncovered';
  const observe = (id: string, block: string, performance: Performance, learner = true) =>
    ({ observation_id: id, concept_id: 'contention.lock', block, performance, learner, summary: 's', anchor: 'a' });
  const dive = (id: string, result: 'mastered' | 'partial' | 'weak') => ({ id, result, evidence: `Answered ${id}.` });
  const env = () => {
    const all = setup();
    all.store.files.set(breakdown, '# Tickets\n## Potential Deep Dives\n### 1) Alpha?\n### 2) Beta?\n### 3) Gamma?\n');
    all.store.files.set(blockMapPath, blockMapText.replace('| dealing-with-contention | redis |', '| dealing-with-contention, redis |  |'));
    return all;
  };
  const block = (practice: Practice, attempt_id: string, point: string, extra: object = {}) => practice.finishRound({ topic: blockTopic, attempt: { attempt_id,
    criteria: criteria('sd-blocks'), completed_on: '2026-11-14', points: [{ id: point, result: 'mastered', evidence: 'e' }], ...extra } });
  const design = async (env: { store: PracticeStore; practice: Practice }, folder: string, extra: object = {}) => {
    const key = root + progressPath(folder);
    if (!env.store.files.has(key)) env.store.files.set(key, '---\n' + stringify({ topic: designRequest.title, tags: ['system-design/wip'] }) + '---\n## Assessment\n');
    return env.practice.finishRound(finishRoundSchema.parse({ topic: designRequest, progress_path: progressPath(folder), attempt: { attempt_id: folder, completed_on: '2026-11-14',
      criteria: criteria('system-design'), problem: 'ticketmaster', concept_observations: [observe(folder + '-lock', 'dealing-with-contention', 'mastered'), observe(folder + '-cache', 'redis', 'partial')], ...extra } }));
  };
  const tables = (result: object) => {
    const { coverage } = z.object({ coverage: z.object({ status: z.literal('ready'), tables: z.array(z.object({ kind: z.string(), title: z.string(), covered: z.number(), total: z.number(),
      rows: z.array(z.object({ name: z.string(), examined: z.number(), last_result: z.string().nullable(), last_examined: z.string().nullable(), this_round: z.boolean() })) })) }) }).parse(result);
    return coverage.tables.map(table => [`${table.kind} ${table.title} ${table.covered}/${table.total}`,
      ...table.rows.map(row => `${row.this_round ? '*' : ''}${row.name} ${row.examined} ${row.last_result} ${row.last_examined}`)]);
  };

  it('lists every point of a block without its description: this round, earlier, never', async () => {
    const { practice } = env();
    await block(practice, 'one', 'occ', { completed_on: '2026-11-13' });
    const result = await block(practice, 'two', 'pessimistic-lock');
    expect(tables(result)).toEqual([['points Dealing with Contention 2/4', '*pessimistic lock 1 mastered 2026-11-14', 'occ 1 mastered 2026-11-13',
      'conditional write 0 null null', 'high contention 0 null null']]);
    expect(JSON.stringify(result)).not.toContain('version column');
  });

  it('returns the same coverage for a pass that archives the item, by either save and on retry', async () => {
    const { store, practice } = env();
    await block(practice, 'one', 'occ', { completed_on: '2026-11-13' });
    store.files.set(blockKey, store.files.get(blockKey)!.replace(/^stage: \d+$/mu, 'stage: 5'));
    const archived = await block(practice, 'two', 'occ');
    expect(archived).toMatchObject({ status: 'archived', next_review: null });
    const expected = [['points Dealing with Contention 1/4', '*occ 2 mastered 2026-11-14', 'conditional write 0 null null', 'pessimistic lock 0 null null', 'high contention 0 null null']];
    expect(tables(archived)).toEqual(expected);
    expect(tables(await block(practice, 'two', 'occ'))).toEqual(expected);
    expect(tables(await practice.record({ id: blockId, revision: 'any', attempt_id: 'two', criteria: criteria('sd-blocks'), completed_on: '2026-11-14',
      points: [{ id: 'occ', result: 'mastered', evidence: 'e' }] }))).toEqual(expected);
    await expect(practice.review(blockId)).rejects.toThrow('review_archived');
  });

  it('lists the deep dives and core blocks of one problem and counts a retry once', async () => {
    const all = env();
    // An SD Blocks review of a core block does not count for the problem.
    await block(all.practice, 'sdb', 'occ', { completed_on: '2026-11-10' });
    await design(all, 'one', { completed_on: '2026-11-12', deep_dives: [dive('beta', 'weak')] });
    const second = { criteria: criteria('system-design', ['core_blocks_partial']), deep_dives: [dive('gamma', 'mastered'), dive('beta', 'partial')],
      concept_observations: [observe('a', 'redis', 'mastered'), observe('b', 'redis', 'weak'), observe('c', 'dealing-with-contention', 'uncovered'), observe('d', 'dealing-with-contention', 'weak', false)] };
    const expected = [['deep_dives Deep dives 2/3', '*Beta? 2 partial 2026-11-14', '*Gamma? 1 mastered 2026-11-14', 'Alpha? 0 null null'],
      ['core_blocks Core blocks 2/2', '*Redis 2 weak 2026-11-14', 'Dealing with Contention 1 mastered 2026-11-12']];
    expect(tables(await design(all, 'two', second))).toEqual(expected);
    expect(tables(await design(all, 'two', second))).toEqual(expected);
    // A retry of an earlier round marks that round's rows, with counts as of now.
    expect(tables(await design(all, 'one', { completed_on: '2026-11-12', deep_dives: [dive('beta', 'weak')] }))[0]).toEqual(
      ['deep_dives Deep dives 2/3', '*Beta? 2 partial 2026-11-14', 'Gamma? 1 mastered 2026-11-14', 'Alpha? 0 null null']);
    // Neither the tables nor an unasked name reach a saved note.
    const saved = [...all.store.files].filter(([key]) => key !== breakdown).map(([, text]) => text).join('\n');
    expect(saved).not.toMatch(/alpha|this_round/iu);
  });

  it('names a core block no round has assessed, and one a standalone review cannot assess', async () => {
    const { store, practice } = env();
    await practice.add(designRequest);
    const recorded = await practice.record({ id: designRequest.id, revision: store.tag(designKey), attempt_id: 'standalone', criteria: criteria('system-design'),
      completed_on: '2026-11-14', problem: 'ticketmaster', deep_dives: [dive('beta', 'partial')] });
    expect(recorded).toMatchObject({ recorded: true });
    expect(tables(recorded)).toEqual([['deep_dives Deep dives 1/3', '*Beta? 1 partial 2026-11-14', 'Alpha? 0 null null', 'Gamma? 0 null null'],
      ['core_blocks Core blocks 0/2', 'Dealing with Contention 0 null null', 'Redis 0 null null']]);
  });

  it('counts nothing for a legacy round, and keeps later rounds aligned with their attempts', async () => {
    const all = env();
    await all.practice.add(designRequest);
    all.store.files.set(designKey, all.store.files.get(designKey)!.replace('review_count: 0', 'review_count: 1').replace('last_review: null', 'last_review: 2026-11-01')
      .replace('next_review: null', 'next_review: 2026-11-14') + '\n### 2026-11-01 \u00b7 Round 1\n\n**independent** \u00b7 Next review 2026-11-14\n\n#### Deep Dives\n\n- mastered `alpha`: Old text.\n');
    expect(tables(await design(all, 'after-legacy', { deep_dives: [dive('beta', 'mastered')] }))).toEqual([
      ['deep_dives Deep dives 1/3', '*Beta? 1 mastered 2026-11-14', 'Alpha? 0 null null', 'Gamma? 0 null null'],
      ['core_blocks Core blocks 2/2', '*Dealing with Contention 1 mastered 2026-11-14', '*Redis 1 partial 2026-11-14']]);
  });

  it('keeps a retry to the problem the round was recorded for', async () => {
    const all = env();
    all.store.files.set(sd + 'Question Breakdowns/Other.md', '# Other\n## Deep Dives\n### 1) Secret?\n');
    all.store.files.set(blockMapPath, all.store.files.get(blockMapPath)! + '| other | [[Question Breakdowns/Other]] | redis | |\n');
    const first = tables(await design(all, 'one', { deep_dives: [dive('beta', 'weak')] }));
    expect(tables(await design(all, 'one', { problem: 'other' }))).toEqual(first);
    const recorded = await all.practice.record({ id: designRequest.id, revision: 'any', attempt_id: 'one', criteria: criteria('system-design'), completed_on: '2026-11-14', problem: 'other' });
    expect(tables(recorded)).toEqual(first);
    // A round recorded without a problem, or before it was stored, names none on a retry either.
    await design(all, 'no-problem', { problem: undefined });
    expect(await design(all, 'no-problem', { problem: 'other' })).toMatchObject({ coverage: { status: 'unavailable', reason: 'problem_not_named' } });
  });

  it('reports why there is no coverage without a problem, and adds no field for Algorithm', async () => {
    const all = env();
    expect(await design(all, 'no-row', { problem: undefined })).toMatchObject({ verified: true, coverage: { status: 'unavailable', reason: 'problem_not_named' } });
    expect(await all.practice.finishRound({ topic: request, attempt: { attempt_id: 'algo', criteria: criteria('algorithm'), completed_on: '2026-11-14' } })).not.toHaveProperty('coverage');
  });

  it('keeps the save when a read for the coverage fails or never answers', async () => {
    const all = env();
    await design(all, 'one', { completed_on: '2026-11-12' });
    // Only the coverage reads the note of an earlier session once the new round is recorded.
    const read = all.store.read.bind(all.store);
    const recorded = (id: string) => all.store.files.get(designKey)!.includes(`- ${id}\n`) && all.store.files.get(root + progressPath(id))!.includes('system-design/done');
    let id = 'failing', failure = (): Promise<never> => Promise.reject(new NoteError('note_unavailable'));
    all.store.read = (key, ...rest) => key === root + progressPath('one') && recorded(id) ? failure() : read(key, ...rest);
    expect(await design(all, id)).toMatchObject({ verified: true, review_count: 2, coverage: { status: 'unavailable', reason: 'note_unavailable' } });
    id = 'slow'; failure = () => new Promise<never>(() => {});
    const started = Date.now();
    expect(await design(all, id)).toMatchObject({ verified: true, review_count: 3, coverage: { status: 'unavailable', reason: 'timeout' } });
    expect(Date.now() - started).toBeLessThan(3000);
    all.store.read = read;
    expect(tables(await design(all, id))[1]).toContain('*Redis 3 partial 2026-11-14');
  });

  it('keeps the save when the request deadline passes while the coverage is read', async () => {
    const { store, index } = env(), deadline = new AbortController();
    const practice = new Practice(store, index, settings(), deadline.signal, { now, writer: store });
    await practice.add(blockTopic);
    const read = store.read.bind(store);
    store.read = (key, ...rest) => {
      if (key === blockKey && store.files.get(blockKey)!.includes('#### Points')) deadline.abort();
      return read(key, ...rest);
    };
    expect(await practice.record({ id: blockId, revision: store.tag(blockKey), attempt_id: 'late', criteria: criteria('sd-blocks'), completed_on: '2026-11-14',
      points: [{ id: 'occ', result: 'mastered', evidence: 'e' }] })).toMatchObject({ recorded: true, coverage: { status: 'unavailable', reason: 'timeout' } });
  });

  it('keeps core blocks out of every read before the save', async () => {
    const all = env();
    await design(all, 'one');
    for (const read of [all.practice.review(designRequest.id), all.practice.review(designRequest.id, true), all.practice.outline({ id: designRequest.id, problem: 'ticketmaster' })]) {
      expect(await read).not.toHaveProperty('coverage');
    }
  });
});
