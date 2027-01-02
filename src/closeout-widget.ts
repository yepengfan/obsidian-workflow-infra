import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { closeoutScript } from './closeout-view.js';
import { closeoutStyle } from './closeout-style.js';

const uri = 'ui://practice/closeout-v6.html';
/** Clients cache the page by its URI, so an older tool catalog still finds one. */
const earlier = ['ui://practice/closeout-v1.html', 'ui://practice/closeout-v2.html', 'ui://practice/closeout-v3.html', 'ui://practice/closeout-v4.html', 'ui://practice/closeout-v5.html'];
const mimeType = 'text/html;profile=mcp-app';
const cdn = 'https://esm.sh';
export const closeoutToolMetadata = { ui: { resourceUri: uri }, 'openai/outputTemplate': uri };

/** The page holds no private data: the host hands it the tool result, and it asks the server for the rest. */
export function registerCloseoutWidget(server: McpServer) {
  for (const resourceUri of [uri, ...earlier]) {
    server.registerResource(resourceUri, resourceUri, { mimeType }, () => ({
      contents: [{ uri: resourceUri, mimeType, text: html, _meta: { ui: { csp: { resourceDomains: [cdn], connectDomains: [] }, prefersBorder: false },
        'openai/widgetCSP': { resource_domains: [cdn], connect_domains: [] }, 'openai/widgetPrefersBorder': false } }],
    }));
  }
}

const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Practice result</title>
<style>${closeoutStyle}</style>
<main id="card" class="card" aria-label="Practice result"><p class="loading">Opening the result…</p></main>
<p id="live" class="hidden" role="status"></p>
<script type="module">${closeoutScript}
import('${cdn}/@modelcontextprotocol/ext-apps@1.7.5/app-with-deps').then(({ App }) => startCloseout(App)).catch(() => {
  document.querySelector('#card').textContent = 'The card could not connect. Reply "show result" to see and save the result in chat.';
});
</script></html>`;
