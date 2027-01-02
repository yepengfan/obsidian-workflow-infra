import { PracticeError } from '../errors.js';
import type { CriterionResult } from './criteria.js';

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

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();
const PLACEMENT = 'Placement · ';

/**
 * Renders one recorded attempt. `parseHistory` reads it back. `details` is a
 * module's own section, a level-4 heading and its lines, placed after the
 * criteria and before any learner text.
 */
export function renderEntry(input: { date: string; round: number; passed: boolean; nextReview: string | null; criteria: readonly CriterionResult[];
  reflection?: string; submission?: string; observations?: string; placement?: boolean; details?: string }) {
  let entry = `\n\n### ${input.date} · Round ${input.round}\n\n**${input.passed ? 'Passed' : 'Failed'}** · ${input.placement ? PLACEMENT : ''}${input.nextReview === null ? 'Archived' : `Next review ${input.nextReview}`}\n\n`;
  entry += '#### Pass criteria\n\n' + input.criteria.map(item => `- ${item.met ? 'Met' : 'Not met'} \`${item.id}\`: ${oneLine(item.evidence)}`).join('\n') + '\n';
  if (input.details) {
    if (!/^#### [^\n]+\n/u.test(input.details)) throw new PracticeError('invalid_history_details');
    entry += `\n${input.details.trimEnd()}\n`;
  }
  if (input.reflection !== undefined) entry += `\n#### My reflection\n\n${input.reflection}\n`;
  if (input.submission) entry += `\n#### Submission\n\n${input.submission}\n`;
  if (input.observations) entry += `\n#### Feedback\n\n${input.observations}\n`;
  return entry;
}

/**
 * Whether an item's latest recorded round passed, null without one. Its
 * history decides, as in a replay. Only when that cannot be read back as the
 * item's rounds does its `last_result` decide, which older items may lack.
 */
export function latestPassed(metadata: Readonly<Record<string, unknown>>, body: string): boolean | null {
  if (metadata.review_count === 0) return null;
  try {
    const history = parseHistory(body);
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
  return rest.startsWith(`${reflection}\n`) && /^(?:\s*$|\n#### (?:Submission|Feedback)\n)/u.test(rest.slice(reflection.length + 1));
}

const HEADING = /^### (\d{4}-\d{2}-\d{2}) · (?:Round (\d+)|第 (\d+) 轮)[ \t]*\n\s*\*\*([^*\n]+)\*\* · /gmu;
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
 * Reads every attempt in a practice history, oldest first. An attempt starts
 * at a full entry heading followed by its result line; other lines, including
 * learner text that looks like a heading, are content. Rounds must count up
 * from 1 and dates must not go back. Callers that need every attempt compare
 * the count with the item's `review_count`.
 */
export function parseHistory(body: string): HistoryEntry[] {
  const matches = [...body.matchAll(HEADING)];
  return matches.map((match, index) => {
    const round = Number(match[2] ?? match[3]), result = match[4]!;
    const date = match[1]!, previous = matches[index - 1]?.[1];
    if (round !== index + 1 || (previous !== undefined && date < previous)) throw new PracticeError('invalid_practice_history');
    const text = body.slice(match.index, matches[index + 1]?.index ?? body.length);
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
