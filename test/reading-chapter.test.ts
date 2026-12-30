import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import productionConfig from '../config/examples/mcp-runtime.json' with { type: 'json' };
import { AuthError } from '../src/auth.js';
import { createFetchHandler } from '../src/handler.js';
import type { CatalogPage, NoteStore, NoteWriter, WriteCondition } from '../src/note-store.js';
import { NoteError } from '../src/paths.js';
import { markDone } from '../src/progress-tracker.js';
import { ReadingChapter, readingChapterWriteInput, type ReadingChapterWriteInput } from '../src/reading-chapter.js';
import type { HttpEvent } from '../src/runtime.js';
import { owner, ownerGroup, runtimeSettings } from './runtime-fixtures.js';

/** Behaves like the versioned bucket: every save gets a new revision and conditions are enforced. */
class Bucket implements NoteStore, NoteWriter {
  files = new Map<string, { text: string; revision: string }>();
  puts: { key: string; condition: WriteCondition }[] = [];
  beforePut?: (key: string) => void;
  private revisions = 0;
  constructor(files: Record<string, string>, private readonly prefix = '') { for (const [path, text] of Object.entries(files)) this.set(path, text); }
  set(path: string, text: string) { this.files.set(this.prefix + path, { text, revision: `"r${++this.revisions}"` }); }
  get(path: string) { return this.files.get(this.prefix + path)?.text; }
  async list(prefix: string, limit: number): Promise<CatalogPage> {
    const keys = [...this.files.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/')).sort();
    return { folders: [], notes: keys.slice(0, limit).map(key => ({ key, size: 1 })), next: keys.length > limit ? 'more' : undefined };
  }
  async read(key: string, offset: number, length: number) {
    const file = this.files.get(key);
    if (!file) throw new NoteError('note_unavailable');
    const data = Buffer.from(file.text);
    return { bytes: data.subarray(offset, offset + length), total: data.length, etag: file.revision };
  }
  async put(key: string, text: string, condition: WriteCondition) {
    this.beforePut?.(key);
    const current = this.files.get(key);
    if (condition === 'any') throw Error('Book files must never be saved without a condition');
    if (condition === 'absent' ? current : current?.revision !== condition.revision) throw new NoteError('revision_conflict');
    this.puts.push({ key, condition }); this.set(key.slice(this.prefix.length), text);
    return this.files.get(key)!.revision;
  }
}

// Every book, note and quote here is invented.
const book = '灯塔手册: Keeping the Light';
const folder = `Learning/Books/${book}/`;
const record = `${folder}understanding.md`, metaPath = `${folder}meta.md`;
const MAP = '### 结构地图与核心概念（AI）', OWN = '### 我的理解（你的话，原文）';
const chapterFile = (chapter: number, title: string) => `---\ntitle: "${title}"\nchapter: ${chapter}\nstatus: unread\n---\n\n# ${title}\n`;
const chapters = {
  [`${folder}chapters/Ch01_Oil and Wick.md`]: chapterFile(1, '1. Oil and Wick'),
  [`${folder}chapters/Ch02_雾号什么时候响.md`]: chapterFile(2, '第2章 雾号：什么时候响？'),
  [`${folder}chapters/Ch03_Lenses A Short History.md`]: chapterFile(3, '3. Lenses: A Short History'),
  [`${folder}chapters/Ch10_Storms.md`]: chapterFile(10, 'Chapter 10. Storms'),
  [`${folder}chapters/_README.md`]: '# chapters/\n',
};
const intro = `# ${book}\n\n> 说明\n\n`;
const chapter1 = `## Ch1. Oil and Wick\n2026-01-02\n\n${MAP}\n\n**思维导图**\n\n- 灯油\n  - 鲸油 📌\n\n**核心概念**\n\n- **灯芯**：吸油的绳\n\n${OWN}\n\n> 📥 来自你的批注（seed，你接着写）：\n> - "Trim the wick." → 每天都要做  \n\n<!-- 待填 -->\n\n`;
const chapter3 = `## Ch3. Lenses: A Short History\n2026-01-05\n\n${MAP}\n\n旧地图\n\n${OWN}\n\n镜片让我想到  相机。\n\n\`\`\`md\n## Ch2. not a heading\n\`\`\`\n`;
const metaBody = '---\n\n# Meta\n\nprogress: {}\n\n## 读后感\n我的话\n';
const meta = `---\ntitle: "${book}"\nstatus: reading   # keep\nfinished:\nprogress:\n  ch01:\n    map: done            # 2026-01-02\n    understanding: not_started  # later\n  ch03:\n    map: done\n    understanding: done\nrating: 5\n${metaBody}`;
const library = () => ({ ...chapters, [metaPath]: meta, [record]: intro + chapter1 + chapter3 });
const map = { outline: '- 雾\n  - 声音比光走得远 📌', concepts: [{ term: '雾号', explanation: '看不见时用声音指路' }] };
const mapText = '\n**思维导图**\n\n- 雾\n  - 声音比光走得远 📌\n\n**核心概念**\n\n- **雾号**：看不见时用声音指路\n\n';
const words = '我觉得 fog signal 其实是  "备份"。\n\n- 光不行就用声音';

const signal = () => AbortSignal.timeout(5000);
function setup(files: Record<string, string> = library(), prefix = '') {
  const bucket = new Bucket(files, prefix);
  const clock = { now: new Date('2026-03-04T20:00:00Z') };
  const service = new ReadingChapter(bucket, bucket, { prefix, timeZone: 'Australia/Brisbane' }, () => clock.now);
  const write = (input: Partial<ReadingChapterWriteInput>) => service.write({ book, chapter: 2, ...input }, signal());
  return { bucket, clock, write };
}

describe('understanding.md', () => {
  it('adds a new chapter between its neighbours in the exact record format and keeps every other byte', async () => {
    const { bucket, write } = setup();
    await expect(write({ map, understanding: words })).resolves.toEqual({ path: record, heading: 'Ch2. 第2章 雾号：什么时候响？', created: true, map: 'saved', understanding: 'saved', progress: 'updated' });
    // 20:00 UTC is already the next day for the reader.
    expect(bucket.get(record)).toBe(`${intro}${chapter1}## Ch2. 第2章 雾号：什么时候响？\n2026-03-05\n\n${MAP}\n${mapText}${OWN}\n\n${words}\n\n${chapter3}`);
  });
  it('adds a later chapter at the end, also when the file has no final newline', async () => {
    for (const [end, padding] of [['', '\n'], ['\n', '']] as const) {
      const { bucket, write } = setup({ ...library(), [record]: intro + chapter1 + chapter3 + end });
      await expect(write({ chapter: 10, map })).resolves.toMatchObject({ heading: 'Ch10. Chapter 10. Storms', understanding: 'not_sent' });
      expect(bucket.get(record)).toBe(`${intro}${chapter1}${chapter3}${end}${padding}## Ch10. Chapter 10. Storms\n2026-03-05\n\n${MAP}\n${mapText}${OWN}\n`);
    }
    const bare = setup({ ...library(), [record]: intro + chapter1.trimEnd() });
    await bare.write({ understanding: words });
    expect(bare.bucket.get(record)).toBe(`${intro}${chapter1.trimEnd()}\n\n## Ch2. 第2章 雾号：什么时候响？\n2026-03-05\n\n${MAP}\n\n${OWN}\n\n${words}\n`);
  });
  it('follows the closest earlier chapter when records were appended out of order', async () => {
    const { bucket, write } = setup({ ...library(), [record]: `${intro}${chapter3}\n${chapter1}## 附录\n其他\n` });
    await write({ understanding: words });
    const text = bucket.get(record)!;
    expect(text.startsWith(`${intro}${chapter3}\n${chapter1}## Ch2. `)).toBe(true);
    expect(text.endsWith(`${words}\n\n## 附录\n其他\n`)).toBe(true);
    const first = setup({ ...library(), [record]: intro + chapter3 });
    await first.write({ chapter: 1, map });
    expect(first.bucket.get(record)!.endsWith(`${OWN}\n\n${chapter3}`)).toBe(true);
  });
  it('replaces only the map of an existing chapter', async () => {
    const { bucket, write } = setup();
    await expect(write({ chapter: 1, map })).resolves.toMatchObject({ created: false, map: 'saved', understanding: 'not_sent' });
    const own = chapter1.slice(chapter1.indexOf(OWN));
    expect(bucket.get(record)).toBe(`${intro}## Ch1. Oil and Wick\n2026-01-02\n\n${MAP}\n${mapText}${own}${chapter3}`);
  });
  it('adds dated text below the seed and placeholder, then below earlier text, and removes nothing', async () => {
    const { bucket, clock, write } = setup();
    await write({ chapter: 1, understanding: words });
    const once = `${intro}${chapter1}2026-03-05\n\n${words}\n\n`;
    expect(bucket.get(record)).toBe(once + chapter3);
    clock.now = new Date('2026-05-01T00:00:00Z');
    await write({ chapter: 1, understanding: '\r\n\n  现在想法变了\r\n第二行  \n\n' });
    expect(bucket.get(record)).toBe(`${once}2026-05-01\n\n  现在想法变了\n第二行\n\n${chapter3}`);
    await write({ chapter: 3, map, understanding: '再读一次' });
    expect(bucket.get(record)).toBe(`${once}2026-05-01\n\n  现在想法变了\n第二行\n\n${chapter3.replace('\n旧地图\n\n', mapText)}\n2026-05-01\n\n再读一次\n`);
  });
  it('recognizes a retry on a later day and with other text in between, but not text that is only part of an entry', async () => {
    const { bucket, clock, write } = setup();
    await write({ chapter: 1, map, understanding: words }); await write({ understanding: words });
    await write({ chapter: 1, understanding: '另一条\n\n后半段' });
    clock.now = new Date('2026-03-09T00:00:00Z');
    const saved = bucket.get(record), puts = bucket.puts.length;
    await expect(write({ chapter: 1, map, understanding: words })).resolves.toMatchObject({ map: 'already_saved', understanding: 'already_saved', progress: 'already_updated' });
    await expect(write({ understanding: words })).resolves.toMatchObject({ created: false, understanding: 'already_saved' });
    expect(bucket.get(record)).toBe(saved); expect(bucket.puts).toHaveLength(puts);
    await expect(write({ chapter: 1, understanding: '后半段' })).resolves.toMatchObject({ understanding: 'saved' });
  });
  it.each([['absent', undefined], ['empty', '']])('starts the file when it is %s', async (_state, text) => {
    const files: Record<string, string> = library();
    if (text === undefined) delete files[record]; else files[record] = text;
    const { bucket, write } = setup(files);
    await write({ map });
    expect(bucket.get(record)).toMatch(new RegExp(`^# ${book} - Understanding\\n\\n> [^\\n]+\\n> [^\\n]+\\n\\n## Ch2\\. 第2章`, 'u'));
    expect(bucket.puts[0]!.condition).toEqual(text === undefined ? 'absent' : { revision: expect.any(String) });
  });
  it.each([
    ['a duplicate chapter', chapter1 + chapter1 + chapter3],
    ['another title', chapter1.replace('Oil and Wick', 'Oil')],
    ['a zero-padded number', chapter1.replace('Ch1.', 'Ch01.')],
    ['a Chinese chapter heading', chapter1.replace('Ch1. Oil and Wick', '第1章 灯油')],
    ['no understanding heading', chapter1.replace(OWN, '### 我的理解')],
    ['headings in the wrong order', chapter1.replace(MAP, 'X').replace(OWN, MAP).replace('X', OWN)],
    ['an extra heading', `${chapter1}### 补充\n`],
    ['an open code block', `${chapter1}\`\`\`\n`],
    ['an open comment', `${chapter1}<!-- 忘了关\n`],
    ['Windows line endings', chapter1.replaceAll('\n', '\r\n')],
  ])('refuses %s and writes nothing', async (_name, text) => {
    const { bucket, write } = setup({ ...library(), [record]: intro + text });
    await expect(write({ chapter: 1, map, understanding: words })).rejects.toMatchObject({ code: 'unexpected_structure', guidance: expect.any(String) });
    expect(bucket.puts).toHaveLength(0);
  });
  it.each(['## Ch3. Lenses: A Short History', '文字\n### 我的理解（你的话，原文）\n更多', '# x', '```\n没有结束', '<!-- 没有结束', '我觉得 <!--', '我觉得 %% 后面', '`a` <!-- `-->`', '一个 ` 号 %%\n\n另一个 ` 号', '- 一个 ` <!--\n- 另一个 `', '\\` %% \\`', '```\n代码\n```\n%%', ' \n ', '坏字符 \ud800'])('refuses reader text %j instead of changing it', async text => {
    const { bucket, write } = setup();
    await expect(write({ understanding: text })).rejects.toMatchObject({ code: 'invalid_understanding' });
    expect(bucket.puts).toHaveLength(0);
  });
  it.each(['写法是 `<!--` 和 `%%`', '有 <!-- 备注 --> 也有 %%私人%% 的', '```\n<!--\n\n%% `\n```\n之后', '``有 ` 和 %% 号``'])('accepts closed or quoted comment marks in %j', async text => {
    const { bucket, write } = setup();
    await expect(write({ understanding: text })).resolves.toMatchObject({ understanding: 'saved' });
    expect(bucket.get(record)).toContain(`${OWN}\n\n${text}\n\n${chapter3}`);
  });
  it('refuses a map that leaves a comment open', async () => {
    const { bucket, write } = setup();
    for (const change of [{ outline: '- 雾 <!--' }, { concepts: [{ term: '雾号 %%', explanation: 'x' }] }, { concepts: [{ term: '雾号', explanation: 'x <!-- y' }] },
      ...['``` %% 私人', '~~~ <!-- x'].flatMap(text => [{ concepts: [{ term: text, explanation: 'x' }] }, { concepts: [{ term: '雾号', explanation: text }] }]), { outline: '- ``` %% 私人' }]) {
      await expect(write({ map: { ...map, ...change } })).rejects.toMatchObject({ code: 'invalid_map' });
    }
    expect(bucket.puts).toHaveLength(0);
  });
  it('keeps headings inside a closed code block and smaller headings as the reader wrote them', async () => {
    const { bucket, write } = setup(), text = '#### 小标题\n```\n## Ch3. 例子\n```\n#标签';
    await write({ understanding: text });
    expect(bucket.get(record)).toContain(`${OWN}\n\n${text}\n\n${chapter3}`);
  });
  it.each(['雾', '- 雾\n## Ch9. x', '- 雾\n\n段落', '-'])('refuses map outline %j', async outline => {
    const { bucket, write } = setup();
    await expect(write({ map: { ...map, outline } })).rejects.toMatchObject({ code: 'invalid_map' });
    expect(bucket.puts).toHaveLength(0);
  });
});

describe('meta.md progress', () => {
  it('changes only the sent fields and keeps comments, order and body', async () => {
    const { bucket, write } = setup();
    await write({ chapter: 1, understanding: words });
    const first = meta.replace('understanding: not_started  # later', 'understanding: done  # later');
    expect(bucket.get(metaPath)).toBe(first);
    await write({ map });
    expect(bucket.get(metaPath)).toBe(first.replace('  ch03:', '  ch02:\n    map: done\n  ch03:'));
    await write({ understanding: words });
    await write({ chapter: 10, map, understanding: words });
    expect(bucket.get(metaPath)).toBe(first.replace('  ch03:', '  ch02:\n    map: done\n    understanding: done\n  ch03:').replace('rating', '  ch10:\n    map: done\n    understanding: done\nrating'));
  });
  const tracker = (text: string) => `---\ntitle: x\n${text}\n${metaBody}`;
  it.each([
    ['progress: {}', 'progress:\n  ch02:\n    map: done\n    understanding: done'],
    ['progress: {}  # none yet', 'progress:  # none yet\n  ch02:\n    understanding: done\n    map: done'],
    ['progress:\nstatus: reading', 'progress:\n  ch02:\n    map: done\n    understanding: done\nstatus: reading'],
    ['progress:\n  ch02:\n    feynman: in_progress\n    write:', 'progress:\n  ch02:\n    feynman: in_progress\n    write:\n    map: done\n    understanding: done'],
    ['progress:\n    ch02:\n    ch03:\n      map: done', 'progress:\n    ch02:\n      map: done\n      understanding: done\n    ch03:\n      map: done'],
    ['progress:\n  ch02:\n    map:\n    understanding: "not_started"', 'progress:\n  ch02:\n    map: done\n    understanding: done'],
    ['progress:\n  # started\n  ch05:\n    map: done', 'progress:\n  ch02:\n    map: done\n    understanding: done\n  # started\n  ch05:\n    map: done'],
  ])('updates %j', (before, after) => {
    const fields = after.indexOf('understanding: done') < after.indexOf('map: done') && before.includes('{}  #') ? ['understanding', 'map'] as const : ['map', 'understanding'] as const;
    const wanted = tracker(after);
    const result = markDone(tracker(before), 2, fields);
    expect(result.endsWith(metaBody)).toBe(true);
    expect(result).toBe(wanted);
    expect(markDone(result, 2, fields)).toBe(result);
  });
  it.each(['status: reading', 'progress: soon', 'progress: { ch01: { map: done } }', 'progress:\n  ch02: done', 'progress:\n  ch02:\n    map: [a]', 'progress:\n  ch02:\n  ch02:', 'progress: {'])('refuses %j before any file is written', async text => {
    const { bucket, write } = setup({ ...library(), [metaPath]: tracker(text) });
    await expect(write({ map })).rejects.toMatchObject({ code: 'unexpected_structure' });
    expect(bucket.puts).toHaveLength(0);
  });
});

describe('two files and other writers', () => {
  it('saves the chapter first, each file pinned to the revision just read', async () => {
    const { bucket, write } = setup(library(), 'Vault/');
    const revisions = [record, metaPath].map(path => bucket.files.get(`Vault/${path}`)!.revision);
    await write({ map });
    expect(bucket.puts).toEqual([{ key: `Vault/${record}`, condition: { revision: revisions[0] } }, { key: `Vault/${metaPath}`, condition: { revision: revisions[1] } }]);
  });
  it('repeats the same edit on a version that another writer just saved, in both files', async () => {
    const { bucket, write } = setup();
    const other = chapter3.replace('相机', '望远镜'), changed = new Set<string>();
    bucket.beforePut = key => {
      if (changed.has(key)) return;
      changed.add(key);
      if (key === record) bucket.set(record, intro + chapter1 + other); else bucket.set(metaPath, meta.replace('rating: 5', 'rating: 4'));
    };
    await expect(write({ map, understanding: words })).resolves.toMatchObject({ created: true, progress: 'updated' });
    const text = bucket.get(record)!;
    expect(text.startsWith(intro + chapter1)).toBe(true); expect(text.endsWith(other)).toBe(true);
    expect(bucket.get(metaPath)).toContain('rating: 4'); expect(bucket.get(metaPath)).toContain('  ch02:\n    map: done\n');
  });
  it('gives up without overwriting when the file keeps changing', async () => {
    const { bucket, write } = setup(); let count = 0;
    bucket.beforePut = () => bucket.set(record, `${intro}${chapter1}${chapter3}\n${++count}\n`);
    await expect(write({ map })).rejects.toMatchObject({ code: 'revision_conflict', guidance: expect.stringContaining('same input') });
    expect(count).toBe(3); expect(bucket.puts).toHaveLength(0);
  });
  it('does not add the text twice when a save arrived but its answer was lost', async () => {
    const { bucket, write } = setup(), put = bucket.put.bind(bucket); let lost = false;
    bucket.put = async (...args) => { const revision = await put(...args); if (!lost) { lost = true; throw new NoteError('revision_conflict'); } return revision; };
    await expect(write({ understanding: words })).resolves.toMatchObject({ progress: 'updated' });
    expect(bucket.get(record)!.split(words)).toHaveLength(2);
  });
  it('reports a failed progress update, and the same call finishes it', async () => {
    const { bucket, write } = setup();
    bucket.beforePut = key => { if (key === metaPath) throw new NoteError('note_unavailable'); };
    await expect(write({ map, understanding: words })).rejects.toMatchObject({ code: 'progress_not_updated', guidance: expect.stringContaining('exactly the same input') });
    const saved = bucket.get(record); expect(saved).toContain(words); expect(bucket.get(metaPath)).toBe(meta);
    bucket.beforePut = undefined;
    await expect(write({ map, understanding: words })).resolves.toMatchObject({ created: false, map: 'already_saved', understanding: 'already_saved', progress: 'updated' });
    expect(bucket.get(record)).toBe(saved);
  });
});

describe('books, chapters and paths', () => {
  it('refuses a missing or not set-up book and points to /book-init', async () => {
    const { bucket, write } = setup({ ...library(), 'Learning/Books/Old/00_meta.md': 'x' });
    for (const name of ['No Such Book', 'Old', '灯塔手册', 'AGENTS.md']) await expect(write({ book: name, map })).rejects.toMatchObject({ code: 'book_not_found', guidance: expect.stringContaining('/book-init') });
    expect(bucket.puts).toHaveLength(0);
  });
  it('does not call a book missing when storage fails', async () => {
    const { bucket, write } = setup();
    bucket.read = async () => { throw new NoteError('note_unavailable'); };
    await expect(write({ map })).rejects.toMatchObject({ code: 'note_unavailable' });
  });
  it('refuses unknown, doubled and mismatched chapter files', async () => {
    await expect(setup().write({ chapter: 4, map })).rejects.toMatchObject({ code: 'chapter_not_found' });
    const changes: Record<string, string>[] = [{ [`${folder}chapters/Ch02_Again.md`]: chapterFile(2, '2. Again') }, { [`${folder}chapters/Ch02_雾号什么时候响.md`]: chapterFile(7, '7. Other') }, { [`${folder}chapters/Ch02_雾号什么时候响.md`]: chapterFile(2, '2. ') }];
    for (const files of changes) {
      const { bucket, write } = setup({ ...library(), ...files });
      await expect(write({ map })).rejects.toMatchObject({ code: 'unexpected_structure' });
      expect(bucket.puts).toHaveLength(0);
    }
  });
  it('joins a title that was wrapped onto a second line', async () => {
    const { write } = setup({ ...library(), [`${folder}chapters/Ch02_雾号什么时候响.md`]: chapterFile(2, '2. Fog and \nSilence') });
    await expect(write({ map })).resolves.toMatchObject({ heading: 'Ch2. Fog and Silence' });
  });
  it.each(['..', '.', '../Practice', 'a/b', `${book}/chapters`, '/etc', 'a\\b', 'a\nb', ''])('rejects book %j before touching storage', async name => {
    const { bucket, write } = setup(), list = vi.spyOn(bucket, 'list');
    await expect(write({ book: name, map })).rejects.toThrow('invalid_path');
    expect(list).not.toHaveBeenCalled(); expect(bucket.puts).toHaveLength(0);
  });
  it('requires a map or an understanding and takes no other input', () => {
    const accepts = (input: object) => readingChapterWriteInput.safeParse({ book, chapter: 1, ...input }).success;
    expect(accepts({})).toBe(false); expect(accepts({ map })).toBe(true); expect(accepts({ understanding: 'x' })).toBe(true);
    for (const input of [{ map, path: 'x.md' }, { map: { outline: '- a' } }, { map, chapter: 0 }, { map, chapter: 1.5 }, { map, book: 'a/b' }, { map: { outline: '- a', concepts: [{ term: 'a\nb', explanation: 'c' }] } }]) expect(accepts(input)).toBe(false);
  });
});

describe('reading_chapter_write over MCP', () => {
  const connect = async (options: { enabled?: boolean; writer?: boolean; granted?: boolean } = {}) => {
    const settings = runtimeSettings({ readingNotes: { writesEnabled: true }, readingChapter: { writesEnabled: options.enabled ?? true } }), store = new Bucket(library(), 'Vault/');
    const client = new Client({ name: 'reading-chapter-test', version: '1' });
    client.onerror = () => {};
    const handler = createFetchHandler(settings, { store, writer: options.writer === false ? undefined : store, verify: async () => owner,
      verifyScope: async (_authorization, scope) => { if (options.granted === false || scope !== `${settings.resource}/write`) throw new AuthError(401); return owner; } });
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    return { client, settings, store };
  };
  const call = { name: 'reading_chapter_write', arguments: { book, chapter: 2, map } };

  it('is listed only when enabled and tells the client which tool to use when', async () => {
    const { client, settings } = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toEqual(['list_notes', 'search_notes', 'read_note', 'reading_notes_write', 'reading_chapter_write']);
      const [notes, chapter] = tools.slice(-2);
      expect(notes!.description).toMatch(/Not for a chapter's map.*understanding\.md/u);
      expect(chapter!.description).toMatch(/show the reader the exact text.*only after they agree/u);
      expect(chapter!.description).toMatch(/Not for lists of highlights.*Reading-Notes\//u);
      expect(chapter!.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
      expect(chapter!._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['openid', settings.scope, `${settings.resource}/write`] }]);
      expect(chapter!.inputSchema).toMatchObject({ required: ['book', 'chapter'], additionalProperties: false });
    } finally { await client.close(); }
    const disabled = await connect({ enabled: false });
    try {
      expect((await disabled.client.listTools()).tools.map(tool => tool.name)).not.toContain('reading_chapter_write');
      expect(disabled.client.getInstructions()).not.toContain('reading_chapter_write');
    } finally { await disabled.client.close(); }
  });
  it('needs the write scope and an enabled writer, and returns guidance after the error code', async () => {
    const denied = await connect({ granted: false }), disabled = await connect({ writer: false }), allowed = await connect();
    try {
      expect(await denied.client.callTool(call)).toMatchObject({ isError: true, content: [{ text: 'authentication_required' }] });
      expect(denied.store.puts).toHaveLength(0);
      expect(await disabled.client.callTool(call)).toMatchObject({ isError: true, content: [{ text: 'reading_chapter_writes_disabled' }] });
      expect(await allowed.client.callTool({ ...call, arguments: { ...call.arguments, book: 'New Book' } })).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^book_not_found: .*\/book-init/u) }] });
    } finally { for (const { client } of [denied, disabled, allowed]) await client.close(); }
  });
});

/** The Lambda entry point with production settings, real token checks and the real S3 client against a local S3 endpoint. */
describe('reading_chapter_write through the Lambda handler', () => {
  const settings = runtimeSettings();
  const bucket = new Bucket({});
  let s3: http.Server, authorization: string, lambda: typeof import('../src/runtime.js').handler, failMeta = false;
  const headers: { key: string; headers: http.IncomingHttpHeaders }[] = [];
  const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  beforeAll(async () => {
    s3 = http.createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on('data', part => parts.push(part)).on('end', async () => {
        const url = new URL(request.url!, 'http://s3'), key = decodeURIComponent(url.pathname).slice(settings.bucket.length + 2);
        if (request.method === 'PUT') {
          headers.push({ key, headers: request.headers });
          if (failMeta && key === metaPath) { response.writeHead(403).end(); return; }
          const revision = request.headers['if-match'];
          try { response.writeHead(200, { ETag: await bucket.put(key, Buffer.concat(parts).toString(), request.headers['if-none-match'] === '*' ? 'absent' : revision ? { revision } : 'any') }).end(); }
          catch { response.writeHead(412).end(); }
        } else if (!key) {
          const { notes, next } = await bucket.list(url.searchParams.get('prefix')!, Number(url.searchParams.get('max-keys')));
          response.writeHead(200, { 'Content-Type': 'application/xml' }).end(`<ListBucketResult><IsTruncated>${next !== undefined}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}${notes.map(note => `<Contents><Key>${xml(note.key)}</Key><Size>1</Size></Contents>`).join('')}</ListBucketResult>`);
        } else {
          const file = bucket.files.get(key);
          if (!file) { response.writeHead(403).end(); return; }
          const data = Buffer.from(file.text), [, from, to] = /bytes=(\d+)-(\d+)/u.exec(request.headers.range!)!;
          const chunk = data.subarray(Number(from), Number(to) + 1);
          response.writeHead(206, { ETag: file.revision, 'Content-Length': chunk.length, 'Content-Range': `bytes ${from}-${Number(from) + chunk.length - 1}/${data.length}` }).end(chunk);
        }
      });
    });
    await new Promise<void>(resolve => s3.listen(0, '127.0.0.1', resolve));
    const { limits, notePrefix, practice, journal, readingNotes, readingChapter } = productionConfig;
    for (const [name, value] of Object.entries({
      AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`,
      NOTE_BUCKET: settings.bucket, NOTE_PREFIX: notePrefix, OAUTH_ISSUER: settings.issuer, OAUTH_CLIENT_IDS: JSON.stringify(settings.clientIds),
      OAUTH_SCOPE: settings.scope, MCP_RESOURCE: settings.resource, MCP_OPTIONS: JSON.stringify({ practice, journal, readingNotes, readingChapter }), MCP_LIMITS: JSON.stringify(limits),
    })) vi.stubEnv(name, value);
    const keys = await generateKeyPair('RS256', { extractable: true });
    const jwks = { keys: [{ ...await exportJWK(keys.publicKey), kid: 'test', alg: 'RS256' }] };
    vi.stubGlobal('fetch', async () => Response.json(jwks));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const now = Math.floor(Date.now() / 1000);
    authorization = `Bearer ${await new SignJWT({ iss: settings.issuer, sub: owner, client_id: settings.clientIds[0], token_use: 'access', aud: settings.resource,
      scope: `openid ${settings.scope} ${settings.resource}/write`, 'cognito:groups': [ownerGroup], iat: now, exp: now + 900 })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(keys.privateKey)}`;
    ({ handler: lambda } = await import('../src/runtime.js'));
  });
  afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await new Promise(resolve => s3.close(resolve)); });
  beforeEach(() => { bucket.files.clear(); headers.length = 0; failMeta = false; for (const [path, text] of Object.entries(library())) bucket.set(path, text); });

  it('finds the book with the read tools, saves a chapter, survives a partial failure and reads it back', async () => {
    const client = new Client({ name: 'reading-chapter-lambda-test', version: '1' });
    client.onerror = () => {};
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), {
      requestInit: { headers: { Authorization: authorization } },
      fetch: async (input, init) => {
        const request = new Request(input, init), body = await request.text();
        const event: HttpEvent = { rawPath: new URL(request.url).pathname, headers: Object.fromEntries(request.headers), requestContext: { http: { method: request.method } }, ...(body ? { body } : {}) };
        const result = await lambda(JSON.parse(JSON.stringify(event)), { awsRequestId: 'fixture-request' });
        return new Response(result.body || null, { status: result.statusCode, headers: result.headers });
      },
    }));
    try {
      const listed = await client.callTool({ name: 'list_notes', arguments: { folder: `${folder}chapters` } });
      expect(JSON.stringify(listed.structuredContent)).toContain('Ch02_雾号什么时候响.md');
      const call = { name: 'reading_chapter_write', arguments: { book, chapter: 2, map, understanding: words } };
      failMeta = true;
      expect(await client.callTool(call)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^progress_not_updated: /u) }] });
      failMeta = false;
      expect((await client.callTool(call)).structuredContent).toEqual({ path: record, heading: 'Ch2. 第2章 雾号：什么时候响？', created: false, map: 'already_saved', understanding: 'already_saved', progress: 'updated' });
      const { text } = (await client.callTool({ name: 'read_note', arguments: { path: record } })).structuredContent as { text: string };
      expect(text.startsWith(intro + chapter1)).toBe(true); expect(text.endsWith(`${words}\n\n${chapter3}`)).toBe(true);
      expect(text.split(words)).toHaveLength(2);
      expect(new Set(headers.map(put => put.key))).toEqual(new Set([record, metaPath]));
      for (const put of headers) expect(put.headers).toMatchObject({ 'if-match': expect.any(String), 'x-amz-server-side-encryption': 'AES256' });
    } finally { await client.close(); }
  });
});
