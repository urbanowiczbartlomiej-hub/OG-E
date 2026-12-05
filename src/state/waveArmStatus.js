// @ts-check

// Whether any expedition wave is still waiting for the player's "set
// reminders" tap — a small localStorage record so the expedition button can
// offer "Set ntfy" in place of "All sent", and report how the tap went.
//
// Written by the alarm-clock producer after every sync round (and when a
// "Set ntfy" round fails), from what that sync saw. Nothing subscribes (the
// button re-reads on `ALARM_CLOCK_SYNCED_EVENT`, which it already gets), so
// this is a sanctioned plain key-owner over `safeLS` — no reactive store; see
// CLAUDE.md. Per-origin localStorage = per-universe scoping.

import { safeLS } from '../lib/storage.js';

/** localStorage key holding {@link WaveArmStatus}. */
export const WAVE_ARM_STATUS_KEY = 'oge-wave-arm-status';

/**
 * @typedef {object} WaveArmStatus
 * @property {number} armable  Live waves with no reminders set yet.
 * @property {boolean} phone   Reminders can reach the phone at all (alarm
 *   clock on + a usable ntfy token). `false` ⇒ "Set ntfy" is not offered.
 * @property {string} error    Why the last "Set ntfy" round failed; empty
 *   when it did not (or none ran).
 * @property {number} at       Epoch SECONDS of the write.
 * @property {string[]} seenIds  The expedition return rows (`eventRow-<n>`)
 *   that sync saw. A row on the page that is NOT here was sent after it — the
 *   status does not cover that expedition yet, so the button can offer
 *   "Set ntfy" at once instead of waiting a sync round.
 */

/** @returns {WaveArmStatus} */
export const readWaveArmStatus = () => {
  const v = /** @type {any} */ (safeLS.json(WAVE_ARM_STATUS_KEY, null));
  return {
    armable: v && Number.isFinite(v.armable) ? v.armable : 0,
    phone: v ? v.phone === true : false,
    error: v && typeof v.error === 'string' ? v.error : '',
    at: v && Number.isFinite(v.at) ? v.at : 0,
    seenIds: v && Array.isArray(v.seenIds) ? v.seenIds.filter((/** @type {unknown} */ x) => typeof x === 'string') : [],
  };
};

/** @param {WaveArmStatus} status */
export const writeWaveArmStatus = (status) => {
  safeLS.setJSON(WAVE_ARM_STATUS_KEY, status);
};
