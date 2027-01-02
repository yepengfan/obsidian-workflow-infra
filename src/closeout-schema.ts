import { z } from 'zod';
import { addReviewSchema, finishRedoSchema, recordReviewSchema, revisionSchema } from './practice.js';
import { attemptIdSchema, slugSchema } from './practice-schema.js';
import { criterionIdSchema } from './srs/criteria.js';

const path = z.string().max(1024);
const line = (max: number) => z.string().trim().min(1).max(max);

/** The parts of the closing message the agent writes. The server adds the heading, date, criteria marks, files and the attempt's reflection itself. */
const closingMessageSchema = z.strictObject({
  // `id` and an open `result` belong to a round the server scores, where it fills in the result.
  results: z.array(z.strictObject({ id: slugSchema.optional(), name: line(200), result: z.enum(['mastered', 'partial', 'weak', 'not_assessed']).optional(), note: line(500).optional() })).max(20).default([]),
  result_line: line(1000).optional(),
  criteria: z.array(z.strictObject({ id: criterionIdSchema, text: line(300) })).max(20).default([]),
  fix_next_time: z.array(line(500)).max(10).default([]),
  best_solution: z.strictObject({ markdown: line(10000), shown: z.boolean() }).optional(),
});

/** Create: `content`. Update: `revision` and `edits`. */
export const closeoutNoteSchema = (characters: number) => z.strictObject({ path, content: z.string().min(1).max(characters).optional(), revision: revisionSchema.optional(),
  edits: z.array(z.strictObject({ old: z.string().min(1).max(characters), replacement: z.string().max(characters) })).min(1).max(10).optional() });

export const closeoutPreviewSchema = (characters: number) => z.strictObject({
  topic: addReviewSchema,
  attempt: recordReviewSchema.omit({ id: true, revision: true, observations: true, primer: true }).optional(),
  ungraded: z.strictObject({ attempt_id: attemptIdSchema }).optional(),
  /** The redo of one wrong point, instead of `attempt`. */
  redo: finishRedoSchema.omit({ id: true }).optional(),
  progress_path: path.optional(),
  canvas: z.strictObject({ path, snapshot: revisionSchema, revision: revisionSchema.nullable() }).optional(),
  canvas_unavailable: z.boolean().default(false),
  notes: z.array(closeoutNoteSchema(characters)).max(8).default([]),
  verdict: z.enum(['accepted', 'awaiting', 'no_judge']).optional(),
  /** The one check the learner disputed since the last preview of this attempt. */
  appeal: z.strictObject({ point: slugSchema, check: z.string().max(8) }).optional(),
  primer: z.boolean().default(false),
  continues: z.boolean().default(false),
  message: closingMessageSchema,
});
export type CloseoutInput = z.infer<ReturnType<typeof closeoutPreviewSchema>>;
export type CloseoutNote = CloseoutInput['notes'][number];

export const previewIdSchema = z.string().regex(/^[a-f0-9]{64}-[a-f0-9]{32}$/u);
export const commitSchema = z.strictObject({ preview_id: previewIdSchema, verdict: z.enum(['accepted', 'not_accepted']).optional() });
export const statusSchema = z.strictObject({ preview_id: previewIdSchema });
