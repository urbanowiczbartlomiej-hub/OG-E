// @ts-check

// Which Daily Run zone the player used last on THIS device — the button draws
// that zone larger (see `Y_CUTS` in features/shared/button.js), and the choice
// has to survive the page reload every send causes.
//
// Deliberately localStorage and NOT synced: it is a habit of the hand on one
// screen (a phone thumb and a desktop mouse differ), not account data.
// Per-origin = per-universe, which is fine — a run happens inside one universe.
//
// Nothing subscribes to it (read once at mount, written on a tap), so it is a
// sanctioned plain key-owner over `safeLS` with no reactive store (see
// CLAUDE.md's `state/` rules).

import { safeLS } from '../lib/storage.js';

/** localStorage key holding the last-used zone key. */
export const DAILY_RUN_FOCUS_KEY = 'oge-daily-run-focus';

/** @typedef {'micro' | 'collect' | 'pair'} DailyRunZone */

/**
 * The zone used last, or `null` when nothing is remembered (or the stored
 * value is not a zone) — the button then shows three equal thirds.
 *
 * @returns {DailyRunZone | null}
 */
export const readDailyRunFocus = () => {
  const v = safeLS.get(DAILY_RUN_FOCUS_KEY);
  return v === 'micro' || v === 'collect' || v === 'pair' ? v : null;
};

/**
 * @param {DailyRunZone} zone
 * @returns {void}
 */
export const writeDailyRunFocus = (zone) => {
  safeLS.set(DAILY_RUN_FOCUS_KEY, zone);
};

/**
 * Forget the remembered zone — back to three equal thirds.
 *
 * @returns {void}
 */
export const clearDailyRunFocus = () => {
  safeLS.remove(DAILY_RUN_FOCUS_KEY);
};
