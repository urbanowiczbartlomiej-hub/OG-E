// @ts-check

// The rows a Spyglass "Look" tap was about — a short-lived localStorage note
// so the galaxy view can mark them when the tap's navigation lands.
//
// Written by the Spy button right before it navigates to a system; read by the
// same feature's galaxy-row marker on every galaxy render. It must survive a
// full page load (off the galaxy view a Look is a real navigation), hence
// storage rather than a module variable. Nothing subscribes — the marker reads
// it on demand — so this is a sanctioned plain key-owner over `safeLS`; see
// CLAUDE.md. Per-origin localStorage = per-universe scoping.

import { safeLS } from '../lib/storage.js';

/** localStorage key holding {@link SpyLookMark}. */
export const SPY_LOOK_MARK_KEY = 'oge-spy-look-mark';

/**
 * @typedef {object} SpyLookMark
 * @property {number} galaxy
 * @property {number} system
 * @property {Array<{ position: number, kind: 'watch' | 'new' }>} rows
 *   Slots to mark and why: a watched player's body, or a newcomer in one of
 *   our own systems.
 * @property {number} at  Epoch ms of the tap.
 */

/** @returns {SpyLookMark | null} */
export const readSpyLookMark = () => {
  const v = /** @type {any} */ (safeLS.json(SPY_LOOK_MARK_KEY, null));
  if (!v || !Number.isFinite(v.galaxy) || !Number.isFinite(v.system) || !Array.isArray(v.rows)) return null;
  const rows = v.rows.filter((/** @type {any} */ r) => (
    r && Number.isInteger(r.position) && r.position >= 1 && r.position <= 15
    && (r.kind === 'watch' || r.kind === 'new')
  ));
  return {
    galaxy: v.galaxy,
    system: v.system,
    rows,
    at: Number.isFinite(v.at) ? v.at : 0,
  };
};

/** @param {SpyLookMark} mark */
export const writeSpyLookMark = (mark) => {
  safeLS.setJSON(SPY_LOOK_MARK_KEY, mark);
};

/** @returns {void} */
export const clearSpyLookMark = () => {
  safeLS.remove(SPY_LOOK_MARK_KEY);
};
