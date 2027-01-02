import type { PracticeDomain } from '../src/practice-domains.js';
import { ReviewItems, type ReviewPolicy } from '../src/srs/review-items.js';

/** An item after some rounds: its note, and the day its next round is due, null once it is archived. */
export interface Played { readonly text: string; readonly due: string | null }

/** The SD Blocks items of a store that holds one note in memory. Read the note back from `memory`. */
export function itemsIn(memory: { text: string }, today: string, policy: ReviewPolicy) {
  const notes = { read: async () => ({ text: memory.text, revision: 'r' }), put: async (_path: string, next: string) => { memory.text = next; return 'r'; } };
  return new ReviewItems<PracticeDomain>({ notes, index: { activeReviews: async () => [] }, signal: new AbortController().signal, today: () => today,
    registered: (domain): domain is PracticeDomain => domain === 'sd-blocks', policy: async () => policy });
}

/**
 * Plays any sequence of rounds and returns the item it leaves. Sequences that begin alike share those rounds, so a
 * test of every sequence records each round once instead of once per sequence. An archived item has no further round.
 */
export function sequences<Step extends string>(start: Played, play: (before: { text: string; due: string }, step: Step, number: number) => Promise<Played>) {
  const played = new Map<string, Promise<Played>>([['', Promise.resolve(start)]]);
  return function after(steps: readonly Step[]): Promise<Played> {
    const key = steps.join('\n'), known = played.get(key);
    if (known) return known;
    const next = after(steps.slice(0, -1)).then(({ text, due }) => due === null ? { text, due } : play({ text, due }, steps.at(-1)!, steps.length - 1));
    played.set(key, next);
    return next;
  };
}
