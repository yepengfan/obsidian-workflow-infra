import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const uri = 'ui://practice/algorithm-verdict-v2.html';
const cdn = 'https://esm.sh';
const mimeType = 'text/html;profile=mcp-app';
export const verdictToolMetadata = { ui: { resourceUri: uri }, 'openai/outputTemplate': uri };

export function registerVerdictWidget(server: McpServer) {
  server.registerResource(uri, uri, { mimeType }, () => ({ contents: [{ uri, mimeType, text: html,
    _meta: { ui: { csp: { resourceDomains: [cdn], connectDomains: [] } },
      'openai/widgetCSP': { resource_domains: [cdn], connect_domains: [] } } }] }));
}

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Confirm practice attempt</title>
<style>body{font:1rem system-ui}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}fieldset{border:0;margin:0;padding:0}legend{padding:0;font-weight:600}.choices{display:flex;gap:.3em 1em;flex-wrap:wrap}button{appearance:none;background:none;border:0;padding:.3em 0;font:inherit;color:LinkText;text-decoration:underline;text-underline-offset:.16em;cursor:pointer}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}button:disabled{color:GrayText;cursor:default}</style>
<strong>Ready to save</strong><p id="summary"></p><details id="record"><summary>Full proposed record</summary><pre></pre></details><fieldset disabled><legend>Did the judge accept this submission?</legend>
<div class="choices"><button>Accepted — save &amp; continue</button><details id="other"><summary>Other verdict…</summary><button>Not accepted</button> <button>No verdict yet</button></details></div></fieldset>
<p role="status">If the choices are unavailable, reply in chat instead.</p>
<script type="module">
const { App } = await import('${cdn}/@modelcontextprotocol/ext-apps@1.7.5/app-with-deps');
const app = new App({name:'Algorithm verdict',version:'1.0.0'},{});
const controls = document.querySelector('fieldset'), status = document.querySelector('[role=status]');
let attempt;
app.ontoolresult = result => {
  if (attempt || result.isError || !result.structuredContent?.preview_id) return;
  attempt = result.structuredContent;
  document.querySelector('pre').textContent = attempt.id + ' · ' + attempt.attempt_id + '\\n' + attempt.preview;
  document.querySelector('#summary').textContent = [attempt.id, attempt.summary].filter(Boolean).join(' · ');
  document.querySelector('#record').open = !attempt.summary;
  if (attempt.accepted_reported) {
    document.querySelector('legend').textContent = 'Judge verdict: Accepted (learner-reported)';
    document.querySelector('button').textContent = 'Save & continue';
    document.querySelector('#other').hidden = true;
  }
  controls.disabled = false;
};
const replies = ['The judge accepted this exact submission. Save the attempt as previewed.', 'The judge did not accept this submission. Do not save yet.', 'I have no judge verdict yet. Do not save.'];
document.querySelectorAll('button').forEach((button,i) => button.onclick = async () => {
  if (!attempt || controls.disabled) return;
  controls.disabled = true;
  try {
    const sent = await app.sendMessage({role:'user',content:[{type:'text',text:attempt.id + ', attempt ' + attempt.attempt_id + ', preview ' + attempt.preview_id + ': ' + (i === 0 && attempt.accepted_reported ? 'Save this attempt as previewed and continue.' : replies[i])}]});
    if (sent.isError) throw Error();
    status.textContent = 'Response sent to chat.';
  } catch { controls.disabled = false; status.textContent = 'Could not send. Try again or reply in chat.'; }
});
await app.connect();
</script></html>`;
