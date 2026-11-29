// @ts-check

// The fleet-saves Daily Run has already LOOKED AT on this device — so a newly
// launched one can be told from one seen on an earlier page (see
// `fsCollectTarget` in features/dailyRun/pure.js: a NEW fleet-save moves the
// Send All target to where it lands; an already-seen one never does).
//
// `null` (nothing stored yet) is a state of its own: the first look only
// records what is in flight and changes nothing.
//
// Nothing subscribes to it (read + written at one call site), so it is a
// sanctioned plain key-owner over `safeLS` with no reactive store (see
// CLAUDE.md's `state/` rules). Per-origin localStorage = per-universe.

import { safeLS } from '../lib/storage.js';

/** localStorage key holding the JSON array of seen fleet-save ids. */
export const DAILY_RUN_FS_SEEN_KEY = 'oge-daily-run-fs-seen';

/**
 * @returns {string[] | null} The ids seen so far; `null` before the first look.
 */
export const readDailyRunFsSeen = () => {
  const v = safeLS.json(DAILY_RUN_FS_SEEN_KEY, null);
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null;
};

/**
 * @param {string[]} ids
 * @returns {void}
 */
export const writeDailyRunFsSeen = (ids) => {
  safeLS.setJSON(DAILY_RUN_FS_SEEN_KEY, ids);
};
