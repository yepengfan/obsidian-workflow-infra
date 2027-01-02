import { stringify } from 'yaml';
import { Closeout } from '../src/closeout.js';
import { CloseoutDrafts } from '../src/closeout-drafts.js';
import { type CloseoutInput, closeoutPreviewSchema } from '../src/closeout-schema.js';
import { parseFrontmatter } from '../src/frontmatter.js';
import { finishRedoSchema, finishRoundSchema, Practice, recordReviewSchema } from '../src/practice.js';
import { PracticeNotes } from '../src/practice-note.js';
import type { ReviewIndex } from '../src/review-index.js';
import { renderEntry, renderRedo } from '../src/srs/history.js';
import { missedInRedo, missedInRound, type MistakeNote, renderMistakes } from '../src/srs/mistakes.js';
import type { ExaminedResult as Result } from '../src/srs/results.js';
import { blockRound, clock, index, itemPath, practiceModule, prefix, VaultStore } from './closeout-fixtures.js';
import { runtimeSettings } from './runtime-fixtures.js';
import { STEP_BACK, withOnFail } from './schedule-fixtures.js';

/** Invented rounds and redos of one block. Nothing here comes from a real practice record. */
export type { Result };
export type Point = { id: string; result: Result; evidence: string };
export const point = (id: string, result: Result): Point => ({ id, result, evidence: `Judged ${id}` });
export const note = (id: string): MistakeNote => ({ id, answered: 'Kept the\nold code.', right: 'A new code ends the old one.', gap: 'Two codes opened one door.', remember: 'One door, one code.' });
export const noteLines = '- You: Kept the old code.\n- Right: A new code ends the old one.\n- Gap: Two codes opened one door.\n- Remember: One door, one code.\n';
export const section = (points: Point[]) => `#### Points\n\n${points.map(item => `- ${item.result} \`${item.id}\`: ${item.evidence}`).join('\n')}\n`;

/** One round of an invented history; `notes` left out means it was recorded before mistake notes. */
export function round(number: number, date: string, points: Point[], notes?: MistakeNote[], reflection?: string) {
  const missed = notes && missedInRound(points, date, 3), passed = points.every(item => item.result === 'mastered');
  return renderEntry({ date, round: number, passed, nextReview: '2026-12-30', criteria: [{ id: 'points_answered', met: passed, evidence: 'e' }], reflection,
    details: section(points) + (missed?.length ? '\n' + renderMistakes(missed, notes!) : '') });
}
export const redo = (date: string, target: string, result: Result, submission?: string) => renderRedo({ date, target, minutes: 4, result, evidence: '2 of 2 fixed checks met', submission,
  ...(result === 'mastered' ? {} : { mistakes: renderMistakes(missedInRedo([{ id: target, result }], date, 3), [note(target)]) }) });
export const [a, b] = ['reserve-a-locker', 'expired-pickup-code'] as const;

export const item = 'sdb-parcel-lockers', setting = { after_days: 3, minutes: 5, domains: ['sd-blocks'] };
/** The item's note with one more redo. Stands in for the tool that will record them. */
export function withRedo(text: string, date: string, target: string, result: Result) {
  const { metadata, body } = parseFrontmatter(text)!, ids = (metadata.redo_ids ?? []) as string[];
  return `---\n${stringify({ ...metadata, redo_ids: [...ids, `redo-${ids.length + 1}`] })}---\n${body}${redo(date, target, result)}`;
}

const blocksModule = 'system/modules/sd-blocks/module.md';
/** Every call gets its own service, as every request does. `redoSetting` undefined leaves the manifest as it is today. */
export function setup(redoSetting?: unknown, { recordedOnly, onFail = STEP_BACK, activeReviews = index.activeReviews }: { recordedOnly?: unknown; onFail?: typeof STEP_BACK; activeReviews?: ReviewIndex['activeReviews'] } = {}) {
  const store = new VaultStore(), time = { now: clock().getTime() }, signal = new AbortController().signal, original = withOnFail(store.text(practiceModule)!, onFail);
  const set = (value?: unknown) => {
    const { metadata, body } = parseFrontmatter(original)!;
    store.set(practiceModule, value === undefined ? original : `---\n${stringify({ ...metadata, redo: value })}---\n${body}`);
  };
  set(redoSetting);
  if (recordedOnly !== undefined) {
    const { metadata, body } = parseFrontmatter(store.text(blocksModule)!)!;
    store.set(blocksModule, `---\n${stringify({ ...metadata, recorded_only: recordedOnly })}---\n${body}`);
  }
  const settings = runtimeSettings({ prefix, practice: { enabled: true, writesEnabled: true, timeZone: 'Australia/Brisbane' } });
  const practice = () => new Practice(store, { ...index, activeReviews }, settings, signal, { writer: store, now: () => new Date(time.now) });
  const finish = (input: CloseoutInput) => practice().finishRound(finishRoundSchema.parse({ topic: input.topic, attempt: input.attempt }));
  const record = async (input: CloseoutInput) => {
    await practice().add(input.topic);
    return practice().record(recordReviewSchema.parse({ ...input.attempt, id: input.topic.id, revision: store.revision(itemPath(item)) }));
  };
  const finishRedo = (input: object) => practice().finishRedo(finishRedoSchema.parse(input));
  const closeout = () => new Closeout(practice(), new CloseoutDrafts(new PracticeNotes(store, prefix, signal, settings.limits.practiceNoteBytes, store)), signal, () => time.now);
  const preview = (input: CloseoutInput) => closeout().preview(closeoutPreviewSchema(2_000_000).parse(input));
  const commit = (preview_id: string) => closeout().commit({ preview_id });
  const status = (preview_id: string) => closeout().status({ preview_id });
  const card = async (input: CloseoutInput) => {
    const { preview_id } = await preview(input);
    let status = await commit(preview_id);
    while (status.state === 'partial') status = await commit(preview_id);
    // Once everything is saved, a repeated call returns the result.
    return commit(preview_id);
  };
  const points = async () => ((await practice().review(item)) as unknown as { block: { points: Record<string, unknown>[] } }).block.points;
  const order = async () => (await points()).map(({ id }) => String(id));
  /** Changes the item's properties by hand, and can add a record to its history. */
  const edit = (change: Record<string, unknown>, entry = '') => {
    const { metadata, body } = parseFrontmatter(store.text(itemPath(item))!)!;
    store.set(itemPath(item), `---\n${stringify({ ...metadata, ...change })}---\n${body}${entry}`);
  };
  const addRedo = (date: string, target: string, result: Result) => { store.set(itemPath(item), withRedo(store.text(itemPath(item))!, date, target, result)); };
  return { store, time, set, order, edit, addRedo, practice, finish, finishRedo, record, preview, commit, status, card, points, text: () => store.text(itemPath(item))!, metadata: () => parseFrontmatter(store.text(itemPath(item))!)!.metadata };
}
export const attempt = (points: Point[], change: Partial<NonNullable<CloseoutInput['attempt']>> = {}) => {
  const input = blockRound(undefined, points.every(entry => entry.result === 'mastered') ? [] : ['points_answered'], { canvas_unavailable: true });
  return { ...input, attempt: { ...input.attempt!, ...change, points }, message: { ...input.message, results: points.map(({ id, result }) => ({ id, name: id, result })) } };
};
