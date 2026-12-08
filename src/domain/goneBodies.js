// @ts-check

// "Gone" bodies — a watched player's planet or moon that the universe snapshot
// still lists, but that is no longer there.
//
// The public universe.xml regenerates about once a week. Until then a planet
// the player relocated or abandoned, or a moon that was given up or destroyed,
// is still listed under the old coords — so the Spyglass button keeps
// proposing a probe to a slot the game will not let it spy: an empty slot
// accepts only Colonize, an abandoned one accepts nothing until the game
// releases it, and a missing moon has no Espionage at all.
//
// Two passive sources tell us a body is gone (OG-E never asks the game):
//   1. the game's own checkTarget answer for a probe target we just set on the
//      fleet form ({@link classifyRefusal});
//   2. a galaxy-view observation newer than the universe snapshot
//      ({@link goneFromSystemScan}).
// A mark holds until the universe snapshot is regenerated after it — from then
// on the API itself lists the change (the player's new planet, the missing
// moon) and the mark has nothing left to correct ({@link liveGoneMarks}).
//
// Pure: no DOM, no storage, no clock.

import { ERR_NO_MOON, ERR_RESERVED } from './fleetPlan.js';
import { MISSION_COLONIZE, MISSION_ESPIONAGE, TARGET_MOON } from './rules.js';

/**
 * Why a body is gone:
 *   - `moved`     the slot is empty (only Colonize allowed) — the planet was
 *                 relocated; the player most likely lives elsewhere now.
 *   - `abandoned` the slot is held by the game (abandoned planet not yet
 *                 released, or a relocation's reservation) — no mission at all.
 *   - `taken`     somebody else's planet sits there now.
 *   - `moonGone`  the planet is still there but its moon is not.
 *
 * @typedef {'moved' | 'abandoned' | 'taken' | 'moonGone'} GoneKind
 */

/**
 * @typedef {object} GoneMark
 * @property {GoneKind} kind
 * @property {number} at    Epoch-ms the observation was made.
 * @property {number} [pid] The player the universe snapshot listed there.
 */

/**
 * Map of gone bodies: `"g:s:p"` for a planet, `"g:s:p:3"` for a moon.
 * @typedef {Record<string, GoneMark>} GoneMap
 */

/**
 * Key of a body in a {@link GoneMap}.
 * @param {string} coords  `"g:s:p"`.
 * @param {boolean} moon
 * @returns {string}
 */
export const goneKey = (coords, moon) => (moon ? `${coords}:3` : coords);

/**
 * Classify the game's checkTarget answer for an ESPIONAGE target we set.
 * Returns the gone kind, or `null` when the answer does not say the body is
 * gone (spy allowed, a player-state refusal such as vacation, a spent token,
 * an unknown code — all of those are left alone: the body is still there).
 *
 * @param {{ type: number, errorCode: number | null, orders: Record<string, boolean> | null }} r
 *   `type` is the target type sent with the request (1 planet, 3 moon).
 * @returns {GoneKind | null}
 */
export const classifyRefusal = ({ type, errorCode, orders }) => {
  const moon = type === TARGET_MOON;
  if (errorCode != null && errorCode !== 0) {
    if (errorCode === ERR_NO_MOON) return moon ? 'moonGone' : null;
    // 140016: the slot is reserved — an abandoned planet the game has not
    // released yet, or a planet move (docs/ogame-fleet-mechanics.md).
    if (errorCode === ERR_RESERVED && !moon) return 'abandoned';
    return null;
  }
  if (!orders || orders[String(MISSION_ESPIONAGE)] === true) return null;
  if (moon) return 'moonGone';
  // Only Colonize left = an empty slot.
  if (orders[String(MISSION_COLONIZE)] === true) return 'moved';
  // Inhabited but not spiable by us — it is not the listed player's planet.
  return 'taken';
};

/** Galaxy statuses that carry a player block (somebody lives there). */
const INHABITED = new Set(['occupied', 'inactive', 'long_inactive', 'vacation', 'banned', 'admin']);

/**
 * Compare one freshly observed system with the universe snapshot.
 *
 * Only call it with an observation newer than the snapshot. Returns the marks
 * the observation proves (`set`) and the keys of this system it proves are
 * there after all (`clear` — a planet back at its slot, a moon seen again).
 * Planets the snapshot does not list are ignored: a body we never proposed
 * cannot be wrongly proposed.
 *
 * @param {string} systemKey  `"g:s"`.
 * @param {Record<number, import('./scans.js').Position>} positions
 * @param {Array<import('./apiOccupancy.js').ApiPlanet>} universePlanets
 * @param {number} nowMs
 * @returns {{ set: GoneMap, clear: string[] }}
 */
export const goneFromSystemScan = (systemKey, positions, universePlanets, nowMs) => {
  /** @type {GoneMap} */
  const set = {};
  /** @type {string[]} */
  const clear = [];
  const prefix = `${systemKey}:`;
  for (const p of universePlanets) {
    if (!p || typeof p.coords !== 'string' || !p.coords.startsWith(prefix)) continue;
    if (p.player == null) continue;
    const pos = Number(p.coords.slice(prefix.length));
    const seen = positions[pos];
    if (!seen) continue;
    const pid = Number(p.player);
    /** @type {GoneKind | null} */
    let kind = null;
    if (seen.status === 'empty' || seen.status === 'empty_sent') kind = 'moved';
    else if (seen.status === 'abandoned' || seen.status === 'reserved') kind = 'abandoned';
    else if (seen.status === 'mine') kind = 'taken';
    else if (INHABITED.has(seen.status) && seen.player && seen.player.id !== pid) kind = 'taken';
    if (kind) {
      set[p.coords] = { kind, at: nowMs, pid };
      // The slot's moon went with the planet — no separate mark needed: a
      // gone planet takes its moon out of the plan too.
      continue;
    }
    clear.push(p.coords);
    if (p.hasMoon) {
      if (seen.flags && seen.flags.hasMoon) clear.push(goneKey(p.coords, true));
      else set[goneKey(p.coords, true)] = { kind: 'moonGone', at: nowMs, pid };
    }
  }
  return { set, clear };
};

/**
 * Apply one observation's result to a map. Returns the same map when nothing
 * changed (so a store write can be skipped).
 *
 * @param {GoneMap} map
 * @param {{ set: GoneMap, clear: string[] }} delta
 * @returns {GoneMap}
 */
export const applyGoneDelta = (map, delta) => {
  let next = map;
  const own = () => {
    if (next === map) next = { ...map };
    return next;
  };
  for (const k of delta.clear) {
    if (k in next) delete own()[k];
  }
  for (const [k, m] of Object.entries(delta.set)) {
    const prev = next[k];
    if (prev && prev.kind === m.kind) continue; // keep the FIRST sighting's time
    own()[k] = m;
  }
  return next;
};

/**
 * The marks still worth honouring: those made after the universe snapshot was
 * generated. An unknown snapshot time keeps every mark.
 *
 * @param {GoneMap} map
 * @param {number | undefined} universeTsMs
 * @returns {GoneMap}
 */
export const liveGoneMarks = (map, universeTsMs) => {
  if (!universeTsMs) return map;
  /** @type {GoneMap} */
  const out = {};
  for (const [k, m] of Object.entries(map)) {
    if (m && m.at > universeTsMs) out[k] = m;
  }
  return out;
};

/**
 * The universe snapshot with the gone bodies taken out: a gone planet is
 * dropped (its moon with it), a gone moon clears `hasMoon`. Returns the input
 * array when no mark applies.
 *
 * @param {Array<import('./apiOccupancy.js').ApiPlanet>} universePlanets
 * @param {GoneMap} live  Already filtered by {@link liveGoneMarks}.
 * @returns {Array<import('./apiOccupancy.js').ApiPlanet>}
 */
export const withoutGoneBodies = (universePlanets, live) => {
  const keys = Object.keys(live);
  if (keys.length === 0) return universePlanets;
  /** @type {Array<import('./apiOccupancy.js').ApiPlanet>} */
  const out = [];
  let changed = false;
  for (const p of universePlanets) {
    const planetMark = live[p.coords];
    // A mark recorded for another player's planet (the slot changed hands
    // since) does not apply to this row.
    if (planetMark && (planetMark.pid == null || planetMark.pid === Number(p.player))) {
      changed = true;
      continue;
    }
    if (p.hasMoon && live[goneKey(p.coords, true)]) {
      out.push({ ...p, hasMoon: false });
      changed = true;
      continue;
    }
    out.push(p);
  }
  return changed ? out : universePlanets;
};

/** Short keyword per kind — the button flash and the dossier tag. */
export const GONE_LABEL = /** @type {Record<GoneKind, string>} */ ({
  moved: 'Moved',
  abandoned: 'Abandoned',
  taken: 'Taken',
  moonGone: 'No moon',
});
