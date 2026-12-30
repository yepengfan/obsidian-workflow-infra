import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import productionConfig from '../config/examples/mcp-runtime.json' with { type: 'json' };
import { AuthError } from '../src/auth.js';
import { createFetchHandler } from '../src/handler.js';
import type { NoteWriter, WriteCondition } from '../src/note-store.js';
import { ReadingNotes, readingNotesWriteInput } from '../src/reading-notes.js';
import type { HttpEvent } from '../src/runtime.js';
import { MemoryStore, owner, ownerGroup, runtimeSettings } from './runtime-fixtures.js';

class WritableStore extends MemoryStore implements NoteWriter {
  writes: { key: string; condition: WriteCondition }[] = [];
  async put(key: string, text: string, condition: WriteCondition, signal: AbortSignal) {
    signal.throwIfAborted(); this.files.set(key, text); this.writes.push({ key, condition }); return this.etag;
  }
}
const path = 'Reading-Notes/三体.md';
const limit = 500000;
const rejectedPaths = ['Journal/a.md', 'Learning/a.md', 'a.md', 'Reading-Notes.md', 'reading-notes/a.md', 'Reading-Notes2/a.md', '/Reading-Notes/a.md',
  'Reading-Notes/sub/a.md', 'Reading-Notes//a.md', 'Reading-Notes/../a.md', 'Reading-Notes/../Journal/a.md', '../Reading-Notes/a.md', 'Reading-Notes/..',
  'Reading-Notes/', 'Reading-Notes/.md', 'Reading-Notes/a', 'Reading-Notes/a.txt', 'Reading-Notes/a.MD', 'Reading-Notes/a.md/', 'Reading-Notes/a.md\n',
  `Reading-Notes/${'x'.repeat(1008)}.md`];

describe('reading notes rules', () => {
  const setup = () => { const store = new WritableStore(); return { store, readingNotes: new ReadingNotes(store, { prefix: 'Vault/' }) }; };
  const signal = () => AbortSignal.timeout(1000);

  it('creates, then replaces the whole file without a condition or a read', async () => {
    const { store, readingNotes } = setup();
    await expect(readingNotes.write({ path, content: '# 三体\n很长的旧内容' }, signal())).resolves.toEqual({ path, bytes: 27 });
    await expect(readingNotes.write({ path, content: '新📚' }, signal())).resolves.toEqual({ path, bytes: 7 });
    expect(store.files.get(`Vault/${path}`)).toBe('新📚');
    expect(store.writes).toEqual([{ key: `Vault/${path}`, condition: 'any' }, { key: `Vault/${path}`, condition: 'any' }]);
    expect(store.calls).toHaveLength(0);
  });
  it.each(rejectedPaths)('rejects %j in the schema and in the service', async rejected => {
    const { store, readingNotes } = setup();
    expect(readingNotesWriteInput.safeParse({ path: rejected, content: 'x' }).success).toBe(false);
    await expect(readingNotes.write({ path: rejected, content: 'x' }, signal())).rejects.toThrow('invalid_path');
    expect(store.writes).toHaveLength(0);
  });
  it.each(['Reading-Notes/a\\b.md', 'Reading-Notes/a\nb.md', `Reading-Notes/${'书'.repeat(340)}.md`])('applies the shared key rules to %j', async rejected => {
    const { store, readingNotes } = setup();
    await expect(readingNotes.write({ path: rejected, content: 'x' }, signal())).rejects.toThrow('invalid_path');
    expect(store.writes).toHaveLength(0);
  });
  it('bounds path and content at both ends and takes no other input', () => {
    const accepts = (input: object) => readingNotesWriteInput.safeParse({ path, content: 'x', ...input }).success;
    expect(accepts({ path: `Reading-Notes/${'x'.repeat(1007)}.md` })).toBe(true);
    expect([0, 1, limit, limit + 1].map(length => accepts({ content: '书'.repeat(length) }))).toEqual([false, true, true, false]);
    expect(accepts({ mode: 'append' })).toBe(false);
  });
});

describe('reading_notes_write over MCP', () => {
  const connect = async (options: { enabled?: boolean; writer?: boolean; granted?: boolean } = {}) => {
    const settings = runtimeSettings({ readingNotes: { writesEnabled: options.enabled ?? true } }), store = new WritableStore();
    const client = new Client({ name: 'reading-notes-test', version: '1' });
    client.onerror = () => {};
    const handler = createFetchHandler(settings, { store, writer: options.writer === false ? undefined : store, verify: async () => owner,
      verifyScope: async (_authorization, scope) => { if (options.granted === false || scope !== `${settings.resource}/write`) throw new AuthError(401); return owner; } });
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), { fetch: (input, init) => handler(new Request(input, init)) }));
    return { client, settings, store };
  };
  const call = { name: 'reading_notes_write', arguments: { path, content: '划线' } };

  it('is listed only when enabled, as an idempotent write that replaces the whole file', async () => {
    const { client, settings } = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toEqual(['list_notes', 'search_notes', 'read_note', 'reading_notes_write']);
      const tool = tools.at(-1)!;
      expect(tool.title).toBe('Reading Notes');
      expect(tool.description).toContain('highlights (📌) and notes (💭) from that book, grouped by chapter');
      expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
      expect(tool._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['openid', settings.scope, `${settings.resource}/write`] }]);
      expect(tool.description).toMatch(/replaces the whole file.*always send the complete content/u);
      expect(tool.inputSchema).toMatchObject({ required: ['path', 'content'], additionalProperties: false,
        properties: { path: { type: 'string', maxLength: 1024, pattern: '^Reading-Notes\\/[^/]+\\.md$' }, content: { type: 'string', minLength: 1, maxLength: limit } } });
      expect(client.getInstructions()).toContain('reading_notes_write');
    } finally { await client.close(); }
    const disabled = await connect({ enabled: false });
    try {
      expect((await disabled.client.listTools()).tools.map(tool => tool.name)).not.toContain('reading_notes_write');
      expect(disabled.client.getInstructions()).not.toContain('reading_notes_write');
    } finally { await disabled.client.close(); }
  });
  it('returns only path and bytes, and the ordinary read tool sees the file', async () => {
    const { client } = await connect();
    try {
      expect((await client.callTool(call)).structuredContent).toEqual({ path, bytes: 6 });
      expect((await client.callTool({ name: 'read_note', arguments: { path } })).structuredContent).toMatchObject({ text: '划线', totalBytes: 6 });
    } finally { await client.close(); }
  });
  it('needs the write scope and an enabled writer before it touches storage', async () => {
    const denied = await connect({ granted: false }), disabled = await connect({ writer: false });
    try {
      const result = await denied.client.callTool(call);
      expect(result).toMatchObject({ isError: true, content: [{ text: 'authentication_required' }] });
      expect(result._meta?.['mcp/www_authenticate']).toContain('/write');
      expect(denied.store.writes).toHaveLength(0);
      expect(await disabled.client.callTool(call)).toMatchObject({ isError: true, content: [{ text: 'reading_notes_writes_disabled' }] });
    } finally { await denied.client.close(); await disabled.client.close(); }
  });
});

/** Runs the Lambda entry point with production limits, real token checks and the real S3 client against a local S3 endpoint. */
describe('reading_notes_write through the Lambda handler', () => {
  const settings = runtimeSettings();
  const objects = new Map<string, Buffer>();
  const puts: { url: string; headers: http.IncomingHttpHeaders }[] = [];
  let s3: http.Server, authorization: string, lambda: typeof import('../src/runtime.js').handler;
  beforeAll(async () => {
    s3 = http.createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on('data', part => parts.push(part)).on('end', () => {
        const url = decodeURIComponent(request.url!.split('?')[0]!);
        if (request.method === 'PUT') { objects.set(url, Buffer.concat(parts)); puts.push({ url, headers: request.headers }); }
        response.writeHead(200, { ETag: '"saved"' }).end();
      });
    });
    await new Promise<void>(resolve => s3.listen(0, '127.0.0.1', resolve));
    const { limits, notePrefix, practice, journal, readingNotes } = productionConfig;
    for (const [name, value] of Object.entries({
      AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`,
      NOTE_BUCKET: settings.bucket, NOTE_PREFIX: notePrefix, OAUTH_ISSUER: settings.issuer, OAUTH_CLIENT_IDS: JSON.stringify(settings.clientIds),
      OAUTH_SCOPE: settings.scope, MCP_RESOURCE: settings.resource, MCP_OPTIONS: JSON.stringify({ practice, journal, readingNotes }), MCP_LIMITS: JSON.stringify(limits),
    })) vi.stubEnv(name, value);
    const keys = await generateKeyPair('RS256', { extractable: true });
    const jwks = { keys: [{ ...await exportJWK(keys.publicKey), kid: 'test', alg: 'RS256' }] };
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      expect(String(input)).toBe(`${settings.issuer}/.well-known/jwks.json`);
      return Response.json(jwks);
    });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const now = Math.floor(Date.now() / 1000);
    authorization = `Bearer ${await new SignJWT({ iss: settings.issuer, sub: owner, client_id: settings.clientIds[0], token_use: 'access', aud: settings.resource,
      scope: `openid ${settings.scope} ${settings.resource}/write`, 'cognito:groups': [ownerGroup], iat: now, exp: now + 900 })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(keys.privateKey)}`;
    ({ handler: lambda } = await import('../src/runtime.js'));
  });
  afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await new Promise(resolve => s3.close(resolve)); });
  beforeEach(() => { objects.clear(); puts.length = 0; });

  const eventBytes: number[] = [];
  const connect = async (encode: (body: string) => Pick<HttpEvent, 'body' | 'isBase64Encoded'>) => {
    const client = new Client({ name: 'reading-notes-lambda-test', version: '1' });
    client.onerror = () => {};
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), {
      requestInit: { headers: { Authorization: authorization } },
      // API Gateway payload format 2.0: the request reaches Lambda as one JSON event.
      fetch: async (input, init) => {
        const request = new Request(input, init), body = await request.text();
        const event: HttpEvent = { rawPath: new URL(request.url).pathname, headers: Object.fromEntries(request.headers),
          requestContext: { http: { method: request.method } }, ...(body ? encode(body) : {}) };
        const payload = JSON.stringify(event); eventBytes.push(Buffer.byteLength(payload));
        const result = await lambda(JSON.parse(payload), { awsRequestId: 'fixture-request' });
        return new Response(result.body || null, { status: result.statusCode, headers: result.headers });
      },
    }));
    return client;
  };
  const escaped = (body: string) => body.replace(/[\u0080-\uffff]/gu, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));

  it.each([
    { form: 'UTF-8', encode: (body: string) => ({ body }) },
    { form: 'base64', encode: (body: string) => ({ body: Buffer.from(body).toString('base64'), isBase64Encoded: true }) },
    { form: 'JSON-escaped', encode: (body: string) => ({ body: escaped(body) }) },
  ])('saves 500,000 Chinese characters sent as $form and refuses one more', async ({ encode }) => {
    const client = await connect(encode);
    try {
      const content = '书'.repeat(limit);
      const saved = await client.callTool({ name: 'reading_notes_write', arguments: { path, content } });
      expect(saved.structuredContent).toEqual({ path, bytes: 1500000 });
      const key = `/${settings.bucket}/${path}`;
      expect(objects.get(key)?.equals(Buffer.from(content))).toBe(true);
      expect(puts).toHaveLength(1);
      expect(puts[0]!.headers).toMatchObject({ 'x-amz-server-side-encryption': 'AES256', 'content-type': 'text/markdown; charset=utf-8' });
      expect(puts[0]!.headers).not.toHaveProperty('if-match'); expect(puts[0]!.headers).not.toHaveProperty('if-none-match');
      expect((await client.callTool({ name: 'reading_notes_write', arguments: { path, content: content + '书' } })).isError).toBe(true);
      expect((await client.callTool({ name: 'reading_notes_write', arguments: { path: 'Reading-Notes/../a.md', content } })).isError).toBe(true);
      expect(puts).toHaveLength(1);
      // Lambda accepts at most 6 MB for one synchronous invocation.
      expect(Math.max(...eventBytes)).toBeLessThan(6 * 1024 * 1024);
    } finally { await client.close(); }
  });
});
