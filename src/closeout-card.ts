import type { CloseoutInput } from './closeout-schema.js';
import { PracticeError } from './errors.js';
import type { ScoredAttempt } from './practice-module.js';
import type { PassCriterion } from './srs/criteria.js';
import type { MistakeNote } from './srs/mistakes.js';
import type { MissedTarget, RoundOutcome, ShownRedo } from './srs/review-items.js';

/** What the closing message shows, worked out from the checked round. Pure: no storage and no clock. */

export type Heading = 'pass' | 'fail' | 'learned' | 'not_graded' | 'pending' | 'redo';
/** One fixed check as judged. `mark` says what a new preview changed about it. */
export interface CardCheck { id: string; text: string; met: boolean; evidence: string; mark?: string }
/** A missed point: its note as it is saved, or null without one, and when it is asked again, on its `redo` date or `first` in the next round. */
export interface CardMistake { note: Omit<MistakeNote, 'id'> | null; redo: string | null; first: boolean }
/** One criterion. With `mark` it is only told and not judged: a time, or something that is only recorded. */
export interface CardCriterion { text: string; met: boolean | null; mark?: 'time' | 'recorded' }
export interface CardRow { id?: string; name: string; result: 'mastered' | 'partial' | 'weak' | 'not_assessed'; note?: string; checks?: CardCheck[]; mark?: string; mistake?: CardMistake }
export interface CloseoutFile { key: string; label: string; change: 'new' | 'updated' }
export interface CloseoutCard {
  heading: Heading;
  title: string;
  item_id: string;
  attempt_id: string;
  domain: string;
  /**
   * `archives`: this pass archives the item. `archived`: it already was, so nothing is scheduled. `unchanged`: not graded.
   * `note` tells why a pass at the last step does not archive it.
   */
  schedule: { state: 'next' | 'archives' | 'archived' | 'unchanged'; next_review: string | null; note?: string };
  completed_on: string | null;
  results: CardRow[];
  /** Why some points were judged without their fixed checks. */
  notice: string | null;
  result_line: string | null;
  criteria: CardCriterion[];
  fix_next_time: string[];
  best_solution: { markdown: string; show: 'now' | 'on_request' | 'after_save' } | null;
  /** The learner's own words exactly as the record holds them or will hold them: plain text, never markup. */
  reflection: string | null;
  files: CloseoutFile[];
  canvas_unavailable: boolean;
  continues: boolean;
  /** The module keeps mistake notes. The rows then hold them, the checks are one fold, and the results are called right, partly right and wrong. */
  mistake_notes?: true;
  /** What the redo of one point leaves; `schedule` then tells that the block is unchanged. */
  redo?: { result: 'mastered' | 'partial' | 'weak'; redo: string | null; first: boolean; left: number; stage: number };
  buttons: { save: string | null; not_accepted: boolean; show_solution: boolean; reflection: boolean; changes: boolean; dispute: boolean; finish: boolean };
}

/** The round as checked against its item: `outcome` only when it can be recorded now, `repeats` when that pass repeats the last step, `held` when a point that is still wrong is the reason, `scored` only when it is graded, `reflection` only when its record has it or will have it, `missed` only while the module keeps mistake notes. */
export interface CheckedRound { passed: boolean; existing: boolean; recorded: boolean; archived: boolean; next_review: string | null; outcome?: RoundOutcome; repeats?: boolean; held?: boolean; scored?: ScoredAttempt; reflection?: string; missed?: readonly MissedTarget[] }

const refuse = (code: string, guidance: string) => new PracticeError(code, undefined, guidance);

/** Domains whose best solution is never held back, since the next review uses another scenario. */
const ALWAYS_SHOWN: ReadonlySet<string> = new Set(['sd-blocks']);
/** Domains whose attempts may wait for an online judge's verdict. */
const JUDGED: ReadonlySet<string> = new Set(['algorithm']);
/** Domains with rounds that may end without a grade, and with primers. */
const UNGRADED: ReadonlySet<string> = new Set(['sd-blocks']);
/** Domains where every round has a canvas to save, or says it has none. */
const DRAWN: ReadonlySet<string> = new Set(['sd-blocks']);
const TIME_LIMIT = 'within_time_limit';
/** The results as a card with mistake notes names them. */
const ANSWERED: Readonly<Record<CardRow['result'], string>> = { mastered: 'Right', partial: 'Partly right', weak: 'Wrong', not_assessed: 'Not assessed' };

/** The results as the learner sees them. Where fixed checks score the round, each row takes its result and checks from its point. */
function resultRows(results: CloseoutInput['message']['results'], scored?: ScoredAttempt): CardRow[] {
  const targets = scored?.scoring?.targets ?? [];
  if (!targets.length) {
    return results.map(({ name, result, note }) => {
      if (!result) throw refuse('results_mismatch', 'Give each row of results its result.');
      return { name, result, ...(note ? { note } : {}) };
    });
  }
  const ids = results.map(row => row.id);
  if (new Set(ids).size !== ids.length || ids.length !== targets.length || targets.some(target => !ids.includes(target.id))) {
    throw refuse('results_mismatch', `The server scores this round, so results needs one row for each examined point, with its id: ${targets.map(target => target.id).join(', ')}.`);
  }
  return results.map(row => {
    const target = targets.find(item => item.id === row.id)!;
    if (row.result && row.result !== target.result) throw refuse('results_mismatch', `The server scores ${target.id} as ${target.result}. Leave result out of the rows of this round.`);
    return { id: target.id, name: row.name, result: target.result, ...(row.note ? { note: row.note } : {}), ...(target.checks ? { checks: target.checks.map(check => ({ ...check })) } : {}) };
  });
}

/** Every saved drawing comes with its receipt, or the card says that there is none. */
function checkDrawing({ topic, canvas, canvas_unavailable }: CloseoutInput) {
  if (DRAWN.has(topic.domain) && (canvas === undefined) !== canvas_unavailable) throw refuse('canvas_required', 'Send canvas with its snapshot receipt, or set canvas_unavailable.');
  if (canvas && canvas_unavailable) throw refuse('canvas_required', 'Send either canvas or canvas_unavailable, not both.');
}

/** A redo is one point with its result, and nothing else a round has. */
export function checkRedo(input: CloseoutInput) {
  const { message, redo } = input, [row, ...others] = message.results;
  if (input.attempt || input.ungraded) throw refuse('provide_attempt_or_ungraded', 'Send only one of redo, attempt and ungraded.');
  checkDrawing(input);
  if (input.primer || input.verdict || input.progress_path || input.notes.length || message.result_line || message.criteria.length || message.fix_next_time.length || message.best_solution) {
    throw refuse('redo_mismatch', 'A redo has one point and its note. Leave out notes, progress_path, verdict, primer, and everything in message but results.');
  }
  if (!row || others.length || row.id !== redo!.point.id || row.note) throw refuse('results_mismatch', `message.results of a redo needs exactly one row with the id ${redo!.point.id} and a name, and no note.`);
}

/** Checks the closing message against the round it describes, so the card cannot contradict the record. */
export function checkMessage(input: CloseoutInput, round: Pick<CheckedRound, 'passed' | 'scored'> | null, declared: readonly { id: string }[]) {
  const { topic, attempt, message, verdict } = input, { domain } = topic;
  if ((attempt === undefined) === (input.ungraded === undefined)) throw refuse('provide_attempt_or_ungraded', 'Send attempt for a graded round, or ungraded for one that cannot be graded.');
  checkDrawing(input);
  if (!attempt || !round) {
    if (!UNGRADED.has(domain) || input.primer || verdict || input.notes.length || message.best_solution || message.criteria.length) {
      throw refuse('ungraded_round_mismatch', 'Only an SD Blocks round can end ungraded. It has no notes, criteria, verdict or best solution.');
    }
    if (input.appeal) throw refuse('appeal_mismatch', 'A round that cannot be graded has no check to dispute.');
    if (!message.results.some(row => row.result === 'not_assessed')) throw refuse('ungraded_round_mismatch', 'An ungraded round needs a point marked not_assessed.');
    return;
  }
  if (message.results.some(row => row.result === 'not_assessed')) throw refuse('results_mismatch', 'A graded round cannot have a point that was not assessed.');
  if (!message.results.length && !message.result_line) throw refuse('results_mismatch', 'Send results, or result_line for an Algorithm attempt.');
  const rows = resultRows(message.results, round.scored);
  if (round.scored?.points) {
    const count = (rows: readonly { result: string }[]) => rows.map(row => row.result).sort().join();
    if (count(round.scored.points) !== count(rows)) throw refuse('results_mismatch', 'results must show each recorded point with its result.');
  }
  if (input.primer) {
    if (!UNGRADED.has(domain) || attempt.criteria.find(item => item.id === 'no_substantive_help')?.met !== false) throw refuse('primer_mismatch', 'A primer is an SD Blocks round and never meets no_substantive_help.');
  } else {
    // The server writes the text of a criterion it decides, so the message may leave that one out.
    const decided = Object.keys(round.scored?.scoring?.criteria ?? {}), given = message.criteria.map(item => item.id);
    const ids = [...given, ...decided.filter(id => !given.includes(id))];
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

/** The feedback stored with the attempt: what the card showed, and nothing it did not show. Mistake notes take the place of what to fix. */
export function savedFeedback({ message, verdict }: CloseoutInput, view: SolutionView, keepsNotes = false) {
  const fixes = !keepsNotes && message.fix_next_time.length ? `Fix next time:\n${message.fix_next_time.map(fix => `- ${fix}`).join('\n')}` : undefined;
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

/** The criteria in the message's order, with the server's own text and marks for those it decided. */
function criteriaRows(message: CloseoutInput['message'], { criteria, scoring }: ScoredAttempt) {
  const decided = scoring?.criteria ?? {}, open = Object.entries(decided).filter(([id]) => !message.criteria.some(item => item.id === id)).map(([id, text]) => ({ id, text }));
  return [...message.criteria, ...open].map(({ id, text }) => ({ text: decided[id] ?? text, met: criteria.find(item => item.id === id)!.met }));
}

/**
 * The same where mistake notes are kept. The table already tells how the points were answered, so a criterion the
 * module decided from them is left out. What is only recorded never reads as a fail.
 */
function toldCriteria(message: CloseoutInput['message'], { criteria, scoring }: ScoredAttempt, declared: readonly PassCriterion[]): CardCriterion[] {
  return message.criteria.filter(({ id }) => !Object.hasOwn(scoring?.criteria ?? {}, id)).map(({ id, text }) =>
    told(id, text, criteria.find(item => item.id === id)!.met, declared.find(item => item.id === id)?.recorded_only === true));
}
function told(id: string, text: string, met: boolean, recordedOnly: boolean): CardCriterion {
  const only = recordedOnly && !met, mark = id === TIME_LIMIT && (met || only) ? 'time' as const : only ? 'recorded' as const : undefined;
  return { text: only && !/only recorded\.?$/iu.test(text) ? `${text}, only recorded` : text, met, ...(mark ? { mark } : {}) };
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
/** The record as the list of files names it. */
export function recordLabel(notes: number, reflection: boolean) {
  const holds = [notes ? counted(notes, 'mistake note') : '', reflection ? 'your reflection' : ''].filter(Boolean);
  return `Review record${holds.length ? ` with ${holds.join(' and ')}` : ''}`;
}

const word = (met: boolean) => met ? 'yes' : 'no';
/**
 * Marks what this preview judges differently from the one before it, so that no
 * check changes unseen. With `appeal`, only the disputed check may change.
 */
export function markChanges(card: CloseoutCard, prior: CloseoutCard | undefined, appeal: CloseoutInput['appeal']) {
  const before = new Map((prior?.results ?? []).flatMap(row => row.id ? [[row.id, row] as const] : []));
  const disputed = appeal && card.results.find(row => row.id === appeal.point)?.checks?.find(check => check.id === appeal.check);
  if (appeal && (!disputed || !before.get(appeal.point)?.checks?.some(check => check.id === appeal.check))) {
    throw refuse('appeal_mismatch', 'appeal names a check that the last preview of this attempt did not show. Leave appeal out, or name the point and check the learner disputed.');
  }
  if (appeal && prior!.completed_on !== card.completed_on) throw refuse('appeal_mismatch', `An appeal keeps the date of the round: ${prior!.completed_on}.`);
  const others: string[] = [];
  const results = card.results.map(row => {
    const old = row.id ? before.get(row.id) : undefined;
    if (!old) return row;
    if (!row.checks || !old.checks) {
      if (row.result === old.result) return row;
      others.push(row.id!);
      return { ...row, mark: `Was ${card.mistake_notes ? ANSWERED[old.result].toLowerCase() : old.result.replace('_', ' ')}` };
    }
    return { ...row, checks: row.checks.map(check => {
      const last = old.checks!.find(item => item.id === check.id), changed = last !== undefined && last.met !== check.met, reworded = last !== undefined && last.evidence !== check.evidence;
      if (check === disputed) return { ...check, mark: `Judged again: ${changed ? 'was' : 'still'} ${word(last!.met)}` };
      if (!changed && !reworded) return check;
      others.push(`${row.id}/${check.id}`);
      return { ...check, mark: changed ? `Changed: was ${word(last.met)}` : 'New evidence text' };
    }) };
  });
  if (appeal && others.length) throw refuse('appeal_mismatch', `Only ${appeal.point}/${appeal.check} may change in an appeal. Send the earlier judgment and evidence for ${others.join(', ')}.`);
  return { ...card, results };
}

const REPEATS = 'The round before this one failed, so this pass repeats the last step. The next pass archives the item.';
const HELD = 'A point is still wrong, so this pass repeats the last step. A pass that leaves no point wrong archives the item.';

/** Each missed row with its note, which takes the place of the row's own remark. */
function withMistakes(rows: CardRow[], missed: readonly MissedTarget[], archives: boolean): CardRow[] {
  return rows.map(({ note: remark, ...row }) => {
    const target = missed.find(item => item.id === row.id);
    if (!target) return { ...row, ...(remark ? { note: remark } : {}) };
    const note = target.note && { answered: target.note.answered, right: target.note.right, gap: target.note.gap, remember: target.note.remember };
    return { ...row, mistake: { note: note ?? null, redo: target.redo, first: target.first && !archives } };
  });
}

/** The card of one redo. `limit` is the time a redo is meant to take, in minutes. */
export function buildRedoCard(input: CloseoutInput, shown: ShownRedo & { scored: ScoredAttempt; limit: number | null }, files: CloseoutFile[]): CloseoutCard {
  const { topic, message, continues, canvas_unavailable } = input, redo = input.redo!, { outcome, recorded, scored, limit } = shown, [missed] = shown.missed;
  const results = withMistakes(resultRows(message.results, scored), shown.missed, false), helped = redo.point.helped === true;
  return { heading: 'redo', title: topic.title.trim(), item_id: topic.id, attempt_id: redo.attempt_id, domain: topic.domain,
    schedule: { state: 'unchanged', next_review: outcome.next_review }, completed_on: shown.completed_on, results, notice: scored.scoring?.notice ?? null, result_line: null,
    criteria: [{ text: helped ? 'With help' : 'No help', met: !helped, ...(helped ? { mark: 'recorded' } : {}) }, told(TIME_LIMIT, limit === null ? `${redo.minutes} min` : `${redo.minutes} of ${limit} min`, limit === null || redo.minutes <= limit, true)],
    fix_next_time: [], best_solution: null, reflection: null, files, canvas_unavailable, continues, mistake_notes: true,
    redo: { result: outcome.result, redo: missed?.redo ?? null, first: missed?.first ?? false, left: shown.left, stage: outcome.stage },
    buttons: { save: `${canvas_unavailable ? 'Save record' : 'Save'}${continues ? ' & continue' : ''}`, not_accepted: false, show_solution: false, reflection: false, changes: true,
      dispute: !recorded && results.some(row => row.checks), finish: false } };
}

export function buildCard(input: CloseoutInput, round: CheckedRound, files: CloseoutFile[], declared: readonly PassCriterion[]): CloseoutCard {
  const { topic, attempt, message, primer, continues, canvas_unavailable } = input, { missed } = round;
  const pending = input.verdict === 'awaiting' && !round.recorded;
  const heading: Heading = !attempt ? 'not_graded' : primer ? 'learned' : pending ? 'pending' : round.passed ? 'pass' : 'fail';
  const schedule: CloseoutCard['schedule'] = !attempt ? { state: 'unchanged', next_review: round.next_review }
    : round.archived ? { state: 'archived', next_review: null }
      : round.recorded ? { state: round.next_review === null ? 'archives' : 'next', next_review: round.next_review }
        : { state: round.outcome!.next_review === null ? 'archives' : 'next', next_review: round.outcome!.next_review, ...(round.repeats ? { note: round.held ? HELD : REPEATS } : {}) };
  const rows = resultRows(message.results, round.scored), results = missed ? withMistakes(rows, missed, schedule.state === 'archives') : rows;
  const solution = message.best_solution, show = pending ? 'after_save' : solution?.shown ? 'now' : 'on_request';
  const suffix = continues ? ' & continue' : '';
  const save = !files.length ? null : !attempt ? 'Save canvas' : pending ? `Accepted - save${suffix}`
    : canvas_unavailable && !round.archived ? `Save record${suffix}` : `Save${suffix}`;
  // A reflection is stored with the record, which is written once.
  const recordable = attempt !== undefined && !round.archived && !round.recorded;
  return { heading, title: topic.title.trim(), item_id: topic.id, attempt_id: attempt?.attempt_id ?? input.ungraded!.attempt_id, domain: topic.domain,
    schedule, completed_on: attempt?.completed_on ?? null, results, notice: round.scored?.scoring?.notice ?? null, result_line: message.result_line ?? null,
    criteria: !attempt ? [] : primer ? [{ text: 'Taught in this session', met: null }]
      : missed ? toldCriteria(message, round.scored!, declared) : criteriaRows(message, round.scored!),
    fix_next_time: missed ? [] : message.fix_next_time, best_solution: solution ? { markdown: solution.markdown, show } : null,
    reflection: round.reflection ?? null, files, canvas_unavailable, continues, ...(missed ? { mistake_notes: true } : {}),
    buttons: { save, not_accepted: pending, show_solution: solution !== undefined && show === 'on_request', reflection: recordable, changes: attempt !== undefined, dispute: attempt !== undefined && !round.recorded && results.some(row => row.checks), finish: !attempt } };
}

const RESULT = { mastered: '✅ Mastered', partial: '⚠️ Partial', weak: '❌ Weak', not_assessed: '➖ Not assessed' };
const HEADING: Record<Heading, string> = { pass: '✅ PASS', fail: '❌ FAIL', learned: '📘 LEARNED', not_graded: '⏸ NOT GRADED', pending: '⏳ PASS once Accepted', redo: 'REDO' };
const ANSWER_ICON = { mastered: '✅', partial: '➖', weak: '❌', not_assessed: '➖' };
const line = (text: string) => text.replace(/\s+/gu, ' ').trim();
const cell = (text: string) => line(text).replaceAll('|', '\\|');
/** Text as it is, in a fence that no line of it can close. */
function verbatim(text: string) {
  const fence = '`'.repeat(Math.max(2, ...[...text.matchAll(/`+/gu)].map(run => run[0].length)) + 1);
  return `${fence}text\n${text}\n${fence}`;
}

/** The heading of a redo, what it leaves for its point, and that its block stays as it is. */
function redoHead(title: string, { result, redo, first, left, stage }: NonNullable<CloseoutCard['redo']>, nextReview: string | null) {
  const point = result === 'mastered' ? `Corrected, ${left ? counted(left, 'redo') : 'no redo'} left` : redo ? `Redo again on ${redo}` : first ? 'Asked first in the next round' : '';
  return [`### ${ANSWER_ICON[result]} ${HEADING.redo} · ${ANSWERED[result].toUpperCase()} · ${title}`, ...(point ? [point] : []), `Block unchanged: stage ${stage}, next review ${nextReview}`];
}

/** A missed point as the learner reads it again. */
function mistakeText(name: string, { note, redo, first }: CardMistake) {
  const lines = note ? [`The gap: ${line(note.gap)}`, `Your answer: ${line(note.answered)}`, `What is right: ${line(note.right)}`] : ['No note was written.'];
  return [`**${line(name)}${note ? `: ${line(note.remember)}` : ''}**`, ...[...lines, ...(redo ? [`redo on ${redo}`] : first ? ['asked first next time'] : [])].map(text => `- ${text}`)].join('\n');
}

/** The same closing message as text, for a client that shows no card. A held-back solution is left out. */
export function closingMarkdown(card: CloseoutCard) {
  const { schedule, redo, mistake_notes } = card, result = (value: CardRow['result']) => mistake_notes ? `${ANSWER_ICON[value]} ${ANSWERED[value]}` : RESULT[value];
  const next = { next: `next review ${schedule.next_review}`, archives: 'this pass archives it', archived: 'archived, not scheduled',
    unchanged: `next review unchanged${schedule.next_review ? `: ${schedule.next_review}` : ''}` }[schedule.state];
  const parts = redo ? redoHead(card.title, redo, schedule.next_review) : [`### ${HEADING[card.heading]} · ${card.title} · ${next}`];
  if (schedule.note) parts.push(schedule.note);
  if (card.result_line) parts.push(card.result_line);
  if (card.results.length) {
    parts.push(['| Item | Result |', '| --- | --- |', ...card.results.map(row => `| ${cell(row.name)} | ${result(row.result)}${row.note ? `: ${cell(row.note)}` : ''}${row.mark ? ` (${row.mark})` : ''} |`)].join('\n'));
  }
  const criteria = card.criteria.map(({ text, met, mark }) => met === null || mark ? text : `${text} ${met ? '✅' : '❌'}`).join(' · ');
  if (mistake_notes) {
    parts.push(...card.results.flatMap(row => row.mistake ? [mistakeText(row.name, row.mistake)] : []));
    if (criteria) parts.push(criteria);
  }
  const checked = card.results.filter(row => row.checks);
  if (checked.length) {
    parts.push(checked.map(row => `**Checks: ${line(row.name)}**\n${row.checks!.map(check =>
      `- ${check.met ? '✅ Yes' : '❌ No'} \`${check.id}\` ${line(check.text)}${check.mark ? ` **(${check.mark})**` : ''}\n  - Evidence: ${line(check.evidence)}`).join('\n')}`).join('\n\n'));
  }
  if (card.notice) parts.push(card.notice);
  if (criteria && !mistake_notes) parts.push(criteria);
  if (card.fix_next_time.length) parts.push(`**⚠️ Fix next time**\n${card.fix_next_time.map(fix => `- ${fix}`).join('\n')}`);
  if (card.best_solution?.show === 'now') parts.push(`**💡 Best solution**\n\n${card.best_solution.markdown}`);
  if (card.reflection !== null) parts.push(`**💭 Your reflection**\n\n${verbatim(card.reflection)}`);
  const files = card.files.map(file => `${file.label} (${file.change})`).join(', ');
  if (files || card.canvas_unavailable) parts.push(`**📝 To save**: ${[files, card.canvas_unavailable ? 'no canvas' : ''].filter(Boolean).join(', ')}`);
  return parts.join('\n\n');
}
