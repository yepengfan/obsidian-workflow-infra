import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import bundle from '../workflows/practice.json' with { type: 'json' };
import type { CloseoutInput } from '../src/closeout-schema.js';
import type { NoteStore, NoteWriter, WriteCondition } from '../src/note-store.js';
import { NoteError } from '../src/paths.js';
import { STEP_BACK, withOnFail, withoutRedos } from './schedule-fixtures.js';

/** An invented vault for closing rounds. Nothing here comes from a real practice record. */
export const prefix = 'Vault/';
export const design = 'Learning/Practice/System-Design/';
export const algorithm = 'Learning/Practice/Algorithm/';
export const itemPath = (id: string) => `Learning/Practice/Review/Items/${id}.md`;
export const practiceModule = 'system/modules/practice-review/module.md';
export const today = '2026-11-14';
export const clock = () => new Date(`${today}T02:00:00Z`);

const documents = bundle.documents as Record<string, { text: string }>;
const block = (id: string, note: string, points: string[]) => `## ${id}\nnote: [[${note}]]\n${points.map(point => `- ${point}: Secret answer of ${point}`).join('\n')}\n\n`;
const blockMap = '---\ntags: [system-design/blocks]\n---\n# Blocks\n\n' +
  block('parcel-lockers', 'Design Patterns/Parcel Lockers', ['reserve-a-locker', 'expired-pickup-code', 'door-left-open', 'unasked-full-lockers']) +
  block('offline-copies', 'Design Patterns/Offline Copies', ['download-ahead', 'stale-copies', 'storage-limit', 'unasked-partial-sync']) +
  '## Problems\n\n| problem | note | core | uses |\n| --- | --- | --- | --- |\n| museum-audio-guide | [[Question Breakdowns/Museum Audio Guide]] | offline-copies | parcel-lockers |\n';

export const session = `${design}Solutions/Museum-${today}/`;
export const progressPath = `${session}progress.md`;
export const sessionCanvas = `${session}Museum.excalidraw.md`;
export const reviewCanvas = `${design}Blocks/Reviews/parcel-lockers/${today}-round-1.excalidraw.md`;

export function vaultFiles() {
  return new Map<string, string>([
    ...['algorithm', 'system-design', 'sd-blocks'].map(module => [`system/modules/${module}/module.md`, withoutRedos(documents[`system/modules/${module}/module.md`]!.text)] as [string, string]),
    [practiceModule, withOnFail(documents[practiceModule]!.text, STEP_BACK)],
    [`${design}Blocks.md`, blockMap],
    [`${design}Design Patterns/Parcel Lockers.md`, '# Parcel Lockers\n'], [`${design}Design Patterns/Offline Copies.md`, '# Offline Copies\n'],
    [`${design}Question Breakdowns/Museum Audio Guide.md`, '# Museum Audio Guide\n\n## Deep Dives\n\n### 1) Correct a recording\n\n### 2) Unasked crowds at one exhibit\n'],
    [progressPath, `---\n${stringify({ topic: 'Museum Audio Guide', started: '2026-11-13', tags: ['system-design/wip'] })}---\n\n# Museum Audio Guide\n\n## Key Learnings\n\n## Next Session\n`],
    [`${design}Log/2026-11.md`, '---\ntags: [log]\n---\n# November\n'],
    [`${algorithm}Patterns/Sliding Window.md`, '---\ntags: [pattern]\n---\n# Sliding Window\n\n## Problems\n'],
  ]);
}

export class VaultStore implements NoteStore, NoteWriter {
  readonly files: Map<string, string>;
  writes: string[] = [];
  /** Runs before a write is checked; a rejection means the write never happened. */
  beforePut?: (path: string) => void | Promise<void>;
  /** Runs after a write is stored; a rejection means its answer was lost. */
  afterPut?: (path: string) => void | Promise<void>;
  constructor(files = vaultFiles()) { this.files = new Map([...files].map(([path, text]) => [prefix + path, text])); }
  text(path: string) { return this.files.get(prefix + path); }
  set(path: string, text: string) { this.files.set(prefix + path, text); }
  tag(key: string) { return `"${createHash('sha256').update(this.files.get(key) ?? '').digest('hex')}"`; }
  revision(path: string) { return this.tag(prefix + path); }
  async list(folder: string, limit: number, cursor: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    const inside = [...this.files.keys()].filter(key => key.startsWith(folder));
    const folders = [...new Set(inside.flatMap(key => { const slash = key.indexOf('/', folder.length); return slash < 0 ? [] : [key.slice(0, slash + 1)]; }))];
    const all = [...folders, ...inside.filter(key => !key.slice(folder.length).includes('/'))].sort(), start = Number(cursor ?? 0), page = all.slice(start, start + limit);
    return { folders: page.filter(key => key.endsWith('/')), notes: page.filter(key => !key.endsWith('/')).map(key => ({ key, size: 1 })), next: all.length > start + limit ? String(start + limit) : undefined };
  }
  async read(key: string, offset: number, length: number, _etag: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.files.has(key)) throw new NoteError('note_unavailable');
    const data = Buffer.from(this.files.get(key)!);
    return { bytes: data.subarray(offset, offset + length), total: data.length, etag: this.tag(key) };
  }
  async put(key: string, text: string, condition: WriteCondition, signal: AbortSignal) {
    signal.throwIfAborted();
    const path = key.slice(prefix.length);
    await this.beforePut?.(path);
    if (condition === 'any') throw Error('unconditional practice write');
    if (condition === 'absent' ? this.files.has(key) : this.tag(key) !== condition.revision) throw new NoteError('revision_conflict');
    this.files.set(key, text); this.writes.push(path);
    const tag = this.tag(key);
    await this.afterPut?.(path);
    return tag;
  }
}

export const index = { activeReviews: async () => [], unfinishedSessions: async () => [], pendingFinalizations: async () => [], finishedSessions: async () => [] };
export const scene = (text = 'My drawing') => ({ type: 'excalidraw', version: 2, elements: [{ id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10, text }], appState: {}, files: {} });

const CRITERIA = { algorithm: ['no_substantive_help', 'tests_pass'], 'system-design': ['no_substantive_help', 'within_time_limit', 'all_steps_done', 'core_blocks_partial'],
  'sd-blocks': ['no_substantive_help', 'within_time_limit', 'points_answered'] };
const judged = (domain: keyof typeof CRITERIA, unmet: string[]) => CRITERIA[domain].map(id => ({ id, met: !unmet.includes(id), evidence: `Private evidence for ${id}` }));
const texts = (domain: keyof typeof CRITERIA) => CRITERIA[domain].map(id => ({ id, text: { within_time_limit: 'Time 18/20 min', no_substantive_help: 'No help' }[id] ?? id.replaceAll('_', ' ') }));

type Change = Omit<Partial<CloseoutInput>, 'message' | 'attempt'> & { message?: Partial<CloseoutInput['message']>; attempt?: Partial<NonNullable<CloseoutInput['attempt']>> };
const merge = (base: CloseoutInput, { message, attempt, ...change }: Change): CloseoutInput => ({ ...base, ...change,
  ...(base.attempt ? { attempt: { ...base.attempt, ...attempt } } : {}), message: { ...base.message, ...message } });
const common = { canvas_unavailable: false, primer: false, continues: false };

export function blockRound(canvas: CloseoutInput['canvas'], unmet: string[] = [], change: Change = {}): CloseoutInput {
  const second = unmet.includes('points_answered') ? 'partial' as const : 'mastered' as const;
  return merge({ ...common, topic: { id: 'sdb-parcel-lockers', domain: 'sd-blocks', title: 'Parcel Lockers', prompt: 'Draw the handover.' },
    attempt: { attempt_id: 'round-1', completed_on: today, criteria: judged('sd-blocks', unmet), points: [{ id: 'reserve-a-locker', result: 'mastered', evidence: 'Private evidence one' }, { id: 'expired-pickup-code', result: second, evidence: 'Private evidence two' }] },
    canvas, notes: [], message: { results: [{ name: 'Reserve a locker', result: 'mastered' }, { name: 'Expired pickup code', result: second, ...(second === 'partial' ? { note: 'Left the old code working' } : {}) }],
      criteria: texts('sd-blocks'), fix_next_time: second === 'partial' ? ['Cancel the old code when creating the new one.'] : [],
      best_solution: { markdown: '```\ncancel old code + create new code\n```\nSource: invented example.', shown: true } } }, change);
}

export function ungradedRound(canvas: CloseoutInput['canvas'], change: Change = {}): CloseoutInput {
  return merge({ ...common, topic: { id: 'sdb-parcel-lockers', domain: 'sd-blocks', title: 'Parcel Lockers', prompt: 'Draw the handover.' }, ungraded: { attempt_id: 'round-1' }, canvas, notes: [],
    message: { results: [{ name: 'Reserve a locker', result: 'mastered' }, { name: 'Door left open', result: 'not_assessed' }], criteria: [], fix_next_time: [] } }, change);
}

export function algorithmRound(store: VaultStore, verdict: CloseoutInput['verdict'], unmet: string[] = [], change: Change = {}): CloseoutInput {
  const card = `${algorithm}Patterns/Sliding Window.md`;
  return merge({ ...common, topic: { id: 'longest-tram-ride', domain: 'algorithm', title: 'Longest Tram Ride', prompt: 'Find the longest ride.' }, verdict,
    attempt: { attempt_id: 'ride-1', completed_on: today, criteria: judged('algorithm', unmet) },
    notes: unmet.length ? [] : [{ path: card, revision: store.revision(card), edits: [{ old: '## Problems\n', replacement: '## Problems\n- Longest Tram Ride\n' }] },
      { path: `${algorithm}Log/${today}.md`, content: '---\ntags: [log]\n---\nPrivate log text\n' }],
    message: { results: [], result_line: 'Recognised the sliding window. Passed 14 of 14 local tests.', criteria: texts('algorithm'), fix_next_time: [],
      best_solution: { markdown: '```python\nreturn best\n```\nSource: invented example.', shown: verdict !== 'awaiting' && !unmet.length } } }, change);
}

export function designRound(store: VaultStore, canvas: CloseoutInput['canvas'], unmet: string[] = [], change: Change = {}): CloseoutInput {
  return merge({ ...common, continues: true, progress_path: progressPath,
    topic: { id: 'museum-audio-guide', domain: 'system-design', title: 'Museum Audio Guide', prompt: 'Design an audio guide.', concept_ids: ['guide.offline'] },
    attempt: { attempt_id: 'museum-1', completed_on: today, criteria: judged('system-design', unmet), problem: 'museum-audio-guide', deep_dives: [{ id: 'correct-a-recording', result: 'partial', evidence: 'Private evidence' }],
      concept_observations: [{ observation_id: 'o1', concept_id: 'guide.offline', block: 'offline-copies', performance: 'partial', summary: 'Private summary', anchor: 'step-5', learner: true }] },
    canvas, notes: [{ path: progressPath, revision: store.revision(progressPath), edits: [{ old: '## Key Learnings\n', replacement: '## Key Learnings\n\n- Private learning\n' }] },
      { path: `${design}Patterns/Versioned Files.md`, content: '---\ntags: [pattern]\n---\nPrivate pattern text\n' }],
    message: { results: [{ name: 'Play a stop offline', result: 'mastered' }, { name: 'Correct a recording', result: 'partial', note: 'Replaced the file in place' }], criteria: texts('system-design'),
      fix_next_time: ['Give each recording a new name.'], best_solution: { markdown: 'Private best solution\n\nSource: invented example.', shown: true } } }, change);
}
