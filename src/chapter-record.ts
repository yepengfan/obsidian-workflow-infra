import { OperationError } from './errors.js';

/** The understanding.md record format, owned by Learning/Books/AGENTS.md in the vault. */
const MAP_HEADING = '### 结构地图与核心概念（AI）';
const UNDERSTANDING_HEADING = '### 我的理解（你的话，原文）';
const DATE_LINE = /^\d{4}-\d{2}-\d{2}$/u;

export interface ChapterMap { outline: string; concepts: { term: string; explanation: string }[] }
export interface ChapterEdit {
  chapter: number;
  /** Heading text without `## `, for example `Ch3. Title`. */
  heading: string;
  date: string;
  map?: ChapterMap;
  understanding?: string;
}
export type Saved = 'saved' | 'already_saved' | 'not_sent';
export interface EditedRecord { text: string; created: boolean; map: Saved; understanding: Saved }

export const unexpectedStructure = (problem: string) => new OperationError('unexpected_structure', undefined,
  `${problem} Nothing was guessed or changed there. Tell the reader what to fix in Obsidian.`);

interface Heading { level: number; line: string; start: number; end: number }

/** Finds headings outside code fences and HTML comments. `open` means one of those never ends; `unfenced` is the lines outside code fences. */
function scan(text: string): { headings: Heading[]; open: boolean; unfenced: string[] } {
  const headings: Heading[] = [], unfenced: string[] = [];
  let fence: string | undefined, comment = false, start = 0;
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u.exec(line)?.[1];
    if (!fence && (comment || !marker)) unfenced.push(line);
    if (comment) comment = !line.includes('-->');
    else if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
    } else if (marker) fence = marker;
    else if (/^ {0,3}<!--/u.test(line)) comment = !line.includes('-->');
    else {
      const level = /^ {0,3}(#{1,6})(?:[ \t]|$)/u.exec(line)?.[1]?.length;
      if (level) headings.push({ level, line: line.trimEnd(), start, end: Math.min(start + line.length + 1, text.length) });
    }
    start += line.length + 1;
  }
  return { headings, open: comment || fence !== undefined, unfenced };
}

interface Section { start: number; end: number; line: string; chapter?: number; headings: Heading[] }

/** Also recognizes near misses such as `## Ch03 Title`, so they are refused instead of duplicated. */
function chapterNumber(line: string): number | undefined {
  const match = /^ {0,3}##[ \t]+(?:ch(?:apter)?[ \t._-]*0*(\d+)|第[ \t]*0*(\d+)[ \t]*章)/iu.exec(line);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

/** Splits the whole file at level 1 and 2 headings. The sections join back to exactly the same text. */
function sections(text: string): Section[] {
  if (text.includes('\r')) throw unexpectedStructure('understanding.md uses Windows line endings.');
  const { headings, open } = scan(text);
  if (open) throw unexpectedStructure('understanding.md has a code block or comment that never ends.');
  const result: Section[] = [{ start: 0, end: text.length, line: '', headings: [] }];
  for (const heading of headings) {
    if (heading.level <= 2) {
      result.at(-1)!.end = heading.start;
      result.push({ start: heading.start, end: text.length, line: heading.line, chapter: heading.level === 2 ? chapterNumber(heading.line) : undefined, headings: [] });
    } else if (heading.level === 3) result.at(-1)!.headings.push(heading);
  }
  return result;
}

function findChapter(text: string, edit: Pick<ChapterEdit, 'chapter' | 'heading'>) {
  const all = sections(text);
  const found = all.filter(section => section.chapter === edit.chapter);
  if (found.length > 1) throw unexpectedStructure(`understanding.md has more than one heading for chapter ${edit.chapter}.`);
  const section = found[0];
  if (!section) return { all };
  if (section.line !== `## ${edit.heading}`) throw unexpectedStructure(`The chapter ${edit.chapter} heading in understanding.md is not the expected "## ${edit.heading}".`);
  const [map, understanding] = section.headings;
  if (section.headings.length !== 2 || map!.line !== MAP_HEADING || understanding!.line !== UNDERSTANDING_HEADING) {
    throw unexpectedStructure(`Chapter ${edit.chapter} in understanding.md must have exactly the headings "${MAP_HEADING}" and "${UNDERSTANDING_HEADING}", in that order.`);
  }
  return { all, target: { ...section, mapStart: map!.end, mapEnd: understanding!.start, understandingStart: understanding!.end } };
}

const renderConcept = ({ term, explanation }: ChapterMap['concepts'][number]) => `- **${term}**：${explanation}`;
const renderMap = ({ outline, concepts }: ChapterMap) =>
  `\n**思维导图**\n\n${outline}\n\n**核心概念**\n\n${concepts.map(renderConcept).join('\n')}\n\n`;

/** Newlines needed so that text added after `before` starts below one blank line. */
const gap = (before: string) => before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';

/**
 * True when the reader's text is already one whole entry: nothing but a date, a
 * quoted seed or a placeholder comment directly above it, and nothing or the next
 * date below it. A retry is recognized this way, on any later day.
 */
function hasEntry(block: string, text: string): boolean {
  for (let at = block.indexOf(text); at >= 0; at = block.indexOf(text, at + 1)) {
    const above = block.slice(0, at), below = block.slice(at + text.length);
    if ((above !== '' && !above.endsWith('\n')) || (below !== '' && !below.startsWith('\n'))) continue;
    const previous = above.trimEnd().split('\n').at(-1)!, next = below.trimStart().split('\n', 1)[0]!;
    if ((previous === '' || DATE_LINE.test(previous) || previous.startsWith('>') || previous.endsWith('-->')) && (next === '' || DATE_LINE.test(next))) return true;
  }
  return false;
}

/**
 * True when new text would leave an HTML or Obsidian (`%%`) comment open and so hide
 * what follows it. Stricter than `scan`, which must find headings as Markdown does:
 * only code fences and code spans within one line count as code, because a span
 * cannot cross a paragraph or list item.
 */
function leavesCommentOpen(text: string): boolean {
  const prose = scan(text).unfenced.map(line => line.replace(/(?<![`\\])(`+)(?!`).*?(?<!`)\1(?!`)/gu, '')).join('\n');
  return /<!--|%%/u.test(prose.replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/gu, ''));
}

/** Cleans line endings and outer blank lines only; every word stays as the reader wrote it. */
export function readerText(value: string): string {
  const text = value.replace(/\r\n?/gu, '\n').replace(/^(?:[ \t]*\n)+/u, '').trimEnd();
  const { headings, open } = scan(text);
  // Broken Unicode could not be stored as sent.
  if (!text || open || leavesCommentOpen(text) || headings.some(heading => heading.level <= 3) || Buffer.from(text).toString() !== text) {
    throw new OperationError('invalid_understanding', undefined, 'Nothing was saved. The text must not be blank, contain a line that starts with #, ## or ###, or leave a code block or comment open, because that would break the chapter record. Ask the reader how to change it; do not reword it yourself.');
  }
  return text;
}

export function cleanMap({ outline, concepts }: ChapterMap): ChapterMap {
  const lines = outline.replace(/\r\n?/gu, '\n').split('\n').map(line => line.trimEnd()).filter(Boolean);
  if (!lines.length || !lines.every(line => /^[ \t]*- \S/u.test(line)) || [outline, ...concepts.map(renderConcept)].some(leavesCommentOpen)) {
    throw new OperationError('invalid_map', undefined, 'Nothing was saved. Every line of map.outline must be a "- " bullet, indented by two spaces per level, and no text may leave a comment (<!-- or %%) open.');
  }
  return { outline: lines.join('\n'), concepts };
}

/** Checks the finished text against the original, independently of how the edit was built. */
function assertPreserved(before: string, after: string, edit: ChapterEdit) {
  const old = findChapter(before, edit), now = findChapter(after, edit);
  const others = (text: string, all: Section[]) => all.filter(section => section.chapter !== edit.chapter).map(section => text.slice(section.start, section.end));
  const oldOthers = others(before, old.all), nowOthers = others(after, now.all);
  // A file that ended without a blank line gains only the newlines before a new chapter.
  const kept = oldOthers.length === nowOthers.length && oldOthers.every((text, index) => nowOthers[index]!.startsWith(text) && /^\n*$/u.test(nowOthers[index]!.slice(text.length)));
  const { target } = old, result = now.target;
  const own = !target || (result
    && after.slice(result.start, result.mapStart) === before.slice(target.start, target.mapStart)
    && (edit.map || after.slice(result.mapStart, result.mapEnd) === before.slice(target.mapStart, target.mapEnd))
    && after.slice(result.understandingStart, result.end).startsWith(before.slice(target.understandingStart, target.end)));
  if (!kept || !own || !result) throw unexpectedStructure('The edit would have changed text that must stay the same.');
}

/** Adds or updates one chapter. Expects `map` and `understanding` already cleaned by the functions above. */
export function editChapter(before: string, edit: ChapterEdit): EditedRecord {
  const { all, target } = findChapter(before, edit);
  const { understanding } = edit;
  const map = edit.map && renderMap(edit.map);
  let after = before;
  if (!target) {
    const chapters = all.filter(section => section.chapter !== undefined);
    // Follow the closest earlier chapter, so records stay in book order even if some were appended out of order.
    const earlier = chapters.filter(section => section.chapter! < edit.chapter).sort((a, b) => a.chapter! - b.chapter!).at(-1);
    const at = earlier?.end ?? chapters[0]?.start ?? before.length;
    const record = `## ${edit.heading}\n${edit.date}\n\n${MAP_HEADING}\n${map ?? '\n'}${UNDERSTANDING_HEADING}\n${understanding === undefined ? '' : `\n${understanding}\n`}`;
    after = before.slice(0, at) + gap(before.slice(0, at)) + record + (at < before.length ? '\n' : '') + before.slice(at);
  } else {
    // Later position first, so the earlier offsets stay valid.
    if (understanding !== undefined && !hasEntry(before.slice(target.understandingStart, target.end), understanding)) {
      const head = before.slice(0, target.end);
      after = `${head}${gap(head)}${edit.date}\n\n${understanding}\n${target.end < before.length ? '\n' : ''}${before.slice(target.end)}`;
    }
    if (map !== undefined) after = after.slice(0, target.mapStart) + map + after.slice(target.mapEnd);
  }
  assertPreserved(before, after, edit);
  return { text: after, created: !target,
    map: map === undefined ? 'not_sent' : target && before.slice(target.mapStart, target.mapEnd) === map ? 'already_saved' : 'saved',
    understanding: understanding === undefined ? 'not_sent' : target && hasEntry(before.slice(target.understandingStart, target.end), understanding) ? 'already_saved' : 'saved' };
}

/** The opening of a new understanding.md, as `/book-init` creates it. */
export const recordHeader = (book: string) =>
  `# ${book} - Understanding\n\n> 每章一条记录：AI 生成的结构地图 + 核心概念，加上你自己的话的理解。\n> 机制见 \`Learning/Books/AGENTS.md\` → "The capture loop"。\n\n`;
