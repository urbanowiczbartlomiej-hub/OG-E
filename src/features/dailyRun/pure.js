// @ts-check

// Pure core of the fleet-save micro-fleet feature — route target picking.
// (The old fleetdispatch URL builders are gone: with bare-URL entry the
// fleet courier sets ships+target in-page, so no URL is built here.) The
// coordinate shapes and key helpers live in `domain/dailyRunRoutes.js`
// (shared with the dashboard tab, which a feature may not import directly);
// this module re-exports them so the feature's own call-sites + tests keep
// one import path.
//
// Axiom (same as sibling pure cores): NO DOM, NO timers, NO listeners, NO
// `location` reads. The impure orchestrator (`./index.js`) reads the page
// and hands plain data here.
//
// @see ../../domain/dailyRunRoutes.js — coord keys + route shapes (shared).
// @see ./domHelpers.js — impure readers producing the `inFlightKeys` set.

import { coordKey, coordTypeKey } from '../../domain/dailyRunRoutes.js';
import {
  MISSION_DEPLOYMENT,
  TARGET_MOON,
  TARGET_PLANET,
} from '../../domain/rules.js';

// Re-export the shared domain helpers so existing importers
// (`./index.js`, tests) keep importing from this module.
export {
  coordKey,
  coordTypeKey,
  findRouteForBody,
} from '../../domain/dailyRunRoutes.js';

/**
 * @typedef {import('../../domain/dailyRunRoutes.js').TargetCoord} TargetCoord
 */

/**
 * Pick the next route target without an inbound deployment fleet. Targets
 * are tried in order; matching uses {@link coordTypeKey} so a planet and
 * the moon at the same slot are distinct destinations.
 *
 * @param {TargetCoord[]} targets
 * @param {Set<string>} inFlightKeys
 * @returns {TargetCoord | null}
 */
export const findNextMicroTarget = (targets, inFlightKeys) => {
  if (!Array.isArray(targets)) return null;
  for (const t of targets) {
    if (!inFlightKeys.has(coordTypeKey(t))) return t;
  }
  return null;
};

/**
 * Count route targets that still need a micro-fleet (no inbound
 * deployment). Drives the button's "N left" label.
 *
 * @param {TargetCoord[]} targets
 * @param {Set<string>} inFlightKeys
 * @returns {number}
 */
export const countRemainingMicroTargets = (targets, inFlightKeys) => {
  if (!Array.isArray(targets)) return 0;
  let n = 0;
  for (const t of targets) {
    if (!inFlightKeys.has(coordTypeKey(t))) n += 1;
  }
  return n;
};

// ─── Micro legs: the "own body" target and the own-pair Deploy ──────────
//
// A route's sources and targets may overlap (e.g. sources = all moons,
// targets = all moons: the hub sends to every other moon). The target equal
// to the body you stand on can't be flown to. Instead of skipping it, the
// micro-fleet is deployed to the other body at the SAME slot — the hub moon's
// own planet (or a hub planet's own moon). While it is away the fleet-save can
// leave the hub WHOLE, and the hub's micro-fleet still sits right next to it,
// so its Drop later happens in the same wave as every other moon's — no odd
// one out on a phalanx. A planet without a moon has no pair: the leg is
// skipped.
//
// (Until the 2026-12 patch this leg was Espionage to `[g:s:16]` and back with
// a probe riding along; the game no longer accepts Espionage to position 16.)

/**
 * @typedef {{ target: TargetCoord, mission: number, self: boolean }} MicroLeg
 * @typedef {{ origin: TargetCoord | null, dest: TargetCoord, mission: number }} FleetLeg
 */

/**
 * The route's targets resolved for the body you stand on, in route order:
 * every target as-is with the route's mission, except the one equal to the
 * body itself, which becomes a Deployment to the body's pair at the same slot
 * (`self: true`, see {@link pairTarget}). That leg is dropped when the body
 * has no pair (`hasPair` false — a planet without a moon) or when the pair is
 * already a target of the route in its own right.
 *
 * @param {{ targets: TargetCoord[], mission?: number }} route
 * @param {TargetCoord | null} body
 * @param {boolean} hasPair
 * @returns {MicroLeg[]}
 */
export const microLegs = (route, body, hasPair) => {
  const mission = route.mission ?? MISSION_DEPLOYMENT;
  const targets = route.targets || [];
  const here = body ? coordTypeKey(body) : null;
  const pair = body && hasPair ? pairTarget(body) : null;
  const pairListed = !!pair && targets.some((t) => coordTypeKey(t) === coordTypeKey(pair));
  /** @type {MicroLeg[]} */
  const out = [];
  for (const t of targets) {
    if (here && coordTypeKey(t) === here) {
      if (!pair || pairListed) continue;
      out.push({ target: pair, mission: MISSION_DEPLOYMENT, self: true });
    } else {
      out.push({ target: t, mission, self: false });
    }
  }
  return out;
};

/**
 * Whether a micro leg is already in the air. A normal leg counts any inbound
 * fleet of its mission to its target (as before); the own-pair leg counts only
 * a Deployment from THIS body to its pair (another body's Collect to the same
 * planet is not this leg).
 *
 * @param {MicroLeg} leg
 * @param {TargetCoord | null} body
 * @param {FleetLeg[]} fleetLegs  every non-return fleet in the event list.
 * @returns {boolean}
 */
export const isMicroLegSent = (leg, body, fleetLegs) => {
  const dest = coordTypeKey(leg.target);
  if (!leg.self) {
    return fleetLegs.some((l) => l.mission === leg.mission && coordTypeKey(l.dest) === dest);
  }
  const from = body ? coordTypeKey(body) : null;
  return fleetLegs.some(
    (l) =>
      l.mission === MISSION_DEPLOYMENT &&
      coordTypeKey(l.dest) === dest &&
      !!l.origin &&
      coordTypeKey(l.origin) === from,
  );
};

/**
 * The next micro leg still to send on this body (route order) and how many
 * remain including it.
 *
 * @param {{ targets: TargetCoord[], mission?: number }} route
 * @param {TargetCoord | null} body
 * @param {FleetLeg[]} fleetLegs
 * @param {boolean} hasPair  Whether the body has a pair at its slot.
 * @returns {{ next: MicroLeg | null, left: number }}
 */
export const planMicro = (route, body, fleetLegs, hasPair) => {
  const pending = microLegs(route, body, hasPair).filter((l) => !isMicroLegSent(l, body, fleetLegs));
  return { next: pending[0] ?? null, left: pending.length };
};

// ─── Drop / Up: own moon ↔ own planet ───────────────────────────────────

/**
 * The other body at the same slot: a moon's own planet (Drop) or a planet's
 * own moon (Up).
 *
 * @param {TargetCoord} body
 * @returns {TargetCoord}
 */
export const pairTarget = (body) => ({
  galaxy: body.galaxy,
  system: body.system,
  position: body.position,
  type: body.type === TARGET_MOON ? TARGET_PLANET : TARGET_MOON,
});

/**
 * {@link coordTypeKey}s of bodies whose Drop / Up is already in the air: a
 * deployment from a body to the other body at the SAME slot.
 *
 * @param {FleetLeg[]} fleetLegs
 * @returns {Set<string>}
 */
export const pairedOriginKeys = (fleetLegs) => {
  const set = new Set();
  for (const l of fleetLegs) {
    if (
      l.mission === MISSION_DEPLOYMENT &&
      l.origin &&
      l.origin.type !== l.dest.type &&
      coordKey(l.origin) === coordKey(l.dest)
    ) {
      set.add(coordTypeKey(l.origin));
    }
  }
  return set;
};

/** @param {string} id @returns {number} The fleet number inside `eventRow-<n>`. */
const fleetNo = (id) => Number(/(\d+)\s*$/.exec(id)?.[1] ?? 0);

/**
 * Should a fleet-save move the Send All target — and where to?
 *
 * The rule is "the fleet-save launched LAST decides, ONCE": only a fleet-save
 * not seen on an earlier look counts (so the target is not rewritten on every
 * scan, and a target the player then sets by hand stays until the next new
 * fleet-save). Of several new ones the highest fleet number wins — the game
 * numbers fleets in launch order. The target is where that fleet LANDS (its
 * destination, or its origin on a return leg): the body the fleet will sit on,
 * which is where the planets' ships and resources are wanted.
 *
 * The very first look (`seen === null`) only records what is in flight.
 *
 * @param {Array<{ id: string, landingKey?: string }>} entries  Detected fleet-saves.
 * @param {string[] | null} seen  Ids seen on earlier looks; `null` = never looked.
 * @returns {{ target: import('../../domain/dailyRunRoutes.js').TargetCoord | null, seen: string[] }}
 *   `target`: the new Send All target, or `null` for "leave it". `seen`: what
 *   to remember for the next look.
 */
export const fsCollectTarget = (entries, seen) => {
  const ids = entries.map((e) => e.id);
  if (seen === null) return { target: null, seen: ids };
  const known = new Set(seen);
  const fresh = entries
    .filter((e) => !known.has(e.id))
    .sort((a, b) => fleetNo(b.id) - fleetNo(a.id));
  for (const e of fresh) {
    const [galaxy, system, position, type] = String(e.landingKey ?? '').split(':').map(Number);
    // Only a planet (1) or a moon (3) is a place a fleet sits on.
    if ([galaxy, system, position].every((n) => Number.isInteger(n) && n > 0) && (type === 1 || type === 3)) {
      return { target: { galaxy, system, position, type }, seen: ids };
    }
  }
  return { target: null, seen: ids };
};
