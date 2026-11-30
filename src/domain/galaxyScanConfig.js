// @ts-check

// Galaxy-Scan configuration — the per-universe colonize/abandon knobs plus the
// fleet-save alarmClock knobs (`fs*`) and the bare-fleet guardian knobs. These
// are all server-scoped settings edited from the dashboard, folded into ONE
// per-universe `chrome.storage` slot (see `state/galaxyScanConfig.js`) so they
// ride its whole-slot newest-wins gist sync for free. They share the store, not
// the concept.
//
// Historical note (§5d): this module also held the per-status "rescan after"
// thresholds + the `RescanPolicy` projection consumed by `isSystemStale`. After
// the OGame-API migration, galaxy occupancy is re-derived from the public API
// per device and colonization state lives in the decision log
// (`domain/colonizeDecisions.js`) with its own built-in horizons
// (sent/reserved/taken). The manual rescan policy + the whole staleness
// machinery (`domain/scheduling.js`) became dead and were removed.
//
// Everything here is PURE: no DOM, no storage, no clock — unit-testable in Node
// and shared verbatim across the game/dashboard origins.

import { PRE_ORION_BONUS_FIELDS } from './planetRoll.js';
import { parseDurationList, formatDuration } from './duration.js';

/** The after-landing reminder added when the player's times carry none. */
export const FS_DEFAULT_AFTER_LANDING_SEC = 600;

/**
 * Fleet-save times → the landed-fleet (guardian) timing that follows from them.
 *
 * A fleet-save must have at least ONE reminder AFTER landing — that is the one
 * that tells an away player their fleet now sits exposed. If the list has none,
 * {@link FS_DEFAULT_AFTER_LANDING_SEC} is added. The guardian push rings at the
 * FIRST after-landing time, and the in-game "still there?" ACK prompt comes
 * after a quarter of it (at least a minute). Pure.
 *
 * @param {string} offsets  The stored times list, e.g. `"-10m, 0m, 10m"`.
 * @returns {{ fsOffsets: string, guardianIntervalMin: number, guardianAckIntervalMin: number }}
 */
export const deriveFsGuardian = (offsets) => {
  const parsed = parseDurationList(offsets, { signed: true });
  let after = parsed.filter((o) => o > 0);
  let fsOffsets = offsets;
  if (after.length === 0) {
    after = [FS_DEFAULT_AFTER_LANDING_SEC];
    fsOffsets = [...new Set([...parsed, FS_DEFAULT_AFTER_LANDING_SEC])]
      .sort((a, b) => a - b).map(formatDuration).join(', ');
  }
  const guardianIntervalMin = Math.max(1, Math.round(Math.min(...after) / 60));
  return {
    fsOffsets,
    guardianIntervalMin,
    guardianAckIntervalMin: Math.max(1, Math.round(guardianIntervalMin / 4)),
  };
};

/**
 * The full Galaxy-Scan config, persisted per-universe.
 *
 * @typedef {object} GalaxyScanConfig
 * @property {string} positions  Comma/range list of target positions
 *   (e.g. `"8,10-12,15"`). Drives both which positions count as a "free
 *   region" and which the colonize button targets (one shared value).
 * @property {boolean} preferOtherGalaxies  Prefer neighbouring galaxies for
 *   colonization (was `colPreferOtherGalaxies`).
 * @property {boolean} preferFarthestSystems  Within the home galaxy, propose the
 *   FARTHEST free system first (better arrival spread — the historical default).
 *   Off ⇒ nearest free system first. Only affects home-galaxy ordering; other
 *   galaxies stay linear.
 * @property {number} colonyMinGap  Min seconds between colonize arrivals (the
 *   min-gap scheduling guard read by `features/sendColony`).
 * @property {number} colonyMinFields  Abandon-eligibility floor: a fresh
 *   colony under this many fields is offered for abandon. In fields as the game
 *   shows them, i.e. INCLUDING the server's flat bonus fields.
 * @property {number} colonyFieldsBase  The flat bonus fields `colonyMinFields`
 *   was set against. A config without it predates the Orion update (bonus 30);
 *   {@link normalizeGalaxyScanConfig} lifts its floor once to today's bonus.
 * @property {string} colonyPassword  Account password the abandon flow
 *   autofills into the game's give-up confirmation form.
 * @property {number} colonyPasswordTs  Epoch-ms of the last password EDIT
 *   (0 = never edited). NOT a sync clock — the password never rides the wire
 *   (see {@link sanitizeGalaxyScanConfigForWire}). It arbitrates between the
 *   chrome.storage copy and the game-origin localStorage backup
 *   (`state/galaxyScanConfig.js`): chrome.storage is wiped by an extension
 *   reinstall while localStorage survives, and without a clock a deliberate
 *   password CLEAR would be indistinguishable from a wiped store — the backup
 *   would resurrect a password the user removed. Newest edit wins.
 * @property {number} colonySizeBonus  Planet size bonus, % of diameter
 *   (Discoverer class boosted by the Discoverer Enhancement, plus the
 *   Researchers alliance) — one number, READ from the in-game lifeform bonuses
 *   page (`features/lfBonusCapture.js`), never typed. Stamped on every new
 *   colony (`ColonyEntry.b`). 0 = not read yet.
 * @property {number} colonyBonusReadAt  Epoch-ms of the last read of
 *   `colonySizeBonus` from the game (0 = never). New colonies are stamped
 *   with the bonus only once it has been read.
 * @property {boolean} fsEnabled  Fleet-save auto-detection on/off (per-server:
 *   the "big fleet" cutoff is speed-dependent, so it lives here, not global).
 * @property {number} fsThreshold  Minimum total ships for a leg to count as a
 *   fleet-save.
 * @property {number} fsMinFlightSec  Minimum flight time (s) for a leg to count
 *   as a fleet-save — excludes short planet⇄moon hops. Server-speed dependent.
 * @property {string} fsOffsets  Fleet-save alarmClock offsets relative to landing
 *   (comma-separated, minutes-first; negative = before, 0 = at, + = after).
 * @property {boolean} guardianEnabled  Bare-fleet guardian on/off: an escalation
 *   ntfy push when a landed fleet-save sits exposed (no re-save). Per-universe.
 * @property {number} guardianIntervalMin  Minutes after landing the guardian push
 *   fires if the fleet is still sitting bare.
 * @property {number} guardianAckIntervalMin  Minutes with no page reload before
 *   the in-game guardian button starts pulsing to demand an ACK — the "are you
 *   still watching?" presence nudge. In-game only (no ntfy); reset by any page
 *   reload or an ack tap.
 */

/**
 * Factory for the built-in default config — the predefined preset that
 * reproduces OG-E's historical behaviour (positions `8`, prefer other
 * galaxies). A fresh function each call so callers can't mutate a shared
 * literal; also the "reset to defaults" payload for the dashboard button.
 *
 * @returns {GalaxyScanConfig}
 */
/** Flat bonus fields every server has had since the Orion update (2026-11-30). */
const CURRENT_BONUS_FIELDS = 70;
/** How much that update raised every planet's field count. */
const ORION_LIFT = CURRENT_BONUS_FIELDS - PRE_ORION_BONUS_FIELDS;

export const defaultGalaxyScanConfig = () => ({
  positions: '8',
  preferOtherGalaxies: true,
  preferFarthestSystems: true,
  colonyMinGap: 15,
  colonyMinFields: 360,
  colonyFieldsBase: CURRENT_BONUS_FIELDS,
  colonyPassword: '',
  colonyPasswordTs: 0,
  colonySizeBonus: 0,
  colonyBonusReadAt: 0,
  fsEnabled: true,
  fsThreshold: 100000,
  fsMinFlightSec: 600,
  fsOffsets: '-10m, 0m, 10m',
  guardianEnabled: true,
  guardianIntervalMin: 10,
  guardianAckIntervalMin: 3,
});

/**
 * Coerce one stored value to a finite, non-negative integer, falling back to
 * `fallback` for garbage / negatives. Used by {@link normalizeGalaxyScanConfig}
 * so a corrupt or partial persisted blob (or an older shape) never produces NaN.
 *
 * @param {unknown} v
 * @param {number} fallback
 * @returns {number}
 */
const coerceInt = (v, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/**
 * Coerce a percentage (may be fractional, may arrive as "53,69") to a finite
 * value in [0, 1000], rounded to 2 decimals; `fallback` for garbage.
 *
 * @param {unknown} v
 * @param {number} fallback
 * @returns {number}
 */
const coercePercent = (v, fallback) => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1000 ? Math.round(n * 100) / 100 : fallback;
};

/**
 * Normalise an arbitrary (possibly partial / legacy / null) stored value into a
 * complete {@link GalaxyScanConfig}, filling every missing field from
 * {@link defaultGalaxyScanConfig}. Pure and total — always returns a valid
 * config. The store's hydrate path runs this on load so consumers never have to
 * defend against holes. (A legacy `rescan` field, if present, is simply ignored
 * — §5d.)
 *
 * @param {unknown} raw
 * @returns {GalaxyScanConfig}
 */
export const normalizeGalaxyScanConfig = (raw) => {
  const d = defaultGalaxyScanConfig();
  if (!raw || typeof raw !== 'object') return d;
  const r = /** @type {Partial<GalaxyScanConfig>} */ (raw);
  return {
    positions: typeof r.positions === 'string' ? r.positions : d.positions,
    preferOtherGalaxies:
      typeof r.preferOtherGalaxies === 'boolean'
        ? r.preferOtherGalaxies
        : d.preferOtherGalaxies,
    preferFarthestSystems:
      typeof r.preferFarthestSystems === 'boolean'
        ? r.preferFarthestSystems
        : d.preferFarthestSystems,
    colonyMinGap: coerceInt(r.colonyMinGap, d.colonyMinGap),
    // A floor set before the Orion update counted 30 bonus fields; every
    // planet now shows 40 more, so the same planet would slip under a stale
    // floor 40 fields too low. Lift it once — the marker makes it idempotent,
    // and every device computes the same value from the same stored config.
    colonyMinFields: typeof r.colonyFieldsBase === 'number' || r.colonyMinFields === undefined
      ? coerceInt(r.colonyMinFields, d.colonyMinFields)
      : coerceInt(r.colonyMinFields, d.colonyMinFields - ORION_LIFT) + ORION_LIFT,
    colonyFieldsBase: CURRENT_BONUS_FIELDS,
    colonyPassword:
      typeof r.colonyPassword === 'string' ? r.colonyPassword : d.colonyPassword,
    colonyPasswordTs: coerceInt(r.colonyPasswordTs, d.colonyPasswordTs),
    colonySizeBonus: coercePercent(r.colonySizeBonus, d.colonySizeBonus),
    colonyBonusReadAt: coerceInt(r.colonyBonusReadAt, d.colonyBonusReadAt),
    // fs* are the fleet-save alarmClock knobs. Threshold / min-flight are
    // non-negative ints; offsets is a free-form duration-list string.
    // Fleet-save detection and the landed-fleet (guardian) reminder have no
    // switch any more — both are always on while the alarm clock is. A stored
    // `false` from an older build is ignored. To opt out, raise the ship
    // threshold / min flight. The guardian's timing is not stored either: it
    // follows the reminder times (see deriveFsGuardian).
    fsEnabled: true,
    fsThreshold: coerceInt(r.fsThreshold, d.fsThreshold),
    fsMinFlightSec: coerceInt(r.fsMinFlightSec, d.fsMinFlightSec),
    guardianEnabled: true,
    ...deriveFsGuardian(typeof r.fsOffsets === 'string' ? r.fsOffsets : d.fsOffsets),
  };
};

/**
 * Wire-sanitizer: the same config with `colonyPassword` BLANKED.
 *
 * The account password is DEVICE-LOCAL by policy (2026-07): it must never
 * ride a gist payload or an export file. The concrete risk: a user reuses
 * one GitHub account/token for the personal sync AND the alliance share —
 * the alliance token can read ALL of that account's gists, so a password
 * inside the personal payload would be one careless paste away from the
 * whole alliance. Every egress path (gist slot compose + merge output, io
 * v2 export) passes through here; ingress paths keep the device's own
 * password instead of adopting a remote one. The field stays present
 * ('' = unset) so any OG-E version normalises the sanitized shape cleanly.
 *
 * @param {GalaxyScanConfig} cfg
 * @returns {GalaxyScanConfig}
 */
export const sanitizeGalaxyScanConfigForWire = (cfg) => ({
  ...cfg,
  colonyPassword: '',
  // The edit clock travels with the secret: leaking it would let a remote
  // slot's stale zero/echo overwrite a device's newer local stamp on adopt.
  colonyPasswordTs: 0,
});
