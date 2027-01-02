import { z } from 'zod';
import { slugSchema } from '../practice-schema.js';
import { ownText, type HistoryEntry, type RedoEntry } from './history.js';
import { type ExaminedResult, oneLine, readResults } from './results.js';
import { addDays } from './schedule.js';

/**
 * Missed targets and when they come back. A record keeps a `Mistakes` section
 * after its results: one heading per wrong or partly right answer, with the
 * note the learner reads again. The latest result of a target decides whether
 * it is open. The item's `open_points` property is only a copy of that.
 */

const line = z.string().trim().min(1).max(500);
/** What the learner reads again about one missed target. */
export const mistakeNoteSchema = z.strictObject({ id: slugSchema, answered: line, right: line, gap: line, remember: line });
export type MistakeNote = z.infer<typeof mistakeNoteSchema>;

const STATES = { weak: 'wrong', partial: 'partly right' } as const;
const openPointSchema = z.object({ id: slugSchema, state: z.enum([STATES.weak, STATES.partial]), due: z.iso.date().optional() });
/** A missed target that no later result has corrected. `due` is its redo date; without one it is asked first in the next round. */
export type OpenPoint = z.infer<typeof openPointSchema>;
/** The copy in an item's properties. One that cannot be read counts as absent, since the history decides. */
export const openPointsSchema = z.array(openPointSchema).default([]).catch([]);

interface Answer { readonly id: string; readonly result: ExaminedResult }

/** What a round examined, for a module whose missed targets come back as redos. */
export interface ExaminedTargets {
  readonly answers: readonly Answer[];
  /** Every target that exists now. An open one that was renamed or removed is no longer listed. */
  readonly targets: readonly string[];
  readonly notes: readonly MistakeNote[];
}

/** Whether every note belongs to a target that was missed, at most one each. */
export function matchesMissed(answers: readonly Answer[], notes: readonly MistakeNote[]) {
  const missed = new Set(answers.filter(answer => answer.result !== 'mastered').map(answer => answer.id)), ids = notes.map(note => note.id);
  return new Set(ids).size === ids.length && ids.every(id => missed.has(id));
}

const missed = (answers: readonly Answer[], due?: string): OpenPoint[] => answers.flatMap(({ id, result }) =>
  result === 'mastered' ? [] : [{ id, state: STATES[result], ...(result === 'weak' && due ? { due } : {}) }]);

/** The targets a round on `day` missed. A wrong one is redone after `afterDays`, unless every target was wrong: then the whole round comes first. */
export const missedInRound = (answers: readonly Answer[], day: string, afterDays: number) =>
  missed(answers, answers.every(answer => answer.result === 'weak') ? undefined : addDays(day, afterDays));

/** The targets a redo on `day` missed. Nothing else comes first, so a wrong one always gets a date. */
export const missedInRedo = (answers: readonly Answer[], day: string, afterDays: number) => missed(answers, addDays(day, afterDays));

/** The history section of the missed targets; `openPoints` reads its headings back. A target without a note has only its heading. */
export function renderMistakes(points: readonly OpenPoint[], notes: readonly MistakeNote[]) {
  return '#### Mistakes\n' + points.map(({ id, state, due }) => {
    const note = notes.find(candidate => candidate.id === id);
    return `\n##### \`${id}\` · ${state} · ${due ? `redo ${due}` : 'first next time'}\n` + (note ?
      `\n- You: ${oneLine(note.answered)}\n- Right: ${oneLine(note.right)}\n- Gap: ${oneLine(note.gap)}\n- Remember: ${oneLine(note.remember)}\n` : '');
  }).join('');
}

const MISSED = /^##### `([a-z0-9-]+)` · (wrong|partly right) · (?:redo (\d{4}-\d{2}-\d{2})|first next time)[ \t]*$/gmu;
const recordedMissed = (own: string) => [...own.matchAll(MISSED)].map((match): OpenPoint =>
  ({ id: match[1]!, state: match[2] as OpenPoint['state'], ...(match[3] ? { due: match[3] } : {}) }));

/**
 * The open targets after one more record: a mastered answer closes its target,
 * and a missed one replaces what was open. An answer missed without a line in
 * `points`, as in a record older than these notes, changes nothing.
 */
export function nextOpenPoints(open: readonly OpenPoint[], answers: readonly Answer[], points: readonly OpenPoint[]): OpenPoint[] {
  const next = new Map(open.map(point => [point.id, point]));
  for (const { id, result } of answers) {
    const point = points.find(candidate => candidate.id === id);
    if (result === 'mastered' || point) next.delete(id);
    if (result !== 'mastered' && point) next.set(id, point);
  }
  return [...next.values()];
}

/** The open targets after every record of a history, oldest first. */
export const openPoints = (records: readonly (HistoryEntry | RedoEntry)[]) => records.reduce<OpenPoint[]>((open, record) => {
  const own = ownText(record);
  return nextOpenPoints(open, readResults(own), recordedMissed(own));
}, []);
