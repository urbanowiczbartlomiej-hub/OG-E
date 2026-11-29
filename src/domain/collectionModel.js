// @ts-check

// When did a watched player last COLLECT? — pure inference from spy reports.
//
// Every OGame player has to gather what the mines produce and move it somewhere
// safe (onto the fleet, which then flies a fleet-save). A planet's stock is
// therefore a sawtooth: it grows at the production rate, then drops to ~0 at a
// collection. Reading the stock against the rate tells HOW LONG AGO the last
// collection was — per planet — and planets that agree were collected in one
// SWEEP. Sweeps seen over several days give the player's RHYTHM.
//
// # The model
//
//   nominal rate   what the body's mine levels produce per hour (the game's
//                  public formula: level, position, universe speed, plasma,
//                  collector class). Known whenever a report showed buildings.
//   x              stock / nominal rate — the stock in "nominal hours". Two
//                  planets with the same x were emptied at the same time, WHATEVER
//                  the player's hidden bonuses are (lifeforms, items, officers
//                  scale every planet alike).
//   k              the player's real rate over the nominal one. Measured, not
//                  assumed: two reports of one body with no collection between
//                  them give the true rate (the stock difference over the time
//                  difference). Until such a pair exists k = 1 and every time
//                  carries a wide error.
//   t0             report time − x / k: the last collection.
//
// # What it deliberately does not claim
//
//   • `t0` is the EARLIEST the collection can have been: it assumes the planet
//     was emptied. A player who leaves a reserve collected later than that.
//     Metal and crystal are read separately — when they agree the planet was
//     emptied; when they do not, the larger one is used (spending on a build
//     only ever LOWERS a stock) and the estimate is marked weaker.
//   • Deuterium is not used for timing: it is the resource players keep back
//     for fuel, and its rate depends on a temperature we only know roughly.
//   • A full storage stops production, so a stock at its cap only says "at
//     least this long ago" (`capped`).
//   • One planet dropping alone is a raid or a build, not a sweep.
//
// Pure: plain functions over plain data. No DOM/timers/storage/chrome.
//
// @see ./targetReports.js — the {latest, history} entries this reads.
// @see ./lootRhythm.js — the older avg/peak loot stats (hoard detection).

import { latestOf, historyOf } from './targetReports.js';
import { levelsOf } from './collectionLevels.js';

export { levelsOf };

/** Research id: plasma technology (+1 % metal, +0.66 % crystal, +0.33 % deut per level). */
const R_PLASMA = 122;

/** Metal-mine bonus by position (8 is best). */
const METAL_POS_BONUS = /** @type {Record<number, number>} */ ({ 6: 0.17, 7: 0.23, 8: 0.35, 9: 0.23, 10: 0.17 });
/** Crystal-mine bonus by position (1 is best). */
const CRYSTAL_POS_BONUS = /** @type {Record<number, number>} */ ({ 1: 0.4, 2: 0.3, 3: 0.2 });
/**
 * Typical MAXIMUM temperature by position (the middle of the game's range for
 * that slot) — deuterium output falls with heat. Rough on purpose: the real
 * value varies ±20 °C per planet, which is why deuterium never times anything.
 */
const POS_MAX_TEMP = [0, 240, 190, 140, 90, 80, 70, 60, 50, 40, 30, 20, 10, -30, -70, -110];

/** A stock within this fraction of its storage cap counts as full. */
const CAP_FRACTION = 0.97;
/** Pair of reports usable to MEASURE a rate: this far apart at least / at most. */
const PAIR_MIN_S = 20 * 60;
const PAIR_MAX_S = 30 * 3600;
/** A measured k outside this range is a build / delivery / raid, not production. */
const K_MIN = 0.5;
const K_MAX = 8;
/** Relative error of a time when k was never measured (hidden bonuses unknown). */
const REL_ERR_UNCALIBRATED = 0.35;
/** Floor of the relative error once k is measured. */
const REL_ERR_CALIBRATED = 0.05;
/** Floor of any time error, seconds (report timing + rounding). */
const MIN_ERR_S = 5 * 60;
/** Metal and crystal "agree" when the smaller x is at least this share of the larger. */
const AGREE_RATIO = 0.75;
/**
 * A planet's OWN scatter around the shared rate (energy, temperature, a small
 * build), as a share of the time since collection. This — not the rate error,
 * which moves every planet together — decides whether two planets agree.
 */
const OWN_SCATTER = 0.06;
/** Two collection estimates closer than this are the same event at least. */
const CLUSTER_FLOOR_S = 45 * 60;
/**
 * A stock older than this is not timed into a sweep: nobody's habit is that
 * slow, so it is an abandoned planet, a full storage we could not see, or a
 * reserve — its time is a guess stacked on a guess.
 */
const SWEEP_MAX_AGE_H = 96;
/** A sweep needs this many planets … */
const SWEEP_MIN_BODIES = 2;
/** … and this share of the planets we have an estimate for. */
const SWEEP_MIN_SHARE = 0.4;
/** Look-back for sweeps and rhythm. */
export const COLLECTION_HORIZON_S = 21 * 24 * 3600;

/**
 * @typedef {object} CollectionObs  One look at a body.
 * @property {number} ts                       Epoch seconds.
 * @property {[number, number, number]} [res]  Metal / crystal / deuterium.
 * @property {number} [total]                  Sum, when only that is known.
 * @property {number[]} [lv]  Levels: metal, crystal, deut mine, then the three storages.
 */

/**
 * @typedef {object} BodyCollection
 * @property {string} key        Body key `g:s:p:type`.
 * @property {number} ts         The report this estimate reads, epoch seconds.
 * @property {number} hoursAgo   Hours from the collection to that report.
 * @property {number} t0         Estimated collection time, epoch seconds.
 * @property {number} err        ± seconds (includes the shared rate error).
 * @property {number} ownErr     ± seconds of this planet alone, against the others.
 * @property {boolean} capped    Storage full — `t0` is only "no later than".
 * @property {boolean} agree     Metal and crystal tell the same time (emptied).
 */

/**
 * @typedef {object} Sweep
 * @property {number} t          Collection time, epoch seconds.
 * @property {number} err        ± seconds. Until the rate is measured this is
 *   the error of the RATE, shared by every planet — more planets do not shrink it.
 * @property {number} spreadS    How far the planets' own times lie apart, seconds
 *   — the tightness of the agreement, independent of the rate.
 * @property {string[]} bodies   Body keys collected together.
 * @property {number} share      `bodies` over the planets we had an estimate for.
 */

/**
 * @typedef {object} Rhythm
 * @property {'daily' | 'twice-daily' | 'every-n-days' | 'irregular'} kind
 * @property {number} periodS    Typical gap between sweeps, seconds.
 * @property {number} spreadS    How much the gaps vary, seconds.
 * @property {number} nextT      When the next sweep is due, epoch seconds.
 * @property {number} sweeps     How many sweeps back this.
 */

/**
 * @typedef {object} CollectionModel
 * @property {number} k             Real rate over nominal (1 until measured).
 * @property {number} kSamples      Report pairs the rate was measured from.
 * @property {BodyCollection[]} bodies  Latest estimate per planet, newest report first.
 * @property {Sweep[]} sweeps       Newest first.
 * @property {Rhythm | null} rhythm
 * @property {number} outputPerHour  What the planets we know the mines of make
 *   per hour, all three resources, at rate k — the yardstick for "how much is
 *   a lot" on a hub. 0 when no mine levels are known.
 */

/**
 * Hourly production of a body's mines by the public formula, before the
 * player's hidden bonuses. `null` when the levels are unknown.
 *
 * @param {object} a
 * @param {number[] | undefined} a.lv  Levels (metal, crystal, deut mine first).
 * @param {number} a.position
 * @param {number} [a.speed]   Universe economy speed (default 1).
 * @param {number} [a.plasma]  Plasma technology level (default 0).
 * @param {boolean} [a.collector]  Collector class (+25 % mine output).
 * @returns {[number, number, number] | null}  Metal / crystal / deuterium per hour.
 */
export const nominalRates = ({ lv, position, speed = 1, plasma = 0, collector = false }) => {
  if (!lv || lv.length < 3) return null;
  const [lm, lc, ld] = lv;
  const cls = collector ? 0.25 : 0;
  const mine = (/** @type {number} */ base, /** @type {number} */ l) => base * l * 1.1 ** l;
  const metal = mine(30, lm) * (1 + (METAL_POS_BONUS[position] ?? 0)) * (1 + plasma * 0.01 + cls) + 30;
  const crystal = mine(20, lc) * (1 + (CRYSTAL_POS_BONUS[position] ?? 0)) * (1 + plasma * 0.0066 + cls) + 15;
  const temp = POS_MAX_TEMP[position] ?? 40;
  const deut = mine(10, ld) * (1.44 - 0.004 * temp) * (1 + plasma * 0.0033 + cls);
  return [metal * speed, crystal * speed, Math.max(0, deut) * speed];
};

/** @param {number} level @returns {number} Storage capacity at that level. */
export const storageCap = (level) => 5000 * Math.floor(2.5 * Math.exp((20 * level) / 33));

/**
 * Every look we have at one body, oldest first: the history ring plus the
 * newest report. Levels are carried to the looks that did not show buildings —
 * mines change over weeks, stocks over hours.
 *
 * @param {import('./targetReports.js').BodyEntry | import('./espionageReport.js').SpyReport} entry
 * @returns {CollectionObs[]}
 */
export const collectionObsOf = (entry) => {
  /** @type {Map<number, CollectionObs>} */
  const byTs = new Map();
  for (const h of historyOf(entry)) {
    const x = /** @type {any} */ (h);
    if (typeof x.ts !== 'number') continue;
    /** @type {CollectionObs} */
    const o = { ts: x.ts };
    if (Array.isArray(x.res) && x.res.length === 3) o.res = /** @type {[number, number, number]} */ (x.res);
    if (typeof x.resTotal === 'number') o.total = x.resTotal;
    if (Array.isArray(x.lv) && x.lv.length >= 3) o.lv = x.lv;
    byTs.set(o.ts, o);
  }
  const latest = latestOf(entry);
  if (latest && typeof latest.timestamp === 'number') {
    /** @type {CollectionObs} */
    const o = { ...(byTs.get(latest.timestamp) ?? {}), ts: latest.timestamp };
    if ([latest.metal, latest.crystal, latest.deuterium].every((n) => typeof n === 'number')) {
      o.res = [Number(latest.metal), Number(latest.crystal), Number(latest.deuterium)];
    }
    if (typeof latest.resources === 'number') o.total = latest.resources;
    const lv = levelsOf(latest);
    if (lv) o.lv = lv;
    byTs.set(o.ts, o);
  }
  const obs = [...byTs.values()].sort((a, b) => a.ts - b.ts);
  // Carry levels forward, then backward, to the looks that lack them.
  /** @type {number[] | undefined} */
  let last;
  for (const o of obs) { if (o.lv) last = o.lv; else if (last) o.lv = last; }
  last = undefined;
  for (let i = obs.length - 1; i >= 0; i -= 1) { if (obs[i].lv) last = obs[i].lv; else if (last) obs[i].lv = last; }
  return obs;
};

/** @param {number[]} xs @returns {number} */
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * One look turned into "nominal hours since emptied" (x).
 *
 * @param {CollectionObs} o
 * @param {[number, number, number]} nom
 * @returns {{ x: number, capped: boolean, agree: boolean } | null}
 */
const nominalHours = (o, nom) => {
  if (o.res) {
    // An empty planet with working mines says nothing: production is off
    // (vacation, no energy) or the report is not what it seems. No estimate.
    if (o.res[0] <= 0 && o.res[1] <= 0) return null;
    const caps = o.lv && o.lv.length >= 6 ? o.lv.slice(3, 6).map(storageCap) : null;
    /** @type {number[]} */
    const free = [];
    /** @type {number[]} */
    const full = [];
    for (const r of [0, 1]) {
      if (!(nom[r] > 0)) continue;
      const x = o.res[r] / nom[r];
      if (caps && o.res[r] >= CAP_FRACTION * caps[r]) full.push(x); else free.push(x);
    }
    if (free.length) {
      const hi = Math.max(...free);
      const lo = Math.min(...free);
      return { x: hi, capped: false, agree: free.length === 2 && hi > 0 && lo / hi >= AGREE_RATIO };
    }
    if (full.length) return { x: Math.max(...full), capped: true, agree: false };
    return null;
  }
  if (typeof o.total === 'number' && o.total > 0) {
    const sum = nom[0] + nom[1] + nom[2];
    return sum > 0 ? { x: o.total / sum, capped: false, agree: false } : null;
  }
  return null;
};

/**
 * Build the collection model of one player from every report we hold.
 *
 * @param {Record<string, import('./targetReports.js').BodyEntry | import('./espionageReport.js').SpyReport>} bucket
 *   The player's stored reports, by body key.
 * @param {object} opts
 * @param {number} opts.nowS         Epoch seconds.
 * @param {number} [opts.speed]      Universe economy speed (default 1).
 * @returns {CollectionModel}
 */
export const collectionModelOf = (bucket, { nowS, speed = 1 }) => {
  // Player-wide facts any report may carry.
  let plasma = 0;
  let collector = false;
  /** @type {Array<{ key: string, position: number, obs: CollectionObs[] }>} */
  const planets = [];
  for (const [key, entry] of Object.entries(bucket || {})) {
    const latest = latestOf(entry);
    if (!latest) continue;
    plasma = Math.max(plasma, Number(latest.research?.[R_PLASMA]) || 0);
    if (latest.characterClass === 'miner' || latest.characterClass === 'collector') collector = true;
    if (latest.planetType === 3) continue; // moons produce nothing
    planets.push({ key, position: latest.position, obs: collectionObsOf(entry) });
  }

  // 1. Measure k from report pairs with no collection between them.
  /** @type {number[]} */
  const kSamples = [];
  /** @type {Array<{ key: string, o: CollectionObs, nom: [number, number, number] }>} */
  const looks = [];
  for (const p of planets) {
    for (let i = 0; i < p.obs.length; i += 1) {
      const o = p.obs[i];
      const nom = nominalRates({ lv: o.lv, position: p.position, speed, plasma, collector });
      if (!nom) continue;
      looks.push({ key: p.key, o, nom });
      const prev = p.obs[i - 1];
      if (!prev || !prev.res || !o.res) continue;
      const dt = o.ts - prev.ts;
      if (dt < PAIR_MIN_S || dt > PAIR_MAX_S) continue;
      // All three stocks must have grown: a drop means a collection or a build.
      if (o.res.some((v, r) => v < /** @type {number[]} */ (prev.res)[r])) continue;
      const caps = o.lv && o.lv.length >= 6 ? o.lv.slice(3, 6).map(storageCap) : null;
      for (const r of [0, 1]) {
        if (!(nom[r] > 0)) continue;
        if (caps && o.res[r] >= CAP_FRACTION * caps[r]) continue;
        const k = (o.res[r] - prev.res[r]) / (dt / 3600) / nom[r];
        if (k >= K_MIN && k <= K_MAX) kSamples.push(k);
      }
    }
  }
  const k = kSamples.length ? median(kSamples) : 1;
  const relErr = kSamples.length
    ? Math.max(REL_ERR_CALIBRATED, kSamples.length > 1 ? median(kSamples.map((s) => Math.abs(s - k))) / k : 0.1)
    : REL_ERR_UNCALIBRATED;

  // 2. Every look → one collection estimate.
  /** @type {BodyCollection[]} */
  const estimates = [];
  for (const { key, o, nom } of looks) {
    const h = nominalHours(o, nom);
    if (!h) continue;
    const hoursAgo = h.x / k;
    const t0 = o.ts - hoursAgo * 3600;
    if (nowS - t0 > COLLECTION_HORIZON_S) continue;
    estimates.push({
      key,
      ts: o.ts,
      hoursAgo,
      t0,
      err: Math.max(MIN_ERR_S, hoursAgo * 3600 * relErr * (h.agree ? 1 : 1.5)),
      ownErr: Math.max(MIN_ERR_S, hoursAgo * 3600 * OWN_SCATTER * (h.agree ? 1 : 2)),
      capped: h.capped,
      agree: h.agree,
    });
  }

  // Latest estimate per planet (what the dossier shows per body).
  /** @type {Map<string, BodyCollection>} */
  const newest = new Map();
  for (const e of estimates) {
    const cur = newest.get(e.key);
    if (!cur || e.ts > cur.ts) newest.set(e.key, e);
  }
  const bodies = [...newest.values()].sort((a, b) => b.ts - a.ts);

  // 3. Sweeps: estimates from different planets that land on the same time.
  // A capped stock has no time of its own, so it never forms or joins one.
  const timed = estimates.filter((e) => !e.capped && e.hoursAgo <= SWEEP_MAX_AGE_H).sort((a, b) => a.t0 - b.t0);
  /** @type {BodyCollection[][]} */
  const clusters = [];
  for (const e of timed) {
    const c = clusters[clusters.length - 1];
    if (c) {
      const mean = c.reduce((s, x) => s + x.t0, 0) / c.length;
      const tol = Math.max(CLUSTER_FLOOR_S, 2 * Math.min(e.ownErr, ...c.map((x) => x.ownErr)));
      if (e.t0 - mean <= tol) { c.push(e); continue; }
    }
    clusters.push([e]);
  }
  const known = new Set(estimates.map((e) => e.key)).size;
  /** @type {Sweep[]} */
  const sweeps = [];
  for (const c of clusters) {
    // One estimate per planet: the tightest (the look soonest after the sweep).
    /** @type {Map<string, BodyCollection>} */
    const best = new Map();
    for (const e of c) {
      const cur = best.get(e.key);
      if (!cur || e.err < cur.err) best.set(e.key, e);
    }
    const members = [...best.values()];
    const share = known ? members.length / known : 0;
    if (members.length < SWEEP_MIN_BODIES || share < SWEEP_MIN_SHARE) continue;
    let wSum = 0;
    let tSum = 0;
    for (const m of members) { const w = 1 / (m.err * m.err); wSum += w; tSum += w * m.t0; }
    const t = tSum / wSum;
    const spread = Math.max(...members.map((m) => Math.abs(m.t0 - t)));
    // The rate error is common to all members (one k), so averaging does not
    // reduce it: the sweep is as uncertain as its typical member.
    sweeps.push({
      t,
      err: Math.max(MIN_ERR_S, median(members.map((m) => m.err)), spread / 2),
      spreadS: spread,
      bodies: members.map((m) => m.key).sort(),
      share,
    });
  }
  sweeps.sort((a, b) => b.t - a.t);

  // Empire output: each planet's newest known mines.
  /** @type {Map<string, { ts: number, sum: number }>} */
  const mines = new Map();
  for (const { key, o, nom } of looks) {
    const cur = mines.get(key);
    if (!cur || o.ts > cur.ts) mines.set(key, { ts: o.ts, sum: nom[0] + nom[1] + nom[2] });
  }
  let outputPerHour = 0;
  for (const m of mines.values()) outputPerHour += m.sum * k;

  return { k, kSamples: kSamples.length, bodies, sweeps, rhythm: rhythmOf(sweeps, nowS), outputPerHour };
};

/**
 * The rhythm behind a list of sweeps: the typical gap, how steady it is, and
 * when the next one is due. `null` under three sweeps — two points are a gap,
 * not a habit.
 *
 * @param {Sweep[]} sweeps  Any order.
 * @param {number} nowS
 * @returns {Rhythm | null}
 */
export const rhythmOf = (sweeps, nowS) => {
  if (sweeps.length < 3) return null;
  const ts = sweeps.map((s) => s.t).sort((a, b) => a - b);
  /** @type {number[]} */
  const gaps = [];
  for (let i = 1; i < ts.length; i += 1) gaps.push(ts[i] - ts[i - 1]);
  const periodS = median(gaps);
  const spreadS = median(gaps.map((g) => Math.abs(g - periodS)));
  const DAY = 24 * 3600;
  const days = periodS / DAY;
  const steady = spreadS <= 0.2 * periodS;
  /** @type {Rhythm['kind']} */
  let kind = 'irregular';
  if (steady && Math.abs(days - 1) <= 0.15) kind = 'daily';
  else if (steady && Math.abs(days - 0.5) <= 0.1) kind = 'twice-daily';
  else if (steady && days >= 1.6 && Math.abs(days - Math.round(days)) <= 0.2) kind = 'every-n-days';
  // Due: the last sweep plus whole periods, the first one not yet in the past.
  let nextT = ts[ts.length - 1] + periodS;
  if (kind !== 'irregular') while (nextT < nowS - spreadS) nextT += periodS;
  return { kind, periodS, spreadS, nextT, sweeps: ts.length };
};

/** The window opens this long before the due time at least … */
const WINDOW_LEAD_S = 30 * 60;
/** … and stays open this long after it (transports land, the fleet-save leaves). */
const WINDOW_TAIL_S = 3 * 3600;
/** A lone sweep predicts a window only when it is timed this well. */
const PROVISIONAL_MAX_ERR_S = 90 * 60;
/** How many periods ahead a prediction is still worth making. */
const PROVISIONAL_MAX_PERIODS = 3;
const RHYTHM_MAX_PERIODS = 7;

/**
 * @typedef {object} CollectionWindow
 * @property {number} t        When the next collection is due, epoch seconds.
 * @property {number} fromS    The window opens (epoch seconds).
 * @property {number} toS      The window closes.
 * @property {number} errS     ± of the due time.
 * @property {boolean} open    `fromS ≤ now ≤ toS`.
 * @property {boolean} provisional  Predicted from too few sweeps for a rhythm:
 *   the period is ASSUMED (daily, or the gap of two sweeps half a day apart).
 */

/**
 * The next collection window: the last sweep plus whole periods.
 *
 * With a rhythm (three sweeps or more) the period is the measured one. With
 * fewer, a well-timed last sweep still predicts one: most players collect once
 * a day at about the same hour, so "the same time tomorrow" is the best guess
 * there is — marked `provisional`, and it is exactly the window worth looking
 * at to FIND the rhythm. A loosely timed lone sweep predicts nothing.
 *
 * @param {CollectionModel} model
 * @param {number} nowS
 * @returns {CollectionWindow | null}
 */
export const collectionWindowOf = (model, nowS) => {
  const last = model.sweeps[0];
  if (!last) return null;
  const r = model.rhythm;
  const known = !!r && r.kind !== 'irregular';
  if (r && !known) return null; // an irregular player has no "next"
  const DAY = 24 * 3600;
  let periodS = DAY;
  if (known) periodS = /** @type {Rhythm} */ (r).periodS;
  else {
    if (last.err > PROVISIONAL_MAX_ERR_S) return null;
    const prev = model.sweeps[1];
    if (prev && Math.abs((last.t - prev.t) / DAY - 0.5) <= 0.1) periodS = last.t - prev.t;
  }
  const errS = known ? Math.max(/** @type {Rhythm} */ (r).spreadS, last.err) : last.err;
  // The first due time whose window has not closed yet.
  const n = Math.max(1, Math.ceil((nowS - WINDOW_TAIL_S - last.t) / periodS));
  if (n > (known ? RHYTHM_MAX_PERIODS : PROVISIONAL_MAX_PERIODS)) return null;
  const t = last.t + n * periodS;
  const fromS = t - Math.max(WINDOW_LEAD_S, errS);
  const toS = t + WINDOW_TAIL_S;
  return { t, fromS, toS, errS, open: nowS >= fromS && nowS <= toS, provisional: !known };
};
