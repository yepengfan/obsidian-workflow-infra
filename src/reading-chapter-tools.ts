import { z } from 'zod';
import { writeScope } from './auth.js';
import type { Settings } from './config.js';
import { OperationError } from './errors.js';
import { BOOKS_ROOT, ReadingChapter, readingChapterWriteInput } from './reading-chapter.js';
import { writeToolSecurity, type McpSkill } from './skill.js';

const saved = z.enum(['saved', 'already_saved', 'not_sent']);
const output = z.object({ path: z.string(), heading: z.string(), created: z.boolean(), map: saved, understanding: saved, progress: z.enum(['updated', 'already_updated']) });

export function readingChapterSkill(settings: Settings): McpSkill {
  const scope = writeScope(settings);
  const security = writeToolSecurity(settings);
  return {
    instructions: `Use reading_chapter_write to save one chapter's map, core concepts or the reader's own understanding into a book under ${BOOKS_ROOT}. First read that book's meta.md (progress and highlight sources), MOC.md or chapters/ (chapter list) and understanding.md (what is already saved). Show the reader exactly what will be written and call the tool only after they agree. Never write the understanding for them.`,
    scopes: [scope],
    register: ({ server, store, writer, signal, result, authorizeScope }) => {
      const chapters = writer && new ReadingChapter(store, writer, { prefix: settings.prefix, timeZone: settings.practice.timeZone });
      server.registerTool('reading_chapter_write', {
        title: 'Reading Chapter',
        description: `Save one chapter of a book into ${BOOKS_ROOT}<book>/understanding.md and mark it done in that book's progress tracker. Before calling, show the reader the exact text that will be written and call only after they agree. map is your AI-written structure and core concepts; it is labelled as AI-generated and replaces the chapter's earlier map. understanding is only the reader's own words, verbatim; it is added with its date after what is already there, and nothing there is changed or removed. Other chapters stay the same. The book must already exist. After any error or timeout it is safe to call again with exactly the same input; text is not added twice. Not for lists of highlights (📌) and notes (💭): those belong in Reading-Notes/.`,
        ...security,
        // Repeating the same call finishes or confirms the same result.
        annotations: { ...security.annotations, idempotentHint: true },
        inputSchema: readingChapterWriteInput, outputSchema: output,
      }, input => result(async () => {
        await authorizeScope(scope);
        if (!chapters) throw new OperationError('reading_chapter_writes_disabled');
        return chapters.write(input, signal);
      }));
    },
  };
}
