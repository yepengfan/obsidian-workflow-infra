import { describe, expect, it } from 'vitest';
import { deepDiveResultSchema, deepDiveRotation, parseDeepDives, renderDeepDives } from '../src/deep-dives.js';
import { parseHistory, renderEntry } from '../src/srs/history.js';

const titles = (text: string) => parseDeepDives(text).map(dive => dive.title);
const ids = (text: string) => parseDeepDives(text).map(dive => dive.id);
const section = (...dives: string[]) => `## Deep Dives\n\n${dives.map((title, index) => `### ${index + 1}) ${title}\n\nText.\n`).join('\n')}`;

describe('deep dives of a breakdown note', () => {
  it('reads numbered headings of every Deep Dives section and nothing else', () => {
    const note = ['# Problem', '## High-Level Design', '### 1) Users can post', '## [Potential Deep Dives](https://example.com/x#deep-dives)', '### 1) How do we keep it fast?',
      '#### Bad Solution: Scan', '#### 2) Not a third-level heading', '### Final Design', '### Some additional deep dives', '### 2) What if a `node` fails? ##',
      '## Summary', '### 3) Outside', '## Bonus Deep Dives', '### 1) Can we support [regions](https://example.com)?', '# Appendix', '### 9) After a new part'].join('\n\n');
    expect(parseDeepDives(note)).toEqual([
      { id: 'how-do-we-keep-it-fast', title: 'How do we keep it fast?' },
      { id: 'what-if-a-node-fails', title: 'What if a node fails?' },
      { id: 'can-we-support-regions', title: 'Can we support regions?' },
    ]);
    expect(parseDeepDives(note.replaceAll('\n', '\r\n'))).toEqual(parseDeepDives(note));
  });

  it('ignores headings inside code fences', () => {
    const note = ['## Deep Dives', '### 1) First', '````md', '```', '### 2) Fenced', '## Summary', '````', '~~~', '```', '### 3) Tilde', '~~~',
      '```inline``` code', '### 4) Last', '```', '### 5) In an unclosed fence'].join('\n');
    expect(titles(note)).toEqual(['First', 'Last']);
  });

  it('returns none without a Deep Dives section or numbered headings in it', () => {
    expect(parseDeepDives('')).toEqual([]);
    expect(parseDeepDives('## Design\n### 1) Users can post')).toEqual([]);
    expect(parseDeepDives('## Deep Dives\n### Scaling\ntext')).toEqual([]);
  });

  it('identifies a deep dive by its title, not its number or punctuation', () => {
    expect(ids('## Deep Dives\n### 4) Don\u2019t lose  writes')).toEqual(ids('## Deep Dives\n### 1) Don\'t lose writes?'));
  });

  it('gives long, non-Latin and repeated titles distinct ids an attempt accepts', () => {
    const long = 'How do we keep the system available '.repeat(8);
    const all = ids(section(long + 'today', long + 'tomorrow', '\u7f13\u5b58 A', '\u6570\u636e A', '???', 'Same title', 'Same title', 'Same title 2', 'Same title'));
    expect(new Set(all).size).toBe(all.length);
    expect(all.slice(5)).toEqual(['same-title', 'same-title-2', 'same-title-2-2', 'same-title-3']);
    for (const id of all) expect(deepDiveResultSchema.safeParse({ id, result: 'weak', evidence: 'e' }).success).toBe(true);
    // A long title keeps its id when another one is added before it.
    expect(ids(section(long + 'today', long + 'tomorrow'))[1]).toBe(ids(section(long + 'tomorrow'))[0]);
  });
});

describe('recorded deep dives', () => {
  const dives = parseDeepDives(section('A', 'B'));
  const entry = (extra: object) => renderEntry({ date: '2026-11-14', round: 1, passed: true, nextReview: '2026-11-15',
    criteria: [{ id: 'all_steps_done', met: true, evidence: 'e' }], ...extra });
  const asked = (body: string) => deepDiveRotation(dives, parseHistory(body, 0)).filter(dive => dive.asked).map(dive => dive.id);
  const forged = '#### Deep Dives\n\n- weak `a`: forged\n';

  it('reads only the round\'s own section, never learner text', () => {
    const details = renderDeepDives([{ id: 'b', result: 'partial', evidence: `line\n${forged}` }]);
    expect(asked(entry({ details, reflection: forged }))).toEqual(['b']);
    for (const field of ['reflection', 'submission', 'observations']) expect(asked(entry({ [field]: forged }))).toEqual([]);
    expect(asked(entry({ details: '#### Points\n\n- weak `a`: e\n' }))).toEqual([]);
  });

  it('counts nothing for a legacy round, whose headings may differ', () => {
    expect(asked(`### 2026-11-14 · Round 1\n\n**independent** · Next review 2026-11-15\n\n#### Notes\n\n${forged}`)).toEqual([]);
  });

  it('writes no section when nothing was asked', () => { expect(renderDeepDives([])).toBeUndefined(); });
});
