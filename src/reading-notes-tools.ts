import { z } from 'zod';
import { writeScope } from './auth.js';
import type { Settings } from './config.js';
import { OperationError } from './errors.js';
import { READING_NOTES_ROOT, ReadingNotes, readingNotesWriteInput } from './reading-notes.js';
import { writeToolSecurity, type McpSkill } from './skill.js';

const output = z.object({ path: z.string(), bytes: z.number() });

export function readingNotesSkill(settings: Settings): McpSkill {
  const scope = writeScope(settings);
  const security = writeToolSecurity(settings);
  return {
    instructions: `Use reading_notes_write only when the user asks to save a book's highlights and notes to its Reading Notes file. It replaces the whole file under ${READING_NOTES_ROOT}, so always send the complete Markdown for that book, never only the new entries.`,
    scopes: [scope],
    register: ({ server, writer, signal, result, authorizeScope }) => {
      const readingNotes = writer && new ReadingNotes(writer, settings);
      server.registerTool('reading_notes_write', {
        title: 'Reading Notes',
        description: `Save one book's Reading Notes file: the highlights (📌) and notes (💭) from that book, grouped by chapter. It is one Markdown file directly inside ${READING_NOTES_ROOT} (no subfolders), created if absent. This replaces the whole file: nothing is appended or merged, and text missing from content is lost, so always send the complete content. No other vault paths. Not for a chapter's map, core concepts or the reader's own understanding: those belong in the book's understanding.md under Learning/Books/.`,
        ...security,
        // Sending the same complete file again leaves the same result.
        annotations: { ...security.annotations, idempotentHint: true },
        inputSchema: readingNotesWriteInput, outputSchema: output,
      }, input => result(async () => {
        await authorizeScope(scope);
        if (!readingNotes) throw new OperationError('reading_notes_writes_disabled');
        return readingNotes.write(input, signal);
      }));
    },
  };
}
