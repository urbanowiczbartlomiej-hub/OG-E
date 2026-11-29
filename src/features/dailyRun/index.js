// @ts-check

// Fleet-save micro-fleet feature — ONE unified floating button that automates the
// "park the fleet on a moon, scatter micro-fleets to the planets, then
// pull everything back" workflow.
//
// # The unified button — three zones, cut like a Y
//
// One circular button cut into three 120° wedges (top, lower-left, lower-right):
//
//   - TOP (Send): from the current MOON, send a fixed micro-fleet
//     (Stacjonuj / mission=4) to each target defined for that moon in the routes
//     config, skipping targets that already have a deployment inbound. Ships are
//     preloaded via the fleetdispatch URL `am<shipId>=count` param, so the page
//     lands on fleet step 1 with the micro-fleet already selected. With no route
//     for the current body, a tap opens the dashboard's route-setup tab instead.
//     A target equal to the body you stand on flies the Spy-16 trick instead
//     (Espionage to [g:s:16] and back, a probe riding along) — see
//     `microLegs` in ./pure.js for why.
//   - LOWER-LEFT (Drop / Up): TAP sends everything (per the Drop / Up most/all
//     settings) from the current body to the other body at the SAME slot —
//     own moon → own planet ("Drop") or own planet → own moon ("Up") — then,
//     with `Next` on, walks to the next body of the same kind. An empty body
//     proposes the jump instead.
//   - LOWER-RIGHT (Collect): TAP sends EVERYTHING (all ships + all resources) from the
//     current planet back to the ad-hoc collect target. LONG-PRESS (2s+, see
//     LONG_PRESS_MS) marks the body you're standing on as that collect target.
//     The label shows the
//     current target so it's clear where a collect run goes.
//
// # Two-tap send model (TOS-safe: one click → one originated request)
//
// On the fleetdispatch page each zone drives the game's own two-step
// form one tap at a time (the zone shows "Send", then "Next"/"Send"):
//   - first tap → (collect: select all ships) → click Continue,
//     wait for step 2.
//   - second tap → (collect: load all resources) → stash the post-send
//     redirect URL in `oge_dailyRunRedirect` → click the native dispatch button.
// The only server-visible action a tap originates is the final dispatch.
//
// # Post-send redirect (asymmetric — see deployRedirect bridge)
//
//   - Micro: redirect to BARE fleetdispatch on the same moon. We do NOT
//     pre-pick the next target here, because the target we just sent to
//     is not yet in `#eventContent` — deferring the pick to the reloaded
//     page (where it IS) keeps "skip already-sent" correct.
//   - Collect: redirect to the next source's fleetdispatch already aimed
//     at the collect target (we always advance PAST the current body,
//     so the not-yet-visible current leg doesn't matter). The walk stays
//     on the kind of body the send left from: planet runs hop planets,
//     moon runs hop moons.
//
// # Label stability (the sendExpedition contract)
//
// Routine repaint drivers (the 1 Hz reconciler, store/eventbox events) go
// through refresh(), which HOLDS while a tap is in flight (`busy`) or a
// transient flash is on screen — so a label painted by the owning flow
// ("Wait…", "Sent", an error flash) can never be overwritten mid-state by a
// background repaint. setLabel() additionally memoizes the last painted
// content per zone, so recomputing an unchanged label touches no DOM. The
// net effect mirrors sendExpedition: labels change only when the underlying
// state actually changes, and after a dispatch the whole button sits greyed
// on "Sent" until the post-send redirect reloads the page.
//
// @see ./pure.js — URL builders, target picking, the routes DSL.
// @see ./domHelpers.js — DOM readers + fleet-step drivers.
// @see ../../bridges/deployRedirect.js — consumes `oge_dailyRunRedirect`.
// @see ../shared/draggableButton.js — drag + focus persistence.

import { settingsStore } from '../../state/settings.js';
import { readDailyRunFsSeen, writeDailyRunFsSeen } from '../../state/dailyRunFsSeen.js';
import { readFleetSaveEntries } from '../../state/fleetSaveSet.js';
import { readDailyRunFocus, writeDailyRunFocus, clearDailyRunFocus } from '../../state/dailyRunFocus.js';
import { parseUniverseId } from '../../lib/universeId.js';
import { safeLS } from '../../lib/storage.js';
import { MOON_ICON_URL } from '../../lib/gameDom.js';
import {
  dailyRunRoutesStore,
  flushDailyRunRoutesStore,
  stampDailyRunRoutesChanged,
  whenDailyRunRoutesHydrated,
  DAILY_RUN_REDIRECT_KEY,
  DAILY_RUN_LANDING_KEY,
} from '../../state/dailyRunRoutes.js';
import {
  createButton as makeButton,
  LABEL_CLASS,
  renderLines,
  labelLines,
} from '../shared/button.js';
import { PLANET_ARROW_GLYPH } from '../shared/buttonGlyphs.js';
import { FAB_MODULES } from '../shared/fabModules.js';
import { TONE_ERROR, TONE_WAIT } from '../shared/statusTones.js';
import {
  select as courierSelect,
  dispatch as courierDispatch,
  step as courierStep,
  readyToDispatch,
  shipAvailability,
  installFleetCourier,
  bareFleetdispatchUrl,
} from '../shared/fleetCourier.js';
import {
  MISSION_DEPLOYMENT,
  TARGET_PLANET,
  TARGET_MOON,
  SHIP_ESPIONAGE_PROBE,
} from '../../domain/rules.js';
import { OWNER_FS } from '../../domain/fleetOwnership.js';
import { mayCompleteFleet2 } from '../shared/fleetOwnership.js';
import { EVENT_BOX_LOADED_EVENT } from '../../lib/ogeEvents.js';
import { whenEventBoxReady } from '../shared/eventBoxGate.js';
import { clock } from '../../lib/clock.js';
import { resolveSelection } from '../../domain/fleetPlan.js';
import {
  coordTypeKey,
  findRouteForBody,
  planMicro,
  spyFleet,
  pairTarget,
  pairedOriginKeys,
  fsCollectTarget,
} from './pure.js';
import {
  readCurrentBody,
  readInboundLegs,
  findNextCollectSourceCp,
  findNextPairSourceCp,
  hasMoonAt,
  bodyNameByCoord,
} from './domHelpers.js';

// ─── DOM ids / storage keys ─────────────────────────────────────────────

const FS_UNIFIED_ID = 'oge-fs-unified';
const FS_MICRO_ZONE_ID = 'oge-fs-micro-zone';
const FS_COLLECT_ZONE_ID = 'oge-fs-collect-zone';
const FS_PAIR_ZONE_ID = 'oge-fs-pair-zone';

const FLASH_MS = 1500;
const SENT_LOCK_MS = 3000;
const LONG_PRESS_MS = 2000;

// Colours — distinct from sendExpedition (blue #4aa8ff) / sendColony (cyan #13d1de).
// Daily Run uses pure green: micro & collect both in green family (minimal difference).
const BG_MICRO = FAB_MODULES.fs.color; // green rim (micro zone) — the module's signature colour
const BG_COLLECT = '#43cf72'; // green rim (collect zone, slightly brighter)
const BG_PAIR = '#2fb87a'; // green rim (Drop / Up zone, a teal-leaning green)

/** @typedef {'micro' | 'collect' | 'pair'} ZoneKey */

/** Base rim colour per zone (restored after a toned flash). */
const ZONE_BG = /** @type {Record<ZoneKey, string>} */ ({
  micro: BG_MICRO,
  collect: BG_COLLECT,
  pair: BG_PAIR,
});

// ─── Eventbox readiness gate ────────────────────────────────────────────
// OGame fetches the fleet-event list asynchronously, up to a few seconds
// AFTER page load. Until that XHR lands, `#eventContent` has no ROWS — the
// container itself is server-rendered and present from the start, so its
// mere PRESENCE is NOT a freshness signal. Computed against that empty list
// the DISPATCH label's "next target / N left" is confidently wrong, self-
// correcting only once the rows appear.
//
// So readiness is driven by a real SIGNAL (`whenEventBoxReady`), never by DOM
// presence — and it is the SAME gate the shared button uses for its visual
// disable. One source of truth means the label can never paint a confident
// count while the button is (or has just become) enabled on a half-loaded
// list: enable and compute open together. While not-ready the button sits
// greyed with a "Wait…" label (the shared gate's disabled look; taps are
// swallowed) — a micro send off stale data could duplicate an in-flight
// deployment, so blocking beats guessing.
// The XHR 'load' signal can precede the game's own success handler inserting
// the rows — repaint once more after a settle delay.
const EVENTBOX_SETTLE_MS = 150;

// ─── helpers (impure env reads) ─────────────────────────────────────────

/** @param {string} name */
const urlParam = (name) => new URLSearchParams(location.search).get(name);
/** The caption icon for a target: the game's moon picture for a moon, none
 * for a planet.
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null | undefined} t
 * @returns {import('../shared/button.js').LabelIcon | undefined} */
const targetIcon = (t) =>
  t && t.type === TARGET_MOON
    ? { src: MOON_ICON_URL, cols: 1, rows: 1, x: 0, y: 0, aspect: 1 }
    : undefined;

/** "→ g:s:p" label for a target coord (a moon also gets the
 * {@link targetIcon} drawn after it).
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null | undefined} t */
const targetLabel = (t) =>
  t ? `→ ${t.galaxy}:${t.system}:${t.position}` : '';

/** Like {@link targetLabel} but prefers the body's NAME (resolved from the
 * live planet list) over its coords — planet AND moon. Falls back to coords
 * when the name can't be resolved (e.g. the Spy-16 point, no body of ours).
 * Used where the one target matters by name: Send All (the hub) and Drop / Up.
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null | undefined} t */
const namedTargetLabel = (t) => {
  if (!t) return '';
  const name = bodyNameByCoord(t);
  return name ? `→ ${name}` : targetLabel(t);
};

/** The micro zone's caption: the target body by its NAME — planet and moon
 * alike (the moon icon after it marks the kind); coords when the name can't be
 * resolved. Same as Send All / Drop / Up.
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null | undefined} t */
const microTargetLabel = (t) => namedTargetLabel(t);

/**
 * URL of the OG-E Dashboard extension page, resolved once via
 * `browser/chrome.runtime.getURL`. Empty string when the WebExtension
 * runtime API isn't present (test environments) — {@link openDashboardRoutes}
 * guards on this. Mirrors the resolver in `settingsUi/sections/data.js`
 * (kept local — a feature must not import another feature).
 *
 * @type {string}
 */
const DASHBOARD_URL = (() => {
  try {
    const g = /** @type {any} */ (/** @type {unknown} */ (globalThis));
    const ns = g.browser ?? g.chrome;
    const url = ns?.runtime?.getURL?.('dashboard.html');
    return typeof url === 'string' ? url : '';
  } catch {
    return '';
  }
})();

/**
 * Open the Dashboard's Daily Run tab in a new tab, pre-selecting the
 * current universe (`?host=`) and deep-linking the routes tab (`?tab=routes`).
 * No-op (returns false) when the runtime URL is unavailable, so the caller
 * can fall back to an in-place hint.
 *
 * @returns {boolean} Whether the dashboard was opened.
 */
const openDashboardRoutes = () => {
  if (!DASHBOARD_URL) return false;
  const universeId = parseUniverseId(location.host);
  const url =
    DASHBOARD_URL +
    (universeId ? `?host=${encodeURIComponent(universeId)}&tab=routes` : '?tab=routes');
  window.open(url, '_blank');
  return true;
};

/**
 * Whether this body can fly the Spy-16 leg (it needs one espionage probe).
 * Unknown availability (off fleetdispatch) counts as yes, so the off-page tap
 * still navigates; the fleetdispatch page then decides with real numbers.
 *
 * @returns {boolean}
 */
const canSpyHere = () => {
  const avail = shipAvailability();
  return !avail || (avail[SHIP_ESPIONAGE_PROBE] ?? 0) > 0;
};

/**
 * The micro zone's plan on the current body — the decisions live in the pure
 * {@link planMicro} (route order, "already in the air" guard, the own-body
 * Spy-16 trick); this only gathers the page inputs.
 *
 * @param {import('../../state/dailyRunRoutes.js').Route} route
 * @returns {ReturnType<typeof planMicro>}
 */
const microPlan = (route) => planMicro(route, readCurrentBody(), readInboundLegs(), canSpyHere());

/**
 * The cp of the next body still needing its Drop / Up (same kind as the one
 * you stand on), or `null`.
 *
 * @returns {string | null}
 */
const nextPairSourceCp = () =>
  findNextPairSourceCp(pairedOriginKeys(readInboundLegs()), readCurrentBody()?.type ?? TARGET_PLANET);

/**
 * Set of {@link coordTypeKey}s of bodies that already have a deployment
 * inbound to `target` — the "already collected" guard for the next-source
 * walk. Type-aware on BOTH ends: a deployment from moon A must not mark
 * the PLANET at A as collected (and vice versa).
 *
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null} target
 * @returns {Set<string>}
 */
const collectedOriginKeys = (target) => {
  const set = new Set();
  if (!target) return set;
  const tkt = coordTypeKey(target);
  // Collect always deploys (parks everything on the target), so the "already
  // collected" guard only counts inbound DEPLOYMENT legs.
  for (const leg of readInboundLegs()) {
    if (leg.mission === MISSION_DEPLOYMENT && leg.origin && coordTypeKey(leg.dest) === tkt) {
      set.add(coordTypeKey(leg.origin));
    }
  }
  return set;
};

/**
 * The kind of body the CURRENT collect leg departs from — decides whether
 * the next-source walk advances planet→planet or moon→moon (a run started
 * on a moon stays on moons). Falls back to the planet walk when the
 * current body can't be read.
 *
 * @returns {number}
 */
const collectSourceType = () => readCurrentBody()?.type ?? TARGET_PLANET;

// ─── pre-tap availability checks (snapshot-driven, null = unknown) ──────

/**
 * The route's micro-fleet shortfall on the current body, or `null` when the
 * fleet can be filled — or when availability is UNKNOWN (off the
 * fleetdispatch page / no snapshot yet), so the off-page tap still
 * navigates instead of false-flagging "no ships".
 *
 * @param {{ fleet: Array<{ shipId: number | string, count: number | string }> }} route
 * @returns {{ have: number, want: number } | null}
 */
const microShortfall = (route) => {
  const avail = shipAvailability();
  if (!avail) return null;
  const sel = resolveSelection(
    { kind: 'list', ships: route.fleet.map((f) => ({ id: Number(f.shipId), qty: Number(f.count), frac: 1 })) },
    avail,
  );
  if (sel.ok) return null;
  const s = sel.shortfalls[0];
  return { have: s?.have ?? 0, want: s?.want ?? 0 };
};

/**
 * Whether the current planet has NOTHING for a Send All to take — i.e. the
 * snapshot is present and holds zero ships. `false` when availability is
 * unknown (no snapshot), so off-page behaviour is untouched.
 *
 * @returns {boolean}
 */
const collectPlanetEmpty = () => {
  const avail = shipAvailability();
  return !!avail && !resolveSelection({ kind: 'all' }, avail).ok;
};

/**
 * The Drop / Up target for the current body — its own planet (on a moon) or
 * its own moon (on a planet) — or `null` when there is none (unreadable body,
 * or a planet without a moon).
 *
 * @returns {import('../../state/dailyRunRoutes.js').TargetCoord | null}
 */
const currentPairTarget = () => {
  const body = readCurrentBody();
  if (!body) return null;
  if (body.type !== TARGET_MOON && !hasMoonAt(body)) return null;
  return pairTarget(body);
};

// ─── label painting ─────────────────────────────────────────────────────

/**
 * Paint a zone with up to three lines: main text, optional subtitle below,
 * optional micro-hint at the bottom. Renders through the SHARED
 * {@link renderLines} + {@link labelLines} so this button reads exactly
 * like sendColony / sendExpedition (one source of truth for the font sizes).
 *
 * @param {HTMLElement | null} el
 * @param {string} big
 * @param {string} [small]   subtitle below main
 * @param {string} [hint]    micro-hint at bottom (low-weight)
 * @param {import('../shared/button.js').LabelIcon} [smallIcon] sprite cell after the subtitle
 * @returns {void}
 */
const setLabel = (el, big, small, hint, smallIcon) => {
  if (!el) return;
  // Skip identical repaints: renderLines rebuilds the label DOM from scratch,
  // so repainting the SAME content (the 1 Hz reconciler recomputes it every
  // second) would visibly re-render the text for nothing. The last-painted
  // signature rides on the zone element, so it resets with every mount.
  const iconSig = smallIcon ? `${smallIcon.x},${smallIcon.y}` : '';
  const sig = `${big}\u0000${small ?? ''}\u0000${hint ?? ''}\u0000${iconSig}`;
  if (el.dataset.ogeLabelSig === sig) return;
  el.dataset.ogeLabelSig = sig;
  // Paint into the shared Button's label span so the ring/ripple
  // decoration (on the wrap) survives; fall back to the element itself.
  const target = el.querySelector('.' + LABEL_CLASS) || el;
  renderLines(
    /** @type {HTMLElement} */ (target),
    labelLines({ main: big, sub: small, hint, subIcon: smallIcon }),
  );
};

/**
 * The shared {@link makeButton} controller — owns geometry, placement,
 * the engraved ring, drag, the collect-zone long-press + sweep, and
 * focus persistence. `null` until mounted. Module-scope (not install-scope)
 * because the flash tone helpers below need `setBg` — same pattern as
 * sendColony / sendExpedition.
 *
 * @type {import('../shared/button.js').Button | null}
 */
let controller = null;

/**
 * Pending flash-restore timer. Non-null ⇒ a transient label is on screen and
 * refresh() must hold (see the "Label stability" header note). Overlapping
 * flashes coalesce onto one timer — the last always restores the real state —
 * exactly like sendExpedition's capLabelTimer.
 *
 * @type {ReturnType<typeof setTimeout> | null}
 */
let flashTimer = null;

/**
 * Which zone key the current flash TONED (rim recoloured), or `null`. Unlike
 * the label, zone rims are painted once at mount and never touched by
 * `refresh()` — so a toned flash must put the base colour back itself, both
 * when the restore timer fires and when a new tap/flash supersedes it.
 *
 * @type {ZoneKey | null}
 */
let flashTonedZone = null;

/**
 * Zone key for a zone element (flash callers hold the element, `setBg` wants
 * the key).
 *
 * @param {HTMLElement} el
 * @returns {ZoneKey}
 */
const zoneKeyOf = (el) =>
  el.id === FS_MICRO_ZONE_ID ? 'micro' : el.id === FS_PAIR_ZONE_ID ? 'pair' : 'collect';

/** Zone element id per zone key. */
const ZONE_ID = /** @type {Record<ZoneKey, string>} */ ({
  micro: FS_MICRO_ZONE_ID,
  collect: FS_COLLECT_ZONE_ID,
  pair: FS_PAIR_ZONE_ID,
});

/**
 * Restore the base rim of the zone the last flash toned. No-op when the last
 * flash was toneless (or the button is gone).
 *
 * @returns {void}
 */
const restoreFlashTone = () => {
  if (flashTonedZone === null) return;
  controller?.setBg(flashTonedZone, ZONE_BG[flashTonedZone]);
  controller?.setError(false);
  flashTonedZone = null;
};

/**
 * Flash a transient label on an element — optionally recolouring the zone's
 * rim with a shared status tone (see `shared/statusTones.js`: TONE_ERROR for
 * failed taps, TONE_WAIT for "nothing to act on right now") — then restore
 * the rim and repaint via {@link refresh}.
 *
 * @param {HTMLElement | null} el
 * @param {string} text
 * @param {string} [tone]  status rim colour for the flash's duration.
 * @returns {void}
 */
const flash = (el, text, tone) => {
  if (!el) return;
  if (flashTimer !== null) clearTimeout(flashTimer);
  // A back-to-back flash on the OTHER zone must not leave the first one toned.
  restoreFlashTone();
  setLabel(el, text);
  if (tone) {
    const key = zoneKeyOf(el);
    controller?.setBg(key, tone);
    flashTonedZone = key;
    // Every toned flash is either TONE_ERROR or TONE_WAIT (see the doc above)
    // — both ring the oczko; a toneless flash (the plain busy/progress text)
    // never does.
    controller?.setError(true);
  }
  flashTimer = setTimeout(() => {
    flashTimer = null;
    restoreFlashTone();
    refresh();
  }, FLASH_MS);
};

/**
 * Sticky "Error" on a zone — a fleet1→fleet2 selection never resolved. Unlike
 * {@link flash} this does NOT auto-restore: it latches {@link errorMode} (so
 * `refresh()` holds and the 1 Hz ticker can't repaint it away), and the next
 * tap reloads a clean fleetdispatch (see {@link handleZone}).
 *
 * @param {HTMLElement | null} el
 * @param {string} text
 * @returns {void}
 */
const paintZoneError = (el, text) => {
  if (!el) return;
  if (flashTimer !== null) { clearTimeout(flashTimer); flashTimer = null; }
  restoreFlashTone();
  errorMode = true;
  el.title = 'Fleet setup failed (fleet1 → fleet2). Tap to reload and retry from the start.';
  setLabel(el, text);
  controller?.setBg(zoneKeyOf(el), TONE_ERROR);
  controller?.setError(true);
};

// ─── redirect handoff ───────────────────────────────────────────────────

/**
 * How long the landing check stays armed. A post-send navigation lands within
 * a couple of seconds; past this the stash is stale (the player walked off on
 * their own) and healing would yank them somewhere they didn't ask for.
 */
const LANDING_CHECK_MS = 30_000;

/**
 * Write BOTH post-send stashes: the bridge handoff (consumed at send time to
 * rewrite the game's `redirectUrl`) and the landing check
 * ({@link DAILY_RUN_LANDING_KEY}) the next page load verifies against.
 *
 * @param {string} url  Absolute URL this send should land on.
 * @returns {void}
 */
const stashRedirect = (url) => {
  safeLS.set(DAILY_RUN_REDIRECT_KEY, url);
  safeLS.set(DAILY_RUN_LANDING_KEY, JSON.stringify({ url, at: Date.now() }));
};

/**
 * Stash the post-send redirect for a MICRO send: bare fleetdispatch on the
 * same body (so the next tap re-derives the next target from a refreshed
 * event ticker). Written synchronously, just before the dispatch click.
 *
 * @returns {void}
 */
const stashMicroRedirect = () => {
  stashRedirect(bareFleetdispatchUrl(urlParam('cp')));
};

/**
 * Stash the post-send redirect for a COLLECT send: with `Next` on, the next
 * body still needing collection (same kind as the one we're sending from —
 * planet runs hop planets, moon runs hop moons), already aimed at the collect
 * target; no redirect when nothing's left — the game's own redirect stands.
 * With `Next` off, this same body (as Drop / Up does).
 *
 * @param {import('../../state/dailyRunRoutes.js').TargetCoord | null} target
 * @returns {void}
 */
const stashCollectRedirect = (target) => {
  if (!target) return;
  if (dailyRunRoutesStore.get().collectNext === false) {
    stashRedirect(bareFleetdispatchUrl(urlParam('cp')));
    return;
  }
  const nextCp = findNextCollectSourceCp(
    collectedOriginKeys(target),
    coordTypeKey(target),
    collectSourceType(),
  );
  if (!nextCp) return;
  // Bare fleetdispatch on the next body still needing collection; the
  // courier re-selects + re-targets there on the next tap (the collect
  // target comes from the store, not the URL).
  stashRedirect(bareFleetdispatchUrl(nextCp));
};

/**
 * Stash the post-send redirect for a DROP / UP send: with `Next` on, the next
 * body of the same kind still needing its Drop / Up; otherwise (or when none
 * is left) this same body.
 *
 * @returns {void}
 */
const stashPairRedirect = () => {
  const nextCp = dailyRunRoutesStore.get().pairNext !== false ? nextPairSourceCp() : null;
  stashRedirect(bareFleetdispatchUrl(nextCp || urlParam('cp')));
};

/**
 * Post-send landing check — run once per page load, before anything else.
 *
 * Reads (and immediately clears) the stash written beside the bridge handoff.
 * If it is fresh and we did NOT land on the body it named, something navigated
 * over our redirect — in practice AGR's "fleet save" jumping to the next planet
 * — so go back where the run was headed. The stash is removed BEFORE the
 * navigation, so a second miss simply gives up rather than looping.
 *
 * Compares the `cp` (body) param only: the game may add its own params to the
 * URL it finally settles on, and the body is the thing the run cares about.
 *
 * @returns {boolean} True when a corrective navigation was fired.
 */
const healPostSendLanding = () => {
  const raw = safeLS.get(DAILY_RUN_LANDING_KEY);
  if (!raw) return false;
  safeLS.remove(DAILY_RUN_LANDING_KEY);
  /** @type {{ url?: unknown, at?: unknown }} */
  let stash;
  try {
    stash = JSON.parse(raw);
  } catch {
    return false;
  }
  const url = typeof stash.url === 'string' ? stash.url : '';
  const at = typeof stash.at === 'number' ? stash.at : 0;
  if (!url || Date.now() - at > LANDING_CHECK_MS) return false;
  /** @type {string} */
  let wantCp;
  try {
    wantCp = new URL(url, location.href).searchParams.get('cp') || '';
  } catch {
    return false;
  }
  if (!wantCp || wantCp === (urlParam('cp') || '')) return false;
  location.replace(url);
  return true;
};

/** Short label for a rejected sendFleet, by error code.
 * @param {number | null | undefined} code */
const sendErrorLabel = (code) => (code === 140026 ? 'No fuel' : 'Failed');

// ─── click handlers ─────────────────────────────────────────────────────

/** @type {boolean} */
let busy = false;
/**
 * False while the game's async event-list XHR hasn't landed on this page
 * view (see the Eventbox readiness gate constants). Initialised per
 * install; the `true` default keeps standalone `refresh()` paints ungated.
 *
 * @type {boolean}
 */
let eventBoxReady = true;
/**
 * The order whose select() succeeded and is now ready to dispatch — set on
 * tap 1, consumed on tap 2 to stash the right post-send redirect. `null`
 * when no select is currently armed.
 *
 * `spy` marks a micro order flying the own-body Spy-16 leg (armed label).
 *
 * @type {{ mode: ZoneKey, target: import('../../state/dailyRunRoutes.js').TargetCoord, spy?: boolean } | null}
 */
let pending = null;

/**
 * Sticky-error latch. Set when a fleet1→fleet2 selection failed with the
 * generic "Error" verdict (the new game version occasionally throws mid-walk):
 * the errored zone shows "Error" and, unlike a normal flash, does NOT fade —
 * `refresh()` holds while this is set. The NEXT tap on either zone reloads a
 * clean fleetdispatch (restart from fleet1); the reload clears the latch. A
 * retry almost always then completes. Enumerated verdicts (No ships, Max
 * fleets, …) stay transient — only the generic Error latches.
 *
 * @type {boolean}
 */
let errorMode = false;

/**
 * Build the {@link import('../shared/fleetCourier.js').FleetOrder} for a
 * zone, or a `{ flash }` describing why we can't. Micro → the route's
 * single-ship fleet (frac 1) to the next un-sent target; Collect → all
 * ships to the stored collect target.
 *
 * Drop / Up → everything (per the Drop / Up most/all knobs) to the other body
 * at the same slot. A `{ nav }` result means "nothing to send here — go to
 * this cp" (an empty body proposing the next one; the label already says so).
 *
 * @param {ZoneKey} mode
 * @returns {{ order: import('../shared/fleetCourier.js').FleetOrder, spy?: boolean } | { flash: string, tone?: string, openDash?: boolean } | { nav: string }}
 */
const buildOrder = (mode) => {
  if (mode === 'micro') {
    const route = findRouteForBody(dailyRunRoutesStore.get().routes, readCurrentBody());
    if (!route) return { flash: 'No route', tone: TONE_ERROR, openDash: true };
    const { next } = microPlan(route);
    // Exhaustion, not failure — the day's work here is done (amber, like
    // expedition's 'All sent').
    if (!next) return { flash: 'All sent', tone: TONE_WAIT };
    const fleet = next.spy ? spyFleet(route.fleet) : route.fleet;
    // Hard gate BEFORE any courier action: a micro-fleet that can't be
    // filled must never start the select→continue walk (the label already
    // says why — see refresh()).
    if (microShortfall({ fleet })) return { flash: 'No ships', tone: TONE_ERROR };
    return {
      spy: next.spy,
      order: {
        spec: {
          kind: 'list',
          ships: fleet.map((f) => ({ id: Number(f.shipId), qty: Number(f.count), frac: 1 })),
        },
        target: next.target,
        mission: next.mission,
        owner: OWNER_FS,
        zeroResources: true,
        speedStep: 10,
      },
    };
  }
  if (mode === 'pair') {
    const cfg = dailyRunRoutesStore.get();
    const target = currentPairTarget();
    if (!target) return { flash: 'No moon', tone: TONE_ERROR };
    if (collectPlanetEmpty()) {
      const nextCp = nextPairSourceCp();
      // Exhaustion, not failure — every pair is done (amber).
      return nextCp ? { nav: nextCp } : { flash: 'All done', tone: TONE_WAIT };
    }
    return {
      order: {
        spec: { kind: 'all' },
        selectMostShips: cfg.pairShips !== 'all',
        target,
        mission: cfg.pairMission ?? MISSION_DEPLOYMENT,
        resources: cfg.pairResources === 'all' ? 'all' : 'most',
        owner: OWNER_FS,
      },
    };
  }
  const cfg = dailyRunRoutesStore.get();
  const target = cfg.collectTarget;
  if (!target) return { flash: 'No target', tone: TONE_ERROR };
  return {
    order: {
      spec: { kind: 'all' },
      // Ship + resource selection mirror AGR's "send most/all" buttons; both
      // default to "most" (leave a reserve) unless explicitly set to "all".
      selectMostShips: cfg.collectShips !== 'all',
      target,
      mission: cfg.collectMission ?? MISSION_DEPLOYMENT,
      resources: cfg.collectResources === 'all' ? 'all' : 'most',
      owner: OWNER_FS,
    },
  };
};

/**
 * Map a courier failure reason to a short, standardised zone flash + its
 * status tone. Everything here is a failed attempt (TONE_ERROR) except
 * 'notReady' — a valid tap the game just isn't ready for yet (TONE_WAIT).
 *
 * The `retry` flag marks the generic fleet1→fleet2 failure (the game threw /
 * the courier couldn't reach fleet2): those latch a sticky, tap-to-reload
 * Error (see {@link paintZoneError}); every enumerated verdict stays transient.
 *
 * @param {string | undefined} reason
 * @returns {{ text: string, tone: string, retry?: boolean }}
 */
const reasonLabel = (reason) => {
  switch (reason) {
    case 'allFleets': return { text: 'Max fleets', tone: TONE_ERROR };
    case 'noShips': return { text: 'No ships', tone: TONE_ERROR };
    case 'empty': return { text: 'No ships', tone: TONE_ERROR };
    case 'noShip': return { text: 'No ship', tone: TONE_ERROR };
    case 'noMoon': return { text: 'No moon', tone: TONE_ERROR };
    case 'reserved': return { text: 'Reserved', tone: TONE_ERROR };
    // Not a failure: everything here is inside the player's AGR reserve.
    case 'reserveOnly': return { text: 'Reserve', tone: TONE_WAIT };
    case 'mission': return { text: 'Bad target', tone: TONE_ERROR };
    case 'notReady': return { text: 'Wait…', tone: TONE_WAIT };
    case 'noFleet2': return { text: 'Error', tone: TONE_ERROR, retry: true };
    case 'timeout': return { text: 'Error', tone: TONE_ERROR, retry: true };
    default: return { text: 'Error', tone: TONE_ERROR, retry: true };
  }
};

/**
 * Unified two-tap handler for both zones. Branches on the live fleetdispatch
 * step (read from the DOM via the courier), NOT on URL params:
 *   • off fleetdispatch → navigate to a bare fleetdispatch (the courier
 *     selects the fleet + target in-page; no second reload);
 *   • step 1 → tap 1 "Wybór": select the fleet + target, walk to a ready
 *     step 2 (label sits on "Wait…" until the game marks dispatch ready);
 *   • step 2 + ready → tap 2 "Wysłanie": stash the post-send redirect and
 *     fire the one server-visible action (dispatch).
 *
 * @param {ZoneKey} mode
 * @returns {Promise<void>}
 */
const handleZone = async (mode) => {
  // Sticky-error retry: a tap while an "Error" is latched reloads a clean
  // fleetdispatch (restart from fleet1) — the reload itself clears errorMode.
  // Any zone reloads: the error means the shared fleet1→fleet2 flow is stuck.
  if (errorMode) {
    errorMode = false;
    location.href = bareFleetdispatchUrl();
    return;
  }
  if (busy) return;
  const zone = document.getElementById(ZONE_ID[mode]);
  // Event list not loaded yet — any target/in-flight derivation would run
  // on stale data; the label already says Wait…, the tap just re-flashes it.
  // Deliberately TONELESS: during the load gate every command button wears
  // the module ring + grey fill (see sendColony's gate paint); amber is for
  // post-tap "not now" verdicts on a loaded page.
  if (!eventBoxReady) {
    flash(zone, 'Wait…');
    return;
  }
  // A new tap supersedes any flash still on screen — drop its restore timer
  // so the flow below owns the label (refresh() holds while it's pending),
  // and put back the rim the flash may have toned.
  if (flashTimer !== null) {
    clearTimeout(flashTimer);
    flashTimer = null;
  }
  restoreFlashTone();
  const s = courierStep();

  // Tap 2 — dispatch (only when the game says it's ready). The redirect is
  // stashed BEFORE the click (deployRedirect consumes it on the send-phase);
  // we await the game's result and, on a rejected send (e.g. no fuel), drop
  // that stash and surface the error instead of a false "Sent".
  if (s === 'fleet2') {
    // Ownership gate (T5): treat fleet2 as "our tap 2" only when our own
    // tap 1 armed it (pending) AND the ownership session still names us.
    // Anything else — the player's manual send, AGR's routine, another OG-E
    // button — must not be dispatched from here: block and route to a bare
    // fleetdispatch so the next tap starts from a clean fleet1.
    if (!pending || !mayCompleteFleet2(OWNER_FS).allowed) {
      location.href = bareFleetdispatchUrl();
      return;
    }
    if (!readyToDispatch()) {
      // Armed, but the game re-flagged the dispatch `.off` (async fleet2
      // re-validation). Not a dead tap: say so; the next tap fires once the
      // game clears the flag again.
      flash(zone, 'Wait…', TONE_WAIT);
      return;
    }
    if (mode === 'micro') stashMicroRedirect();
    else if (mode === 'pair') stashPairRedirect();
    else stashCollectRedirect(dailyRunRoutesStore.get().collectTarget);
    busy = true;
    setLabel(zone, 'Wait…');
    dimAll(true);
    const r = await courierDispatch(OWNER_FS).catch(
      () => /** @type {{ ok: boolean, errorCode?: number | null, reason?: string }} */ ({ ok: false }),
    );
    if (!r.ok) {
      safeLS.remove(DAILY_RUN_REDIRECT_KEY);
      // No send, no navigation to verify — drop the landing check too, or the
      // next page load would "correct" a move the player made themselves.
      safeLS.remove(DAILY_RUN_LANDING_KEY);
      // Belt-and-braces: the gate above already vetted ownership, but keep
      // the courier's own refusal mapped to the same recovery as sendColony.
      if (r.reason === 'foreign') {
        location.href = bareFleetdispatchUrl();
        return;
      }
      busy = false;
      dimAll(false);
      flash(zone, sendErrorLabel(r.errorCode), TONE_ERROR);
      return;
    }
    // Success → the game navigates via the stashed redirect; keep the WHOLE
    // button locked + greyed on "Sent" until that reload lands (busy holds
    // refresh() off, so no background repaint can overwrite it) — the same
    // post-send stillness sendExpedition shows. lockBriefly's timeout is only
    // the safety net for the rare no-reload failure.
    setLabel(zone, 'Sent');
    pending = null;
    lockBriefly();
    return;
  }

  // Off fleetdispatch — go there (bare); the next tap selects in-page.
  if (s === 'off') {
    const built = buildOrder(mode);
    if ('nav' in built) {
      location.href = bareFleetdispatchUrl(built.nav);
      return;
    }
    if ('flash' in built) {
      if (built.openDash && openDashboardRoutes()) return;
      flash(zone, built.flash, built.tone);
      return;
    }
    location.href = bareFleetdispatchUrl();
    return;
  }

  // Tap 1 — select the fleet + target and prepare a ready step 2.
  const built = buildOrder(mode);
  // Drop / Up on an empty body: the tap accepts the jump the label proposes.
  if ('nav' in built) {
    location.href = bareFleetdispatchUrl(built.nav);
    return;
  }
  if ('flash' in built) {
    if (built.openDash && openDashboardRoutes()) return;
    flash(zone, built.flash, built.tone);
    return;
  }
  // Send All on an EMPTY planet: nothing to take here, so instead of a dead
  // "No ships" the tap accepts the jump the label proposes — straight to the
  // next planet still needing collection (same walk as the post-send
  // redirect). Nothing left → everything is collected.
  if (mode === 'collect' && collectPlanetEmpty()) {
    const target = dailyRunRoutesStore.get().collectTarget;
    const nextCp = target
      ? findNextCollectSourceCp(
          collectedOriginKeys(target),
          coordTypeKey(target),
          collectSourceType(),
        )
      : null;
    if (!nextCp) {
      // Exhaustion, not failure — everything is collected (amber).
      flash(zone, 'All done', TONE_WAIT);
      return;
    }
    location.href = bareFleetdispatchUrl(nextCp);
    return;
  }
  // Starting a fresh tap 1 invalidates any previously armed order — the
  // armed label must never survive into a new selection walk.
  pending = null;
  busy = true;
  setLabel(zone, 'Wait…');
  dimAll(true);
  const r = await courierSelect(built.order).catch(
    () => /** @type {import('../shared/fleetCourier.js').SelectResult} */ ({ ok: false }),
  );
  busy = false;
  dimAll(false);
  if (!r.ok) {
    // "Most" left nothing to send: this body holds only the AGR reserve. For
    // the run that is the same as an empty body — so with Next on, the tap
    // moves on to the next one instead of stalling the series here.
    if (r.reason === 'reserveOnly' && mode !== 'micro') {
      const cfg = dailyRunRoutesStore.get();
      const walkOn = mode === 'pair' ? cfg.pairNext !== false : cfg.collectNext !== false;
      const nextCp = !walkOn
        ? null
        : mode === 'pair'
          ? nextPairSourceCp()
          : findNextCollectSourceCp(
              collectedOriginKeys(built.order.target),
              coordTypeKey(built.order.target),
              collectSourceType(),
            );
      if (nextCp) {
        location.href = bareFleetdispatchUrl(nextCp);
        return;
      }
    }
    const fail = reasonLabel(r.reason);
    // fleet1 → fleet2 failure → sticky, tap-to-reload Error; other verdicts fade.
    if (fail.retry) paintZoneError(zone, fail.text);
    else flash(zone, fail.text, fail.tone);
    return;
  }
  pending = { mode, target: built.order.target, spy: built.spy };
  refresh();
};

/**
 * The zone the player just used grows (the other two shrink) and stays that
 * way across the reload a send causes — a run is a series of taps on ONE zone,
 * and a third of the button is a small target on a phone. Only ever a response
 * to the player's own tap or hold; the layout never moves by itself.
 *
 * @param {ZoneKey} mode
 */
const focusZone = (mode) => {
  if (readDailyRunFocus() === mode) return;
  writeDailyRunFocus(mode);
  controller?.setFocus(mode);
};

/**
 * How long after an event-list refresh we look for a new fleet-save: the alarm
 * clock's own scan of that same refresh publishes the detected set a moment
 * later, and we read what it published.
 */
const FS_TARGET_LOOK_MS = 600;

/**
 * A newly launched fleet-save moves the Send All target to where it lands (see
 * {@link fsCollectTarget} for the rule). Holding Send All still sets the target
 * by hand, and that choice stays until the next NEW fleet-save.
 *
 * Reads only what the alarm clock already detected from the player's own
 * fleets; writes only OG-E's own setting. Waits for the route store to load so
 * the write can never land on a not-yet-loaded (empty) config.
 *
 * @returns {Promise<void>}
 */
const followNewFleetSave = async () => {
  await whenDailyRunRoutesHydrated();
  const { target, seen } = fsCollectTarget(readFleetSaveEntries(), readDailyRunFsSeen());
  writeDailyRunFsSeen(seen);
  if (!target) return;
  const cur = dailyRunRoutesStore.get().collectTarget;
  if (cur && coordTypeKey(cur) === coordTypeKey(target)) return;
  dailyRunRoutesStore.update((prev) => ({ ...prev, collectTarget: target }));
  flushDailyRunRoutesStore();
  void stampDailyRunRoutesChanged();
  refresh();
};

/** Centre tap: back to three equal thirds. */
const onCenterClick = () => {
  clearDailyRunFocus();
  controller?.setFocus(null);
};

const onMicroClick = () => { focusZone('micro'); void handleZone('micro'); };
const onCollectClick = () => { focusZone('collect'); void handleZone('collect'); };
const onPairClick = () => { focusZone('pair'); void handleZone('pair'); };

/** Grey a zone out (or restore it) to show it's working / locked. Routed
 * through the shared controller's `setDim` — NOT a direct `zone.style.opacity`
 * write — so the greying matches every other FAB (fill+label to .5, rim kept)
 * AND the central logo greys once BOTH zones are dim, exactly like
 * sendExpedition's single-zone lock (via the shared `syncNodeDim`). The old
 * inline-opacity path skipped that logo step, leaving the node lit while both
 * halves were busy.
 * @param {ZoneKey} key @param {boolean} on */
const dimZone = (key, on) => {
  controller?.setDim(key, on);
};

/** Grey EVERY zone (or restore them). `busy` swallows taps on all zones,
 * so the grey must cover all of them too — the whole button reads busy (logo
 * included), exactly like sendExpedition's single-zone lock.
 * @param {boolean} on */
const dimAll = (on) => {
  dimZone('micro', on);
  dimZone('collect', on);
  dimZone('pair', on);
};

/**
 * Collect-zone LONG-PRESS. Mark the body you're currently on as the ad-hoc
 * collect target and persist it immediately.
 *
 * @returns {void}
 */
const onSetTargetClick = () => {
  focusZone('collect');
  const collectZone = document.getElementById(FS_COLLECT_ZONE_ID);
  const body = readCurrentBody();
  if (!body) {
    // Couldn't read the current body off the page — a failed gesture (rose).
    flash(collectZone, '?', TONE_ERROR);
    return;
  }
  dailyRunRoutesStore.update((prev) => ({ ...prev, collectTarget: body }));
  // Persist now — the user may navigate away before the debounce fires.
  flushDailyRunRoutesStore();
  // Stamp the cross-device sync clock so this collect-target change wins
  // the next whole-universe newest-wins merge.
  void stampDailyRunRoutesChanged();
  refresh();
};

/** Lock (and grey) the whole button while a dispatch + reload settles. In
 * the happy path the stashed redirect reloads the page well within the
 * window; the timeout only recovers the rare dispatch that never navigates. */
const lockBriefly = () => {
  busy = true;
  dimAll(true);
  setTimeout(() => {
    busy = false;
    dimAll(false);
    refresh();
  }, SENT_LOCK_MS);
};

// ─── refresh (repaint unified button) ───────────────────────────────────

/**
 * Reflect the eventbox gate on the button: while the event list hasn't
 * loaded, hold an honest "Wait…" on both labels (a count computed off the
 * empty list would be confidently wrong).
 *
 * The rim deliberately stays the module colour: the visual grey comes from
 * the shared readiness gate (`gateUntilEventBox` → `aria-disabled` greys
 * fill, label and oczko), the SAME look sendExpedition wears during load.
 * The amber rim this used to paint made Daily Run the one button with a
 * gold ring while greyed — the exact inconsistency it was told not to have.
 *
 * @param {Array<HTMLElement | null>} zones
 * @returns {void}
 */
const paintEventBoxGate = (zones) => {
  if (eventBoxReady) return;
  for (const z of zones) setLabel(z, 'Wait…', undefined, '(event list)');
};

/**
 * Recompute and repaint the unified button from current DOM + store state.
 *
 * @returns {void}
 */
const refresh = () => {
  // Repaint hold — the label-stability contract (see the header note): while
  // a tap is in flight (busy: select walk, dispatch, post-send lock) or a
  // transient flash is on screen, the routine repaint drivers (1 Hz
  // reconciler, store/eventbox events) must NOT overwrite the label the
  // owning flow painted. That flow repaints via refresh() when it ends.
  if (busy || flashTimer !== null || errorMode) return;
  const microZone = document.getElementById(FS_MICRO_ZONE_ID);
  const collectZone = document.getElementById(FS_COLLECT_ZONE_ID);
  const pairZone = document.getElementById(FS_PAIR_ZONE_ID);
  paintEventBoxGate([microZone, collectZone, pairZone]);
  if (!eventBoxReady) return;
  // Armed = OUR tap 1 completed and the form still sits on fleet2.
  // Deliberately NOT gated on readyToDispatch(): the game re-validates
  // fleet2 asynchronously (checkTarget re-fires, resources recompute) and
  // briefly re-adds `.off` — keying the LABEL on that made "(tap to send)"
  // flap against the idle state. select() resolves ok only once dispatch was
  // ready, and tap 2 re-checks readiness itself, so the armed label can
  // never cause an unready send.
  const armed = courierStep() === 'fleet2' ? pending : null;

  // DISPATCH (top / micro) label.
  if (microZone) {
    const route = findRouteForBody(dailyRunRoutesStore.get().routes, readCurrentBody());
    if (!route) {
      setLabel(microZone, 'Setup', undefined, '(no routes)');
    } else if (armed && armed.mode === 'micro') {
      setLabel(microZone, armed.spy ? 'Spy' : 'Send', microTargetLabel(armed.target), '(tap to send)', targetIcon(armed.target));
    } else {
      const { next, left } = microPlan(route);
      if (!next) {
        setLabel(microZone, 'Done', undefined, 'all sent');
      } else {
        const short = microShortfall({ fleet: next.spy ? spyFleet(route.fleet) : route.fleet });
        if (short) {
          // Not enough ships for the micro-fleet — say so persistently
          // (and buildOrder blocks the tap with the same message).
          setLabel(microZone, 'No ships', `${short.have}/${short.want}`);
        } else {
          // 'Spy' = the own-body Spy-16 trip (see pure.js microLegs).
          setLabel(microZone, next.spy ? 'Spy' : 'Send', microTargetLabel(next.target), `${left} left`, targetIcon(next.target));
        }
      }
    }
  }

  // Drop / Up (lower-left) label — own moon → own planet, or the reverse.
  if (pairZone) {
    const body = readCurrentBody();
    const word = body?.type === TARGET_MOON ? 'Drop' : 'Up';
    const target = currentPairTarget();
    if (!target) {
      setLabel(pairZone, 'Up', undefined, 'no moon');
    } else if (armed && armed.mode === 'pair') {
      setLabel(pairZone, word, namedTargetLabel(target), '(tap to send)', targetIcon(target));
    } else if (collectPlanetEmpty()) {
      // Nothing to take here — the tap walks on (see buildOrder).
      setLabel(pairZone, 'Empty', body?.type === TARGET_MOON ? '→ next moon' : '→ next planet');
    } else {
      setLabel(pairZone, word, namedTargetLabel(target), undefined, targetIcon(target));
    }
  }

  // Send All (bottom / collect) label — TAP sends, LONG-PRESS sets target.
  if (collectZone) {
    const t = dailyRunRoutesStore.get().collectTarget;
    if (!t) {
      setLabel(collectZone, 'Send All', undefined, '(hold to set)');
    } else if (armed && armed.mode === 'collect') {
      setLabel(collectZone, 'Send All', namedTargetLabel(t), '(tap to send)', targetIcon(t));
    } else if (collectPlanetEmpty()) {
      // Nothing to take here — propose the jump; the tap performs it
      // (see handleZone). Mirrors the post-send "advance to the next
      // source" flow, just without a send.
      setLabel(
        collectZone,
        'Empty',
        collectSourceType() === TARGET_MOON ? '→ next moon' : '→ next planet',
      );
    } else {
      setLabel(collectZone, 'Send All', namedTargetLabel(t), '(hold to change)', targetIcon(t));
    }
  }
};

// ─── mount / dispose ────────────────────────────────────────────────────

/** @type {{ dispose: () => void } | null} */
let installed = null;

/**
 * Install the unified fleet-save button. Idempotent — a second call returns the
 * same dispose fn. Gated on `settings.showDailyRunButton`; flipping it at
 * runtime mounts/removes the widget live.
 *
 * @returns {() => void} Dispose handle.
 */
export const installDailyRun = () => {
  if (installed) return installed.dispose;

  // A send from the previous page may have been redirected away from under us
  // (AGR's fleet-save jump). Correct it before mounting anything — the page is
  // about to be replaced, so there is nothing worth building on it.
  if (healPostSendLanding()) return () => {};

  // Ensure the shared courier is caching the fleetDispatcher snapshot (ship
  // availability) so select() can resolve the fleet.
  installFleetCourier();

  // Eventbox readiness — the SINGLE gate (shared with the button's own visual
  // disable; see the constants block). Starts not-ready on fleetdispatch and
  // opens on the first of the eventList XHR, window load, or the safety net;
  // off fleetdispatch it opens synchronously (nothing to wait for). At that
  // one moment we flip the flag and repaint with a real count — so the label
  // is ready at-or-before the instant the button becomes enabled.
  eventBoxReady = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let settleTimer = null;
  const stopGate = whenEventBoxReady(() => {
    eventBoxReady = true;
    refresh();
    // The XHR 'load' can precede the game inserting the rows — repaint once
    // more after a short settle so a just-landed list shows immediately.
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(refresh, EVENTBOX_SETTLE_MS);
  });
  // Permanent repaint on EVERY later eventbox refresh — keeps "N left" prompt
  // (and corrects a count first painted when the gate opened via the fallback
  // before the first XHR landed) without waiting on the 1 Hz ticker.
  /** @type {ReturnType<typeof setTimeout> | null} */
  let fsLookTimer = null;
  const onEventBoxLoaded = () => {
    refresh();
    if (fsLookTimer) clearTimeout(fsLookTimer);
    fsLookTimer = setTimeout(() => void followNewFleetSave(), FS_TARGET_LOOK_MS);
  };
  document.addEventListener(EVENT_BOX_LOADED_EVENT, onEventBoxLoaded);

  const mount = () => {
    // Already mounted → keep the live controller (makeButton returns null).
    if (document.getElementById(FS_UNIFIED_ID)) return;

    const size = settingsStore.get().fabBtnSize;
    controller = makeButton({
      id: FS_UNIFIED_ID,
      title: 'Daily Run',
      ringId: 'oge-ring-fs',
      size,
      // Matches sendColony so identical `em` labels render at identical px.
      fontScale: 0.12,
      module: FAB_MODULES.fs,
      gateUntilEventBox: true,
      holdMs: LONG_PRESS_MS,
      // Cut like a Y: micro on top, Drop / Up lower-left, Send All lower-right.
      layout: 'y',
      // The zone used last on this device starts enlarged.
      focus: readDailyRunFocus() ?? undefined,
      onCenterTap: onCenterClick,
      zones: [
        {
          key: 'micro',
          id: FS_MICRO_ZONE_ID,
          ariaLabel: 'Send micro-fleets',
          bg: BG_MICRO,
          glyph: PLANET_ARROW_GLYPH,
          onTap: onMicroClick,
          sector: 'top',
        },
        {
          // TAP collects; LONG-PRESS (onHold) sets the collect target.
          key: 'collect',
          id: FS_COLLECT_ZONE_ID,
          ariaLabel:
            'Tap to collect; long-press to set the collect target',
          bg: BG_COLLECT,
          onTap: onCollectClick,
          onHold: onSetTargetClick,
          sector: 'right',
        },
        {
          // Own moon ↔ own planet: Drop on a moon, Up on a planet.
          key: 'pair',
          id: FS_PAIR_ZONE_ID,
          ariaLabel: 'Drop to the own planet / up to the own moon',
          bg: BG_PAIR,
          onTap: onPairClick,
          sector: 'left',
        },
      ],
    });
    if (!controller) return;

    // Initial paint.
    refresh();
  };

  const removeButton = () => {
    controller?.dispose();
    controller = null;
  };

  /**
   * Live-resize the mounted button. Only width/height/font-size change —
   * NOT the full cssText — so a dragged position survives a size change.
   *
   * @param {number} size
   */
  const updateSize = (size) => {
    controller?.resize(size);
    refresh();
  };

  const initial = settingsStore.get();
  // The button rides the FAB while its per-module `showDailyRunButton`
  // toggle (the settings module bar) is on; flips reconcile through `show`
  // below.
  /** @param {ReturnType<typeof settingsStore.get>} s */
  const shouldShow = (s) => s.showDailyRunButton;
  if (shouldShow(initial)) {
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', () => {
      if (installed && shouldShow(settingsStore.get())) mount();
    }, { once: true });
  }

  let prevShow = shouldShow(initial);
  let prevSize = initial.fabBtnSize;
  const unsubSettings = settingsStore.subscribe((next) => {
    const show = shouldShow(next);
    if (show !== prevShow) {
      if (show) { if (document.body) mount(); }
      else removeButton();
      prevShow = show;
    }
    if (next.fabBtnSize !== prevSize) {
      updateSize(next.fabBtnSize);
      prevSize = next.fabBtnSize;
    }
  });

  const unsubRoutes = dailyRunRoutesStore.subscribe(() => refresh());

  // 1 Hz reconciler — keeps "N left" honest when OGame populates #eventContent
  // rows after the load event, and picks up manual form navigation (AGR's
  // back-to-fleet1). Flicker-free by construction: refresh() holds while
  // busy/flashing, and setLabel() skips identical repaints, so a tick with
  // nothing changed touches no DOM.
  const unsubTicker = clock.subscribe(refresh, { everyMs: 1000 });

  installed = {
    dispose: () => {
      removeButton();
      unsubSettings();
      unsubRoutes();
      unsubTicker();
      document.removeEventListener(EVENT_BOX_LOADED_EVENT, onEventBoxLoaded);
      if (fsLookTimer) clearTimeout(fsLookTimer);
      stopGate();
      if (settleTimer) clearTimeout(settleTimer);
      if (flashTimer !== null) {
        clearTimeout(flashTimer);
        flashTimer = null;
      }
      // The button is gone — just drop the flag (nothing left to repaint).
      flashTonedZone = null;
      pending = null;
      installed = null;
    },
  };
  return installed.dispose;
};

/**
 * Test-only reset — runs dispose and clears the busy flag so each case
 * starts clean.
 *
 * @returns {void}
 */
export const _resetDailyRunForTest = () => {
  if (installed) {
    installed.dispose();
    installed = null;
  }
  busy = false;
  pending = null;
  if (flashTimer !== null) {
    clearTimeout(flashTimer);
    flashTimer = null;
  }
  flashTonedZone = null;
  eventBoxReady = true;
};
