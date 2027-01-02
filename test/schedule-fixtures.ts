import type { ScheduleConfig } from '../src/srs/schedule.js';

type OnFail = { step_back: number; retry_days: number };
/** The settings a fail followed until the vault changed them, and the ones it changed to. */
export const STEP_BACK: OnFail = { step_back: 1, retry_days: 1 }, KEEP_STAGE: OnFail = { step_back: 0, retry_days: 3 };

/** The module note without redos. The imported one follows the vault, so a test that wants them sets them itself. */
export const withoutRedos = (module: string) => module.replace(/^(?:redo|recorded_only): .*\n/gmu, '');

/** The module note with these settings and without redos. The imported one follows the vault, so a test that depends on them names its own. */
export function withOnFail(module: string, { step_back, retry_days }: OnFail) {
  const changed = withoutRedos(module).replace(/^( +step_back:) \d+$/mu, `$1 ${step_back}`).replace(/^( +retry_days:) \d+$/mu, `$1 ${retry_days}`);
  if (!changed.includes(`step_back: ${step_back}\n`) || !changed.includes(`retry_days: ${retry_days}\n`)) throw Error('The module note has no on_fail settings.');
  return changed;
}
export const rule = ({ step_back, retry_days }: OnFail, intervals = [1, 3, 7, 14, 30]): ScheduleConfig => ({ intervals, stepBack: step_back, retryDays: retry_days, archiveAfterFinal: true });
