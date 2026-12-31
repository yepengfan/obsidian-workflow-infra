import type { CloseoutInput } from './closeout-schema.js';
import { PracticeError } from './errors.js';
import type { RoundOutcome } from './srs/review-items.js';

/** What the closing message shows, worked out from the checked round. Pure: no storage and no clock. */

export type Heading = 'pass' | 'fail' | 'learned' | 'not_graded' | 'pending';
export interface CloseoutFile { key: string; label: string; change: 'new' | 'updated' }
export interface CloseoutCard {
  heading: Heading;
  title: string;
  item_id: string;
  attempt_id: string;
  domain: string;
  /** `archives`: this pass archives the item. `archived`: it already was, so nothing is scheduled. `unchanged`: not graded. */
  schedule: { state: 'next' | 'archives' | 'archived' | 'unchanged'; next_review: string | null };
  completed_on: string | null;
  results: CloseoutInput['message']['results'];
  result_line: string | null;
  criteria: { text: string; met: boolean | null }[];
  fix_next_time: string[];
  best_solution: { markdown: string; show: 'now' | 'on_request' | 'after_save' } | null;
  files: CloseoutFile[];
  canvas_unavailable: boolean;
  continues: boolean;
  buttons: { save: string | null; not_accepted: boolean; show_solution: boolean; reflection: boolean; changes: boolean; finish: boolean };
}

/** The round as checked against its item: `outcome` only when it can be recorded now. */
export interface CheckedRound { passed: boolean; existing: boolean; recorded: boolean; archived: boolean; next_review: string | null; outcome?: RoundOutcome }

const refuse = (code: string, guidance: string) => new PracticeError(code, undefined, guidance);

/** Domains whose best solution is never held back, since the next review uses another scenario. */
const ALWAYS_SHOWN: ReadonlySet<string> = new Set(['sd-blocks']);
/** Domains whose attempts may wait for an online judge's verdict. */
const JUDGED: ReadonlySet<string> = new Set(['algorithm']);
/** Domains with rounds that may end without a grade, and with primers. */
const UNGRADED: ReadonlySet<string> = new Set(['sd-blocks']);
/** Domains where every round has a canvas to save, or says it has none. */
const DRAWN: ReadonlySet<string> = new Set(['sd-blocks']);

/** Checks the closing message against the round it describes, so the card cannot contradict the record. */
export function checkMessage(input: CloseoutInput, round: { passed: boolean } | null, declared: readonly { id: string }[]) {
  const { topic, attempt, message, verdict } = input, { domain } = topic;
  if ((attempt === undefined) === (input.ungraded === undefined)) throw refuse('provide_attempt_or_ungraded', 'Send attempt for a graded round, or ungraded for one that cannot be graded.');
  if (DRAWN.has(domain) && (input.canvas === undefined) !== input.canvas_unavailable) throw refuse('canvas_required', 'Send canvas with its snapshot receipt, or set canvas_unavailable.');
  if (input.canvas && input.canvas_unavailable) throw refuse('canvas_required', 'Send either canvas or canvas_unavailable, not both.');
  if (!attempt || !round) {
    if (!UNGRADED.has(domain) || input.primer || verdict || input.notes.length || message.best_solution || message.criteria.length) {
      throw refuse('ungraded_round_mismatch', 'Only an SD Blocks round can end ungraded. It has no notes, criteria, verdict or best solution.');
    }
    if (!message.results.some(row => row.result === 'not_assessed')) throw refuse('ungraded_round_mismatch', 'An ungraded round needs a point marked not_assessed.');
    return;
  }
  if (message.results.some(row => row.result === 'not_assessed')) throw refuse('results_mismatch', 'A graded round cannot have a point that was not assessed.');
  if (!message.results.length && !message.result_line) throw refuse('results_mismatch', 'Send results, or result_line for an Algorithm attempt.');
  if (attempt.points) {
    const count = (rows: readonly { result: string }[]) => rows.map(row => row.result).sort().join();
    if (count(attempt.points) !== count(message.results)) throw refuse('results_mismatch', 'results must show each recorded point with its result.');
  }
  if (input.primer) {
    if (!UNGRADED.has(domain) || attempt.criteria.find(item => item.id === 'no_substantive_help')?.met !== false) throw refuse('primer_mismatch', 'A primer is an SD Blocks round and never meets no_substantive_help.');
  } else {
    const ids = message.criteria.map(item => item.id);
    if (new Set(ids).size !== ids.length || ids.length !== declared.length || declared.some(item => !ids.includes(item.id))) throw refuse('criteria_mismatch', 'message.criteria needs one text for each pass criterion.');
  }
  if (JUDGED.has(domain) ? round.passed && verdict === undefined : verdict !== undefined) throw refuse('verdict_mismatch', 'Send verdict only for an Algorithm attempt; one that is ready to pass requires it.');
  if (verdict === 'awaiting' && !round.passed) throw refuse('verdict_mismatch', 'Accepted cannot change a failed result. Judge the test criterion not met and omit verdict.');
  if (!message.best_solution) throw refuse('best_solution_required', 'Send best_solution for every graded round, with shown false when the rules hold it back.');
  if (verdict !== 'awaiting' && !message.best_solution.shown && (round.passed || ALWAYS_SHOWN.has(domain))) {
    throw refuse('best_solution_must_be_shown', 'The rules hold the best solution back only after a failed System Design or Algorithm attempt.');
  }
}

/** How the learner had seen the best solution when the round was saved. */
export type SolutionView = 'shown' | 'not_viewed' | 'after_save';

/** The feedback stored with the attempt: what the card showed, and nothing it did not show. */
export function savedFeedback({ message, verdict }: CloseoutInput, view: SolutionView) {
  const fixes = message.fix_next_time.length ? `Fix next time:\n${message.fix_next_time.map(fix => `- ${fix}`).join('\n')}` : undefined;
  const solution = view === 'shown' ? `Best solution:\n\n${message.best_solution!.markdown}` : view === 'after_save' ? 'Best solution shown after saving' : 'Best solution not viewed';
  const accepted = verdict === 'awaiting' ? 'The learner reported Accepted when saving.' : undefined;
  const text = [fixes, accepted, solution].filter(part => part !== undefined).join('\n\n');
  if (text.length > 12000) throw refuse('closing_message_too_long', 'Shorten fix_next_time or best_solution.');
  return text;
}

/** The files a closeout writes, named for the learner. */
export function noteLabel(path: string) {
  const parts = path.split('/'), name = parts.at(-1)!.replace(/\.md$/u, '');
  if (name === 'progress') return 'Progress note';
  const kind = { Patterns: 'Pattern card', Atoms: 'Atom', Insights: 'Insight', Log: 'Practice log' }[parts.at(-2) ?? ''] ?? 'Note';
  return `${kind}: ${name}`;
}

export function buildCard(input: CloseoutInput, round: CheckedRound, files: CloseoutFile[]): CloseoutCard {
  const { topic, attempt, message, primer, continues, canvas_unavailable } = input;
  const pending = input.verdict === 'awaiting' && !round.recorded;
  const heading: Heading = !attempt ? 'not_graded' : primer ? 'learned' : pending ? 'pending' : round.passed ? 'pass' : 'fail';
  const schedule: CloseoutCard['schedule'] = !attempt ? { state: 'unchanged', next_review: round.next_review }
    : round.archived ? { state: 'archived', next_review: null }
      : round.recorded ? { state: round.next_review === null ? 'archives' : 'next', next_review: round.next_review }
        : { state: round.outcome!.next_review === null ? 'archives' : 'next', next_review: round.outcome!.next_review };
  const solution = message.best_solution, show = pending ? 'after_save' : solution?.shown ? 'now' : 'on_request';
  const suffix = continues ? ' & continue' : '';
  const save = !files.length ? null : !attempt ? 'Save canvas' : pending ? `Accepted - save${suffix}`
    : canvas_unavailable && !round.archived ? `Save record${suffix}` : `Save${suffix}`;
  // A reflection is stored with the record, which is written once.
  const recordable = attempt !== undefined && !round.archived && !round.recorded;
  return { heading, title: topic.title.trim(), item_id: topic.id, attempt_id: attempt?.attempt_id ?? input.ungraded!.attempt_id, domain: topic.domain,
    schedule, completed_on: attempt?.completed_on ?? null, results: message.results, result_line: message.result_line ?? null,
    criteria: !attempt ? [] : primer ? [{ text: 'Taught in this session', met: null }]
      : message.criteria.map(({ id, text }) => ({ text, met: attempt.criteria.find(item => item.id === id)!.met })),
    fix_next_time: message.fix_next_time, best_solution: solution ? { markdown: solution.markdown, show } : null,
    files, canvas_unavailable, continues,
    buttons: { save, not_accepted: pending, show_solution: solution !== undefined && show === 'on_request', reflection: recordable, changes: attempt !== undefined, finish: !attempt } };
}

const RESULT = { mastered: '✅ Mastered', partial: '⚠️ Partial', weak: '❌ Weak', not_assessed: '➖ Not assessed' };
const HEADING: Record<Heading, string> = { pass: '✅ PASS', fail: '❌ FAIL', learned: '📘 LEARNED', not_graded: '⏸ NOT GRADED', pending: '⏳ PASS once Accepted' };
const cell = (text: string) => text.replace(/\s+/gu, ' ').replaceAll('|', '\\|');

/** The same closing message as text, for a client that shows no card. A held-back solution is left out. */
export function closingMarkdown(card: CloseoutCard) {
  const { schedule } = card;
  const next = { next: `next review ${schedule.next_review}`, archives: 'this pass archives it', archived: 'archived, not scheduled',
    unchanged: `next review unchanged${schedule.next_review ? `: ${schedule.next_review}` : ''}` }[schedule.state];
  const parts = [`### ${HEADING[card.heading]} · ${card.title} · ${next}`];
  if (card.result_line) parts.push(card.result_line);
  if (card.results.length) {
    parts.push(['| Item | Result |', '| --- | --- |', ...card.results.map(row => `| ${cell(row.name)} | ${RESULT[row.result]}${row.note ? `: ${cell(row.note)}` : ''} |`)].join('\n'));
  }
  if (card.criteria.length) parts.push(card.criteria.map(({ text, met }) => met === null ? text : `${text} ${met ? '✅' : '❌'}`).join(' · '));
  if (card.fix_next_time.length) parts.push(`**⚠️ Fix next time**\n${card.fix_next_time.map(fix => `- ${fix}`).join('\n')}`);
  if (card.best_solution?.show === 'now') parts.push(`**💡 Best solution**\n\n${card.best_solution.markdown}`);
  const files = card.files.map(file => `${file.label} (${file.change})`).join(', ');
  if (files || card.canvas_unavailable) parts.push(`**📝 To save**: ${[files, card.canvas_unavailable ? 'no canvas' : ''].filter(Boolean).join(', ')}`);
  return parts.join('\n\n');
}
