import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const uri = 'ui://practice/algorithm-verdict-v1.html';
const cdn = 'https://esm.sh';
const mimeType = 'text/html;profile=mcp-app';
export const verdictToolMetadata = { ui: { resourceUri: uri }, 'openai/outputTemplate': uri };

export function registerVerdictWidget(server: McpServer) {
  server.registerResource(uri, uri, { mimeType }, () => ({ contents: [{ uri, mimeType, text: html,
    _meta: { ui: { csp: { resourceDomains: [cdn], connectDomains: [] } },
      'openai/widgetCSP': { resource_domains: [cdn], connect_domains: [] } } }] }));
}

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Confirm practice attempt</title>
<style>body{font:1rem system-ui}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}button{font:inherit;padding:.5em;margin:.2em}</style>
<strong>Proposed save</strong><pre></pre><fieldset disabled><legend>Judge verdict for this submission</legend>
<button>Accepted — save</button><button>Not accepted</button><button>No verdict yet</button></fieldset>
<p role="status">If buttons are unavailable, reply in chat instead.</p>
<script type="module">
const { App } = await import('${cdn}/@modelcontextprotocol/ext-apps@1.7.5/app-with-deps');
const app = new App({name:'Algorithm verdict',version:'1.0.0'},{});
const controls = document.querySelector('fieldset'), status = document.querySelector('[role=status]');
let attempt;
app.ontoolresult = result => {
  if (attempt || result.isError || !result.structuredContent?.preview_id) return;
  attempt = result.structuredContent;
  document.querySelector('pre').textContent = attempt.id + ' · ' + attempt.attempt_id + '\\n' + attempt.preview;
  controls.disabled = false;
};
const replies = ['The judge accepted this exact submission. Save the attempt as previewed.', 'The judge did not accept this submission. Do not save yet.', 'I have no judge verdict yet. Do not save.'];
document.querySelectorAll('button').forEach((button,i) => button.onclick = async () => {
  if (!attempt || controls.disabled) return;
  controls.disabled = true;
  try {
    const sent = await app.sendMessage({role:'user',content:[{type:'text',text:attempt.id + ', attempt ' + attempt.attempt_id + ', preview ' + attempt.preview_id + ': ' + replies[i]}]});
    if (sent.isError) throw Error();
    status.textContent = 'Response sent to chat.';
  } catch { controls.disabled = false; status.textContent = 'Could not send. Try again or reply in chat.'; }
});
await app.connect();
</script></html>`;
