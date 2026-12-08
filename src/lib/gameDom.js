// Single source of truth for the EXTERNAL DOM contract OG-E reads from.
//
// OG-E is a parasite on two HTML surfaces it does not control:
//
//   • OGame's native markup (`#planetList`, `.planet-koords`, the event
//     list rows, the planet-detail fields …), and
//   • AntiGameReborn (AGR), whose injected markup OG-E also leans on.
//
// These class names and ids are the single most fragile thing in the
// codebase: a game or AGR update that renames one of them silently
// breaks whichever feature reads it. Before this module those strings
// were copy-pasted across a dozen feature files, so a rename meant a
// grep-and-pray edit in six places. Centralising the *shared* ones (the
// selectors read by 2+ features) means a game change is a one-line edit
// here.
//
// SCOPE — what belongs in this file and what does not:
//
//   ✓ OGame / AGR selectors read by TWO OR MORE features. That is the
//     duplication this module exists to kill.
//   ✗ Selectors used by exactly ONE feature stay local to that feature
//     (e.g. the abandon-flow ids `#giveupCoordinates` / `#validate`, the
//     settings-tab `.ago_menu_tab_*` classes). Hoisting a single-use
//     string here only adds indirection — a change still touches one
//     file either way.
//   ✗ OG-E's OWN injected ids/classes (the dashboard's `#chart`,
//     `#statsContainer`; our `oge-*` / badge classes). Those are not a
//     contract with anyone else — they live next to the code that emits
//     them.
//
// Quirks worth knowing (kept verbatim — these are the game's spellings,
// not ours):
//   • `hightlightPlanet`  — OGame's own misspelling of "highlight".
//   • `planet-koords`     — OGame's German-flavoured spelling of "coords".

/** @ts-check */

/**
 * The active (currently selected) planet carries this class in the left
 * planet bar. Exposed as a bare class name because some call sites need
 * `classList.contains(...)` rather than a selector.
 * NB: the misspelling is the game's, not a typo here.
 */
export const ACTIVE_PLANET_CLASS = 'hightlightPlanet';

/**
 * On MOON pages the game highlights the `.smallplanet` row with THIS class
 * instead — `hightlightPlanet` is absent entirely (only the row's moonlink
 * gets `active`). Same intentional game-side misspelling. Readers that need
 * "the active row, whichever body I'm on" must check both classes.
 */
export const ACTIVE_MOON_CLASS = 'hightlightMoon';

/**
 * The game's own moon picture (30×30 GIF with a TRANSPARENT background) on the
 * game's CDN — OG-E's marker for "this body is a moon" (the Daily Run button
 * caption, the Spy button's target line, the dashboard's chips, dossier and
 * patrol rows). Deliberately not the fleet form's
 * planet/moon sprite sheet: that one is opaque (each icon sits on a near-black
 * square). Planets get no icon — the name already says which body it is.
 */
export const MOON_ICON_URL = 'https://gf3.geo.gfsrv.net/cdn87/c9643df71b262232a4d66e591f7543.gif';

/**
 * Shared OGame-native selectors, grouped by the surface they live on.
 * Compose relative ones with `el.querySelector(...)` against a row/planet
 * node; absolute ones (those starting with `#`) against `document`.
 */
export const GAME = {
  // ── Left planet bar ────────────────────────────────────────────────
  PLANET_LIST: '#planetList',
  /** All planet+moon entries in the bar. */
  SMALL_PLANET: '#planetList .smallplanet',
  /** Only real planets (moons lack the `planet-<id>` id). */
  SMALL_PLANET_ONLY: '#planetList .smallplanet[id^="planet-"]',
  /** The active planet entry. See {@link ACTIVE_PLANET_CLASS}. */
  ACTIVE_PLANET: `#planetList .${ACTIVE_PLANET_CLASS}`,
  /** The active row on MOON pages. See {@link ACTIVE_MOON_CLASS}. */
  ACTIVE_MOON_ROW: `#planetList .${ACTIVE_MOON_CLASS}`,
  /** Anchor inside a `.smallplanet` row. */
  PLANET_LINK: '.planetlink',
  /** Name span inside a planet link. */
  PLANET_NAME: '.planet-name',
  /** Coordinate span inside a planet link, e.g. "[4:30:8]". */
  PLANET_KOORDS: '.planet-koords',
  /**
   * Moon anchor inside a planet/galaxy row (a row has one only if a moon
   * exists at that body). Its href's `cp` is the moon's id; the moon icon
   * `<img>` inside carries the moon's display name in `alt` (the image has
   * no class — match it as a plain `img`, composed locally where needed).
   * Read by `features/planetBarCapture`, `features/dailyRun`, the
   * alarmClock guardian, and `bridges/expeditionRedirect`.
   */
  MOON_LINK: 'a.moonlink',

  /**
   * OGame's per-page meta tags for the body the player is currently on —
   * present on EVERY ingame page regardless of how it was reached. Unlike the
   * URL `cp` (which only the planet/moon links carry, NOT the top "Fleet" menu),
   * these always identify the active body. Coordinates are `"g:s:p"`; type is
   * `"planet"` | `"moon"`. Read by `features/shared/currentBody` (dailyRun +
   * the alarmClock guardian), `features/manualFsMark`, and
   * `bridges/expeditionRedirect` (moon-aware hop).
   */
  META_PLANET_COORDS: 'meta[name="ogame-planet-coordinates"]',
  META_PLANET_TYPE: 'meta[name="ogame-planet-type"]',
  /**
   * Server clock at page generation (epoch SECONDS). OGame's in-game countdowns
   * tick off the SERVER clock, not the browser's — so a wrong OS clock never
   * skews the game's own timers. `lib/serverClock.js` reads this once to correct
   * our own countdowns (colony-landing etc.) the same way.
   */
  META_TIMESTAMP: 'meta[name="ogame-timestamp"]',

  // ── Event list (`#eventContent`) ───────────────────────────────────
  EVENT_CONTENT: '#eventContent',
  /** One fleet movement row, keyed by its `eventRow-<n>` id. */
  EVENT_FLEET_ROWS: '#eventContent tr.eventFleet[id^="eventRow-"]',
  /** An expedition's (mission 15) return leg — one row per expedition in flight. */
  EXPEDITION_RETURN_ROWS:
    '#eventContent tr.eventFleet[data-mission-type="15"][data-return-flight="true"]',
  /** Origin-coordinate cell, present on most fleet rows. */
  COORDS_ORIGIN: '.coordsOrigin',

  /**
   * Destination-coords cell of an event-ticker fleet row. The anchor's
   * href carries only `galaxy`+`system`, but its text is the full
   * `[g:s:p]` — parse the position from the text. Read by the alarmClock
   * feature (where an outbound leg lands) and by `features/dailyRun`
   * (which targets already have an inbound Deployment fleet).
   */
  COORDS_DEST: '.destCoords',
  /** Fleet-details cell (ship counts / mission text). */
  DETAILS_FLEET: '.detailsFleet',
  /** Origin body cell — planet/moon icon + short name (e.g. `K4`). Read by the
   *  alarmClock fleet-row parser and the FS-badge origin labeller. */
  ORIGIN_FLEET: '.originFleet',
  /** Destination body cell — icon + name; the full name lives in the span
   *  `title` (the visible text is truncated). Read by the alarmClock fleet-row
   *  parser; `features/dailyRun` reads `.destFleet figure` for the moon icon. */
  DEST_FLEET: '.destFleet',
  /** Game-native ownership marker on an incoming HOSTILE fleet row's countdown.
   *  Read by `features/badges` and `features/threatHighlight`. Bare class name
   *  used via `row.querySelector(...)`. */
  ROW_HOSTILE: '.hostile',
  /** Game-native ownership marker on an OWN / friendly fleet row's countdown.
   *  Read by `features/alarmClock` (FS-candidate scanning). */
  ROW_FRIENDLY: '.friendly',

  // ── Planet detail panel ────────────────────────────────────────────
  /** Anchor holding the current planet's coords, e.g. "[4:30:8]". */
  POSITION_FIELD_LINK: '#positionContentField a',
  /**
   * Diameter/fields readout, e.g. "12.800km (203/247)". Read by
   * `features/colonyRecorder` (records size) and `features/abandon`
   * (used/max fields gate).
   */
  DIAMETER_FIELD: '#diameterContentField',

  // ── Fleetdispatch (the two-step send form) ─────────────────────────
  // Native OGame ids/classes read by the shared fleet courier (and the
  // buttons that drive it). Ship + mission selection go through the
  // MAIN-world `fleetDispatcher` API (see bridges/fleetExecutor.js); the
  // TARGET is set on AGR's own fleet1 controls (AGO_* below) because AGR
  // overwrites the native fleet2 coord inputs. These FD_* entries are only
  // the native step controls the ISOLATED courier clicks / observes.
  /** Step-1 container (ship selection). Hidden — not removed — on step 2. */
  FD_FLEET1: '#fleet1',
  /** Step-2 container (target / mission / dispatch). Hidden on step 1. */
  FD_FLEET2: '#fleet2',
  /** "Continue to step 2" control (step 1). Carries `.off` until ready. */
  FD_CONTINUE: '#continueToFleet2',
  /** "Dispatch fleet" control — present ONLY on step 2. */
  FD_DISPATCH: '#dispatchFleet',
  /** Class on #dispatchFleet while the game is NOT yet ready to send. */
  FD_DISABLED_CLASS: 'off',
  /** "Load all resources" control (step 2). */
  FD_ALL_RESOURCES: '#allresources',
  /** "Load most resources" control (step 2) — AGR; leaves a reserve. */
  FD_MOST_RESOURCES: '#mostresources',
  /** "Select all ships" control (step 1 fallback to `.send_all a`). */
  FD_SEND_ALL: '#sendall',
  /** "Select most ships" control (step 1) — AGR; fallback `.send_most a`. */
  FD_SEND_MOST: '#sendmost',
  /**
   * Native fleet2 speed selector container — holds `div[data-value="1".."10"]`
   * (10 = 100 %). Clicking a value div selects that speed and gives it
   * `.selected`. Used to force a micro probe to full speed. Native OGame control.
   */
  FD_SPEED_LINKS: '#speedLinks',

  // ── Native fleet2 target coord inputs (`td.targetCoords`) ──────────────
  // The game's OWN target row on step 2. We normally aim via AGR's fleet1
  // controls (AGO_* below) because AGR clobbers these at the fleet1→fleet2
  // transition — but a DELIBERATE edit made while already settled on fleet2
  // (on a discrete user click) is NOT re-clobbered, which is exactly how the
  // colonize button retargets to the next free slot in place. Written by the
  // `setTargetNative` op in bridges/fleetExecutor.js.
  /** Native galaxy coord input (fleet2 target row). */
  FD_TARGET_GALAXY: '#galaxy',
  /** Native system coord input (fleet2 target row). */
  FD_TARGET_SYSTEM: '#system',
  /** Native position coord input (fleet2 target row). */
  FD_TARGET_POSITION: '#position',
  /**
   * Native fleet2 target-type icons (`td.targetType .targetIcons a.targetIcon`).
   * The game's OWN planet/moon/debris selector on step 2 — authoritative once
   * AGR has handed the form off. `data-type` distinguishes them (1 planet ·
   * 3 moon · 2 debris) and the active one carries `.selected`. The fleet
   * executor's `ensureTargetType` op appends `[data-type="N"]` and clicks the
   * right one as a last-resort guard when a fleet1 type-prime didn't take.
   */
  FD_TARGET_TYPE_ICON: 'td.targetType .targetIcons a.targetIcon',

  // ── AGR fleet1 target interface (the dedicated coord row AGR injects) ─
  // The target (coords + planet/moon type) is set HERE, on fleet1, not on
  // the native fleet2 inputs — AGR clobbers fleet2's target with its own,
  // so the only durable way to aim a fleet is through AGR's own controls.
  // Writing these inputs (with the keystroke event sequence) feeds AGR's
  // `ago_keys_arrows` handler; clicking a type span fires AGR `action:42`.
  // These are AGR-owned ids — kept verbatim; an AGR rename is a one-liner.
  /** AGR galaxy coord input (fleet1). */
  AGO_GALAXY: '#ago_galaxy',
  /** AGR system coord input (fleet1). */
  AGO_SYSTEM: '#ago_system',
  /** AGR position coord input (fleet1). */
  AGO_POSITION: '#ago_position',
  /** AGR planet target-type span (ago-data type:1, action:42). */
  AGO_TYPE_PLANET: '#ago_type .planet',
  /** AGR moon target-type span (ago-data type:3, action:42). */
  AGO_TYPE_MOON: '#ago_type .moon',
  // AGR fleet2 cargo inputs — written to 0 (with the keystroke sequence) so a
  // micro probe carries nothing. `#ago_food` exists only on lifeform universes;
  // the executor's setter no-ops when a selector matches nothing. AGR-owned ids.
  /** AGR metal cargo input (fleet2). */
  AGO_METAL: '#ago_metal',
  /** AGR crystal cargo input (fleet2). */
  AGO_CRYSTAL: '#ago_crystal',
  /** AGR deuterium cargo input (fleet2). */
  AGO_DEUTERIUM: '#ago_deuterium',
  /** AGR food cargo input (fleet2; lifeform universes only). */
  AGO_FOOD: '#ago_food',
  // AGR's fleet-2 panel container — its presence means AGR has advanced past
  // fleet1 and the dispatch step is up. AGR-owned id, verbatim. Bare id (no `#`)
  // because every reader looks it up via `getElementById`, not `querySelector`.
  /** AGR fleet-2 panel id (fleet2 step is loaded when present). */
  AGO_FLEET2_MAIN: 'ago_fleet2_main',

  // ── AGR presence probe (top-bar chrome) ────────────────────────────
  // AGR injects its menu-toggle button into OGame's top bar on every game
  // page; its presence is the canonical "is AGR loaded?" signal. Read by
  // `features/agrLogo` (clicks it to open AGR's menu) and `features/agrGuard`
  // (times out waiting for it → warns AGR is missing). AGR-owned id, verbatim.
  /** AGR menu-toggle button — the AGR-present probe. */
  AGO_MENU_BUTTON: '#ago_menubutton',

  // ── Galaxy view (the system-browser form) ──────────────────────────
  // Read by `features/sendColony` (Scan half) and `features/sendLifeform`
  // (system-discovery navigation) — hence centralized here. The submit
  // control AGR/OGame render carries an `onclick="submitForm()"`; the
  // `#galaxyHeader .btn_blue` fallback covers layouts where that handler
  // attribute is absent.
  /** Galaxy coord input on the galaxy view. */
  GALAXY_INPUT: '#galaxy_input',
  /** System coord input on the galaxy view. */
  SYSTEM_INPUT: '#system_input',
  /** "Show system" submit control on the galaxy view (primary selector). */
  GALAXY_SUBMIT: '.btn_blue[onclick*="submitForm"]',
  /** Fallback "Show system" submit control when the onclick attr is absent. */
  GALAXY_SUBMIT_FALLBACK: '#galaxyHeader .btn_blue',

  // ── Top menu ───────────────────────────────────────────────────────
  MENU_TABLE: '#menuTable',

  // ── Messages / inbox ───────────────────────────────────────────────
  /**
   * Hidden per-message metadata block on the messages page, carrying the
   * report's `data-raw-*` attributes. Read by `features/targetsIngest` (spy
   * report ingestion), `features/traderMenuHighlight` (the 6× trader
   * auto-switch detector) and `features/foreignDeliveryMark`.
   */
  MESSAGES_RAW_DATA: '.rawMessageData',
  /**
   * One message's row in the messages list (the `.rawMessageData` block sits
   * inside it). Read by `features/traderMenuHighlight` (dates the 6× message)
   * and `features/foreignDeliveryMark` (the row it marks).
   */
  MESSAGES_ROW: '.msg',
};
