import { z } from 'zod';
import { editChapter, mapOutline, readerText, recordHeader, unexpectedStructure, type ChapterEdit } from './chapter-record.js';
import { OperationError } from './errors.js';
import { parseFrontmatter } from './frontmatter.js';
import type { NoteStore, NoteWriter } from './note-store.js';
import { keyFor, NoteError, validPath } from './paths.js';
import { markDone, type ProgressField } from './progress-tracker.js';
import { calendarDay } from './srs/schedule.js';

export const BOOKS_ROOT = 'Learning/Books/';
/**
 * Object patterns relative to the note prefix, shared with IAM synthesis. An IAM
 * `*` also spans subfolders, so `nested` lists what IAM must deny again.
 */
export const readingChapterWriteResources = {
  create: [`${BOOKS_ROOT}*/understanding.md`],
  update: [`${BOOKS_ROOT}*/understanding.md`, `${BOOKS_ROOT}*/meta.md`],
  nested: [`${BOOKS_ROOT}*/*/understanding.md`, `${BOOKS_ROOT}*/*/meta.md`],
};
/** Upper bound for each file read back and saved. */
const FILE_BYTES = 1048576;
/** Total tries for one file when another client keeps changing it. */
const ATTEMPTS = 3;

const line = (max: number) => z.string().min(1).max(max).regex(/^[^\r\n]*[^\s][^\r\n]*$/);
export const readingChapterWriteInput = z.strictObject({
  book: z.string().min(1).max(255).regex(/^[^/\\]+$/).describe(`Exact folder name of the book directly inside ${BOOKS_ROOT}, copied from list_notes.`),
  chapter: z.number().int().min(1).max(999).describe('The number in the chapters/ChNN_ file name and in its "chapter" field. If the same chapter is listed twice, use the one with the full title.'),
  map: z.strictObject({
    outline: z.string().min(1).max(20000).describe('Mind map as nested Markdown bullets: every line starts with "- ", two spaces of indent per level. End a bullet with 📌 if the reader highlighted that point.'),
    concepts: z.array(z.strictObject({ term: line(200), explanation: line(1000).describe('One plain sentence.') })).min(1).max(50),
  }).optional().describe('AI-written structural map and core concepts, in your own words, no long quotes. Replaces the whole earlier map of this chapter. Leave out to keep the current one.'),
  understanding: z.string().min(1).max(50000).optional().describe('Only the words the reader wrote, exactly as written: no summary, correction, translation or polish. Send only the new text; earlier text stays and must not be repeated.'),
}).refine(input => input.map !== undefined || input.understanding !== undefined, 'Send map, understanding, or both.');
export type ReadingChapterWriteInput = z.infer<typeof readingChapterWriteInput>;

interface Loaded { text: string; revision: string }

export class ReadingChapter {
  constructor(private readonly store: NoteStore, private readonly writer: NoteWriter,
    private readonly settings: { prefix: string; timeZone: string }, private readonly now: () => Date = () => new Date()) {}

  async write(input: ReadingChapterWriteInput, signal: AbortSignal) {
    const { book, chapter } = input;
    if (!/^[^/\\]+$/u.test(book)) throw new NoteError('invalid_path');
    const folder = validPath(BOOKS_ROOT + book, true);
    const path = validPath(`${folder}understanding.md`), metaPath = validPath(`${folder}meta.md`);
    const cleaned = {
      map: input.map && { ...input.map, outline: mapOutline(input.map.outline) },
      understanding: input.understanding === undefined ? undefined : readerText(input.understanding),
    };
    const fields = (['map', 'understanding'] as const satisfies readonly ProgressField[]).filter(field => cleaned[field] !== undefined);
    if (!fields.length) throw new OperationError('nothing_to_save');

    if (!await this.exists(metaPath, signal)) {
      throw new OperationError('book_not_found', undefined, `${BOOKS_ROOT} has no set-up book with this exact folder name. Check the name with list_notes. If the book is new, ask the reader to run /book-init first.`);
    }
    const edit: ChapterEdit = { chapter, heading: await this.heading(folder, chapter, signal), date: calendarDay(this.settings.timeZone, this.now()), ...cleaned };
    const mark = (text: string) => markDone(text, chapter, fields);
    // Refuse a tracker that cannot be updated before anything is written.
    mark((await this.load(metaPath, signal)).text);

    const { created, map, understanding } = await this.update(path, async () => {
      const current = await this.exists(path, signal) ? await this.load(path, signal) : undefined;
      const text = current?.text ?? '';
      const result = editChapter(text.trim() ? text : text + recordHeader(book), edit);
      return { current, next: result.text, result };
    }, signal);
    // The tracker comes second, so it never reports a chapter that is not saved.
    let progress;
    try {
      progress = await this.update(metaPath, async () => {
        const current = await this.load(metaPath, signal), next = mark(current.text);
        return { current, next, result: next === current.text ? 'already_updated' as const : 'updated' as const };
      }, signal);
    } catch {
      throw new OperationError('progress_not_updated', undefined, 'The chapter is saved in understanding.md, but the progress in meta.md was not updated, so the Home page does not show it yet. Call the tool again with exactly the same input: it finishes the progress update and does not add the text twice.');
    }
    return { path, heading: edit.heading, created, map, understanding, progress };
  }

  /** Read, edit and save pinned to the revision just read. After a conflict, repeats the edit on the new version. */
  private async update<T>(path: string, plan: () => Promise<{ current?: Loaded; next: string; result: T }>, signal: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const { current, next, result } = await plan();
      if (next === current?.text) return result;
      if (Buffer.byteLength(next) > FILE_BYTES) throw new OperationError('book_file_too_large');
      try {
        await this.writer.put(keyFor(this.settings.prefix, path), next, current ? { revision: current.revision } : 'absent', signal);
        return result;
      } catch (error) {
        if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error;
        if (attempt === ATTEMPTS) throw new OperationError('revision_conflict', undefined, 'The file kept changing, so it was not overwritten. Call the tool again with exactly the same input.');
      }
    }
  }

  /** The `Ch{N}. {title}` heading that Home links to, from the chapter skeleton. */
  private async heading(folder: string, chapter: number, signal: AbortSignal): Promise<string> {
    const stem = `${folder}chapters/Ch${String(chapter).padStart(2, '0')}_`;
    const { notes, next } = await this.store.list(keyFor(this.settings.prefix, stem), 10, undefined, signal);
    const files = notes.filter(note => note.key.endsWith('.md'));
    if (!files.length) throw new OperationError('chapter_not_found', undefined, 'The chapters/ folder of this book has no file for this chapter number. Check the number with list_notes; the book may count chapters differently.');
    if (files.length > 1 || next) throw unexpectedStructure(`The chapters/ folder has more than one file for chapter ${chapter}.`);
    const { text } = await this.load(files[0]!.key.slice(this.settings.prefix.length), signal);
    // book_init.py can wrap a long quoted title without the indent YAML needs. Join it with one space, as YAML does.
    const metadata = parseFrontmatter(text.replace(/^title: "(?:[^"\\]|\\.)*"/mu, title => title.replace(/[ \t]*\n[ \t]*(?=\S)/gu, ' ')))?.metadata;
    // The same rule the Home page uses to build its link: drop a leading "N. ".
    const title = typeof metadata?.title === 'string' ? metadata.title.replace(/^\d+[.\s]+/u, '').trim() : '';
    if (metadata?.chapter !== chapter || !title || /[\r\n]/u.test(title)) throw unexpectedStructure(`The chapters/ file for chapter ${chapter} has no matching chapter number and title.`);
    return `Ch${chapter}. ${title}`;
  }

  /** Asks the listing, because S3 can report a missing key as access denied. */
  private async exists(path: string, signal: AbortSignal): Promise<boolean> {
    const key = keyFor(this.settings.prefix, path);
    return (await this.store.list(key, 1, undefined, signal)).notes.some(note => note.key === key);
  }

  private async load(path: string, signal: AbortSignal): Promise<Loaded> {
    const chunk = await this.store.read(keyFor(this.settings.prefix, path), 0, FILE_BYTES, undefined, signal);
    if (chunk.total > chunk.bytes.length) throw new OperationError('book_file_too_large');
    try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(chunk.bytes), revision: chunk.etag }; }
    catch { throw new NoteError('invalid_utf8'); }
  }
}
