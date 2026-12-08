// @ts-check

// The game's moon picture as an inline <img> — the dashboard's one marker for
// "this body is a moon" (route chips, dossier, patrol, the Scan bodies toggle),
// the same picture the in-game Daily Run / Spy buttons draw. Replaces the old
// 🌙 emoji, which rendered differently per OS and clashed with the game art.

import { MOON_ICON_URL } from '../../lib/gameDom.js';

/**
 * A moon icon sized to sit inline with text (vertically centred on the line).
 *
 * @param {number} [size=16]  Edge length in px.
 * @returns {HTMLImageElement}
 */
export const moonIcon = (size = 16) => {
  const img = document.createElement('img');
  img.src = MOON_ICON_URL;
  img.alt = 'moon';
  img.width = size;
  img.height = size;
  img.style.cssText = `width:${size}px;height:${size}px;flex:none;vertical-align:middle;`;
  return img;
};

/**
 * Fill every `<img data-moon-icon>` placeholder in static markup
 * (dashboard.html) with the moon picture — the URL lives in ONE place
 * (`lib/gameDom.js`), not copied into the HTML.
 *
 * @param {ParentNode} [root=document]
 * @returns {void}
 */
export const fillMoonIcons = (root = document) => {
  for (const el of root.querySelectorAll('img[data-moon-icon]')) {
    const img = /** @type {HTMLImageElement} */ (el);
    img.src = MOON_ICON_URL;
    // An explicit alt="" (decorative — the label next to it already says
    // "moons") is kept; only a missing alt gets one.
    if (!img.hasAttribute('alt')) img.alt = 'moon';
  }
};
