import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from 'yaml';
import { unexpectedStructure } from './chapter-record.js';

export type ProgressField = 'map' | 'understanding';
type Range = readonly [number, number, number];
type Tracker = Record<string, unknown>;

const refuse = () => unexpectedStructure('The progress tracker in meta.md does not have the expected form.');
/** The same key the Home page builds: `ch` and the number with at least two digits. */
const chapterKey = (chapter: number) => `ch${String(chapter).padStart(2, '0')}`;
const rangeOf = (node: unknown) => (node as { range?: Range | null } | null)?.range ?? undefined;
const keyRange = (pair: Pair) => { const range = rangeOf(pair.key); if (!range) throw refuse(); return range; };
const pairOf = (map: YAMLMap, name: string) => map.items.find(pair => isScalar(pair.key) && pair.key.value === name);

function parse(source: string): YAMLMap {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length || !isMap(document.contents)) throw refuse();
  return document.contents;
}

const lineEnd = (source: string, at: number) => { const end = source.indexOf('\n', at); return end < 0 ? source.length : end + 1; };
const indentOf = (source: string, pair: Pair) => { const [start] = keyRange(pair); return start - (source.lastIndexOf('\n', start - 1) + 1); };
const isEmpty = (value: unknown) => value == null || (isScalar(value) && value.value === null) || (isMap(value) && !value.items.length);

/** The start of the line after everything the pair holds. */
function afterPair(source: string, pair: Pair): number {
  if (isMap(pair.value) && !pair.value.flow && pair.value.items.length) return afterPair(source, pair.value.items.at(-1)! as Pair);
  const range = rangeOf(pair.value);
  const end = range && range[1] > range[0] ? range[1] : keyRange(pair)[1];
  return source[end - 1] === '\n' ? end : lineEnd(source, end);
}

/** Replaces only the value on the pair's own line; a comment after it stays. */
function setValue(source: string, pair: Pair, value: string): string {
  const colon = source.indexOf(':', keyRange(pair)[1]);
  const range = rangeOf(pair.value);
  const end = range && range[1] > range[0] ? range[1] : colon + 1;
  return source.slice(0, colon + 1) + value + source.slice(end);
}

const insert = (source: string, at: number, text: string) => source.slice(0, at) + text + source.slice(at);

function setDone(source: string, chapter: number, field: ProgressField): string {
  const key = chapterKey(chapter);
  const progress = pairOf(parse(source), 'progress') as Pair | undefined;
  if (!progress) throw refuse();
  if (isEmpty(progress.value)) {
    const opened = setValue(source, progress, '');
    return insert(opened, lineEnd(opened, keyRange(progress)[1]), `  ${key}:\n    ${field}: done\n`);
  }
  if (!isMap(progress.value) || progress.value.flow) throw refuse();
  const entries = progress.value.items as Pair[], indent = indentOf(source, entries[0]!);
  const entry = pairOf(progress.value, key) as Pair | undefined;
  if (!entry) {
    const number = (pair: Pair) => Number(/^ch(\d+)$/u.exec(String((pair.key as { value?: unknown }).value))?.[1] ?? Infinity);
    const earlier = entries.filter(pair => number(pair) < chapter).at(-1);
    const at = earlier ? afterPair(source, earlier) : lineEnd(source, keyRange(progress)[1]);
    return insert(source, at, `${' '.repeat(indent)}${key}:\n${' '.repeat(indent + 2)}${field}: done\n`);
  }
  if (isEmpty(entry.value)) {
    const opened = setValue(source, entry, '');
    return insert(opened, lineEnd(opened, keyRange(entry)[1]), `${' '.repeat(indent + 2)}${field}: done\n`);
  }
  if (!isMap(entry.value) || entry.value.flow) throw refuse();
  const current = pairOf(entry.value, field) as Pair | undefined;
  if (!current) return insert(source, afterPair(source, entry), `${' '.repeat(indentOf(source, entry.value.items[0]! as Pair))}${field}: done\n`);
  if (!isScalar(current.value) && current.value != null) throw refuse();
  return isScalar(current.value) && current.value.value === 'done' ? source : setValue(source, current, ' done');
}

/** Marks fields of one chapter as done in the meta.md front matter. Every other value and the body stay the same. */
export function markDone(text: string, chapter: number, fields: readonly ProgressField[]): string {
  const match = /^---\n([\s\S]*?\n)---(?:\n|$)/u.exec(text);
  if (!match || text.includes('\r')) throw refuse();
  const source = match[1]!, key = chapterKey(chapter);
  const edited = fields.reduce((value, field) => setDone(value, chapter, field), source);
  if (edited === source) return text;
  const expected = parse(source).toJSON() as Tracker, progress = (expected.progress ?? {}) as Tracker;
  expected.progress = { ...progress, [key]: { ...(progress[key] as Tracker | null), ...Object.fromEntries(fields.map(field => [field, 'done'])) } };
  if (!isDeepStrictEqual(parse(edited).toJSON(), expected)) throw refuse();
  return `---\n${edited}${text.slice(4 + source.length)}`;
}
