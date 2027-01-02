import { z } from 'zod';
import { slugSchema } from '../practice-schema.js';
import { ownText, type PracticeRecord } from './history.js';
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
const openPointSchema = z.object({ id: slugSchema, state: z.enum([STATES.weak, STATES.partial]), date: z.iso.date(), due: z.iso.date().optional() });
/** A missed target that no later result has corrected. `date` is the day of the record that left it open. `due` is its redo date; without one it is asked first in the next round. */
export type OpenPoint = z.infer<typeof openPointSchema>;
/** The copy in an item's properties. One that cannot be read counts as absent, since the history decides. */
export const openPointsSchema = z.array(openPointSchema).default([]).catch([]);

interface Answer { readonly id: string; readonly result: ExaminedResult }

/** What a round examined, for a module whose missed targets come back as redos. */
export interface ExaminedTargets {
  readonly answers: readonly Answer[];
  readonly notes: readonly MistakeNote[];
}

/** Whether every note belongs to a target that was missed, at most one each. */
export function matchesMissed(answers: readonly Answer[], notes: readonly MistakeNote[]) {
  const missed = new Set(answers.filter(answer => answer.result !== 'mastered').map(answer => answer.id)), ids = notes.map(note => note.id);
  return new Set(ids).size === ids.length && ids.every(id => missed.has(id));
}

const missed = (answers: readonly Answer[], date: string, due?: string): OpenPoint[] => answers.flatMap(({ id, result }) =>
  result === 'mastered' ? [] : [{ id, state: STATES[result], date, ...(result === 'weak' && due ? { due } : {}) }]);

/** The targets a round on `day` missed. A wrong one is redone after `afterDays`, unless every target was wrong: then the whole round comes first. */
export const missedInRound = (answers: readonly Answer[], day: string, afterDays: number) =>
  missed(answers, day, answers.every(answer => answer.result === 'weak') ? undefined : addDays(day, afterDays));

/** The targets a redo on `day` missed. Nothing else comes first, so a wrong one always gets a date. */
export const missedInRedo = (answers: readonly Answer[], day: string, afterDays: number) => missed(answers, day, addDays(day, afterDays));

/** The history section of the missed targets; `openPoints` reads its headings back. A target without a note has only its heading. */
export function renderMistakes(points: readonly OpenPoint[], notes: readonly MistakeNote[]) {
  return '#### Mistakes\n' + points.map(({ id, state, due }) => {
    const note = notes.find(candidate => candidate.id === id);
    return `\n##### \`${id}\` · ${state} · ${due ? `redo ${due}` : 'first next time'}\n` + (note ?
      `\n- You: ${oneLine(note.answered)}\n- Right: ${oneLine(note.right)}\n- Gap: ${oneLine(note.gap)}\n- Remember: ${oneLine(note.remember)}\n` : '');
  }).join('');
}

const MISSED = /^##### `([a-z0-9-]+)` · (wrong|partly right) · (?:redo (\d{4}-\d{2}-\d{2})|first next time)[ \t]*$/gmu;
const NOTE = /^- You: (.+)\n- Right: (.+)\n- Gap: (.+)\n- Remember: (.+)$/mu;
/** The notes of a record's `Mistakes` section as they are saved, each on one line. */
export function recordedNotes(own: string): MistakeNote[] {
  const headings = [...own.matchAll(MISSED)];
  return headings.flatMap((heading, index) => {
    const found = NOTE.exec(own.slice(heading.index, headings[index + 1]?.index));
    return found ? [{ id: heading[1]!, answered: found[1]!, right: found[2]!, gap: found[3]!, remember: found[4]! }] : [];
  });
}
/** Whether both hold the same notes once they are saved, in any order. */
export function sameNotes(a: readonly MistakeNote[], b: readonly MistakeNote[]) {
  const saved = (notes: readonly MistakeNote[]) => notes.map(note => [note.id, note.answered, note.right, note.gap, note.remember].map(oneLine).join('\n')).sort().join('\n\n');
  return saved(a) === saved(b);
}
/** The targets one record says were missed. */
export const recordedMissed = (own: string, date: string) => [...own.matchAll(MISSED)].map((match): OpenPoint =>
  ({ id: match[1]!, state: match[2] as OpenPoint['state'], date, ...(match[3] ? { due: match[3] } : {}) }));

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

/** The open targets after one more record of a history. */
export function openAfter(open: readonly OpenPoint[], record: PracticeRecord) {
  const own = ownText(record);
  return nextOpenPoints(open, readResults(own), recordedMissed(own, record.date));
}

/** The open targets after every record of a history, oldest first. */
export const openPoints = (records: readonly PracticeRecord[]) => records.reduce<OpenPoint[]>(openAfter, []);

/** An item's open redos as one entry of the queue. */
export interface QueuedRedo {
  /** The earliest redo date. */
  readonly due: string;
  /** The item's normal round comes first and asks every open target first, so the redos have no entry of their own. */
  readonly merged: boolean;
  readonly points: number;
  readonly minutes: number;
}

/** The earliest redo date of the open targets. Only a wrong one with a date is a redo. */
export const firstRedo = (open: readonly OpenPoint[]) => open.flatMap(point => point.state === STATES.weak && point.due ? [point.due] : []).sort()[0];

/** Whether the normal round asks the open targets first: it is due by `today`, or no later than one day after the first redo. */
function mergesRedos(open: readonly OpenPoint[], nextReview: string | null, today: string) {
  const due = firstRedo(open);
  return due !== undefined && nextReview !== null && (nextReview <= today || nextReview <= addDays(due, 1));
}

/** How a missed target comes back: on its `redo` date, or `first` in the next round. Neither once it was answered again or the item is archived. */
export interface ComesBack { readonly id: string; readonly redo: string | null; readonly first: boolean }
export function comesBack(missed: readonly OpenPoint[], open: readonly OpenPoint[], item: { status: string; next_review: string | null }, today: string): ComesBack[] {
  const merged = mergesRedos(open, item.next_review, today);
  return missed.map(({ id, date }) => {
    const point = item.status === 'active' ? open.find(candidate => candidate.id === id && candidate.date === date) : undefined;
    const redo = !merged && point?.due ? point.due : null;
    return { id, redo, first: point !== undefined && redo === null };
  });
}

/**
 * All open redos of an item, or null without any. They are merged into its normal round when that asks them first. Otherwise the entry counts those due by its date, or by
 * `today` when that is later. The dashboards show the same rule.
 */
export function queuedRedo(open: readonly OpenPoint[], nextReview: string | null, today: string, minutes: number): QueuedRedo | null {
  const due = firstRedo(open);
  if (due === undefined) return null;
  const merged = mergesRedos(open, nextReview, today), until = due > today ? due : today;
  const points = open.filter(point => point.state === STATES.weak && point.due && (merged || point.due <= until)).length;
  return { due, merged, points, minutes: points * minutes };
}

/** Whether a target is still wrong, which keeps its item from being archived. A partly right one does not. */
export const holdsItem = (open: readonly OpenPoint[]) => open.some(point => point.state === STATES.weak);

/** The stage a passed placement moves to: with a wrong answer it is not familiar enough to skip steps. */
export const stageOfPlacement = (answers: readonly Answer[], stage: number) => answers.some(answer => answer.result === 'weak') ? 1 : stage;
