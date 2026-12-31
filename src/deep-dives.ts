import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { PracticeError } from './errors.js';
import { coverageTable, examinedResultSchema, examinedRotation, examinedRounds, type ExaminedResult, matchesTargets, renderExamined } from './examined-results.js';
import { slugSchema } from './practice-schema.js';
import type { HistoryEntry } from './srs/history.js';

/**
 * A System Design problem's own deep dives: read from its Question Breakdown
 * note, recorded per round, and ordered so that they all get asked over
 * several rounds.
 */

export interface DeepDive { readonly id: string; readonly title: string }

export const deepDiveResultSchema = examinedResultSchema(slugSchema);
export type DeepDiveResult = z.infer<typeof deepDiveResultSchema>;

const HEADING = 'Deep Dives';
const MAX_SLUG = 100;

/** A heading's visible text: links by their label, without code or emphasis marks or a closing `#` run. */
const headingText = (raw: string) => raw.replace(/\s+#+\s*$/u, '').replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
  .replace(/[`*]/gu, '').replace(/\s+/gu, ' ').trim();

/**
 * The slug that identifies a title. One that cannot carry the whole title,
 * being too long or losing letters, ends with a hash of it, so different
 * titles keep different slugs.
 */
function titleSlug(title: string) {
  const plain = title.normalize('NFKD').replace(/[\p{M}'\u2018\u2019]/gu, '').toLowerCase();
  const slug = plain.replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
  if (slug && slug.length <= MAX_SLUG && !/[^\P{L}a-z]/u.test(plain)) return slug;
  const start = slug.length <= MAX_SLUG ? slug : slug.slice(0, MAX_SLUG + 1).replace(/-[^-]*$/u, '').slice(0, MAX_SLUG);
  return `${start || 'deep-dive'}-${createHash('sha256').update(plain).digest('hex').slice(0, 8)}`;
}

/**
 * The deep dives of a Question Breakdown note, in note order: the
 * `### N) title` headings inside `##` sections whose heading contains "Deep
 * Dives". Other headings and anything inside a code fence are ignored. A
 * repeated slug gets a numeric suffix.
 */
export function parseDeepDives(text: string): DeepDive[] {
  const dives: DeepDive[] = [], ids = new Set<string>();
  let fence: string | undefined, inSection = false;
  for (const line of text.split(/\r?\n/u)) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence !== undefined) {
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = undefined;
      continue;
    }
    // A backtick fence's info string holds no backtick; such a line is inline code.
    if (mark && !(mark[1]!.startsWith('`') && mark[2]!.includes('`'))) { fence = mark[1]!; continue; }
    const heading = /^ {0,3}(#{1,3})[ \t]+(.*)$/u.exec(line);
    if (!heading) continue;
    if (heading[1]!.length < 3) {
      inSection = heading[1] === '##' && /deep dives/iu.test(headingText(heading[2]!));
      continue;
    }
    const title = inSection ? /^\d+\)\s*(\S.*)$/u.exec(headingText(heading[2]!))?.[1] : undefined;
    if (title === undefined) continue;
    const slug = titleSlug(title);
    let id = slug;
    for (let copy = 2; ids.has(id); copy++) id = `${slug}-${copy}`;
    ids.add(id);
    dives.push({ id, title });
  }
  return dives;
}

/** Checks that each recorded deep dive is one of the problem's, once each. */
export function checkDeepDives(dives: readonly DeepDive[], results: readonly DeepDiveResult[]) {
  if (!matchesTargets(dives, results)) throw new PracticeError('deep_dives_mismatch');
}

/** The history section that records the asked deep dives; a round that asked none has no section. */
export const renderDeepDives = (results: readonly DeepDiveResult[]) => results.length ? renderExamined(HEADING, results) : undefined;

export interface DeepDiveRotation extends DeepDive {
  /** How many rounds asked the deep dive. */
  asked: number;
  last_result: ExaminedResult | null;
  last_asked: string | null;
}

/** The deep dives in the order the next round should ask them; see `examinedRotation`. */
export function deepDiveRotation(dives: readonly DeepDive[], history: readonly HistoryEntry[]): DeepDiveRotation[] {
  return examinedRotation(HEADING, dives, history).map(({ target, count, last_result, last_date }) =>
    ({ id: target.id, title: target.title, asked: count, last_result, last_asked: last_date }));
}

/** Every deep dive of the problem after the round at index `current`; see `coverageTable`. */
export const deepDiveCoverage = (dives: readonly DeepDive[], history: readonly HistoryEntry[], current: number) =>
  coverageTable('deep_dives', 'Deep dives', dives.map(dive => ({ id: dive.id, name: dive.title })), examinedRounds(HEADING, history), current);
