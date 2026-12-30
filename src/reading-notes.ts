import { z } from 'zod';
import type { Settings } from './config.js';
import type { NoteWriter } from './note-store.js';
import { keyFor, NoteError, validPath } from './paths.js';

export const READING_NOTES_ROOT = 'Reading-Notes/';
/** Object patterns relative to the note prefix, shared with IAM synthesis. */
export const readingNotesWriteResources = [`${READING_NOTES_ROOT}*.md`];
/** IAM `*` also spans subfolders, so this pattern is what keeps files directly inside the folder. */
const readingNotesPath = new RegExp(`^${READING_NOTES_ROOT}[^/]+\\.md$`);

export const readingNotesWriteInput = z.strictObject({
  path: z.string().max(1024).regex(readingNotesPath).describe(`Markdown file directly inside ${READING_NOTES_ROOT}, one per book, for example ${READING_NOTES_ROOT}Book title.md. No subfolders. Created if absent.`),
  content: z.string().min(1).max(500000).describe('The complete Markdown of the file. It replaces everything the file held before.'),
});
export type ReadingNotesWriteInput = z.infer<typeof readingNotesWriteInput>;

export class ReadingNotes {
  constructor(private readonly writer: NoteWriter, private readonly settings: Pick<Settings, 'prefix'>) {}

  async write(input: ReadingNotesWriteInput, signal: AbortSignal) {
    const path = validPath(input.path);
    if (!readingNotesPath.test(path)) throw new NoteError('invalid_path');
    await this.writer.put(keyFor(this.settings.prefix, path), input.content, 'any', signal);
    return { path, bytes: Buffer.byteLength(input.content) };
  }
}
