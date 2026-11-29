// @ts-check

// Where does a watched player keep the fleet between fleet-saves? — the HUB.
//
// A player gathers what the planets produce onto ONE body and takes it along on
// the fleet-save. That body is where the fleet stands between landing and the
// next launch, and it is the only place the whole fleet and a day's production
// can be met together. Nothing in a report says "hub"; several things point at
// it, each weak alone, and this module adds them up and SAYS which ones spoke.
//
// # The evidence (strongest first)
//
//   fleet     a large share of the biggest fleet we ever saw stood here.
//   stock     more on the body than it can have made itself: a moon holding
//             resources at all (moons produce nothing), or a planet holding
//             more than its storage (a storage only overflows by delivery).
//   cycle     fleet departures / returns were bracketed here (domain/fsBracket).
//   arrivals  activity markers in the hours after a sweep — transports landing —
//             counted only when the sweep's time is known well (a measured rate).
//   moon      a small push, and only on top of other evidence: a moon cannot be
//             watched by phalanx, so a fleet base is more often one.
//
// The result is a RANKING with shares, never a verdict: with one probe report
// the "hub" is merely the body we happened to see a fleet on. `confidence`
// says how far to trust the first place.
//
// Pure: plain functions over plain data. No DOM/timers/storage/chrome.
//
// @see ./collectionModel.js — the sweeps and the empire's output this reads.
// @see ./fsBracket.js — the departure / return arcs.

import { latestOf, historyOf } from './targetReports.js';
import { storageCap } from './collectionModel.js';
import { levelsOf } from './collectionLevels.js';
import { UNIT_COSTS } from './unitCosts.js';

/** Ships that never leave: solar satellites and crawlers sit on every planet. */
const STATIC_SHIP_IDS = [212, 217];
/** The first place needs this many scanned bodies before it can be more than a guess. */
const MIN_BODIES_FOR_LIKELY = 3;

/** Weights of the evidence (see header). */
const W_FLEET = 3;
const W_STOCK = 3;
const W_CYCLE = 1.5;
const W_ARRIVALS = 1;
const W_MOON = 0.5;

/** A fleet below this resource value is noise (a few probes, a recycler). */
const FLEET_FLOOR = 1_000_000;
/** A moon stock worth this many hours of the empire's output scores in full. */
const MOON_STOCK_FULL_H = 6;
/** A stock this far above its storage cap is "delivered", not produced. */
const OVER_CAP = 1.05;
/** Arrivals are looked for this long after a sweep. */
const ARRIVAL_WINDOW_S = 3 * 3600;
/** A sweep timed worse than this cannot place an activity marker "after" it. */
const ARRIVAL_MAX_SWEEP_ERR_S = 90 * 60;

/**
 * @typedef {object} HubCandidate
 * @property {string} key       Body key `g:s:p:type`.
 * @property {string} coord     `g:s:p`.
 * @property {boolean} moon
 * @property {number} score
 * @property {number} share     This body's share of all the evidence, 0…1.
 * @property {string[]} reasons Short keywords naming the evidence that spoke.
 */

/**
 * @typedef {object} HubModel
 * @property {HubCandidate[]} candidates  Best first; only bodies with evidence.
 * @property {'strong' | 'likely' | 'weak'} confidence  Of the first place.
 */

/** @param {number} n @returns {string} e.g. `1.2G`, `340M`, `85k`. */
const short = (n) => {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (n >= 1e6) return `${Math.round(n / 1e6)}M`;
  return `${Math.round(n / 1e3)}k`;
};

/**
 * Rank a player's bodies as the hub.
 *
 * @param {Record<string, import('./targetReports.js').BodyEntry | import('./espionageReport.js').SpyReport>} bucket
 * @param {object} ev
 * @param {import('./collectionModel.js').CollectionModel} [ev.collection]
 * @param {import('./fsBracket.js').FsArc[]} [ev.arcs]
 * @param {Record<string, import('./activityObs.js').ActivityObs[]>} [ev.activity]  By body key.
 * @returns {HubModel}
 */
export const hubModelOf = (bucket, { collection, arcs = [], activity = {} } = {}) => {
  /** @type {Array<{ key: string, coord: string, moon: boolean, fleet: number, stock: number, res: number[] | null, lv: number[] | undefined }>} */
  const bodies = [];
  for (const [key, entry] of Object.entries(bucket || {})) {
    const latest = latestOf(entry);
    if (!latest) continue;
    // The biggest fleet ever seen here — history keeps the value only when the
    // fleet section was revealed, so an unseen fleet never reads as "none".
    let fleet = !latest.revealed || latest.revealed.fleet ? Number(latest.fleetValue) || 0 : 0;
    for (const h of historyOf(entry)) fleet = Math.max(fleet, Number(h.fleetValue) || 0);
    // Take the satellites and crawlers back out: they are 'fleet' in a report
    // but stand on every planet alike, and would make every planet a hub.
    let fixed = 0;
    for (const id of STATIC_SHIP_IDS) {
      const c = /** @type {any} */ (UNIT_COSTS)[id];
      if (c) fixed += (Number(latest.fleet?.[id]) || 0) * (c.m + c.c + c.d);
    }
    fleet = Math.max(0, fleet - fixed);
    const hasRes = [latest.metal, latest.crystal, latest.deuterium].every((n) => typeof n === 'number');
    bodies.push({
      key,
      coord: key.slice(0, key.lastIndexOf(':')),
      moon: latest.planetType === 3,
      fleet,
      stock: Number(latest.resources) || 0,
      res: hasRes ? [Number(latest.metal), Number(latest.crystal), Number(latest.deuterium)] : null,
      lv: levelsOf(latest),
    });
  }

  const topFleet = Math.max(0, ...bodies.map((b) => b.fleet));
  const output = collection?.outputPerHour ?? 0;
  const sweeps = (collection?.sweeps ?? []).filter((s) => s.err <= ARRIVAL_MAX_SWEEP_ERR_S);

  /** @type {HubCandidate[]} */
  const out = [];
  for (const b of bodies) {
    let score = 0;
    /** @type {string[]} */
    const reasons = [];

    if (topFleet >= FLEET_FLOOR && b.fleet >= 0.25 * topFleet) {
      score += W_FLEET * (b.fleet / topFleet);
      reasons.push(`fleet ${short(b.fleet)}`);
    }

    if (b.moon) {
      if (output > 0 && b.stock > 0) {
        const hours = b.stock / output;
        if (hours >= 0.5) {
          score += W_STOCK * Math.min(1, hours / MOON_STOCK_FULL_H);
          reasons.push(`stock ${short(b.stock)}`);
        }
      }
    } else if (b.res && b.lv && b.lv.length >= 6) {
      const caps = b.lv.slice(3, 6).map(storageCap);
      if (b.res.some((v, r) => v > OVER_CAP * caps[r])) {
        score += W_STOCK;
        reasons.push('over storage');
      }
    }

    const cycles = arcs.filter((a) => a.coord === b.coord && (a.bodyType === 3) === b.moon).length;
    if (cycles) {
      score += W_CYCLE * Math.min(1, cycles / 2);
      reasons.push(cycles === 1 ? '1 fleet move' : `${cycles} fleet moves`);
    }

    if (sweeps.length) {
      let hits = 0;
      for (const o of activity[b.key] ?? []) {
        if (o.m < 0) continue;
        const at = o.t - o.m * 60; // when the body was last touched
        if (sweeps.some((s) => at > s.t && at <= s.t + ARRIVAL_WINDOW_S)) hits += 1;
      }
      if (hits) {
        score += W_ARRIVALS * Math.min(1, hits / 3);
        reasons.push(hits === 1 ? '1 arrival' : `${hits} arrivals`);
      }
    }

    // The moon push never stands alone — a bare moon is not evidence.
    if (b.moon && score > 0) {
      score += W_MOON;
      reasons.push('moon');
    }

    if (score > 0) out.push({ key: b.key, coord: b.coord, moon: b.moon, score, share: 0, reasons });
  }

  const total = out.reduce((s, c) => s + c.score, 0);
  for (const c of out) c.share = total ? c.score / total : 0;
  out.sort((a, b) => b.score - a.score);

  const top = out[0];
  /** @type {HubModel['confidence']} */
  let confidence = 'weak';
  // Two independent kinds of evidence AND a clear lead make it strong; one
  // kind — however large — is only "we saw a fleet there once".
  // And a lone scanned body cannot be 'the' hub of anything: with nothing to
  // compare against, the first place is just the place we looked.
  const enough = bodies.length >= MIN_BODIES_FOR_LIKELY;
  if (top && top.reasons.filter((r) => r !== 'moon').length >= 2 && top.share >= 0.6) confidence = 'strong';
  else if (top && enough && top.share >= 0.5 && top.score >= W_FLEET * 0.6) confidence = 'likely';
  return { candidates: out, confidence };
};
