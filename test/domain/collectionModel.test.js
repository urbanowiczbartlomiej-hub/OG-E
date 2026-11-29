// Unit tests for the collection model: when a planet was last emptied (stock
// over mine output), which planets were emptied together (a sweep), the
// rhythm, and the next window. Also the hub ranking and the hints built on it.

import { describe, it, expect } from 'vitest';
import {
  nominalRates,
  storageCap,
  collectionModelOf,
  collectionWindowOf,
  rhythmOf,
} from '../../src/domain/collectionModel.js';
import { hubModelOf } from '../../src/domain/hubModel.js';
import { collectionHintsOf } from '../../src/domain/collectionHints.js';

const NOW = 1_800_000_000;
const H = 3600;
/** Mines 20/20/20, storages 12/12/12 (cap 3 620 000 each). */
const BUILDINGS = { 1: 20, 2: 20, 3: 20, 22: 12, 23: 12, 24: 12 };
const REVEALED = { resources: true, fleet: true, defense: true, buildings: true, research: true };

/**
 * A planet report whose metal + crystal stock is exactly `hours` of nominal
 * output at `speed` 1 on `position`.
 *
 * @param {number} position @param {number} hours @param {number} ts
 * @param {Partial<import('../../src/domain/espionageReport.js').SpyReport>} [over]
 */
const planetAt = (position, hours, ts, over = {}) => {
  const [m, c, d] = /** @type {number[]} */ (nominalRates({ lv: [20, 20, 20], position }));
  return /** @type {any} */ ({
    galaxy: 1, system: 100, position, planetType: 1, playerId: 7,
    defenseValue: 0, fleetValue: 0, fleet: {}, buildings: BUILDINGS, research: {},
    metal: Math.round(m * hours), crystal: Math.round(c * hours), deuterium: Math.round(d * hours),
    resources: Math.round((m + c + d) * hours),
    revealed: REVEALED, timestamp: ts, ...over,
  });
};
/** @param {any[]} reports @returns {Record<string, any>} */
const bucketOf = (reports) => Object.fromEntries(
  reports.map((r) => [`${r.galaxy}:${r.system}:${r.position}:${r.planetType}`, { latest: r, history: [] }]),
);

describe('nominalRates / storageCap', () => {
  it('follows the public mine formula, position bonus and universe speed', () => {
    const base = /** @type {number[]} */ (nominalRates({ lv: [10, 10, 10], position: 12 }));
    expect(base[0]).toBeCloseTo(30 * 10 * 1.1 ** 10 + 30, 3);
    expect(base[1]).toBeCloseTo(20 * 10 * 1.1 ** 10 + 15, 3);
    const pos8 = /** @type {number[]} */ (nominalRates({ lv: [10, 10, 10], position: 8 }));
    expect(pos8[0]).toBeCloseTo(30 * 10 * 1.1 ** 10 * 1.35 + 30, 3); // metal +35 % on 8
    const fast = /** @type {number[]} */ (nominalRates({ lv: [10, 10, 10], position: 12, speed: 8 }));
    expect(fast[0]).toBeCloseTo(base[0] * 8, 3);
  });

  it('unknown levels give no rate', () => {
    expect(nominalRates({ lv: undefined, position: 8 })).toBe(null);
  });

  it('storage capacity grows by the game formula', () => {
    expect(storageCap(0)).toBe(10_000);
    expect(storageCap(12)).toBe(5000 * Math.floor(2.5 * Math.exp(240 / 33)));
  });
});

describe('collectionModelOf — time since emptied', () => {
  it('reads the stock as hours of production and dates the collection', () => {
    const m = collectionModelOf(bucketOf([planetAt(6, 10, NOW)]), { nowS: NOW });
    expect(m.bodies).toHaveLength(1);
    expect(m.bodies[0].hoursAgo).toBeCloseTo(10, 1);
    expect(m.bodies[0].t0).toBeCloseTo(NOW - 10 * H, -2);
    expect(m.bodies[0].agree).toBe(true); // metal and crystal tell the same time
    expect(m.kSamples).toBe(0);           // rate never measured
  });

  it('planets that agree form one sweep; a planet far off is left out', () => {
    const m = collectionModelOf(bucketOf([
      planetAt(6, 12, NOW), planetAt(7, 12.1, NOW), planetAt(8, 11.9, NOW), planetAt(9, 40, NOW),
    ]), { nowS: NOW });
    expect(m.sweeps).toHaveLength(1);
    expect(m.sweeps[0].bodies).toHaveLength(3);
    expect(m.sweeps[0].t).toBeCloseTo(NOW - 12 * H, -3);
    expect(m.sweeps[0].spreadS).toBeLessThan(20 * 60);
  });

  it('planets hours apart are not a sweep', () => {
    const m = collectionModelOf(bucketOf([planetAt(6, 9, NOW), planetAt(7, 13, NOW), planetAt(8, 17, NOW)]), { nowS: NOW });
    expect(m.sweeps).toHaveLength(0);
  });

  it('an empty planet with working mines gives no estimate', () => {
    const m = collectionModelOf(bucketOf([planetAt(6, 0, NOW)]), { nowS: NOW });
    expect(m.bodies).toHaveLength(0);
  });

  it('a full storage is only a bound and never joins a sweep', () => {
    // Small storages (level 5), both full: ~63 h of output, and no more can be said.
    const cap = storageCap(5);
    const full = planetAt(6, 1, NOW, { metal: cap, crystal: cap, buildings: { ...BUILDINGS, 22: 5, 23: 5, 24: 5 } });
    const m = collectionModelOf(bucketOf([full, planetAt(7, 5, NOW), planetAt(8, 5, NOW)]), { nowS: NOW });
    expect(m.bodies.find((b) => b.key === '1:100:6:1')?.capped).toBe(true);
    expect(m.sweeps[0].bodies).toEqual(['1:100:7:1', '1:100:8:1']);
  });

  it('a report that did not show buildings borrows the levels from one that did', () => {
    const newest = planetAt(6, 6, NOW, { buildings: {}, revealed: { ...REVEALED, buildings: false } });
    const was = planetAt(6, 4, NOW - 2 * H);
    const older = { ts: was.timestamp, res: [was.metal, was.crystal, was.deuterium], lv: [20, 20, 20, 12, 12, 12] };
    const m = collectionModelOf(/** @type {any} */ ({ '1:100:6:1': { latest: newest, history: [older] } }), { nowS: NOW });
    expect(m.bodies[0].hoursAgo).toBeCloseTo(6, 1);
  });

  it('two reports of one body with no collection between them MEASURE the rate', () => {
    // The player really makes 1.5× nominal: 4 h later the stock is up by 6 nominal hours.
    const first = planetAt(6, 3, NOW - 4 * H);
    const second = planetAt(6, 9, NOW);
    const entry = {
      latest: second,
      history: [{ ts: first.timestamp, res: [first.metal, first.crystal, first.deuterium], lv: [20, 20, 20, 12, 12, 12] }],
    };
    const m = collectionModelOf(/** @type {any} */ ({ '1:100:6:1': entry }), { nowS: NOW });
    expect(m.kSamples).toBeGreaterThan(0);
    expect(m.k).toBeCloseTo(1.5, 2);
    expect(m.bodies[0].hoursAgo).toBeCloseTo(6, 1); // 9 nominal hours at ×1.5
    // A measured rate tightens the error (uncalibrated would be 35 %).
    expect(m.bodies[0].err).toBeLessThan(0.2 * 6 * H);
  });

  it('a drop between two reports is a collection, not a rate', () => {
    const entry = {
      latest: planetAt(6, 2, NOW),
      history: [{ ts: NOW - 4 * H, res: [9e6, 9e6, 9e6], lv: [20, 20, 20, 12, 12, 12] }],
    };
    expect(collectionModelOf(/** @type {any} */ ({ '1:100:6:1': entry }), { nowS: NOW }).kSamples).toBe(0);
  });

  it('moons are skipped (they produce nothing) and outputPerHour sums the planets', () => {
    const moon = planetAt(6, 5, NOW, { planetType: 3 });
    const m = collectionModelOf(bucketOf([planetAt(6, 5, NOW), moon]), { nowS: NOW });
    expect(m.bodies).toHaveLength(1);
    const [a, b, c] = /** @type {number[]} */ (nominalRates({ lv: [20, 20, 20], position: 6 }));
    expect(m.outputPerHour).toBeCloseTo(a + b + c, 3);
  });
});

describe('rhythmOf / collectionWindowOf', () => {
  /** @param {number} t @param {number} [err] */
  const sw = (t, err = 600) => ({ t, err, spreadS: 0, bodies: ['a', 'b'], share: 1 });
  /** @param {any[]} sweeps @param {any} [rhythm] */
  const model = (sweeps, rhythm = null) => /** @type {any} */ ({ k: 1, kSamples: 1, bodies: [], sweeps, rhythm, outputPerHour: 0 });

  it('needs three sweeps; a steady day apart is daily', () => {
    expect(rhythmOf([sw(NOW), sw(NOW - 24 * H)], NOW)).toBe(null);
    const r = rhythmOf([sw(NOW - 2 * H), sw(NOW - 26 * H), sw(NOW - 50 * H)], NOW);
    expect(r?.kind).toBe('daily');
    expect(r?.periodS).toBe(24 * H);
  });

  it('uneven gaps are irregular', () => {
    expect(rhythmOf([sw(NOW), sw(NOW - 9 * H), sw(NOW - 40 * H), sw(NOW - 45 * H)], NOW)?.kind).toBe('irregular');
  });

  it('one well-timed sweep predicts the same hour tomorrow, provisionally', () => {
    const w = collectionWindowOf(model([sw(NOW)]), NOW + 23.8 * H);
    expect(w?.provisional).toBe(true);
    expect(w?.t).toBe(NOW + 24 * H);
    expect(w?.open).toBe(true);
    expect(collectionWindowOf(model([sw(NOW)]), NOW + 10 * H)?.open).toBe(false);
    expect(collectionWindowOf(model([sw(NOW)]), NOW + 26 * H)?.open).toBe(true);   // inside the tail
    expect(collectionWindowOf(model([sw(NOW)]), NOW + 28 * H)?.t).toBe(NOW + 48 * H);
  });

  it('predicts nothing from a loose sweep, a stale one, or an irregular player', () => {
    expect(collectionWindowOf(model([]), NOW)).toBe(null);
    expect(collectionWindowOf(model([sw(NOW, 4 * H)]), NOW + 20 * H)).toBe(null);
    expect(collectionWindowOf(model([sw(NOW)]), NOW + 100 * H)).toBe(null);
    const irregular = { kind: 'irregular', periodS: 9 * H, spreadS: H, nextT: 0, sweeps: 3 };
    expect(collectionWindowOf(model([sw(NOW)], irregular), NOW + H)).toBe(null);
  });

  it('a known rhythm uses its own period and is not provisional', () => {
    const rhythm = { kind: 'twice-daily', periodS: 12 * H, spreadS: 600, nextT: 0, sweeps: 4 };
    const w = collectionWindowOf(model([sw(NOW)], rhythm), NOW + 11.9 * H);
    expect(w?.t).toBe(NOW + 12 * H);
    expect(w?.provisional).toBe(false);
  });
});

describe('hubModelOf', () => {
  /** @param {number} position @param {object} over */
  const body = (position, over) => planetAt(position, 5, NOW, over);

  it('a moon with the fleet and a stock is a strong hub', () => {
    const bucket = bucketOf([
      body(6, {}), body(7, {}), body(8, {}),
      body(8, { planetType: 3, fleetValue: 5e9, resources: 4e8, buildings: {} }),
    ]);
    const collection = collectionModelOf(bucket, { nowS: NOW });
    const hub = hubModelOf(bucket, { collection });
    expect(hub.candidates[0].key).toBe('1:100:8:3');
    expect(hub.candidates[0].reasons).toEqual(expect.arrayContaining(['fleet 5.0G', 'moon']));
    expect(hub.candidates[0].reasons.some((r) => r.startsWith('stock'))).toBe(true);
    expect(hub.confidence).toBe('strong');
  });

  it('satellites and crawlers are not a fleet', () => {
    // 100 000 solar satellites = 250M of "fleet" on every planet.
    const sats = { fleetValue: 250e6, fleet: { 212: 100_000 } };
    const hub = hubModelOf(bucketOf([body(6, sats), body(7, sats), body(8, sats)]), {});
    expect(hub.candidates).toHaveLength(0);
  });

  it('a planet above its storage was delivered to', () => {
    const over = storageCap(12) * 2;
    const hub = hubModelOf(bucketOf([body(6, { metal: over }), body(7, {}), body(8, {})]), {});
    expect(hub.candidates[0].key).toBe('1:100:6:1');
    expect(hub.candidates[0].reasons).toContain('over storage');
  });

  it('with fewer than three scanned bodies the first place stays weak', () => {
    const hub = hubModelOf(bucketOf([body(6, { fleetValue: 5e9 })]), {});
    expect(hub.candidates[0].share).toBe(1);
    expect(hub.confidence).toBe('weak');
  });
});

describe('collectionHintsOf', () => {
  it('proposes ONE re-scan to measure the rate — a report 20 min to 30 h old', () => {
    const reports = { 7: bucketOf([planetAt(6, 5, NOW - 2 * H), planetAt(7, 5, NOW - 3 * H)]) };
    const h = collectionHintsOf(reports, { players: ['7'], nowS: NOW });
    expect([...h.probes]).toEqual([['1:100:6', 'rate']]); // the freshest qualifying planet
  });

  it('no rate hint for a report just made, or a day and a half old', () => {
    const fresh = { 7: bucketOf([planetAt(6, 5, NOW - 5 * 60)]) };
    const old = { 7: bucketOf([planetAt(6, 5, NOW - 40 * H)]) };
    expect(collectionHintsOf(fresh, { players: ['7'], nowS: NOW }).probes.size).toBe(0);
    expect(collectionHintsOf(old, { players: ['7'], nowS: NOW }).probes.size).toBe(0);
  });

  it('an open window is reported, and a hub that is more than a guess is proposed', () => {
    // Three planets swept ~24 h ago (reports taken 0.5 h after the sweep — a
    // tight time even with the rate unmeasured), plus the hub moon.
    const scan = NOW - 23.5 * H;
    const bucket = bucketOf([
      planetAt(6, 0.5, scan), planetAt(7, 0.5, scan), planetAt(8, 0.5, scan),
      planetAt(8, 5, scan, { planetType: 3, fleetValue: 5e9, resources: 4e8, buildings: {} }),
    ]);
    const h = collectionHintsOf({ 7: bucket }, { players: ['7'], nowS: NOW });
    expect(h.windows['7']).toBeTruthy();
    expect(h.windows['7'].provisional).toBe(true);
    expect(h.probes.get('1:100:8:3')).toBe('hub');
  });
});
