// @ts-check

// Which probes would teach the collection model the most? — two hints for the
// probe plan (domain/scanPriority), each a PROPOSAL the player still sends by
// hand, one tap, one probe.
//
//   rate  The player's real production rate is unmeasured (see collectionModel:
//         k). One planet scanned a second time, 20 min – 30 h after its last
//         report and before the next collection, measures it — and turns every
//         "about N hours ago" of that player into a clock time. Proposed for
//         ONE planet per player: the one whose last report is the freshest that
//         still qualifies.
//   hub   The next collection is due about now (collectionWindowOf): the hub
//         is where the fleet and the day's production stand together for a
//         short while. Proposed only for a hub that is more than a guess.
//
// … and one for the galaxy-look plan (domain/galaxyWatch):
//
//   window  While that same window is open, the player's systems are worth a
//           look every few minutes instead of every few hours: the activity
//           markers of those hours show which bodies sent and which received
//           — which is how the hub is found and the rhythm confirmed.
//
// Nothing here watches anything: it reads reports the player already opened
// and says which body is worth the next probe. No timers, no notifications.
//
// Pure: plain functions over plain data.

import { collectionModelOf, collectionWindowOf } from './collectionModel.js';
import { hubModelOf } from './hubModel.js';
import { bracketFsArcs } from './fsBracket.js';
import { playerPlanets } from './targets.js';

/** A second scan measures the rate when the first is this old at least / at most. */
const RATE_MIN_AGE_S = 20 * 60;
const RATE_MAX_AGE_S = 30 * 3600;
/** @typedef {'rate' | 'hub'} ProbeHint */

/**
 * @typedef {object} CollectionHints
 * @property {Map<string, ProbeHint>} probes  Keyed like the probe plan's own
 *   body keys: `"g:s:p"` for a planet, `"g:s:p:3"` for a moon.
 * @property {Record<string, { untilMs: number, provisional: boolean }>} windows
 *   Player id → an OPEN collection window (absent = none open).
 */

/**
 * Collection-model hints for the watched players.
 *
 * @param {Record<string, Record<string, import('./targetReports.js').BodyEntry | import('./espionageReport.js').SpyReport>>} reports
 * @param {object} env
 * @param {string[]} env.players   Watched player ids.
 * @param {number} env.nowS
 * @param {number} [env.speed]     Universe economy speed.
 * @param {Record<string, Record<string, import('./activityObs.js').ActivityObs[]>>} [env.rings]
 * @param {Array<{coords: string, player?: number, hasMoon?: boolean, id?: number}>} [env.universePlanets]  For the
 *   fleet-move arcs' gates (how many bodies / moons the player has).
 * @returns {CollectionHints}
 */
export const collectionHintsOf = (reports, { players, nowS, speed = 1, rings = {}, universePlanets = [] }) => {
  /** @type {Map<string, ProbeHint>} */
  const out = new Map();
  /** @type {CollectionHints['windows']} */
  const windows = {};
  /** @param {string} bodyKey `g:s:p:type` → the plan's key. */
  const planKey = (bodyKey) => {
    const i = bodyKey.lastIndexOf(':');
    return bodyKey.slice(i + 1) === '3' ? bodyKey : bodyKey.slice(0, i);
  };
  for (const pid of players || []) {
    const bucket = reports ? reports[pid] : undefined;
    if (!bucket) continue;
    const collection = collectionModelOf(bucket, { nowS, speed });

    if (collection.kSamples === 0) {
      // Freshest qualifying report first (bodies are newest-first already).
      const pick = collection.bodies.find((b) => {
        const age = nowS - b.ts;
        return !b.capped && age >= RATE_MIN_AGE_S && age <= RATE_MAX_AGE_S;
      });
      if (pick) out.set(planKey(pick.key), 'rate');
    }

    const win = collectionWindowOf(collection, nowS);
    if (win && win.open) {
      windows[pid] = { untilMs: win.toS * 1000, provisional: win.provisional };
      // The same evidence the dashboard uses, fleet moves included.
      const known = playerPlanets(universePlanets, pid);
      const moons = known.filter((p) => p.hasMoon).length;
      const arcs = bracketFsArcs(bucket, rings[pid], nowS * 1000, {
        moonCount: moons,
        totalBodies: known.length + moons,
        fleetScaleRes: 0,
      });
      const hub = hubModelOf(bucket, { collection, arcs, activity: rings[pid] });
      const top = hub.candidates[0];
      if (top && hub.confidence !== 'weak') out.set(planKey(top.key), 'hub');
    }
  }
  return { probes: out, windows };
};
