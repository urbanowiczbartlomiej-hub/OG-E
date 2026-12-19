// @ts-check

// Travel mission (id 16, "Podróż") on AGR's fleet2 panel.
//
// # Why this exists
//
// Since the 2026-12 patch the game no longer accepts Espionage to position 16
// and offers the Travel mission there instead (fly out and back, nothing
// happens) — the new phalanx-proof fleet-save. The game's own fleet2 shows a
// Travel button, but AGR hides the native fleet2 and draws its own panel, and
// AGR 13.2.0 does not know mission 16 anywhere:
//
//   - its mission bar is built from a fixed list (15,7,8,3,4,6,5,1,2,9,14);
//   - its Fleet save option offers missions 1–9 and 15 only;
//   - on fleet2 its Fleet save routine keeps the configured mission at
//     position 16 only when that is Expedition or Espionage. Espionage is
//     refused there now, so the routine is either stuck on an unavailable
//     mission or — when the body has no probes — falls back to EXPEDITION and
//     would send the whole fleet-save out as an expedition.
//
// AGR does accept mission 16 once it is chosen: it validates the pick only
// against the server's own checkTarget `orders` map, which includes 16.
//
// # What it does
//
//   1. Adds ONE cell to AGR's mission bar — a Travel pick, lit only while the
//      game allows mission 16 for the current target. It carries AGR's own
//      `ago-data` mission payload, so the player's click is handled by AGR's
//      own bar handler exactly like its other icons. Nothing is sent.
//   2. When fleet2 was reached through AGR's Fleet save routine, the target
//      is position 16 and the game allows Travel, it picks Travel once (a
//      click on that same cell) — so a Fleet save configured as
//      "Espionage → 16" flies as Travel again. Any mission the player picks
//      by hand afterwards stands.
//
// Fair-play (AGENTS.md §1.1, recorded in docs/fair-play.md): this only
// selects a mission in the fleet form — the same thing AGR's own routine does.
// It never dispatches; the send stays the player's own click.
//
// # When it stands down
//
// This is a stopgap for an AGR that does not know mission 16, and it steps
// aside by itself, with no version check:
//
//   - AGR's bar has its own `missionIcon mission16` cell → we add no cell.
//     The substitution then clicks AGR's own cell, and does nothing at all
//     once AGR has picked Travel by itself (its Fleet save option set to it).
//   - AGR's panel or bar is not there (no AGR, or a reworked one) → nothing
//     happens; the game's native fleet2 already shows its own Travel button.
//
// @see ../bridges/fleetExecutor.js — its `selectMission` RPC clicks
//   `.missionIcon.mission<N>`; this cell carries those classes on purpose so
//   that RPC can select Travel too.

import { injectStyle, waitFor } from '../lib/dom.js';
import { CHECK_TARGET_RESULT_EVENT } from '../lib/ogeEvents.js';
import { MISSION_TRAVEL, POSITION_DEEP_SPACE } from '../domain/rules.js';
import { isMissionAllowed } from '../domain/fleetPlan.js';

/** AGR's fleet2 mission bar (a one-row table of `a.missionIcon` cells). AGR-owned. */
const AGR_MISSION_BAR = '#ago_fleet2 .missionSelection';
/** AGR's class on every mission cell anchor (`missionIcon mission<N>`). AGR-owned. */
const AGR_ICON_CLASS = 'missionIcon';
/**
 * AGR's Fleet save routine button on fleet1 (routine 6 — the same routine
 * `features/alarmClock/guardian` drives). While it is the active routine AGR
 * puts `.selected` on its wrapper; that survives the step to fleet2.
 */
const AGR_FS_ROUTINE = '#ago_routine_6';
/** The game's own label for the mission, on the (AGR-hidden) native button. */
const NATIVE_TRAVEL_LABEL = `#button${MISSION_TRAVEL} .textlabel`;

/**
 * The game's own Travel mission button, still in the DOM under AGR (AGR hides
 * the native fleet2, it does not remove it). Its computed background is the
 * game's mission sprite positioned on the Travel column — read from here so
 * the cell shows the game's real icon without hard-coding a sprite URL.
 */
const NATIVE_TRAVEL_BUTTON = `#missionButton${MISSION_TRAVEL}`;

/** Our marker class on the Travel anchor. */
const TRAVEL_CLASS = 'oge-travel';
/** Variant: drawn from the game's sprite (the normal case). */
const SPRITE_CLASS = 'oge-travel-sprite';
/** Variant: plain text tile, when the native sprite cannot be read. */
const TEXT_CLASS = 'oge-travel-text';
const STYLE_ID = 'oge-travel-mission-style';
/** Edge of an AGR mission cell, px — the native tile is scaled down to it. */
const AGR_TILE_PX = 40;

// Two looks for the one cell.
//
// SPRITE (normal): the game's own Travel icon. AGR's sprite is an older sheet
// with no Travel column, so the tile comes from the native button's sprite —
// `--oge-x` is its column offset and `--oge-tile` its tile edge (both read at
// runtime), scaled to AGR's 40 px slot. The sheet's rows are the game's own
// four states, top to bottom: allowed, allowed+selected, not allowed, not
// allowed+selected (the last sits 1 px high in the sheet). Hover mirrors AGR's
// icons: it shows the selected row.
//
// TEXT (fallback): a labelled tile, state by colour — dim = not allowed here,
// blue = allowed, orange = selected.
const CSS = `
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS} {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: var(--oge-tile);
  height: var(--oge-tile);
  background-color: transparent;
  background-repeat: no-repeat;
  background-size: auto;
  background-position: var(--oge-x) calc(var(--oge-tile) * -2);
  transform-origin: 0 0;
  font-size: 0;
  cursor: pointer;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS}.selected,
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS}:hover {
  background-position: var(--oge-x) calc(var(--oge-tile) * -3 + 1px);
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS}.on {
  background-position: var(--oge-x) 0;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS}.selected.on,
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${SPRITE_CLASS}.on:hover {
  background-position: var(--oge-x) calc(var(--oge-tile) * -1);
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${TEXT_CLASS} {
  background: #10151c;
  box-sizing: border-box;
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #2b3440;
  border-radius: 4px;
  color: #56616e;
  font-size: 9px;
  font-weight: bold;
  line-height: 1.1;
  text-align: center;
  text-decoration: none;
  overflow: hidden;
  cursor: default;
  user-select: none;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${TEXT_CLASS}.on {
  color: #a8c7e6;
  border-color: #5d7fa3;
  cursor: pointer;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${TEXT_CLASS}.on:hover {
  color: #fff;
  border-color: #8fb4dc;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${TEXT_CLASS}.selected {
  border-color: #7a5a1e;
}
${AGR_MISSION_BAR} .${AGR_ICON_CLASS}.${TEXT_CLASS}.selected.on {
  color: #fff;
  border-color: #ff9600;
  background: #2a1d08;
}
`;

/**
 * Whether the game allows Travel for the target of the latest checkTarget.
 * @type {boolean}
 */
let travelAllowed = false;
/** Target position of the latest checkTarget (NaN before the first one). */
let targetPosition = NaN;
/**
 * Whether Travel is AGR's current mission pick. AGR's own state is out of
 * reach (another extension's isolated world), so this mirrors it by the same
 * rule AGR uses: the last mission cell clicked in the bar wins, and a fresh
 * fleet2 panel starts from the page URL's `mission=` parameter.
 */
let picked = false;
/**
 * Bars that already had their one automatic pick, or where the player picked
 * a mission by hand — never auto-picked again. AGR builds a new panel on each
 * fleet2 visit, so a visit is a new bar.
 * @type {WeakSet<Element>}
 */
let settledBars = new WeakSet();
/**
 * Bars that already carry our click listener.
 * @type {WeakSet<Element>}
 */
let watchedBars = new WeakSet();

/** @type {{ dispose: () => void } | null} */
let installed = null;

/**
 * The visible AGR mission bar, or null (not on fleet2, or no AGR panel).
 * @returns {HTMLElement | null}
 */
const findBar = () => {
  for (const el of document.querySelectorAll(AGR_MISSION_BAR)) {
    if (el instanceof HTMLElement && el.offsetParent !== null) return el;
  }
  return null;
};

/**
 * AGR's OWN Travel cell, should an AGR release learn mission 16 — any
 * `missionIcon mission16` in the bar that is not ours. Its presence is the
 * stand-down signal: AGR draws the mission itself, so we must not add a twin.
 *
 * @param {HTMLElement} bar
 * @returns {HTMLElement | null}
 */
const findAgrTravel = (bar) => {
  const el = bar.querySelector(
    `.${AGR_ICON_CLASS}.mission${MISSION_TRAVEL}:not(.${TRAVEL_CLASS})`,
  );
  return el instanceof HTMLElement ? el : null;
};

/** @returns {boolean} Whether AGR's Fleet save routine is the active one. */
const isFsRoutineActive = () =>
  document.querySelector(AGR_FS_ROUTINE)?.parentElement?.classList.contains('selected') === true;

/** @returns {string} The game's localized mission name, or the English word. */
const travelLabel = () =>
  document.querySelector(NATIVE_TRAVEL_LABEL)?.textContent?.trim() || 'Travel';

/**
 * Read the game's Travel icon off the native button: the sprite image, the
 * tile edge and the Travel column's x offset. Null when the button is missing
 * or carries no sprite (then the cell falls back to the text tile).
 *
 * @returns {{ image: string, tile: number, x: number } | null}
 */
const readNativeSprite = () => {
  const el = document.querySelector(NATIVE_TRAVEL_BUTTON);
  if (!el) return null;
  const cs = getComputedStyle(el);
  const image = cs.backgroundImage;
  const tile = parseFloat(cs.width);
  const x = parseFloat(cs.backgroundPositionX);
  if (!image || image === 'none' || !(tile > 0) || !Number.isFinite(x)) return null;
  return { image, tile, x };
};

/**
 * Reflect the module state on the Travel anchor.
 * @param {Element} anchor
 */
const paint = (anchor) => {
  anchor.classList.toggle('on', travelAllowed);
  anchor.classList.toggle('selected', picked);
};

/**
 * Add the Travel cell to `bar` if it is not there yet. The cell mirrors AGR's
 * own cell shape (`td > div > a.missionIcon.mission<N>[ago-data]`), which is
 * what makes AGR's delegated bar handler treat a click on it as a mission pick.
 *
 * @param {HTMLElement} bar
 * @returns {HTMLElement | null} The Travel anchor.
 */
const ensureCell = (bar) => {
  const existing = bar.querySelector(`.${TRAVEL_CLASS}`);
  if (existing instanceof HTMLElement) return existing;
  // Plain DOM rather than the table API (`rows` / `insertCell`): same result
  // in a browser, and it keeps this testable under happy-dom, which has none.
  const row = bar.querySelector('tr');
  if (!row) return null;

  // A new bar = a new AGR fleet2 panel, whose pick starts from the URL.
  picked = new URLSearchParams(location.search).get('mission') === String(MISSION_TRAVEL);

  const wrap = document.createElement('div');
  wrap.style.cssText = `position:relative;width:${AGR_TILE_PX}px;height:${AGR_TILE_PX}px`;
  const anchor = document.createElement('a');
  anchor.className = `${AGR_ICON_CLASS} mission${MISSION_TRAVEL} ${TRAVEL_CLASS}`;
  anchor.setAttribute('ago-data', JSON.stringify({ mission: MISSION_TRAVEL }));
  anchor.setAttribute('role', 'button');
  const label = travelLabel();
  anchor.textContent = label;
  anchor.title = label;
  const sprite = readNativeSprite();
  if (sprite) {
    anchor.classList.add(SPRITE_CLASS);
    anchor.style.backgroundImage = sprite.image;
    anchor.style.setProperty('--oge-tile', `${sprite.tile}px`);
    anchor.style.setProperty('--oge-x', `${sprite.x}px`);
    anchor.style.transform = `scale(${AGR_TILE_PX / sprite.tile})`;
  } else {
    anchor.classList.add(TEXT_CLASS);
  }
  wrap.appendChild(anchor);
  const cell = document.createElement('td');
  cell.appendChild(wrap);
  row.appendChild(cell);
  return anchor;
};

/**
 * Listen (once per bar) for mission-cell clicks — the player's click, AGR's
 * keyboard shortcuts (they click the cell) and our own automatic pick all pass
 * here. Keeps `picked` in step with AGR and lets a hand-picked mission stand.
 *
 * @param {HTMLElement} bar
 */
const watchBar = (bar) => {
  if (watchedBars.has(bar)) return;
  watchedBars.add(bar);
  bar.addEventListener('click', (e) => {
    const icon = e.target instanceof Element ? e.target.closest(`.${AGR_ICON_CLASS}`) : null;
    if (!icon) return;
    picked = icon.classList.contains(TRAVEL_CLASS);
    // A hand-picked mission stands: no automatic pick on this panel any more.
    if (e.isTrusted) settledBars.add(bar);
    const ours = bar.querySelector(`.${TRAVEL_CLASS}`);
    if (ours) paint(ours);
  });
};

/**
 * Pick Travel once when the panel came from AGR's Fleet save routine and aims
 * at position 16 — the case where AGR is left on a mission the game refuses
 * (Espionage) or on its Expedition fallback. One synthetic click on the
 * Travel cell; AGR's handler does the selecting. Fair-play: a form selection
 * only — no fleet is dispatched here, the send remains the player's click.
 *
 * @param {HTMLElement} bar
 * @param {HTMLElement} anchor The Travel cell — ours, or AGR's own.
 * @param {boolean} alreadyPicked Whether Travel is the current pick already.
 */
const maybeAutoPick = (bar, anchor, alreadyPicked) => {
  if (settledBars.has(bar)) return;
  if (!travelAllowed || targetPosition !== POSITION_DEEP_SPACE) return;
  if (!isFsRoutineActive()) return;
  settledBars.add(bar);
  if (alreadyPicked) return;
  anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};

/** @param {Event} e An `oge:checkTargetResult` event. */
const onCheckTarget = async (e) => {
  const detail = /** @type {CustomEvent} */ (e).detail;
  if (!detail) return;
  travelAllowed = isMissionAllowed(detail.orders, MISSION_TRAVEL);
  targetPosition = Number(detail.position);

  // AGR builds its panel before it asks for the target check; the short wait
  // only covers the game's own check racing the panel on fleet2 entry.
  const bar = await waitFor(findBar, { timeoutMs: 2000, intervalMs: 50 });
  if (!bar || !installed) return;
  watchBar(bar);

  // Stand down once AGR draws Travel itself: no cell of ours (and drop one
  // left from before, should both ever meet). The Fleet save substitution
  // then goes through AGR's own cell, and is a no-op whenever AGR has already
  // picked Travel — i.e. as soon as its Fleet save option can be set to it.
  const agrOwn = findAgrTravel(bar);
  if (agrOwn) {
    bar.querySelector(`.${TRAVEL_CLASS}`)?.closest('td')?.remove();
    maybeAutoPick(bar, agrOwn, agrOwn.classList.contains('selected'));
    return;
  }

  injectStyle(STYLE_ID, CSS);
  const anchor = ensureCell(bar);
  if (!anchor) return;
  paint(anchor);
  maybeAutoPick(bar, anchor, picked);
};

/**
 * Install the Travel cell + Fleet save substitution. Idempotent; returns the
 * dispose fn.
 *
 * @returns {() => void}
 */
export const installTravelMission = () => {
  if (installed) return installed.dispose;
  document.addEventListener(CHECK_TARGET_RESULT_EVENT, onCheckTarget);
  installed = {
    dispose: () => {
      document.removeEventListener(CHECK_TARGET_RESULT_EVENT, onCheckTarget);
      installed = null;
    },
  };
  return installed.dispose;
};

/** Test-only: drop the install and all module state. */
export const _resetTravelMissionForTest = () => {
  installed?.dispose();
  travelAllowed = false;
  targetPosition = NaN;
  picked = false;
  settledBars = new WeakSet();
  watchedBars = new WeakSet();
};
