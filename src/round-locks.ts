import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PracticeError } from './errors.js';
import { NoteError } from './paths.js';
import { CANVAS_REVIEW_PREFIX } from './practice-domains.js';

/**
 * What a round examines, fixed when its canvas opens. One private object per
 * attempt, written once and never changed, so a later edit of the checks file
 * cannot reach a round in progress. It holds no answer and has no expiry: a
 * paused round, a retry and an appeal all need it, and the server cannot delete.
 */

const PREFIX = CANVAS_REVIEW_PREFIX + 'rounds/';

const lockSchema = z.object({
  version: z.literal(1), item_id: z.string(), attempt_id: z.string(),
  /** The day the canvas opened, which its path carries. */
  day: z.iso.date(),
  /** The examined points. `checks` is empty for a point that is judged without fixed checks. */
  points: z.array(z.object({ id: z.string(), needs: z.string().optional(), checks: z.array(z.object({ id: z.string(), text: z.string() })), advice: z.array(z.string()) })).min(1),
  /** Points that lost their checks to an unreadable or malformed file, with errors that repeat no check. */
  problem: z.object({ reason: z.enum(['block_checks_unreadable', 'invalid_block_checks']), points: z.array(z.string()), errors: z.array(z.string()) }).optional(),
});
export type RoundLock = Readonly<z.infer<typeof lockSchema>>;

interface LockNotes {
  /** A private note's text, or undefined when it certainly does not exist. A failed read throws. */
  optional(path: string): Promise<string | undefined>;
  put(path: string, text: string): Promise<unknown>;
}

export class RoundLocks {
  /** A lock never changes, so one request reads it once. */
  private readonly known = new Map<string, Promise<RoundLock | undefined>>();
  constructor(private readonly notes: LockNotes) {}

  /** The name tells nothing about the block. */
  private path(itemId: string, attemptId: string) { return `${PREFIX}${createHash('sha256').update(JSON.stringify([itemId, attemptId])).digest('hex')}.md`; }

  /** The attempt's lock, or undefined for a round that started without one. */
  load(itemId: string, attemptId: string) {
    const path = this.path(itemId, attemptId);
    let lock = this.known.get(path);
    if (!lock) {
      lock = this.read(path);
      this.known.set(path, lock);
      lock.catch(() => this.known.delete(path));
    }
    return lock;
  }

  private async read(path: string): Promise<RoundLock | undefined> {
    const text = await this.notes.optional(path);
    if (text === undefined) return undefined;
    try { return lockSchema.parse(JSON.parse(text)); } catch { throw new PracticeError('invalid_round_lock'); }
  }

  /** Stores the lock unless the attempt already has one, and returns the one that counts. */
  async create(lock: RoundLock): Promise<RoundLock> {
    const path = this.path(lock.item_id, lock.attempt_id);
    try { await this.notes.put(path, JSON.stringify(lock)); } catch (error) {
      if (!(error instanceof NoteError) || error.code !== 'revision_conflict') throw error;
      this.known.delete(path);
      const stored = await this.load(lock.item_id, lock.attempt_id);
      if (!stored) throw error;
      return stored;
    }
    this.known.set(path, Promise.resolve(lock));
    return lock;
  }
}
