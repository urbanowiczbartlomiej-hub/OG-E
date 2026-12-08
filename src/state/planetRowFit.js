// @ts-check

// The planet-list row height Readability last fitted on THIS device, for the
// window height it was fitted at. Every planet switch reloads the page; applying
// the remembered height at document_start (before the planet bar is painted)
// keeps the rows from first painting at the game's 52px and then jumping, and
// keeps them from landing on a different height each reload while the page
// around the list is still settling.
//
// Deliberately localStorage and NOT synced: it depends on this screen's window
// height. Per-origin = per-universe (the colony count differs per universe).
//
// Nothing subscribes to it (read once at document_start, written after a
// settled measurement), so it is a sanctioned plain key-owner over `safeLS`
// with no reactive store (see CLAUDE.md's `state/` rules).

import { safeLS } from '../lib/storage.js';

/** localStorage key holding `{ vh, px }` — px = row height, 0 = no fit needed. */
export const PLANET_ROW_FIT_KEY = 'oge-planet-row-fit';

/**
 * The remembered row height for a window `vh` px tall: a number of px, `0`
 * for "the list fits, leave the game's height", or `null` when nothing is
 * remembered for this window height.
 *
 * @param {number} vh  `window.innerHeight`.
 * @returns {number | null}
 */
export const readPlanetRowFit = (vh) => {
  const v = /** @type {{ vh?: unknown, px?: unknown } | null} */ (safeLS.json(PLANET_ROW_FIT_KEY, null));
  if (!v || typeof v !== 'object' || v.vh !== vh) return null;
  return typeof v.px === 'number' && Number.isFinite(v.px) && v.px >= 0 ? v.px : null;
};

/**
 * @param {number} vh  `window.innerHeight` the height was fitted at.
 * @param {number} px  Row height in px, `0` = no fit.
 * @returns {void}
 */
export const writePlanetRowFit = (vh, px) => {
  safeLS.setJSON(PLANET_ROW_FIT_KEY, { vh, px });
};
