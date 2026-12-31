import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CloseoutInput } from '../src/closeout-schema.js';
import { blockRound, design, itemPath, scene, VaultStore } from './closeout-fixtures.js';
import { startLambda } from './lambda-harness.js';

const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date());
interface Answer { canvas: { path: string }; snapshot: string; card: object; preview_id: string; state: string }
const file = '## parcel-lockers / reserve-a-locker\n- c1: Wording one\n- c2: Wording two\nadvice:\n- Advised\n\n## parcel-lockers / expired-pickup-code\n- c1: Wording three\n';

describe('fixed checks through the built Lambda', () => {
  const store = new VaultStore(), logs: string[] = [];
  let lambda: Awaited<ReturnType<typeof startLambda>>, client: Client;
  beforeAll(async () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...parts) => { logs.push(parts.map(String).join(' ')); });
    store.set(`${design}Block Checks.md`, file);
    lambda = await startLambda(store); client = await lambda.client();
  }, 30_000);
  afterAll(async () => { await client.close(); await lambda.close(); vi.restoreAllMocks(); });
  const call = async (name: string, input: object, from = client) => await from.callTool({ name, arguments: input as Record<string, unknown> }) as unknown as { isError?: boolean; content: { text: string }[]; structuredContent: Answer };
  const base = blockRound(undefined), points = ['reserve-a-locker', 'expired-pickup-code'];
  const answers = (second: 'yes' | 'no') => [{ id: points[0]!, checks: [{ id: 'c1', result: 'yes' as const, evidence: 'Observed one' }, { id: 'c2', result: second, evidence: 'Observed two' }] }, { id: points[1]!, checks: [{ id: 'c1', result: 'yes' as const, evidence: 'Observed three' }] }];

  it('runs a round from the canvas to the saved record with an appeal', async () => {
    const { tools } = await client.listTools(), find = (name: string) => tools.find(tool => tool.name === name)!;
    expect(find('practice_block_template').annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false }); expect(find('practice_block_checks').annotations).toMatchObject({ readOnlyHint: true });
    const ask = { block: 'parcel-lockers', attempt_id: 'round-1' }, opened = await call('practice_block_template', { ...ask, scenario: 'A neutral scenario.', points });
    expect(opened.structuredContent).toMatchObject({ locked: true }); expect(JSON.stringify(opened)).not.toMatch(/Wording|Advised|c1/u);
    expect((await call('practice_block_checks', ask)).content[0]!.text).toMatch(/^answer_not_submitted: /u);
    const { path } = opened.structuredContent.canvas, { snapshot } = (await call('practice_stage_canvas', { path, scene: scene() })).structuredContent;
    expect(JSON.stringify((await call('practice_block_checks', ask)).structuredContent)).toContain('Wording three');
    const input = (second: 'yes' | 'no'): CloseoutInput => ({ ...base, canvas: { path, snapshot, revision: null }, attempt: { ...base.attempt!, completed_on: now, criteria: base.attempt!.criteria.slice(0, 2), points: answers(second) },
      message: { ...base.message, results: points.map(id => ({ id, name: id })), criteria: base.message.criteria.slice(0, 2) } });
    const wrong = await call('practice_closeout_preview', { ...input('no'), attempt: { ...input('no').attempt!, points: base.attempt!.points } });
    expect(wrong.content[0]!.text).toMatch(/^block_judgment_invalid: .*reserve-a-locker needs checks: yes or no with evidence for c1, c2/u);
    expect((await call('practice_closeout_preview', input('no'))).structuredContent).toMatchObject({ card: { heading: 'pass', results: [{ result: 'partial' }, { result: 'mastered' }] } });
    const { preview_id, card } = (await call('practice_closeout_preview', { ...input('yes'), appeal: { point: points[0], check: 'c2' } })).structuredContent;
    expect(card).toMatchObject({ results: [{ result: 'mastered', checks: [{}, { mark: 'Judged again: was no' }] }, {}] });
    let state: string; do state = (await call('practice_closeout_commit', { preview_id })).structuredContent.state; while (state === 'partial');
    expect(state).toBe('saved');
    const record = store.text(itemPath('sdb-parcel-lockers'))!;
    expect(record).toContain('- mastered `reserve-a-locker`: 2 of 2 fixed checks met'); expect(record).not.toMatch(/Wording|Observed|Advised/u);
  });

  it('needs the write scope only to fix the points', async () => {
    const reader = await lambda.client(`openid ${lambda.resource}/read`), open = { block: 'parcel-lockers', attempt_id: 'round-2', scenario: 'A neutral scenario.' }, writes = store.writes.length;
    expect((await call('practice_block_template', open, reader)).isError).toBeFalsy(); expect((await call('practice_block_template', { ...open, points }, reader)).isError).toBe(true);
    await reader.close(); expect(store.writes.length).toBe(writes);
  });

  it('logs no check, answer or evidence', () => {
    expect(logs.length).toBeGreaterThan(5); expect(logs.join('\n')).not.toMatch(/Wording|Observed|Advised|parcel|neutral|c1/iu);
  });
});
