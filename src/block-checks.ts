import { NoteError } from './paths.js';
import { BLOCK_CHECKS } from './practice-domains.js';

/**
 * The fixed yes/no checks of SD Blocks points, read from `Block Checks.md`.
 * Only the `c` lines decide a result; `needs`, `advice` and `source` never do.
 * The text of a check is private until the learner has answered, so no error
 * here repeats a line of the file.
 */

export interface BlockCheck { readonly id: string; readonly text: string }
export interface PointChecks {
  /** What the scenario has to contain for the point. Background, not a check. */
  readonly needs?: string;
  /** Empty for a point that has none. */
  readonly checks: readonly BlockCheck[];
  /** Coaching remarks that never change a result. */
  readonly advice: readonly string[];
}
export interface BlockChecks {
  /** The usable sections, by `block/point`. */
  readonly points: ReadonlyMap<string, PointChecks>;
  /** Errors by the point they affect, as line numbers and reasons only. */
  readonly errors: ReadonlyMap<string, readonly string[]>;
  /** Errors of sections whose point cannot be told, so any point without a section may be affected. */
  readonly unplaced: readonly string[];
}

/** Why a file could not be used at all. */
export type ChecksFailure = 'block_checks_unreadable';

const HEADING = /^## ([a-z0-9]+(?:-[a-z0-9]+)*)\s*\/\s*([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/u;
const CHECK = /^- (c[1-9]\d?):(.*)$/u;
const MAX_CHECKS = 12, MAX_TEXT = 500, MAX_ADVICE = 20;

export const checksKey = (block: string, point: string) => `${block}/${point}`;

/**
 * Parses the file one `## <block> / <point>` section at a time, so an error
 * affects its own point only. A section needs at least one `- c1: text` line,
 * or `checks: none` when the point has none on purpose. Text before the first
 * section is free.
 */
export function parseBlockChecks(text: string): BlockChecks {
  const points = new Map<string, PointChecks>(), errors = new Map<string, string[]>(), unplaced: string[] = [];
  type Draft = { key?: string; line: number; needs?: string; checks: BlockCheck[]; advice: string[]; none: boolean; part: 'checks' | 'advice' | 'source'; errors: string[] };
  const sections: Draft[] = [];
  text.split(/\r?\n/u).forEach((raw, index) => {
    const line = raw.trimEnd(), section = sections.at(-1);
    const fail = (reason: string) => { section!.errors.push(`line ${index + 1}: ${reason}`); };
    if (/^##(?!#)/u.test(line)) {
      const match = HEADING.exec(line);
      sections.push({ key: match ? checksKey(match[1]!, match[2]!) : undefined, line: index + 1, checks: [], advice: [], none: false, part: 'checks',
        errors: match ? [] : [`line ${index + 1}: a heading must be ## <block> / <point>`] });
      return;
    }
    if (!section || line.trim() === '') return;
    const check = CHECK.exec(line), field = /^(needs|checks|advice|source):(.*)$/u.exec(line), value = field?.[2]?.trim() ?? '';
    if (check) {
      const [, id, wording] = check;
      // A check listed under advice would silently stop deciding the result.
      if (section.part !== 'checks') fail(`${id} must come before advice and source`);
      else if (section.checks.some(item => item.id === id)) fail(`${id} is repeated`);
      else if (!wording!.trim()) fail(`${id} has no text`);
      else if (wording!.trim().length > MAX_TEXT) fail(`${id} is longer than ${MAX_TEXT} characters`);
      else if (section.checks.length === MAX_CHECKS) fail(`a point can have at most ${MAX_CHECKS} checks`);
      else section.checks.push({ id: id!, text: wording!.trim() });
    } else if (field?.[1] === 'needs') section.needs = value;
    else if (field?.[1] === 'checks') {
      if (/^none\b/iu.test(value)) section.none = true; else fail('checks: may only say none');
    } else if (field?.[1] === 'advice') section.part = 'advice';
    else if (field?.[1] === 'source') section.part = 'source';
    else if (section.part === 'checks') fail('expected needs, a check such as "- c1: text", advice or source');
    else if (section.part === 'advice' && line.startsWith('- ') && section.advice.length < MAX_ADVICE) section.advice.push(line.slice(2).trim());
  });
  for (const section of sections) {
    const { key, needs, checks, advice, none } = section;
    if (key === undefined) { unplaced.push(...section.errors); continue; }
    if (none === checks.length > 0 && !section.errors.length) section.errors.push(`line ${section.line}: a point needs either checks or "checks: none"`);
    if (points.has(key) || errors.has(key)) section.errors.push(`line ${section.line}: the point has a second section`);
    if (section.errors.length) {
      errors.set(key, [...errors.get(key) ?? [], ...section.errors]);
      points.delete(key);
    } else points.set(key, { ...(needs ? { needs } : {}), checks, advice });
  }
  return { points, errors, unplaced };
}

/** Narrow read access the loader needs: a note's text, or undefined when it does not exist. */
export interface OptionalNotes { optional(path: string): Promise<string | undefined> }

/**
 * Reads the live file. A missing file means that no point has checks; one that
 * cannot be read is reported, since practice must go on without it.
 */
export async function loadBlockChecks(notes: OptionalNotes, signal: AbortSignal): Promise<BlockChecks | ChecksFailure> {
  try { return parseBlockChecks(await notes.optional(BLOCK_CHECKS) ?? ''); } catch (error) {
    signal.throwIfAborted();
    if (error instanceof NoteError && error.code === 'timeout') throw error;
    return 'block_checks_unreadable';
  }
}
