import { loadBlockMap, type BlockMap } from './block-map.js';
import type { PracticeDomain } from './practice-domains.js';
import type { RoundLocks } from './round-locks.js';
import type { PracticeModule, PracticeModulePorts, ReviewSignals } from './practice-module.js';
import { SdBlocksModule } from './sd-blocks-module.js';
import { type SessionHistory, SystemDesignModule } from './system-design-module.js';

/** The practice modules with rules of their own, wired for one request. `canLock` is false while writes are disabled. */
export function practiceModules(ports: PracticeModulePorts, signals: ReviewSignals, history: SessionHistory, locks: { store: RoundLocks; canLock: boolean }) {
  // The checked block map, loaded at most once per request; a failed load is not kept.
  let map: Promise<BlockMap> | undefined;
  const blockMap = () => {
    map ??= loadBlockMap(ports).catch((error: unknown) => { map = undefined; throw error; });
    return map;
  };
  const sdBlocks = new SdBlocksModule(ports, blockMap, locks);
  const systemDesign = new SystemDesignModule(ports, signals, history, blockMap);
  const modules: Partial<Record<PracticeDomain, PracticeModule>> = { 'sd-blocks': sdBlocks, 'system-design': systemDesign };
  return { modules, sdBlocks, systemDesign };
}
