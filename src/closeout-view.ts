/**
 * The closeout card's own code, served inside the widget page. It shows the stored preview, asks the server
 * to save it file by file and never decides what is saved: every state comes from the server's answers.
 */
export const closeoutScript = String.raw`
const ICONS = {
  ok:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','m5.4 8.2 1.8 1.8 3.4-3.8'], no:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','m6 6 4 4m0-4-4 4'],
  part:['M8 2.2 14.3 13H1.7z','M8 6.5v3M8 11.2v.1'], wait:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','M8 4.8V8l2.2 1.4'],
  none:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','M5.4 8h5.2'], file:['M4 1.8h5L12.5 5v9.2H4z','M9 1.8V5h3.5'],
  spin:['M8 1.8A6.2 6.2 0 1 1 1.8 8'], todo:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8'], book:['M2.5 3h4L8 4.2 9.5 3h4v9.5h-4L8 13.7l-1.5-1.2h-4z','M8 4.2v9.5'],
};
const RESULTS = { mastered:['ok','t-good','Mastered'], partial:['part','t-warn','Partial'], weak:['no','t-bad','Weak'], not_assessed:['none','t-idle','Not assessed'] };
const HEADINGS = { pass:['good','ok','PASS'], fail:['bad','no','FAIL'], learned:['info','book','LEARNED'], not_graded:['idle','none','NOT GRADED'], pending:['warn','wait','PASS once Accepted'], recorded:['info','ok','RECORDED'] };
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

/** Text always goes in as text, so nothing from a note or the chat can become markup. */
function el(tag, attributes, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'onclick' || name === 'ontoggle') node[name] = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}
function icon(name, tone) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'i ' + (tone ?? '')); svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) { const path = document.createElementNS(ns, 'path'); path.setAttribute('d', d); svg.append(path); }
  return svg;
}
function day(iso) { const [y, m, d] = iso.split('-').map(Number); return d + ' ' + MONTHS[m - 1] + ' ' + y; }
function distance(iso) {
  const [y, m, d] = iso.split('-').map(Number), now = new Date();
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  return days === 0 ? ', today' : days === 1 ? ', tomorrow' : days > 1 ? ', in ' + days + ' days' : '';
}
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

/** The Markdown a closing message uses. Anything else stays visible as plain text. */
function inline(text, open) {
  const parts = [], pattern = /${'`'}([^${'`'}]+)${'`'}|\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<>)\]]+)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(last, match.index));
    if (match[1] !== undefined) parts.push(el('code', null, match[1]));
    else if (match[2] !== undefined) parts.push(el('b', null, match[2]));
    else { const url = match[4] ?? match[5]; parts.push(el('a', { href:url, rel:'noreferrer', onclick:event => { event.preventDefault(); open(url); } }, match[3] ?? url)); }
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}
function markdown(source, open) {
  const lines = source.split(/\r?\n/), blocks = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i], fence = /^\s*(${'`'}{3,}|~{3,})/.exec(line);
    if (!line.trim()) { i++; continue; }
    if (fence) {
      const code = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++; blocks.push(el('pre', { tabindex:'0' }, el('code', null, code.join('\n')))); continue;
    }
    const take = test => { const taken = []; while (i < lines.length && test.test(lines[i])) taken.push(lines[i++]); return taken; };
    if (/^\s*\|/.test(line)) {
      const rows = take(/^\s*\|/).map(row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()));
      const ruled = rows[1]?.every(cell => /^:?-+:?$/.test(cell));
      blocks.push(el('table', null, ruled && el('thead', null, el('tr', null, rows[0].map(cell => el('th', { scope:'col' }, inline(cell, open))))),
        el('tbody', null, (ruled ? rows.slice(2) : rows).map(row => el('tr', null, row.map(cell => el('td', null, inline(cell, open)))))))); continue;
    }
    if (/^\s*[-*] /.test(line)) { blocks.push(el('ul', { class:'dots' }, take(/^\s*[-*] /).map(item => el('li', null, inline(item.replace(/^\s*[-*] /, ''), open))))); continue; }
    if (/^\s*\d+[.)] /.test(line)) { blocks.push(el('ol', null, take(/^\s*\d+[.)] /).map(item => el('li', null, inline(item.replace(/^\s*\d+[.)] /, ''), open))))); continue; }
    const heading = /^#{1,6} (.*)$/.exec(line);
    if (heading) { blocks.push(el('p', null, el('b', null, inline(heading[1], open)))); i++; continue; }
    const paragraph = [lines[i++]];
    while (i < lines.length && lines[i].trim() && !/^\s*(${'`'}{3,}|~{3,}|\||[-*] |\d+[.)] |#{1,6} )/.test(lines[i])) paragraph.push(lines[i++]);
    blocks.push(el('p', null, inline(paragraph.join(' '), open)));
  }
  return blocks;
}

const FAILURES = {
  timeout:'No answer in time. Try again checks it first.', note_unavailable:'The file could not be read or written.', closeout_busy:'Another save is running.',
  revision_conflict:'This file changed after the preview was made. Your edit there is untouched.', canvas_review_superseded:'The canvas was reviewed again after the preview was made.',
  authentication_required:'Sign in to the workspace connector again, then try again.', connection:'The card could not reach the server.',
};

async function startCloseout(App) {
  const root = document.documentElement, card = document.querySelector('#card'), live = document.querySelector('#live');
  const app = new App({ name:'Practice closeout', version:'1.0.0' }, { availableDisplayModes:['inline', 'fullscreen'] });
  let data, status, busy = false, checking = true, opened = false, dismissed = false, disputing = false, said = '', limit = null, settle, checked = 0;
  const unfolded = new Set();

  // Host context: theme, style tokens, safe areas and size.
  function applyHost() {
    const host = app.getHostContext() ?? {};
    if (host.theme === 'light' || host.theme === 'dark') root.dataset.theme = host.theme;
    for (const [name, value] of Object.entries(host.styles?.variables ?? {})) if (name.startsWith('--') && value) root.style.setProperty(name, value);
    if (host.styles?.css?.fonts && !document.querySelector('#host-fonts')) document.head.append(el('style', { id:'host-fonts' }, host.styles.css.fonts));
    const safe = host.safeAreaInsets ?? {};
    document.body.style.padding = ['top', 'right', 'bottom', 'left'].map(side => (Number(safe[side]) || 0) + 'px').join(' ');
  }
  const expanded = () => app.getHostContext()?.displayMode === 'fullscreen';
  /** The height the card may use, or Infinity when nothing limits it. */
  function room() {
    const size = app.getHostContext()?.containerDimensions ?? {}, safe = app.getHostContext()?.safeAreaInsets ?? {};
    const inset = (Number(safe.top) || 0) + (Number(safe.bottom) || 0);
    const host = expanded() ? window.innerHeight : size.height ?? size.maxHeight;
    return Math.min(host > 0 ? host : Infinity, limit ?? Infinity) - inset;
  }

  const open = url => { app.openLink({ url }).catch(() => {}); };
  const button = (key, label, onclick, { kind = '', off = false } = {}) =>
    el('button', { type:'button', class:kind, 'data-key':key, 'aria-disabled':off ? 'true' : undefined, onclick:off ? undefined : onclick }, label);
  const message = (tone, name, title, text) => el('p', { class:'msg ' + tone },
    icon(name, { bad:'t-bad', warn:'t-warn', info:'t-info' }[tone] ?? 't-good'), el('span', null, el('b', null, title), text));
  const more = (key, title, content) => el('details', { 'data-key':key, open:unfolded.has(key), ontoggle:event => {
    if (event.target.open === unfolded.has(key)) return;
    if (event.target.open) unfolded.add(key); else unfolded.delete(key);
    layout();
  } }, el('summary', { 'data-key':key + '-summary' }, title), el('div', null, content));

  function header() {
    const { card:view } = data, result = status.result, saved = status.state === 'saved';
    let kind = view.heading;
    if (saved && kind === 'pending') kind = result && !result.passed ? 'fail' : 'pass';
    // Recorded in chat while this card still waited for the verdict: only the record knows the result.
    const settled = kind === 'pending' && status.recorded;
    if (settled) kind = 'recorded';
    const [tone, name, word] = HEADINGS[kind], { state } = view.schedule;
    const next = saved && result ? result.next_review : view.schedule.next_review;
    let line;
    if (['closed', 'replaced', 'expired', 'outdated'].includes(status.state) && !status.recorded) line = 'Not recorded from this card';
    else if (settled) line = 'The result and next review date are in the review record';
    else if (state === 'archived') line = 'Archived, not scheduled';
    else if (state === 'unchanged') line = next ? 'Next review unchanged: ' + day(next) : 'Next review unchanged: none is scheduled';
    else if (saved && result ? result.status === 'archived' : state === 'archives') line = saved ? 'Archived: every review is passed' : 'This pass archives it: every review is passed';
    else if (view.heading === 'pending' && !saved) line = 'Next review ' + day(next) + ' if the judge accepts it';
    else if (!status.recorded && (status.saved.length || status.failed)) line = 'Not recorded yet. Next review will be ' + day(next);
    else line = 'Next review ' + day(next) + distance(next);
    return el('header', { class:'head' }, el('span', { class:'badge ' + tone }, icon(name), word), el('h2', null, view.title), el('p', { class:'next' }, line));
  }
  function table() {
    const { card:view } = data, column = view.domain === 'sd-blocks' ? 'Point' : view.domain === 'system-design' ? 'Objective' : 'Check';
    return [view.result_line && el('p', null, inline(view.result_line, open)), picking() && el('p', { class:'msg info' }, icon('part', 't-info'), 'Choose the check to dispute. The chat judges only that one again.'),
      view.results.length > 0 && el('table', null,
      el('thead', null, el('tr', null, el('th', { scope:'col' }, column), el('th', { scope:'col', class:'res' }, 'Result'))),
      el('tbody', null, view.results.flatMap(row => [el('tr', null, el('td', null, inline(row.name, open), row.mark && [' ', el('span', { class:'now' }, row.mark)], row.note && el('span', { class:'note' }, inline(row.note, open))), el('td', { class:'res' }, verdict(row.result))),
        row.checks && el('tr', { class:'sub' }, el('td', { colspan:'2' }, checks(row)))]))),
      view.notice && el('p', { class:'next' }, view.notice)];
  }
  const picking = () => disputing && !busy && status.state === 'ready' && !status.failed && !status.recorded;
  /** Every fixed check of one point: what it asks, yes or no, and the evidence. */
  function checks(row) {
    return el('ul', { class:'checks', 'aria-label':'Checks of ' + row.name }, row.checks.map(check => el('li', null, icon(check.met ? 'ok' : 'no', check.met ? 't-good' : 't-bad'),
      el('div', null, el('span', null, inline(check.text, open)), check.mark && [' ', el('span', { class:'now' }, check.mark)],
        el('span', { class:'note' }, el('b', null, check.met ? 'Yes' : 'No'), ' · ', inline(check.evidence, open))),
      picking() && button('dispute-' + row.id + '-' + check.id, el('span', null, 'Dispute', el('span', { class:'hidden' }, ' ' + check.text)), () => { disputing = false; tell(asks.dispute(row, check)); }, { kind:'small' }))));
  }
  function verdict(result) { const [name, tone, word] = RESULTS[result]; return el('span', null, icon(name, tone), word); }
  function criteria() {
    const { card:view } = data;
    const waiting = view.heading === 'pending' && status.state !== 'saved' && !status.recorded;
    return [(view.criteria.length > 0 || waiting) && el('ul', { class:'crit', 'aria-label':'Pass criteria' }, view.criteria.map(({ text, met }) =>
      el('li', null, met !== null && icon(met ? 'ok' : 'no', met ? 't-good' : 't-bad'), el('span', null, met !== null && el('span', { class:'hidden' }, met ? 'Met: ' : 'Not met: '), inline(text, open)))),
    waiting && el('li', null, icon('wait', 't-warn'), el('span', null, status.state === 'closed' ? 'Not accepted by the judge' : 'Accepted by the judge: not reported yet')))];
  }
  function fixes() {
    const list = data.card.fix_next_time;
    return list.length > 0 && el('section', null, el('h3', null, 'Fix next time'), el('ul', { class:'dots' }, list.map(fix => el('li', null, inline(fix, open)))));
  }
  const solutionVisible = () => { const solution = data.card.best_solution; return solution && (solution.show === 'now' || (solution.show === 'on_request' && opened) || (solution.show === 'after_save' && status.state === 'saved')); };
  function solution(folded) {
    if (!solutionVisible()) return null;
    const content = markdown(data.card.best_solution.markdown, open);
    return folded ? more('solution', 'Best solution', el('div', { class:'sol' }, content)) : el('section', { class:'sol' }, el('h3', null, 'Best solution'), content);
  }
  function files() {
    const { card:view } = data;
    // Nothing can be saved from this card any more, so it must not list files as if it could.
    if (['closed', 'replaced', 'expired'].includes(status.state) && !status.saved.length) return null;
    if (!view.files.length) return view.buttons.finish && el('p', { class:'next' }, 'No canvas is available, so there is nothing to save.');
    const started = busy || status.saved.length > 0 || status.failed, next = view.files.find(file => !status.saved.includes(file.key))?.key;
    return el('section', null, el('h3', null, busy ? 'Saving' : status.state === 'saved' ? 'Saved' : started ? 'Files' : 'To save'),
      el('ul', { class:'files' }, view.files.map(file => {
        let look = ['file', 't-idle', file.change === 'new' ? 'New' : 'Updated'], why;
        if (status.saved.includes(file.key) || (file.key === 'record' && status.recorded)) look = ['ok', 't-good', 'Saved'];
        else if (busy) look = file.key === next ? ['spin', 'spin t-info', 'Saving'] : ['todo', 't-idle', 'Waiting'];
        else if (status.failed?.key === file.key) {
          const unsure = status.failed.code === 'timeout' || status.failed.code === 'connection';
          look = [unsure ? 'wait' : 'no', 't-bad', unsure ? 'Not confirmed' : 'Not saved'];
          why = FAILURES[status.failed.code] ?? 'The server refused it: ' + status.failed.code.replaceAll('_', ' ') + '.';
        } else if (started) look = ['todo', 't-idle', 'Not saved'];
        return el('li', null, icon(look[0], look[1]), el('span', null, file.label, why && el('span', { class:'why' }, why)), el('span', { class:'st' }, look[2]));
      })), view.canvas_unavailable && view.files.length > 0 && el('p', { class:'said' }, 'Record only, no canvas.'));
  }
  function coverage() {
    const found = status.result?.coverage;
    if (!found) return null;
    if (found.status !== 'ready') return found.reason === 'problem_not_named' ? null : el('p', { class:'next' }, 'The coverage table is not available now. The round is saved.');
    const column = { points:'Point', deep_dives:'Deep dive', core_blocks:'Block' };
    return found.tables.filter(part => part.total > 0).map(part => el('section', null,
      el('div', { class:'cap' }, el('h3', null, capital(part.title)), el('span', null, part.covered + '/' + part.total + ' covered')),
      el('table', null, el('thead', null, el('tr', null, el('th', { scope:'col' }, column[part.kind] ?? 'Item'), el('th', { scope:'col', class:'num' }, 'Examined'), el('th', { scope:'col', class:'res' }, 'Last result'))),
        el('tbody', null, part.rows.map(row => el('tr', null, el('td', { class:row.examined ? undefined : 'never' }, capital(row.name), row.this_round && ' ', row.this_round && el('span', { class:'now' }, 'this round')),
          el('td', { class:'num' }, String(row.examined)), el('td', { class:'res' }, row.last_result ? verdict(row.last_result) : el('span', { class:'never' }, '-'))))))));
  }
  function banner() {
    const { card:view } = data, count = status.saved.length + ' of ' + view.files.length + ' saved. ';
    if (dismissed) return message('info', 'none', 'Finished without saving.', 'The next review stays as it is.');
    if (busy) return null;
    if (status.state === 'saved') {
      const result = status.result, moved = (status.block_signals ?? []).filter(signal => signal.result === 'pulled_forward' || signal.result === 'reactivated').map(signal => capital(signal.block.replaceAll('-', ' ')));
      const recorded = result && view.heading !== 'learned' ? 'Recorded as round ' + result.round + ' on ' + day(result.completed_on) + '.' : view.heading === 'not_graded' ? 'The round is not graded and the schedule is unchanged.' : '';
      return message('', 'ok', 'Everything is saved.', [recorded, moved.length > 0 && ' SD Blocks review brought forward: ' + moved.join(', ') + '.']);
    }
    if (status.state === 'closed') return message('warn', 'none', 'Not accepted, so nothing was saved.', 'The attempt stays open. Go on in the chat.');
    if (status.state === 'replaced') return message('warn', 'part', 'There is a newer preview of this result.', 'Use the latest card in the chat.');
    if (status.state === 'expired') return message('warn', 'wait', 'This preview is more than 7 days old.', 'Nothing was saved. The chat can make a new one with the same date.');
    if (status.state === 'outdated') return message('warn', 'part', 'The schedule changed after this preview was made.', 'The result or date would be different now, so the review was not recorded. The chat has to update the preview first.');
    if (status.failed) return message('bad', 'no', count + (status.recorded ? 'The review is recorded.' : view.files.some(file => file.key === 'record') ? 'The review is not recorded yet.' : ''),
      status.failed.retry ? 'Try again saves only what is missing' + (view.completed_on ? ' and keeps the date ' + day(view.completed_on) + '.' : '.') : 'The chat has to update the preview first.');
    if (status.state === 'partial') return message('warn', 'part', count, 'Saving stopped before the end. Continue saving writes only what is missing.');
    if (status.recorded) return message('info', 'ok', 'This round is already recorded.', 'Saving here writes only the files that are missing.');
    return null;
  }

  const name = () => '"' + data.card.title.replace(/\s+/g, ' ') + '"';
  const ids = () => ' (item ' + data.card.item_id + ', attempt ' + data.card.attempt_id + ')';
  function doneMessage() {
    const { card:view } = data, result = status.result;
    if (view.heading === 'not_graded') return 'The canvas of ' + name() + ' is saved and the round is not graded. Finish here.' + ids();
    if (!result) return 'The files of ' + name() + ' are saved. ' + (view.continues ? 'Continue with the next due review.' : 'Finish here.') + ids();
    const expected = result.status === 'archived' ? 'It is archived, so it is no longer in the queue.' : 'Its next review is ' + result.next_review + '.';
    return name() + ' is saved from the card. ' + expected + ' Check this with practice_reviews, then ' + (view.continues ? 'continue with the next due review.' : 'finish here.') + ids();
  }
  const asks = {
    reflection:() => 'Ask me one reflection question about ' + name() + ', then show the updated result card.' + ids(),
    changes:() => 'I want to change the result of ' + name() + ' before saving. Ask me what to change, then show the updated result card.' + ids(),
    dispute:(row, check) => 'I dispute one check of ' + name() + ', point "' + row.name + '": "' + check.text + '". Ask me why if I have not said it. Then judge only this check again from my canvas and answers, and show the updated result card with the same date.'
      + ' (item ' + data.card.item_id + ', attempt ' + data.card.attempt_id + ', point ' + row.id + ', check ' + check.id + ')',
    update:() => 'Update the result card of ' + name() + ': read the files again and make a new preview with the same attempt and date. Keep what is already saved.' + ids(),
    rejected:() => 'The judge did not accept my solution for ' + name() + ', and nothing was saved. Ask me for the failing case and go on with the same attempt.' + ids(),
    finish:() => 'Finish ' + name() + ' without saving anything.' + ids(),
  };
  /** The answer cannot tell whether the learner agreed, so the button always stays. */
  async function tell(text) {
    try {
      const sent = await app.sendMessage({ role:'user', content:[{ type:'text', text }], _meta:{ 'openai/message':{ target:'active', send:true } } });
      if (sent?.isError) throw Error('refused');
      said = 'Sent to the chat. If nothing happens, allow or send the message there.';
    } catch { said = 'The chat did not take the message. You can write it yourself: ' + text; }
    layout(); announce(said);
  }
  function announce(text) { live.textContent = text; }

  async function call(tool, input) {
    const answer = await app.callServerTool({ name:tool, arguments:input });
    if (answer.isError) throw Error(String(answer.content?.[0]?.text ?? 'note_unavailable').split(':')[0]);
    if (!answer.structuredContent?.state) throw Error('note_unavailable');
    return answer.structuredContent;
  }
  const id = () => opened && data.solution_preview_id ? data.solution_preview_id : data.preview_id;

  async function save(answer) {
    if (busy || checking) return;
    busy = true; said = ''; delete status.failed; layout(); announce('Saving');
    // One file per request. The server says what is left, so a stopped save goes on where it ended.
    for (let turn = 0; turn <= data.card.files.length; turn++) {
      try { status = await call('practice_closeout_commit', { preview_id:id(), ...(answer ? { verdict:answer } : {}) }); } catch (error) {
        const code = /^[a-z_]+$/.test(error.message) ? error.message : 'connection';
        if (code === 'attempt_already_recorded') { status = { ...status, recorded:true }; break; }
        status = { ...status, failed:{ key:data.card.files.find(file => !status.saved.includes(file.key))?.key, code, retry:true } };
      }
      if (status.failed || status.state !== 'partial') break;
      layout();
    }
    if (status.state === 'saved' && !status.failed && !status.result) await refresh();
    busy = false; layout();
    announce(status.state === 'saved' ? 'Everything is saved.' : status.failed ? status.saved.length + ' of ' + data.card.files.length + ' files are saved. Saving stopped.' : 'Nothing more was saved.');
    if (status.state === 'saved') await tell(doneMessage());
    if (status.state === 'closed') await tell(asks.rejected());
  }
  async function refresh() { try { status = await call('practice_closeout_status', { preview_id:id() }); checked = Date.now(); } catch { /* The last known state stays; every save is checked again. */ } }

  function actions() {
    const offered = data.card.buttons, unrecorded = !status.recorded, list = [], off = busy || checking;
    // What a recorded round no longer needs: a verdict, and a reflection its record cannot take any more.
    const buttons = { ...offered, reflection:offered.reflection && unrecorded, not_accepted:offered.not_accepted && unrecorded, save:offered.not_accepted && !unrecorded ? 'Save' : offered.save };
    const add = (...input) => list.push(button(...input));
    if (dismissed || status.state === 'replaced') return list;
    if (busy) add('main', 'Saving ' + Math.min(status.saved.length + 1, data.card.files.length) + ' of ' + data.card.files.length, undefined, { kind:'main', off:true });
    else if (status.state === 'saved') { add('main', 'Continue in chat', () => tell(doneMessage()), { kind:'main' }); return list; }
    else if (status.state === 'closed') { add('main', 'Continue in chat', () => tell(asks.rejected()), { kind:'main' }); return list; }
    else if (status.state === 'expired' || status.state === 'outdated' || (status.failed && !status.failed.retry)) { add('main', 'Update the preview in chat', () => tell(asks.update()), { kind:'main' }); return list; }
    else if (buttons.save) add('main', status.failed ? 'Try again' : status.state === 'partial' ? 'Continue saving' : buttons.save, () => save(buttons.not_accepted ? 'accepted' : undefined), { kind:'main', off });
    if (status.failed || status.state === 'partial') { if (!busy && buttons.changes) add('changes', 'Request changes', () => tell(asks.changes()), { kind:'wide' }); if (!busy) return list; }
    if (picking()) { add('undispute', 'Cancel dispute', () => { disputing = false; layout(); }, { kind:'wide' }); return list; }
    if (buttons.not_accepted) add('rejected', 'Not accepted', () => save('not_accepted'), { kind:'wide', off });
    if (buttons.show_solution && !opened) add('solution', 'Show best solution', () => {
      opened = true; layout(); announce('Best solution shown');
      if (app.getHostCapabilities()?.updateModelContext) app.updateModelContext({ content:[{ type:'text', text:'The learner opened the best solution of ' + name() + ' in the result card.' }] }).catch(() => {});
    }, { kind:'wide', off });
    if (buttons.reflection) add('reflection', 'Add a reflection', () => tell(asks.reflection()), { off });
    if (buttons.changes) add('changes', 'Request changes', () => tell(asks.changes()), { kind:buttons.reflection ? '' : 'wide', off });
    if (buttons.dispute && unrecorded) add('dispute', 'Dispute a check', () => { disputing = true; layout(); card.querySelector('.checks button')?.focus(); announce('Choose the check to dispute'); }, { kind:'wide', off });
    if (buttons.finish) add('finish', 'Finish without saving', () => { dismissed = true; tell(asks.finish()); }, { kind:buttons.save ? 'wide' : 'main', off });
    return list;
  }

  /** Builds the card: everything open, with a folded solution, or with the main button pinned below a scrolling part. */
  function build(mode, folded) {
    const settled = !busy && (status.state !== 'ready' || Boolean(status.failed)), all = actions(), saved = status.state === 'saved';
    const review = inTail => [...table(), ...criteria(), fixes(), solution(folded && !inTail)];
    const after = saved && data.card.best_solution?.show === 'after_save';
    const body = el('div', { class:'in' }, header(), banner(), ...(settled ? [saved ? coverage() : files(), after && solution(folded)] : [...review(false), files(),
      data.card.best_solution?.show === 'after_save' && el('p', { class:'next' }, 'The best solution appears here after the save.')]));
    const tail = settled && el('div', { class:'tail' }, more('review', saved ? 'Result and saved files' : solutionVisible() ? 'Result and best solution' : 'Result',
      [...table(), ...criteria(), fixes(), !after && solution(false), saved && files()]));
    const note = said && el('p', { class:'said' }, said);
    if (mode !== 'pinned') {
      card.className = 'card free'; card.style.removeProperty('--cap');
      card.replaceChildren(body, ...(all.length || note ? [el('div', { class:'foot' }, all.length > 0 && el('div', { class:'act' }, all), note)] : []), ...(tail ? [tail] : []));
      return;
    }
    const main = all.find(node => node.dataset.key === 'main') ?? all.find(node => node.classList.contains('main')), others = all.filter(node => node !== main);
    const scroll = el('div', { class:'scroll free', tabindex:'0', role:'region', 'aria-label':'Result details' }, body,
      (others.length > 0 || note) && el('div', { class:'foot' }, others.length > 0 && el('div', { class:'act' }, others), note), tail);
    // A phone gives up-and-down swipes to the chat, so reading on must not need them.
    const full = !expanded() && app.getHostContext()?.availableDisplayModes?.includes('fullscreen');
    const down = button('down', 'More', () => {
      const end = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4;
      scroll.scrollTo({ top:end ? 0 : scroll.scrollTop + Math.max(40, scroll.clientHeight - 40) });
    });
    scroll.onscroll = () => { down.textContent = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4 ? 'Top' : 'More'; };
    card.className = 'card pinned';
    card.replaceChildren(scroll, el('div', { class:'foot' }, el('div', { class:'act' }, main, full
      ? button('full', 'Full screen', () => app.requestDisplayMode({ mode:'fullscreen' }).catch(() => {})) : null, down)));
  }
  function layout() {
    if (!data) return;
    clearTimeout(settle);
    const focus = document.activeElement?.dataset?.key, offset = card.querySelector('.scroll')?.scrollTop ?? 0, height = room();
    build('free', false);
    if (card.offsetHeight > height) {
      const fold = !expanded();
      if (fold) build('free', true);
      if (card.offsetHeight > height) {
        build('pinned', fold);
        card.style.setProperty('--cap', Math.max(64, Math.floor(height)) + 'px');
        card.querySelector('.scroll').scrollTop = offset;
      }
    }
    if (focus) card.querySelector('[data-key="' + focus + '"]')?.focus({ preventScroll:true });
    // Some hosts cut the frame without saying so: once the size is settled, believe the frame.
    settle = setTimeout(() => {
      if (!expanded() && window.innerHeight >= 64 && root.scrollHeight > window.innerHeight + 2) { limit = window.innerHeight; layout(); }
    }, 700);
  }

  app.ontoolresult = async result => {
    if (data) return;
    const found = result.structuredContent;
    if (!found?.card) { card.replaceChildren(el('p', { class:'loading' }, 'There is no result to show here. The chat explains what is missing.')); return; }
    data = found; status = found.status; layout();
    // A reopened chat shows the first answer again, so ask what is saved by now.
    await refresh(); checking = false; layout();
  };
  let host = '';
  const resized = () => { applyHost(); const now = JSON.stringify([app.getHostContext()?.containerDimensions, app.getHostContext()?.displayMode]); if (now !== host) { host = now; limit = null; } layout(); };
  app.onhostcontextchanged = resized;
  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    const grown = limit !== null && window.innerHeight > limit + 2;
    if (grown) limit = null;
    if (grown || expanded() || window.innerWidth !== width) { width = window.innerWidth; layout(); }
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !data || busy || checking || Date.now() - checked < 10000) return;
    const failed = status.failed; await refresh(); if (busy) return;
    if (failed && (status.state === 'partial' || status.state === 'ready')) status.failed = failed;
    layout();
  });
  await app.connect();
  resized();
}
`;
