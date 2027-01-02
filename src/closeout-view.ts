/**
 * The closeout card's own code, served inside the widget page. It shows the stored preview, asks the server
 * to save it file by file and never decides what is saved: every state comes from the server's answers.
 */
export const closeoutScript = String.raw`
const ICONS = {
  ok:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','m5.4 8.2 1.8 1.8 3.4-3.8'], no:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','m6 6 4 4m0-4-4 4'],
  part:['M8 2.2 14.3 13H1.7z','M8 6.5v3M8 11.2v.1'], wait:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','M8 4.8V8l2.2 1.4'],
  none:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8','M5.4 8h5.2'], file:['M4 1.8h5L12.5 5v9.2H4z','M9 1.8V5h3.5'],
  spin:['M8 1.8A6.2 6.2 0 1 1 1.8 8'], todo:['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8'], book:['M2.5 3h4L8 4.2 9.5 3h4v9.5h-4L8 13.7l-1.5-1.2h-4z','M8 4.2v9.5'], down:['m4.5 6.5 3.5 3.5 3.5-3.5'],
};
const RESULTS = { mastered:['ok','t-good','Mastered'], partial:['part','t-warn','Partial'], weak:['no','t-bad','Weak'], not_assessed:['none','t-idle','Not assessed'] };
/** The same results on a card with mistake notes: [symbol, word]. */
const ANSWERS = { mastered:['right','Right'], partial:['partial','Partly right'], weak:['wrong','Wrong'] };
const SYMBOLS = { wrong:'M3 3l6 6M9 3l-6 6', partial:'M2.5 6h7', right:'M2.5 6.3l2.3 2.3 4.7-5' };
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
function drawing(className, size, paths) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', className); svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size); svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) { const path = document.createElementNS(ns, 'path'); path.setAttribute('d', d); svg.append(path); }
  return svg;
}
const icon = (name, tone) => drawing('i ' + (tone ?? ''), 16, ICONS[name]);
/** Right, partly right or wrong, as the Knowledge Map draws it. */
const symbol = name => drawing('a a-' + name, 12, [SYMBOLS[name]]);
const shortDay = iso => day(iso).replace(/ \d+$/, '');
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
  // How the message after the save went: undefined, 'sending', 'sent' or 'failed'.
  let delivery;
  let data, status, busy = false, checking = true, opened = false, dismissed = false, disputing = false, said = '', limit = null, settle, checked = 0, sending = 0;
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
  const fold = (key, title, content) => el('details', { 'data-key':key, open:unfolded.has(key), ontoggle:event => {
    if (event.target.open === unfolded.has(key)) return;
    if (event.target.open) unfolded.add(key); else unfolded.delete(key);
    layout();
  } }, el('summary', { 'data-key':key + '-summary' }, title), content);
  const more = (key, title, content) => fold(key, title, el('div', null, content));

  const unsaved = () => ['closed', 'replaced', 'expired', 'outdated'].includes(status.state) && !status.recorded;
  /** What the redo leaves, as it was confirmed or, once saved, as the record and the point stand now. */
  function redone() {
    const { redo, schedule } = data.card, now = status.state === 'saved' && status.result, missed = now && now.missed[0];
    if (!now) return { ...redo, next_review:schedule.next_review, unchanged:true };
    // A later round moved the block, so the line about the redo is not true any more.
    const { result, stage, next_review } = now.outcome, unchanged = stage === redo.stage && next_review === schedule.next_review;
    return { result, stage, next_review, unchanged, left:now.left, redo:missed?.redo, first:missed?.first };
  }
  function redoHeader() {
    const { result, redo, first, left, stage, next_review, unchanged } = redone(), [name, word] = ANSWERS[result], late = !status.recorded && (status.saved.length > 0 || status.failed);
    const point = result === 'mastered' ? 'Corrected, ' + (left ? left + (left === 1 ? ' redo' : ' redos') : 'no redo') + ' left' : redo ? 'Redo again on ' + day(redo) + (late ? '' : distance(redo)) : first && 'Asked first in the next round';
    const lines = unsaved() ? ['Not recorded from this card'] : [late ? 'Not recorded yet' + (result !== 'mastered' && point ? '. ' + point : '') : point,
      unchanged && 'Block unchanged: stage ' + stage + ', next review ' + day(next_review)];
    return el('header', { class:'head' }, el('div', null, el('h2', null, data.card.title), lines.map(line => line && el('p', { class:'next' }, line))),
      el('span', { class:'badge ' + (result === 'mastered' ? 'good' : 'a-' + name) }, result === 'mastered' ? icon('ok') : symbol(name), 'REDO \u00b7 ' + word.toUpperCase()));
  }
  function header() {
    if (data.card.redo) return redoHeader();
    const { card:view } = data, result = status.result, saved = status.state === 'saved';
    let kind = view.heading;
    if (saved && kind === 'pending') kind = result && !result.passed ? 'fail' : 'pass';
    // Recorded in chat while this card still waited for the verdict: only the record knows the result.
    const settled = kind === 'pending' && status.recorded;
    if (settled) kind = 'recorded';
    const [tone, name, word] = HEADINGS[kind], { state } = view.schedule;
    const next = saved && result ? result.next_review : view.schedule.next_review;
    let line, note = view.schedule.note;
    // It explains this pass, so it goes once a later round decides where the item stands.
    if (saved && !(result?.passed && result.round === result.review_count)) note = undefined;
    if (unsaved()) { line = 'Not recorded from this card'; note = undefined; }
    else if (settled) { line = 'The result and next review date are in the review record'; note = undefined; }
    else if (state === 'archived') line = 'Archived, not scheduled';
    else if (state === 'unchanged') line = next ? 'Next review unchanged: ' + day(next) : 'Next review unchanged: none is scheduled';
    else if (saved && result ? result.status === 'archived' : state === 'archives') line = saved ? 'Archived: every review is passed' : 'This pass archives it: every review is passed';
    else if (view.heading === 'pending' && !saved) line = 'Next review ' + day(next) + ' if the judge accepts it';
    else if (!status.recorded && (status.saved.length || status.failed)) line = 'Not recorded yet. Next review will be ' + day(next);
    else line = 'Next review ' + day(next) + distance(next);
    return el('header', { class:'head' }, el('div', null, el('h2', null, view.title), el('p', { class:'next' }, line), note && el('p', { class:'next' }, note)), el('span', { class:'badge ' + tone }, icon(name), word));
  }
  function table() {
    const { card:view } = data, column = view.domain === 'sd-blocks' ? 'Point' : view.domain === 'system-design' ? 'Objective' : 'Check';
    return [view.result_line && el('p', null, inline(view.result_line, open)), !view.mistake_notes && choose(),
      view.results.length > 0 && el('table', null,
      el('thead', null, el('tr', null, el('th', { scope:'col' }, column), el('th', { scope:'col', class:'res' }, 'Result'))),
      el('tbody', null, view.results.flatMap(row => [el('tr', null, el('td', null, inline(row.name, open), row.mark && [' ', el('span', { class:'now' }, row.mark)], row.note && el('span', { class:'note' }, inline(row.note, open))), el('td', { class:'res' }, verdict(view.redo ? redone().result : row.result))),
        view.mistake_notes ? row.mistake && !status.mistakes_differ && el('tr', { class:'sub' }, el('td', { colspan:'2' }, mistake(row)))
          : row.checks && el('tr', { class:'sub' }, el('td', { colspan:'2' }, checks(row)))]))),
      view.notice && el('p', { class:'next' }, view.notice)];
  }
  const picking = () => disputing && !busy && status.state === 'ready' && !status.failed && !status.recorded;
  const choose = () => picking() && el('p', { class:'msg info' }, icon('part', 't-info'), 'Choose the check to dispute. The chat judges only that one again.');
  /** What to keep from a missed point, and when it is asked again. How it was answered and what is right open below. */
  function mistake({ id, result, mistake:{ note, redo, first } }) {
    const when = (redo || first) && el('span', { class:'when' }, redo ? 'redo on ' + shortDay(redo) : 'asked first next time'), box = { class:'miss a-' + ANSWERS[result][0] };
    if (!note) return el('div', box, el('p', { class:'next' }, 'No note was written.'), when && el('p', null, when));
    return el('div', box, el('p', { class:'key' }, inline(note.remember, open)), el('p', null, el('span', { class:'lab' }, 'The gap:'), ' ', inline(note.gap, open)),
      fold('note-' + id, [when || el('span'), el('span', { class:'open' }, el('span', null, 'Full note'), icon('down'))],
        el('dl', null, el('dt', null, 'Your answer'), el('dd', null, inline(note.answered, open)), el('dt', null, 'What is right'), el('dd', null, inline(note.right, open)))));
  }
  /** Every fixed check as one fold, and the best solution under it. */
  function folds(inTail) {
    const rows = data.card.results.filter(row => row.checks), count = rows.reduce((sum, row) => sum + row.checks.length, 0);
    const parts = [count > 0 && more('checks', 'The ' + count + (count === 1 ? ' check' : ' checks'), rows.map(row => el('div', null, el('h4', { class:'point' }, inline(row.name, open)), checks(row)))), !inTail && solution(true)].filter(Boolean);
    return [count > 0 && choose(), parts.length > 0 && el('div', { class:'folds' }, parts), inTail && solution(false)];
  }
  /** Every fixed check of one point: what it asks, yes or no, and the evidence. */
  function checks(row) {
    return el('ul', { class:'checks', 'aria-label':'Checks of ' + row.name }, row.checks.map(check => el('li', null, icon(check.met ? 'ok' : 'no', check.met ? 't-good' : 't-bad'),
      el('div', null, el('span', null, inline(check.text, open)), check.mark && [' ', el('span', { class:'now' }, check.mark)],
        el('span', { class:'note' }, el('b', null, check.met ? 'Yes' : 'No'), ' · ', inline(check.evidence, open))),
      picking() && button('dispute-' + row.id + '-' + check.id, el('span', null, 'Dispute', el('span', { class:'hidden' }, ' ' + check.text)), () => { disputing = false; tell(asks.dispute(row, check)); }, { kind:'small' }))));
  }
  function verdict(result) {
    const answer = data.card.mistake_notes && ANSWERS[result];
    if (answer) return el('span', { class:'answer a-' + answer[0] }, symbol(answer[0]), answer[1]);
    const [name, tone, word] = RESULTS[result]; return el('span', null, icon(name, tone), word);
  }
  const MARKS = { time:'wait', recorded:'none' };
  function criteria() {
    const { card:view } = data;
    const waiting = view.heading === 'pending' && status.state !== 'saved' && !status.recorded;
    return [(view.criteria.length > 0 || waiting) && el('ul', { class:'crit', 'aria-label':'Pass criteria' }, view.criteria.map(({ text, met, mark }) =>
      el('li', null, mark ? icon(MARKS[mark], 't-idle') : met !== null && icon(met ? 'ok' : 'no', met ? 't-good' : 't-bad'), el('span', null, met !== null && !mark && el('span', { class:'hidden' }, met ? 'Met: ' : 'Not met: '), inline(text, open)))),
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
  /** Nothing can be saved from this card any more, so it must not list what it would save as if it could. */
  const ended = () => ['closed', 'replaced', 'expired'].includes(status.state) && !status.saved.length;
  /** The learner's own words as the record holds them: plain text, line for line. */
  function reflection() {
    const words = data.card.reflection;
    return words && !ended() && !status.reflection_differs && el('section', null, el('h3', null, 'Your reflection'), el('p', { class:'words' }, words));
  }
  function files() {
    const { card:view } = data;
    if (ended()) return null;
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
        } else if (started || (view.redo && status.state === 'outdated')) look = ['todo', 't-idle', 'Not saved'];
        return el('li', null, icon(look[0], look[1]), el('span', null, file.key === 'record' && (status.reflection_differs || status.mistakes_differ) ? 'Review record' : file.label, why && el('span', { class:'why' }, why)), el('span', { class:'st' }, look[2]));
      })), view.canvas_unavailable && view.files.length > 0 && el('p', { class:'said' }, 'Record only, no canvas.'));
  }
  /** What the next pass does, by the server's own rule. */
  const PASSES = { repeats:' A pass repeats it once, and the pass after that archives the item.', archives:' A pass archives the item.', stays:' A pass repeats it.' };
  const days = count => count + (count === 1 ? ' day' : ' days');
  /** The schedule's steps: those passed, the one the item is at, and what is still to come. */
  function progress() {
    const found = status.progress;
    if (!found?.steps?.length) return null;
    const { steps, stage, archived, retry, placed } = found, finished = archived && stage === steps.length, next = steps[stage], notes = [], step = number => 'the ' + steps[number - 1] + '\u2011day step';
    const look = number => finished || (number < stage && !placed) ? 'done' : number < stage ? 'skip' : number === stage && !archived ? retry ? 'here retry' : 'here' : '';
    if (retry) notes.push((stage ? 'Now at ' + step(stage) + '.' : 'Now before the first step.') + (next ? ' A pass moves on to ' + step(stage + 1) + '.' : PASSES[found.next_pass] ?? ''));
    if (placed && stage > 1) notes.push('Placed at ' + step(stage) + '. The steps before it are skipped.');
    if (status.result && status.result.review_count > status.result.round) notes.push('Later rounds are saved too. This is where the item stands now.');
    const place = finished ? 'all ' + steps.length + ' steps passed' : archived ? 'archived' : stage ? 'at step ' + stage + ' of ' + steps.length + ', ' + days(steps[stage - 1]) : 'before step 1 of ' + steps.length;
    // More steps than fit side by side are named instead of drawn.
    return el('div', { class:'progress' }, steps.length > 8 ? el('p', { class:'next' }, 'Review progress: ' + place) :
      el('div', { class:'path', role:'img', 'aria-label':'Review progress: ' + place + (retry ? ', to be repeated' : '') + '. Steps: ' + steps.map(days).join(', ') + '.' },
        steps.map((count, index) => el('div', { class:look(index + 1) }, days(count)))), notes.length > 0 && el('p', { class:'next' }, notes.join(' ')));
  }
  const times = count => [el('span', { 'aria-hidden':'true' }, count + '×'), el('span', { class:'hidden' }, count === 1 ? 'once' : count + ' times')];
  /** The same rows on a card with mistake notes, which always names the result. */
  function answered(row) {
    const [name, word] = ANSWERS[row.last_result];
    return el('li', null, symbol(name), el('span', { class:'name' }, row.label), el('span', { class:'told' }, el('span', { class:'word' }, word), row.examined > 0 && el('span', { class:'then' }, 'asked ', times(row.examined))));
  }
  /** One point this round examined: its result, which the icon alone shows beside the count of a mastered one, and how often it was asked. */
  function examined(row) {
    if (data.card.mistake_notes && ANSWERS[row.last_result]) return answered(row);
    const [name, tone, word] = RESULTS[row.last_result] ?? ['todo', 't-idle', 'Not asked yet'], mastered = row.last_result === 'mastered' && row.examined > 0;
    return el('li', null, icon(name, tone), el('span', { class:'name' }, row.label), el('span', { class:'told' }, el('span', { class:mastered ? 'hidden' : 'word' }, word), row.examined > 0 && el('span', { class:mastered ? undefined : 'then' }, 'asked ', times(row.examined))));
  }
  /** One point of another round, as a label. */
  function chip(row) {
    const answer = data.card.mistake_notes && ANSWERS[row.last_result];
    const [name, tone, word] = RESULTS[row.last_result] ?? ['todo', 't-idle dashed', 'not asked yet'], plain = !row.last_result || row.last_result === 'mastered';
    return el('li', null, answer ? symbol(answer[0]) : icon(name, tone), el('span', { class:'name' }, row.label), el('span', { class:'told' }, el('span', { class:plain ? 'hidden' : 'word' }, answer ? answer[1] : word),
      row.examined ? el('span', { class:plain ? undefined : 'then' }, el('span', { class:'hidden' }, 'asked '), times(row.examined)) : el('span', { 'aria-hidden':'true' }, 'new')));
  }
  const KINDS = { points:'points', deep_dives:'deep dives', core_blocks:'core blocks' };
  const ORDER = ['weak', 'partial', null, 'mastered'];
  /** What this round examined, then everything else the saved rounds can examine. */
  function coverage() {
    // A redo examines one point and says nothing about the others.
    if (data.card.redo) return [el('section', null, el('h3', null, 'This redo'), el('ul', { class:'round', role:'list' }, data.card.results.map(row => answered({ label:inline(row.name, open), last_result:redone().result, examined:0 }))))];
    const found = status.result?.coverage;
    const parts = (found?.status === 'ready' ? found.tables : []).filter(part => part.total > 0).map(part => {
      const rows = part.rows.map(row => ({ ...row, last_result:row.last_result ?? null, label:capital(row.name) })), kind = KINDS[part.kind] ?? part.title;
      return { kind, now:rows.filter(row => row.this_round), others:rows.filter(row => !row.this_round).sort((a, b) => ORDER.indexOf(a.last_result) - ORDER.indexOf(b.last_result)),
        score:el('span', null, rows.filter(row => row.last_result === 'mastered').length + ' of ' + part.total + (data.card.mistake_notes ? ' right' : ' mastered')) };
    });
    const now = parts.filter(part => part.now.length > 0), others = parts.filter(part => part.others.length > 0), rows = part => el('ul', { class:'round', role:'list' }, part.now.map(examined));
    // Without coverage of this round, the results the card showed before the save still say what it examined.
    if (!now.length && data.card.results.length) now.push({ now:data.card.results.map(row => ({ label:inline(row.name, open), last_result:row.result, examined:0 })) });
    const labelled = now.length > 1 || (now[0]?.kind && now[0].kind !== KINDS.points), score = part => part.others?.length === 0 && part.score;
    return [now.length > 0 && el('section', null, el('div', { class:'cap' }, el('h3', null, 'This round'), !labelled && score(now[0])),
      labelled ? el('div', { class:'kinds' }, now.map(part => el('div', null, el('div', { class:'cap kind' }, el('h4', null, capital(part.kind)), score(part)), rows(part)))) : rows(now[0])),
    ...others.map(part => el('section', null, el('div', { class:'cap' }, el('h3', null, part.now.length ? 'Other ' + part.kind : capital(part.kind)), part.score), el('ul', { class:'chips', role:'list' }, part.others.map(chip)))),
    found && found.status !== 'ready' && found.reason !== 'problem_not_named' && el('p', { class:'next' }, 'The coverage is not available now. The round is saved.'), signals()];
  }
  /** What the round did to other reviews. */
  function signals() {
    const moved = (status.block_signals ?? []).filter(signal => signal.result === 'pulled_forward' || signal.result === 'reactivated').map(signal => capital(signal.block.replaceAll('-', ' ')));
    return moved.length > 0 && el('p', { class:'next' }, 'SD Blocks review brought forward: ' + moved.join(', ') + '.');
  }
  /** One quiet line for the save, which opens the full result. */
  function savedLine() {
    const { card:view } = data, recorded = view.heading !== 'learned' && status.result;
    return [el('span', { class:'kept' }, icon('ok', 't-good'), view.heading === 'not_graded' ? 'Saved, not graded' : view.redo ? 'Redo saved' : recorded ? 'Saved as round ' + recorded.round : 'Saved'), el('span', { class:'open' }, 'Result and saved files', icon('down'))];
  }
  const recordedOn = () => status.result && !data.card.redo && data.card.heading !== 'learned' && el('p', { class:'next' }, 'Recorded as round ' + status.result.round + ' on ' + day(status.result.completed_on) + '.');
  /** Whether the chat can go on from a saved card without the full button. */
  const passedOn = () => status.state === 'saved' && !busy && delivery !== 'failed';
  /** Inactive while the chat still has to answer, so one click cannot send the message twice; it stays in place for the focus. */
  const again = kind => button('main', delivery && passedOn() ? 'Send again' : 'Continue in chat', () => tell(doneMessage()), { kind, off:delivery === 'sending' });
  function banner() {
    const { card:view } = data, count = status.saved.length + ' of ' + view.files.length + ' saved. ', subject = view.redo ? 'The redo' : 'The review';
    if (dismissed) return message('info', 'none', 'Finished without saving.', 'The next review stays as it is.');
    if (busy || status.state === 'saved') return null;
    if (status.state === 'closed') return message('warn', 'none', 'Not accepted, so nothing was saved.', 'The attempt stays open. Go on in the chat.');
    if (status.state === 'replaced') return message('warn', 'part', 'There is a newer preview of this result.', 'Use the latest card in the chat.');
    if (status.state === 'expired') return message('warn', 'wait', 'This preview is more than 7 days old.', 'Nothing was saved. The chat can make a new one with the same date.');
    if (status.state === 'outdated' && view.redo) return message('warn', 'part', 'This redo cannot be saved any more.', 'The point or the block changed after this preview was made, so nothing was recorded. The chat has to update the preview first.');
    if (status.state === 'outdated') return message('warn', 'part', 'The schedule changed after this preview was made.', 'The result or date would be different now, so the review was not recorded. The chat has to update the preview first.');
    if (status.failed) return message('bad', 'no', count + (status.recorded ? subject + ' is recorded.' : view.files.some(file => file.key === 'record') ? subject + ' is not recorded yet.' : ''),
      status.failed.retry ? 'Try again saves only what is missing' + (view.completed_on ? ' and keeps the date ' + day(view.completed_on) + '.' : '.') : 'The chat has to update the preview first.');
    if (status.state === 'partial') return message('warn', 'part', count, 'Saving stopped before the end. Continue saving writes only what is missing.');
    if (status.recorded) return message('info', 'ok', view.redo ? 'This redo is already recorded.' : 'This round is already recorded.', 'Saving here writes only the files that are missing.');
    return null;
  }

  const name = () => (data.card.redo ? 'the redo of ' : '') + '"' + data.card.title.replace(/\s+/g, ' ') + '"';
  const ids = () => ' (item ' + data.card.item_id + ', attempt ' + data.card.attempt_id + ')';
  function doneMessage() {
    const { card:view } = data, result = status.result;
    if (view.redo) return capital(name()) + ' is saved from the card. The stage and next review of the block are unchanged. Check this with practice_reviews, then ' + (view.continues ? 'continue with the next due review.' : 'finish here.') + ids();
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
  /** The answer cannot tell whether the learner agreed, so a way to send it again always stays. */
  async function tell(text) {
    const turn = ++sending, done = status.state === 'saved';
    // A client that never answers must not leave the learner without the full button.
    const waiting = done && setTimeout(() => { if (turn === sending) { delivery = 'failed'; said = 'The chat has not answered yet.'; layout(); announce(said); } }, 6000);
    if (done) { delivery = 'sending'; said = ''; layout(); }
    try {
      const sent = await app.sendMessage({ role:'user', content:[{ type:'text', text }], _meta:{ 'openai/message':{ target:'active', send:true } } });
      if (sent?.isError) throw Error('refused');
      if (done) delivery = 'sent';
      said = 'Sent to the chat. If nothing happens, allow or send the message there.';
    } catch {
      // An earlier try that fails late says nothing about the one after it.
      if (turn !== sending) return;
      if (done) delivery = 'failed';
      said = 'The chat did not take the message. You can write it yourself: ' + text;
    } finally { clearTimeout(waiting); }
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
    else if (status.state === 'saved') { if (!passedOn()) list.push(again('main')); return list; }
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
    // Two small buttons share a row on a phone; a single or a third one takes its own.
    const pair = data.card.mistake_notes && !buttons.reflection && buttons.changes && buttons.dispute && unrecorded;
    if (buttons.reflection) add('reflection', 'Add a reflection', () => tell(asks.reflection()), { off });
    if (buttons.changes) add('changes', 'Request changes', () => tell(asks.changes()), { kind:buttons.reflection || pair ? '' : 'wide', off });
    if (buttons.dispute && unrecorded) add('dispute', 'Dispute a check', () => { disputing = true; unfolded.add('checks'); layout(); card.querySelector('.checks button')?.focus(); announce('Choose the check to dispute'); }, { kind:pair ? '' : 'wide', off });
    if (buttons.finish) add('finish', 'Finish without saving', () => { dismissed = true; tell(asks.finish()); }, { kind:buttons.save ? 'wide' : 'main', off });
    return list;
  }

  /** Builds the card: everything open, with a folded solution, or with the main button pinned below a scrolling part. */
  function build(mode, folded) {
    const settled = !busy && (status.state !== 'ready' || Boolean(status.failed)), all = actions(), saved = status.state === 'saved';
    const review = inTail => [...table(), ...criteria(), ...(data.card.mistake_notes ? folds(inTail) : [fixes(), solution(folded && !inTail)])];
    const after = saved && data.card.best_solution?.show === 'after_save';
    const body = el('div', { class:'in' }, header(), banner(), saved && !busy && progress(), ...(settled ? [...(saved ? coverage() : [files()]), after && solution(folded)] : [...review(false), reflection(), files(),
      data.card.best_solution?.show === 'after_save' && el('p', { class:'next' }, 'The best solution appears here after the save.')]));
    const compact = passedOn(), hint = compact && delivery === 'sending' ? 'Sending to the chat…' : said, pinned = mode === 'pinned';
    const tail = settled && el('div', { class:saved ? 'tail saved' : 'tail' }, more('review', saved ? savedLine() : solutionVisible() ? 'Result and best solution' : 'Result',
      [saved && recordedOn(), ...(after ? [...table(), ...criteria(), fixes()] : review(true)), reflection(), saved && files()]),
      compact && (hint || !pinned) && el('p', { class:'said' }, hint && el('span', null, hint), !pinned && again('link')));
    const note = said && !compact && el('p', { class:'said' }, said);
    if (!pinned) {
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
    card.replaceChildren(scroll, el('div', { class:'foot' }, el('div', { class:'act' }, main ?? (compact && again('')), full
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
    data = found; status = found.status;
    // No check changes unseen, so a mark opens the fold.
    if (found.card.results.some(row => row.checks?.some(check => check.mark))) unfolded.add('checks');
    layout();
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
