// @ts-check

// Galaxy-row marker for a Spyglass "Look" tap. The Look navigates to a system;
// this marks the rows the visit is ABOUT — a watched player's bodies, or a
// newcomer who moved into one of our own systems — so the eye lands on them
// instead of scanning fifteen rows.
//
// Pure display of what the page already shows, on the user's own tap: nothing
// is clicked, fetched or sent (docs/fair-play.md).
//
// Flow: the Spy button writes a short-lived note (state/spyLookMark) right
// before navigating; here a MutationObserver on `#galaxyContent` (the node the
// game and AGR re-render on every system hop) re-applies the marks after each
// render while the view shows the noted system. Once the user has seen the
// marks and moves to another system, the note is dropped — browsing back later
// shows a plain galaxy view again.

import { readSpyLookMark, clearSpyLookMark } from '../../state/spyLookMark.js';
import { parseCurrentGalaxyView } from '../shared/galaxyView.js';

/** The table container the game AJAX-rerenders on navigation. */
const GALAXY_CONTENT_ID = 'galaxyContent';
/**
 * One system slot's row: `#galaxyRow1` … `#galaxyRow15` (`div.galaxyRow`).
 * `#galaxyRow16` is the expedition/debris box, never a body. Used by this
 * feature only, so it stays local (CLAUDE.md, game-DOM selectors).
 * @param {number} position
 */
const rowId = (position) => `galaxyRow${position}`;

/** Attribute carrying the mark's kind on a row — styles key off it. */
const MARK_ATTR = 'data-oge-look';
const STYLE_ID = 'oge-look-mark-style';

/**
 * A note older than this never lands: the tap's navigation is long over, so a
 * galaxy view opened now is the user browsing on their own.
 */
const MARK_TTL_MS = 10 * 60 * 1000;

/** Label word per kind — keyword, not a sentence (UI rules). */
const LABEL = { watch: 'watch', new: 'new' };

const CSS = `
#galaxyContent .galaxyRow[${MARK_ATTR}] { position: relative; }
#galaxyContent .galaxyRow[${MARK_ATTR}="watch"] {
  box-shadow: inset 4px 0 0 #e8a33d;
  background-color: rgba(232, 163, 61, 0.16) !important;
}
#galaxyContent .galaxyRow[${MARK_ATTR}="new"] {
  box-shadow: inset 4px 0 0 #4fc3f7;
  background-color: rgba(79, 195, 247, 0.16) !important;
}
#galaxyContent .galaxyRow[${MARK_ATTR}]::after {
  content: attr(${MARK_ATTR});
  position: absolute;
  top: 0;
  left: 6px;
  font-size: 9px;
  line-height: 11px;
  padding: 0 3px;
  border-radius: 0 0 3px 3px;
  color: #10161d;
  pointer-events: none;
  z-index: 2;
}
#galaxyContent .galaxyRow[${MARK_ATTR}="watch"]::after { background: #e8a33d; }
#galaxyContent .galaxyRow[${MARK_ATTR}="new"]::after { background: #4fc3f7; }
`;

/** `at` of the note whose marks the user has already been shown. */
let shownAt = 0;

/** @returns {void} */
const ensureStyle = () => {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
};

/**
 * Drop every mark currently painted (a re-render usually did that already).
 * @param {Element} content
 */
const clearRows = (content) => {
  for (const el of content.querySelectorAll(`[${MARK_ATTR}]`)) el.removeAttribute(MARK_ATTR);
};

/**
 * Bring the rows in line with the note. Idempotent — the observer calls it for
 * every mutation burst, including the echo of its own attribute writes (those
 * are attribute mutations, which the observer does not watch).
 * @returns {void}
 */
const apply = () => {
  const content = document.getElementById(GALAXY_CONTENT_ID);
  if (!content) return;
  const mark = readSpyLookMark();
  const view = parseCurrentGalaxyView();
  const fresh = !!mark && Date.now() - mark.at <= MARK_TTL_MS;
  const here = !!mark && !!view && view.galaxy === mark.galaxy && view.system === mark.system;
  if (!mark || !fresh || (!here && shownAt === mark.at)) {
    // Expired, or already seen and the user has moved on → the note is spent.
    if (mark) clearSpyLookMark();
    clearRows(content);
    return;
  }
  if (!here) {
    // The tap's render has not landed yet (in-page hop still loading).
    clearRows(content);
    return;
  }
  ensureStyle();
  /** @type {Map<number, 'watch' | 'new'>} */
  const want = new Map();
  // A newcomer outranks a watch mark on the same slot: it is the news.
  for (const r of mark.rows) if (want.get(r.position) !== 'new') want.set(r.position, r.kind);
  for (const el of content.querySelectorAll(`[${MARK_ATTR}]`)) {
    const pos = Number(el.id.replace('galaxyRow', ''));
    if (!want.has(pos)) el.removeAttribute(MARK_ATTR);
  }
  let painted = false;
  for (const [pos, kind] of want) {
    const row = document.getElementById(rowId(pos));
    if (!row || !content.contains(row)) continue;
    if (row.getAttribute(MARK_ATTR) !== LABEL[kind]) row.setAttribute(MARK_ATTR, LABEL[kind]);
    painted = true;
  }
  if (painted) shownAt = mark.at;
};

/** @type {{ dispose: () => void } | null} */
let installed = null;

/**
 * Watch the galaxy table and keep the Look marks painted. Idempotent; a no-op
 * off the galaxy view (the component cannot change without a full load, and a
 * Look from elsewhere IS a full load).
 * @returns {() => void}
 */
export const installLookMark = () => {
  if (installed) return installed.dispose;
  if (typeof document === 'undefined' || !location.search.includes('component=galaxy')) return () => {};
  const content = document.getElementById(GALAXY_CONTENT_ID);
  if (!content) return () => {};
  const observer = new MutationObserver(apply);
  observer.observe(content, { childList: true, subtree: true });
  apply();
  installed = {
    dispose: () => {
      observer.disconnect();
      clearRows(content);
      document.getElementById(STYLE_ID)?.remove();
      installed = null;
    },
  };
  return installed.dispose;
};

/**
 * Re-check the rows now — the Spy button calls this right after writing a note
 * for an IN-PAGE hop, so a system already on screen (no re-render coming) is
 * marked too.
 * @returns {void}
 */
export const refreshLookMark = () => {
  if (installed) apply();
};

/** Test-only reset. @returns {void} */
export const _resetLookMarkForTest = () => {
  installed?.dispose();
  shownAt = 0;
};
