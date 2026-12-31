import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { unzipSync } from 'fflate';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildRuntime } from '../bin/runtime-package.js';
import { prefix, type VaultStore } from './closeout-fixtures.js';
import { NoteError } from '../src/paths.js';

const bucket = 'private-test-vault', issuer = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Test';
const resource = 'https://example.execute-api.us-east-1.amazonaws.com/mcp';
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

/** S3 and an empty DynamoDB over HTTP, so the emitted Lambda runs with its own AWS clients. */
async function fakeAws(store: VaultStore) {
  const signal = new AbortController().signal;
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), url = new URL(request.url!, 'http://aws');
    const fail = (status: number, code: string) => { response.writeHead(status, { 'content-type': 'application/xml' }).end(request.method === 'HEAD' ? undefined : `<Error><Code>${code}</Code></Error>`); };
    if (request.headers['x-amz-target']) { response.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' }).end('{"Items":[],"Count":0}'); return; }
    const key = decodeURIComponent(url.pathname).replace(`/${bucket}`, '').replace(/^\//u, '');
    try {
      if (!key) {
        const page = await store.list(url.searchParams.get('prefix') ?? '', Number(url.searchParams.get('max-keys') ?? 1000), url.searchParams.get('continuation-token') ?? undefined, signal);
        response.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${Boolean(page.next)}</IsTruncated>${page.next ? `<NextContinuationToken>${page.next}</NextContinuationToken>` : ''}`
          + page.folders.map(folder => `<CommonPrefixes><Prefix>${escape(folder)}</Prefix></CommonPrefixes>`).join('')
          + page.notes.map(note => `<Contents><Key>${escape(note.key)}</Key><Size>${note.size}</Size><LastModified>2026-11-01T00:00:00.000Z</LastModified></Contents>`).join('') + '</ListBucketResult>');
        return;
      }
      if (request.method === 'PUT') {
        const match = request.headers['if-match'];
        const etag = await store.put(key, body.toString('utf8'), request.headers['if-none-match'] ? 'absent' : match ? { revision: match } : 'any', signal);
        response.writeHead(200, { etag }).end(); return;
      }
      const match = request.headers['if-match'];
      if (match && match !== store.tag(key)) { fail(412, 'PreconditionFailed'); return; }
      const [start, end] = (request.headers.range?.match(/bytes=(\d+)-(\d+)/u)?.slice(1).map(Number) ?? [0, Number.MAX_SAFE_INTEGER - 1]) as [number, number];
      const found = await store.read(key, start, end - start + 1, undefined, signal), bytes = Buffer.from(found.bytes);
      response.writeHead(206, { etag: found.etag, 'content-length': bytes.length, 'content-range': `bytes ${start}-${start + bytes.length - 1}/${found.total}` });
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      const code = error instanceof NoteError ? error.code : '';
      if (code === 'revision_conflict') fail(412, 'PreconditionFailed'); else if (request.method === 'PUT') fail(403, 'AccessDenied'); else fail(404, 'NoSuchKey');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

/** Builds the release ZIP and calls its handler the way API Gateway does. Runs one at a time: it owns the process environment. */
export async function startLambda(store: VaultStore, { writesEnabled = true } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-lambda-')), saved = { ...process.env }, aws = await fakeAws(store);
  const network = globalThis.fetch, keys = await generateKeyPair('RS256', { extractable: true });
  const jwks = { keys: [{ ...await exportJWK(keys.publicKey), kid: 'test', alg: 'RS256', use: 'sig' }] };
  await buildRuntime(directory, 'a'.repeat(40));
  const file = path.join(directory, 'index.mjs');
  await fs.writeFile(file, unzipSync(await fs.readFile(path.join(directory, 'CodeBundle.zip')))['index.mjs']!);
  Object.assign(process.env, { AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_ENDPOINT_URL: aws.url, NOTE_BUCKET: bucket, NOTE_PREFIX: prefix,
    OAUTH_ISSUER: issuer, OAUTH_CLIENT_IDS: '["test-client"]', MCP_RESOURCE: resource, OAUTH_SCOPE: `${resource}/read`,
    MCP_OPTIONS: JSON.stringify({ ownerGroup: 'obsidian-mcp-owners', practice: { enabled: true, writesEnabled } }) });
  delete process.env.AWS_PROFILE; delete process.env.MCP_LIMITS;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(issuer) ? Response.json(jwks) : network(input, init);
  };
  const { handler } = await import(pathToFileURL(file).href);
  const invoke: typeof fetch = async (input, init) => {
    const request = new Request(input, init), url = new URL(request.url), body = await request.text();
    const result = await handler({ rawPath: url.pathname, rawQueryString: url.search.slice(1), headers: Object.fromEntries(request.headers), requestContext: { http: { method: request.method } }, ...(body ? { body } : {}) }, { awsRequestId: 'fixture-request' });
    return new Response(result.body || null, { status: result.statusCode, headers: result.headers });
  };
  const token = (scope = `openid ${resource}/read ${resource}/write`) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ iss: issuer, sub: 'fixture-owner', client_id: 'test-client', token_use: 'access', aud: resource, scope, 'cognito:groups': ['obsidian-mcp-owners'], iat: now, exp: now + 900 })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(keys.privateKey);
  };
  return { invoke, resource,
    async client(scope?: string) {
      const client = new Client({ name: 'closeout-test', version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(resource), { fetch: invoke, requestInit: { headers: { Authorization: `Bearer ${await token(scope)}` } } }));
      return client;
    },
    async close() { globalThis.fetch = network; process.env = saved; await aws.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
