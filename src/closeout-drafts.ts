import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { CloseoutCard } from './closeout-card.js';
import type { CloseoutInput } from './closeout-schema.js';
import { PracticeError } from './errors.js';
import { NoteError } from './paths.js';
import { CANVAS_REVIEW_PREFIX } from './practice-domains.js';
import type { ConfirmedOutcome } from './closeout-subject.js';

/** Stored previews. One object per attempt, so storing a new preview ends the one before it. */

const PREFIX = CANVAS_REVIEW_PREFIX + 'closeout/';

export interface DraftStep {
  key: string;
  kind: 'canvas' | 'note' | 'record' | 'complete';
  /** Identifies what the step writes, so a new preview recognises a step an earlier one saved. */
  fingerprint: string;
  /** The index of a note step's input. */
  note?: number;
  /** The digest of the drawing or text the file holds once the step is saved. */
  digest?: string;
}
export interface DraftState {
  done: string[];
  /** The id saving started with. */
  chosen?: string;
  accepted?: boolean;
  closed?: boolean;
  /** When a write of this preview last started, in milliseconds. */
  saving_at?: number;
  signals?: { block: string; result: string }[];
  /** The attempt was recorded in chat with another reflection than the preview shows, or none. */
  reflection_differs?: boolean;
  /** The same for its mistake notes. */
  mistakes_differ?: boolean;
}
export interface Draft {
  version: 1;
  preview_id: string;
  /** The id that saves the round as one whose held-back solution was opened. */
  solution_preview_id?: string;
  created_at: number;
  item_id: string;
  attempt_id: string;
  graded: boolean;
  /** It records a redo, not a round. */
  redo?: true;
  steps: DraftStep[];
  state: DraftState;
  /** What was previewed. Removed once everything is saved, so only this receipt stays. */
  content?: { input: CloseoutInput; expected?: ConfirmedOutcome; card: CloseoutCard };
}
export interface StoredDraft { draft: Draft; revision: string }

const receipt = z.looseObject({ version: z.literal(1), preview_id: z.string(), item_id: z.string(), attempt_id: z.string(), created_at: z.number(), graded: z.boolean(),
  steps: z.array(z.looseObject({ key: z.string(), kind: z.string(), fingerprint: z.string() })), state: z.looseObject({ done: z.array(z.string()) }) });

interface DraftNotes {
  read(path: string): Promise<{ text: string; revision: string }>;
  put(path: string, text: string, revision?: string): Promise<string>;
}

export class CloseoutDrafts {
  constructor(private readonly notes: DraftNotes) {}

  /** The name tells nothing about the topic. */
  static key(itemId: string, attemptId: string) { return createHash('sha256').update(JSON.stringify([itemId, attemptId])).digest('hex'); }
  static newId(key: string) { return `${key}-${randomBytes(16).toString('hex')}`; }

  async load(key: string): Promise<StoredDraft | undefined> {
    try {
      const { text, revision } = await this.notes.read(`${PREFIX}${key}.md`);
      const parsed = receipt.safeParse(JSON.parse(text));
      if (!parsed.success) throw new PracticeError('invalid_closeout_preview');
      return { draft: parsed.data as unknown as Draft, revision };
    } catch (error) {
      if (error instanceof NoteError && error.code === 'note_unavailable') return undefined;
      if (error instanceof SyntaxError) throw new PracticeError('invalid_closeout_preview');
      throw error;
    }
  }

  /** The draft an id still belongs to; undefined once a newer preview replaced it. */
  async byId(previewId: string) {
    const stored = await this.load(previewId.slice(0, 64));
    return stored && (stored.draft.preview_id === previewId || stored.draft.solution_preview_id === previewId) ? stored : undefined;
  }

  /** Stores the draft over the revision it was read at. */
  async save(draft: Draft, revision?: string): Promise<StoredDraft> {
    return { draft, revision: await this.notes.put(`${PREFIX}${CloseoutDrafts.key(draft.item_id, draft.attempt_id)}.md`, JSON.stringify(draft), revision) };
  }
}
