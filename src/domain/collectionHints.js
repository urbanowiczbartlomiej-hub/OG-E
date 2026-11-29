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
//   hub   A rhythm is known and the next collection is due about now: the hub
//         is where the fleet and the day's production stand together for a
//         short while. Proposed only for a hub that is more than a guess.
//
// Nothing here watches anything: it reads reports the player already opened
// and says which body is worth the next probe. No timers, no notifications.
//
// Pure: plain functions over plain data.

import { collectionModelOf } from './collectionModel.js';
import { hubModelOf } from './hubModel.js';

/** A second scan measures the rate when the first is this old at least / at most. */
const RATE_MIN_AGE_S = 20 * 60;
const RATE_MAX_AGE_S = 30 * 3600;
/** The hub is worth a probe from this long before the due time … */
const HUB_LEAD_S = 30 * 60;
/** … until this long after it (transports land, the fleet-save leaves). */
const HUB_TAIL_S = 3 * 3600;

/** @typedef {'rate' | 'hub'} ProbeHint */

/**
 * Probe hints for the watched players, keyed like the plan's own body keys:
 * `"g:s:p"` for a planet, `"g:s:p:3"` for a moon.
 *
 * @param {Record<string, Record<string, import('./targetReports.js').BodyEntry | import('./espionageReport.js').SpyReport>>} reports
 * @param {object} env
 * @param {string[]} env.players   Watched player ids.
 * @param {number} env.nowS
 * @param {number} [env.speed]     Universe economy speed.
 * @param {Record<string, Record<string, import('./activityObs.js').ActivityObs[]>>} [env.rings]
 * @returns {Map<string, ProbeHint>}
 */
export const probeHintsOf = (reports, { players, nowS, speed = 1, rings = {} }) => {
  /** @type {Map<string, ProbeHint>} */
  const out = new Map();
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

    const r = collection.rhythm;
    if (r && r.kind !== 'irregular') {
      const lead = Math.max(HUB_LEAD_S, r.spreadS);
      if (nowS >= r.nextT - lead && nowS <= r.nextT + HUB_TAIL_S) {
        const hub = hubModelOf(bucket, { collection, activity: rings[pid] });
        const top = hub.candidates[0];
        if (top && hub.confidence !== 'weak') out.set(planKey(top.key), 'hub');
      }
    }
  }
  return out;
};
