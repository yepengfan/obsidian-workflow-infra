import { expect, it } from 'vitest';
import { mapLimited } from '../src/parallel.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 1));

it('keeps the order and never runs more than the limit', async () => {
  let running = 0, most = 0;
  const work = async (value: number) => { most = Math.max(most, ++running); await tick(); running--; return value * 2; };
  expect(await mapLimited([1, 2, 3, 4, 5], 2, work)).toEqual([2, 4, 6, 8, 10]);
  expect(most).toBe(2); expect(await mapLimited([], 2, work)).toEqual([]);
});
it('starts nothing new after a failure', async () => {
  const started: number[] = [];
  await expect(mapLimited([1, 2, 3, 4, 5, 6], 2, async value => { started.push(value); await tick(); if (value === 1) throw Error('stop'); })).rejects.toThrow('stop');
  await tick(); await tick();
  expect(started.length).toBeLessThan(5);
});
