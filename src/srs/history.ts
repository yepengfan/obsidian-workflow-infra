import { PracticeError } from '../errors.js';
import type { CriterionResult } from './criteria.js';
import { type ExaminedResult, oneLine, resultLine } from './results.js';

/** One ended attempt as recorded in a review item's practice history. */
export interface HistoryEntry {
  readonly date: string;
  readonly round: number;
  readonly passed: boolean;
  /** The recorded result word, such as `Passed` or a legacy outcome like `assisted`. */
  readonly result: string;
  /** Criteria judged unmet; null for a legacy entry recorded as an outcome. */
  readonly unmet: readonly string[] | null;
  /** Whether the attempt was recorded as a placement. */
  readonly placement: boolean;
  /** The entry's full text, from its heading to the next entry. */
  readonly text: string;
}

/**
 * Legacy outcomes, recorded before pass criteria, and whether each passed.
 * `completed` is the default once written when an attempt omitted its outcome;
 * its independence was never recorded, so it does not pass.
 */
export const LEGACY_OUTCOMES: Readonly<Record<string, boolean>> = Object.freeze({
  independent: true, '独立完成': true,
  assisted: false, '提示后完成': false,
  incomplete: false, '未完成': false,
  completed: false, '已完成': false,
});

/** The redo of one missed target: a record between the rounds that changes neither stage nor next review, and has no round number. */
export interface RedoEntry {
  readonly date: string;
  /** The id of the target that was redone. */
  readonly target: string;
  readonly minutes: number;
  /** The entry's full text, from its heading to the next entry. */
  readonly text: string;
}

/** Everything a practice history records, in order. */
export type PracticeRecord = HistoryEntry | RedoEntry;

const PLACEMENT = 'Placement · ';

/**
 * Renders one recorded attempt. `parseHistory` reads it back. `details` is a
 * module's own section, a level-4 heading and its lines, placed after the
 * criteria and before any learner text. An unmet criterion that is only
 * recorded is written as `Recorded`, since `Not met` belongs to a fail.
 */
export function renderEntry(input: { date: string; round: number; passed: boolean; nextReview: string | null; criteria: readonly (CriterionResult & { recorded_only?: boolean })[];
  reflection?: string; submission?: string; observations?: string; placement?: boolean; details?: string }) {
  let entry = `\n\n### ${input.date} · Round ${input.round}\n\n**${input.passed ? 'Passed' : 'Failed'}** · ${input.placement ? PLACEMENT : ''}${input.nextReview === null ? 'Archived' : `Next review ${input.nextReview}`}\n\n`;
  entry += '#### Pass criteria\n\n' + input.criteria.map(item => `- ${item.met ? 'Met' : item.recorded_only ? 'Recorded' : 'Not met'} \`${item.id}\`: ${oneLine(item.evidence)}`).join('\n') + '\n';
  if (input.details) {
    if (!/^#### [^\n]+\n/u.test(input.details)) throw new PracticeError('invalid_history_details');
    entry += `\n${input.details.trimEnd()}\n`;
  }
  if (input.reflection !== undefined) entry += `\n#### My reflection\n\n${input.reflection}\n`;
  if (input.submission) entry += `\n#### Submission\n\n${input.submission}\n`;
  if (input.observations) entry += `\n#### Feedback\n\n${input.observations}\n`;
  return entry;
}

const REDO_WORDS: Readonly<Record<ExaminedResult, string>> = { mastered: 'Right', partial: 'Partly right', weak: 'Wrong' };

/** Renders one redo; `parseRecords` reads it back. `mistakes` is the section `renderMistakes` writes for a missed target. */
export function renderRedo({ date, target, minutes, result, evidence, mistakes, submission }: { date: string; target: string; minutes: number;
  result: ExaminedResult; evidence: string; mistakes?: string; submission?: string }) {
  return `\n\n### ${date} · Redo ${target}\n\n**${REDO_WORDS[result]}** · ${minutes} min · stage and next review unchanged\n\n`
    + `#### Redo result\n\n${resultLine({ id: target, result, evidence })}\n` + (mistakes ? `\n${mistakes.trimEnd()}\n` : '')
    + (submission ? `\n#### Submission\n\n${escapeRedos(submission)}\n` : '');
}

/**
 * Learner text with a backslash before every line that would read as the
 * heading of a redo. The page still shows the line as it was written.
 */
export const escapeRedos = (text: string) => text.replace(/^###(?= \d{4}-\d{2}-\d{2} · Redo \S+[ \t]*\r?\n\s*\*\*[^*\n]+\*\* · )/gmu, '\\###');

/**
 * Whether an item's latest recorded round passed, null without one. Its
 * history decides, as in a replay. Only when that cannot be read back as the
 * item's rounds does its `last_result` decide, which older items may lack.
 */
export function latestPassed(metadata: Readonly<Record<string, unknown>>, body: string): boolean | null {
  if (metadata.review_count === 0) return null;
  try {
    const history = parseHistory(body, Array.isArray(metadata.redo_ids) ? metadata.redo_ids.length : 0);
    if (history.length === metadata.review_count) return history.at(-1)!.passed;
  } catch (error) {
    if (!(error instanceof PracticeError)) throw error;
  }
  return metadata.last_result === 'passed' ? true : metadata.last_result === 'failed' ? false : null;
}

/** Whether an entry `renderEntry` wrote holds exactly this reflection. */
export function holdsReflection({ text }: HistoryEntry, reflection: string) {
  const first = /^#### (My reflection|Submission|Feedback)\n\n/mu.exec(text);
  if (first?.[1] !== 'My reflection') return false;
  const rest = text.slice(first.index + first[0].length);
  return [reflection, escapeRedos(reflection)].some(saved =>
    rest.startsWith(`${saved}\n`) && /^(?:\s*$|\n#### (?:Submission|Feedback)\n)/u.test(rest.slice(saved.length + 1)));
}

/** Whether the round archived its item when it was recorded. */
export const archivedItem = ({ text }: HistoryEntry) => text.match(ARCHIVED)?.index === 0;

/** What the server wrote of a record: everything before the first learner text. A legacy entry holds only learner text. */
export function ownText(record: PracticeRecord) {
  if ('unmet' in record && record.unmet === null) return '';
  const learnerText = record.text.search(/^#### (?:My reflection|Submission|Feedback)$/mu);
  return learnerText < 0 ? record.text : record.text.slice(0, learnerText);
}

const HEADING = /^### (\d{4}-\d{2}-\d{2}) · (?:Round (\d+)|第 (\d+) 轮)[ \t]*\n\s*\*\*([^*\n]+)\*\* · /gmu;
const REDO = /^### (\d{4}-\d{2}-\d{2}) · Redo ([a-z0-9-]+)[ \t]*\n\s*\*\*(?:Right|Partly right|Wrong)\*\* · (\d+) min · /gmu;
const ARCHIVED = /^[^\n]*\n\s*\*\*[^*\n]+\*\* · (?:Placement · )?Archived$/mu;
const CRITERION = /^- (Met|Not met) `([a-z0-9_]+)`: /gmu;
const CRITERIA_BLOCK = '\n#### Pass criteria\n';

/** The criterion lines of one entry: only its own Pass criteria block, never learner text. */
function criteriaBlock(section: string) {
  const start = section.indexOf(CRITERIA_BLOCK);
  if (start < 0) throw new PracticeError('invalid_practice_history');
  const rest = section.slice(start + CRITERIA_BLOCK.length);
  const end = rest.search(/^#{1,4} /mu);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * Reads every record of a practice history, oldest first. A round starts at a
 * full entry heading followed by its result line; other lines, including
 * learner text that looks like a heading, are content. Rounds must count up
 * from 1 and dates must not go back. Callers that need every round compare
 * the count with the item's `review_count`.
 *
 * `redos` is how many redos the item names. Only the last ones are read: text
 * that looks like a redo is escaped once an item can have any, so an
 * unescaped one is older than the first real redo.
 */
export function parseRecords(body: string, redos: number): PracticeRecord[] {
  const rounds = [...body.matchAll(HEADING)].map((match, index) => ({ match, round: index + 1 }));
  const redone = redos ? [...body.matchAll(REDO)].slice(-redos).map(match => ({ match, round: null })) : [];
  const entries = [...rounds, ...redone].sort((a, b) => a.match.index - b.match.index);
  return entries.map(({ match, round }, index) => {
    const date = match[1]!, previous = entries[index - 1]?.match[1], text = body.slice(match.index, entries[index + 1]?.match.index ?? body.length);
    if (previous !== undefined && date < previous) throw new PracticeError('invalid_practice_history');
    if (round === null) return { date, target: match[2]!, minutes: Number(match[3]), text };
    const result = match[4]!;
    if (Number(match[2] ?? match[3]) !== round) throw new PracticeError('invalid_practice_history');
    if (result === 'Passed' || result === 'Failed') {
      const unmet = [...criteriaBlock(text).matchAll(CRITERION)].filter(line => line[1] === 'Not met').map(line => line[2]!);
      if ((result === 'Passed') !== (unmet.length === 0)) throw new PracticeError('invalid_practice_history');
      const placement = body.startsWith(PLACEMENT, match.index + match[0].length);
      if (placement && round !== 1) throw new PracticeError('invalid_practice_history');
      return { date, round, passed: result === 'Passed', result, unmet, placement, text };
    }
    if (!Object.hasOwn(LEGACY_OUTCOMES, result)) throw new PracticeError('invalid_practice_history');
    return { date, round, passed: LEGACY_OUTCOMES[result]!, result, unmet: null, placement: false, text };
  });
}

/** The rounds alone; see `parseRecords`. */
export const parseHistory = (body: string, redos: number): HistoryEntry[] => parseRecords(body, redos).filter(record => 'round' in record);
