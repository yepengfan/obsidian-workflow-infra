import { Script } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CloseoutInput } from '../src/closeout-schema.js';
import { designRound, blockRound, itemPath, progressPath, reviewCanvas, scene, sessionCanvas, VaultStore } from './closeout-fixtures.js';
import { startLambda } from './lambda-harness.js';

/** The date in the learner's zone: the emitted Lambda uses the real clock. */
interface Answer { preview_id: string; snapshot: string; state: string }
const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date());

describe('closeout through the built Lambda', () => {
  const store = new VaultStore(), logs: string[] = [];
  let lambda: Awaited<ReturnType<typeof startLambda>>, client: Client;
  beforeAll(async () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...parts) => { logs.push(parts.map(String).join(' ')); });
    lambda = await startLambda(store); client = await lambda.client();
  }, 30_000);
  afterAll(async () => { await client.close(); await lambda.close(); vi.restoreAllMocks(); });
  const call = async (name: string, input: object, from = client) => await from.callTool({ name, arguments: input as Record<string, unknown> }) as unknown as { isError?: boolean; content: { text: string }[]; structuredContent: Answer };
  const stage = async (path: string) => ({ path, revision: null, snapshot: (await call('practice_stage_canvas', { path, scene: scene() })).structuredContent.snapshot });
  const dated = (input: CloseoutInput) => ({ ...input, attempt: { ...input.attempt!, completed_on: now } });

  it('offers the card to clients, with the two card tools marked as such', async () => {
    const { tools } = await client.listTools(), find = (name: string) => tools.find(tool => tool.name === name)!;
    expect(find('practice_closeout_preview')._meta).toMatchObject({ ui: { resourceUri: 'ui://practice/closeout-v6.html' } });
    for (const name of ['practice_closeout_commit', 'practice_closeout_status']) expect(find(name)._meta).toMatchObject({ ui: { visibility: ['app'] }, 'openai/widgetAccessible': true });
    expect(find('practice_closeout_status').annotations).toMatchObject({ readOnlyHint: true });
    // An older tool catalog still names an earlier page, and gets the same one.
    const pages = await Promise.all([1, 2, 3, 4, 5, 6].map(async version => (await client.readResource({ uri: `ui://practice/closeout-v${version}.html` })).contents[0] as { mimeType: string; text: string }));
    expect(pages.map(({ mimeType, text }) => [mimeType, text === pages.at(-1)!.text])).toEqual(pages.map(() => ['text/html;profile=mcp-app', true]));
    const page = pages[0]!.text, code = /<script type="module">([\s\S]*)<\/script>/u.exec(page)![1]!;
    expect(() => new Script(code)).not.toThrow(); expect(page).not.toMatch(/innerHTML|localStorage/u);
  });

  it('previews and saves a System Design round, then leaves the text flow working', async () => {
    const preview = await call('practice_closeout_preview', dated(designRound(store, await stage(sessionCanvas), [], { attempt: { reflection: 'Private reflection' } })));
    expect(preview.structuredContent).toMatchObject({ card: { reflection: 'Private reflection' } });
    expect(preview.isError, preview.content[0]?.text).toBeFalsy();
    const { preview_id } = preview.structuredContent;
    let result = await call('practice_closeout_commit', { preview_id }), calls = 1;
    for (; calls < 10 && result.structuredContent.state === 'partial'; calls++) result = await call('practice_closeout_commit', { preview_id });
    expect(result.structuredContent).toMatchObject({ state: 'saved' }); expect(calls).toBe(5);
    expect((await call('practice_closeout_status', { preview_id })).structuredContent).toMatchObject({ state: 'saved', result: { round: 1, completed_on: now, coverage: { status: 'ready' } }, progress: { steps: [1, 3, 7, 14, 30], stage: 1 } });
    expect(store.text(progressPath)).toContain('system-design/done');
    const block = dated(blockRound(undefined)), saved = await call('practice_finish_round', { topic: block.topic, attempt: { ...block.attempt, observations: 'Private observation' } });
    expect(saved.isError, saved.content[0]?.text).toBeFalsy();
    expect(store.text(itemPath('sdb-parcel-lockers'))).toContain('Private observation');
  });

  it('answers nobody without the sign-in, and saves nothing with the read scope only', async () => {
    const { preview_id } = (await call('practice_closeout_preview', dated({ ...blockRound(await stage(reviewCanvas)), topic: { ...blockRound(undefined).topic } }))).structuredContent;
    const writes = store.writes.length;
    for (const headers of [{}, { Authorization: 'Bearer invented' }] as Record<string, string>[]) for (const [method, params] of [['tools/call', { name: 'practice_closeout_status', arguments: { preview_id } }], ['tools/call', { name: 'practice_closeout_commit', arguments: { preview_id } }], ['resources/read', { uri: 'ui://practice/closeout-v1.html' }]]) {
      const response = await lambda.invoke(lambda.resource, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      expect(response.status).toBe(401); expect(await response.text()).not.toMatch(/Parcel|Private|canvas/u);
    }
    const reader = await lambda.client(`openid ${lambda.resource}/read`);
    for (const [name, input] of [['practice_closeout_commit', { preview_id }], ['practice_closeout_preview', dated(blockRound(undefined, [], { canvas_unavailable: true }))]] as const) expect((await call(name, input, reader)).isError).toBe(true);
    await reader.close();
    expect(store.writes.length).toBe(writes);
    const guessed = `${preview_id.split('-')[0]}-${'0'.repeat(32)}`;
    expect(JSON.stringify(await call('practice_closeout_status', { preview_id: guessed }))).not.toMatch(/Parcel|Private/u);
  });

  it('logs no content', () => {
    expect(logs.length).toBeGreaterThan(5);
    expect(logs.join('\n')).not.toMatch(/Private|Parcel|parcel|Museum|museum|Secret|unasked|My drawing|Learning\/|recording/u);
  });
});
it('has no card tools while practice writes are disabled', async () => {
  const quiet = vi.spyOn(console, 'info').mockImplementation(() => {}), lambda = await startLambda(new VaultStore(), { writesEnabled: false }), client = await lambda.client(`openid ${lambda.resource}/read`);
  try { expect((await client.listTools()).tools.map(tool => tool.name).filter(name => name.includes('closeout'))).toEqual([]); }
  finally { await client.close(); await lambda.close(); quiet.mockRestore(); }
}, 30_000);
