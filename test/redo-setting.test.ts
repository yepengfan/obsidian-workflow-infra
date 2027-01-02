import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../src/frontmatter.js';
import { addDays } from '../src/srs/schedule.js';
import bundle from '../workflows/practice.json' with { type: 'json' };
import { practiceModule, today } from './closeout-fixtures.js';
import { a, attempt, b, note, type Point, point, setup } from './redo-fixtures.js';

/** The two settings as the vault has them. Other tests set their own, so only these fail when an import changes what the settings do. */
const blocksModule = 'system/modules/sd-blocks/module.md', documents: Record<string, { text: string }> = bundle.documents;
const redo = parseFrontmatter(documents[practiceModule]!.text)!.metadata.redo as { after_days: number; minutes: number; domains: string[] }, { domains, ...own } = redo;
function imported() {
  const env = setup();
  for (const path of [practiceModule, blocksModule]) env.store.set(path, documents[path]!.text);
  return env;
}
const light = ['no_substantive_help', 'within_time_limit'];
/** A round with help and overtime, which the imported rules only record. */
const round = (points: Point[], placement = false) => attempt(points, { criteria: light.map(id => ({ id, met: false, evidence: 'e' })), placement,
  mistakes: points.filter(entry => entry.result !== 'mastered').map(entry => note(entry.id)) });

describe('the imported settings', () => {
  it('give SD Blocks redos and leave the other modules as they are', async () => {
    const practice = imported().practice(), all = await practice.workflow(), blocks = await practice.workflow('sd-blocks');
    expect(domains).toEqual(['sd-blocks']); expect(all).toMatchObject({ status: 'overview', availability: 'complete', unavailable_domains: [] });
    expect([all, blocks].map(result => (result as { redo?: object }).redo)).toEqual([{ 'sd-blocks': own }, { 'sd-blocks': own }]);
    const recorded = Object.entries(all.pass_criteria as Record<string, { id: string; recorded_only?: true }[]>).flatMap(([domain, criteria]) => criteria.filter(entry => entry.recorded_only).map(({ id }) => `${domain} ${id}`));
    expect(recorded).toEqual(light.map(id => `sd-blocks ${id}`));
  });

  it.each<[string, ReturnType<typeof attempt>, string, object]>([
    ['pass a round with one wrong point, help and overtime, and ask that point again alone', round([point(a, 'mastered'), point(b, 'weak')], true), 'pass',
      { stage: 1, last_result: 'passed', unmet_criteria: [], open_points: [{ id: b, state: 'wrong', due: addDays(today, own.after_days) }] }],
    ['place a block that has a partly right point', round([point(a, 'mastered'), point(b, 'partial')], true), 'pass', { stage: 4, last_result: 'passed', open_points: [{ id: b, state: 'partly right' }] }],
    ['fail a round with every point wrong', round([point(a, 'weak'), point(b, 'weak')]), 'fail', { stage: 0, last_result: 'failed', unmet_criteria: ['points_answered'] }],
    ['never pass a primer', { ...round([point(a, 'mastered'), point(b, 'mastered')]), primer: true }, 'learned', { stage: 0, last_result: 'failed', unmet_criteria: ['points_answered'] }],
  ])('%s', async (_name, input, heading, saved) => {
    const env = imported(), { card } = await env.preview(input); expect(card).toMatchObject({ heading, mistake_notes: true });
    expect(await env.card(input)).toMatchObject({ state: 'saved' }); expect(env.metadata()).toMatchObject(saved);
  });
});
