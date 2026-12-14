// Unit tests for the pure compute core of the espionage-scan FAB
// (`src/features/sendSpy/pure.js`). No DOM, no clock — `deriveSpy`/`renderSpy`
// are plain functions over plain data, so this is a node-environment test (no
// happy-dom pragma). Every test passes an explicit `nowMs`; nothing reads
// `Date.now()`.
//
// @ts-check

import { describe, it, expect } from 'vitest';
import {
  deriveSpy,
  renderSpy,
  nearestLaunchPlanet,
  SPY_STALE_MS,
  BG_SPY_IDLE,
  BG_SPY_DONE,
  BG_SPY_ERROR,
} from '../../../src/features/sendSpy/pure.js';

/**
 * `renderSpy` that asserts a paint came back.
 *
 * The real function returns `Paint | null`, where `null` means "nothing to do —
 * take the button away". Cases that EXPECT the null call `renderSpy` directly;
 * every other case goes through this, so a regression that silently removes the
 * button fails on the assertion here instead of throwing on a property access.
 *
 * @param {Parameters<typeof renderSpy>[0]} ctx
 * @param {Parameters<typeof renderSpy>[1]} [preflight]
 * @returns {NonNullable<ReturnType<typeof renderSpy>>}
 */
const renderSpyP = (ctx, preflight) => {
  const p = renderSpy(ctx, preflight);
  expect(p).not.toBeNull();
  return /** @type {NonNullable<typeof p>} */ (p);
};

const NOW = 1_700_000_000_000;

describe('nearestLaunchPlanet — probe launch-site picker', () => {
  /** @returns {import('../../../src/domain/bodies.js').Body} */
  const body = (/** @type {number} */ cp, /** @type {number} */ g, /** @type {number} */ s, /** @type {number} */ p, type = 1) => (
    { cp, name: `B${cp}`, galaxy: g, system: s, position: p, type }
  );
  const donut = { galaxies: 9, systems: 499, donutGalaxy: true, donutSystem: true };
  const target = { galaxy: 4, system: 450, position: 8 };

  it('picks the planet with the smallest WRAPPED flight distance', () => {
    // 4:20 wraps to 69 systems from 4:450; 4:300 is 150 away un-wrapped.
    const planets = [body(11, 4, 300, 5), body(22, 4, 20, 5)];
    expect(nearestLaunchPlanet(target, planets, donut)?.cp).toBe(22);
  });

  it('without the wrap the other planet wins — bounds change the answer', () => {
    const planets = [body(11, 4, 300, 5), body(22, 4, 20, 5)];
    expect(nearestLaunchPlanet(target, planets, { ...donut, donutSystem: false })?.cp).toBe(11);
  });

  it('skips moons even when they are strictly nearer', () => {
    const bodies = [body(33, 4, 450, 8, 3), body(11, 4, 300, 5)];
    expect(nearestLaunchPlanet(target, bodies, donut)?.cp).toBe(11);
  });

  it('breaks a same-system tie toward the closer position', () => {
    const planets = [body(11, 4, 450, 1), body(22, 4, 450, 7)];
    expect(nearestLaunchPlanet(target, planets, donut)?.cp).toBe(22);
  });

  it('returns null when we own no planet at all', () => {
    expect(nearestLaunchPlanet(target, [], donut)).toBeNull();
    expect(nearestLaunchPlanet(target, [body(33, 4, 450, 8, 3)], donut)).toBeNull();
  });
});

/** Epoch SECONDS for a report taken `ageMs` before NOW. @param {number} ageMs */
const tsSecAgo = (ageMs) => Math.floor((NOW - ageMs) / 1000);

/**
 * Build a SpyEnv with sane defaults; override per-test. The galaxy-LOOK plan
 * is muted by default (`galaxyMode: 'off'` for every fixture player) so the
 * probe-plan tests stay deterministic — the look plan proposes every
 * never-sighted watched body, which without rings is ALL of them. The
 * dedicated look-branch tests below re-enable it explicitly.
 * @param {Partial<import('../../../src/features/sendSpy/pure.js').SpyEnv>} [over]
 * @returns {import('../../../src/features/sendSpy/pure.js').SpyEnv}
 */
function env(over = {}) {
  return {
    players: [],
    universePlanets: [],
    spiedByPlayer: {},
    nowMs: NOW,
    galaxyMode: { 42: 'off', 10: 'off', 80: 'off' },
    ...over,
  };
}

describe('deriveSpy', () => {
  it('no watched players → null candidate, 0 remaining, hasSources false', () => {
    const ctx = deriveSpy(env());
    expect(ctx).toEqual({
      proposal: null, candidate: null, look: null, remaining: 0, hasSources: false,
    });
  });

  it('watched player with un-spied planets → candidate + remaining counts ALL needing-scan', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
          { coords: '9:9:9', player: 7 }, // not watched
        ],
        spiedByPlayer: {},
      }),
    );
    expect(ctx.hasSources).toBe(true);
    // candidate is the first planet (galaxy→system→position order).
    expect(ctx.candidate).toEqual({ galaxy: 1, system: 2, position: 3, playerId: '42', bodyType: 1 });
    // BOTH watched planets need a scan; the unwatched player's is ignored.
    expect(ctx.remaining).toBe(2);
  });

  it('fully-fresh-spied player → null candidate, 0 remaining', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
        ],
        spiedByPlayer: {
          42: {
            '1:2:3': tsSecAgo(60_000),
            '1:2:8': tsSecAgo(60_000),
          },
        },
      }),
    );
    expect(ctx.hasSources).toBe(true);
    expect(ctx.candidate).toBeNull();
    expect(ctx.remaining).toBe(0);
  });

  it('sentCoords skips a coord (advances past an in-flight probe)', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
        ],
        spiedByPlayer: {},
        sentCoords: new Set(['1:2:3']),
      }),
    );
    // First planet was just sent → candidate advances to the second.
    expect(ctx.candidate).toEqual({ galaxy: 1, system: 2, position: 8, playerId: '42', bodyType: 1 });
    expect(ctx.remaining).toBe(1);
  });

  it('a stale report (older than 7d) counts as needing a scan', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [{ coords: '1:2:3', player: 42 }],
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(SPY_STALE_MS + 60_000) },
        },
      }),
    );
    expect(ctx.candidate).toEqual({ galaxy: 1, system: 2, position: 3, playerId: '42', bodyType: 1 });
    expect(ctx.remaining).toBe(1);
  });

  it('a rescan flag newer than the report forces needing-scan on an otherwise-fresh planet', () => {
    const reportAge = 60_000; // fresh by age
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [{ coords: '1:2:3', player: 42 }],
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(reportAge) },
        },
        // Re-scan requested AFTER the report was taken → treat as stale.
        rescan: { 42: NOW - 1000 },
      }),
    );
    expect(ctx.candidate).toEqual({ galaxy: 1, system: 2, position: 3, playerId: '42', bodyType: 1 });
    expect(ctx.remaining).toBe(1);
  });

  it('a rescan flag OLDER than the report does not force a re-scan', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [{ coords: '1:2:3', player: 42 }],
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(60_000) },
        },
        // Re-scan requested BEFORE the report → already satisfied by the report.
        rescan: { 42: NOW - 2 * 60_000 },
      }),
    );
    expect(ctx.candidate).toBeNull();
    expect(ctx.remaining).toBe(0);
  });
});

describe('deriveSpy — galaxy-look branch', () => {
  it('galaxy watch on + never sighted → look proposal covering the whole system', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
        ],
        // Probe plan satisfied (fresh reports) — only the look plan remains.
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(60_000), '1:2:8': tsSecAgo(60_000) },
        },
        galaxyMode: {}, // un-mute the look plan (env() mutes it by default)
      }),
    );
    expect(ctx.proposal).toBe('look');
    expect(ctx.candidate).toBeNull();
    // ONE system visit covers BOTH watched bodies.
    expect(ctx.look).toMatchObject({ galaxy: 1, system: 2, bodies: 2 });
    expect(ctx.remaining).toBe(1);
  });

  it('a fresh sighting (rings) satisfies the look plan → nothing proposed', () => {
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
        ],
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(60_000), '1:2:8': tsSecAgo(60_000) },
        },
        galaxyMode: {},
        // Both bodies sighted an hour ago (quiet look, m = -1) — well inside
        // the default 24h galaxy staleness.
        rings: {
          42: {
            '1:2:3:1': [{ t: tsSecAgo(3_600_000), m: -1 }],
            '1:2:8:1': [{ t: tsSecAgo(3_600_000), m: -1 }],
          },
        },
      }),
    );
    expect(ctx.proposal).toBeNull();
    expect(ctx.look).toBeNull();
    expect(ctx.remaining).toBe(0);
  });

  it('a fresh galaxy scan (sysLookSec) satisfies the look plan even with EMPTY rings — the stuck-Look regression', () => {
    // A browse can leave no ring entry at all: its only observation was
    // discounted as our own probe's marker, or the watched slot is
    // empty/relocated. The per-system scan time must clear the proposal —
    // without it the FAB re-proposed the same system on every tap.
    const ctx = deriveSpy(
      env({
        players: ['42'],
        universePlanets: [
          { coords: '1:2:3', player: 42 },
          { coords: '1:2:8', player: 42 },
        ],
        spiedByPlayer: {
          42: { '1:2:3': tsSecAgo(60_000), '1:2:8': tsSecAgo(60_000) },
        },
        galaxyMode: {},
        sysLookSec: { '1:2': tsSecAgo(3_600_000) },
      }),
    );
    expect(ctx.proposal).toBeNull();
    expect(ctx.look).toBeNull();
    expect(ctx.remaining).toBe(0);
  });

  it('a strike coord forces the moon to the top with the strike flag', () => {
    const ctx = deriveSpy(
      env({
        players: ['42', '80'],
        universePlanets: [
          { coords: '1:2:3', player: 42, hasMoon: true },
          { coords: '2:2:2', player: 80 },
        ],
        spiedByPlayer: {
          // The strike moon has a FRESH report — a strike bypasses the
          // freshness gate (any report predates the landing).
          42: { '1:2:3': tsSecAgo(60_000) },
        },
        dangerByPlayer: { 42: 1, 80: 80 }, // danger alone would rank 80 first
        strikes: new Map([['1:2:3:3', {
          coord: '1:2:3', bodyType: /** @type {3} */ (3), overrideKey: '1:2:3:3',
          freshAgeMs: 0, quiet: 1, total: 1,
          confidence: /** @type {'strong'} */ ('strong'),
          tier: /** @type {'lone'} */ ('lone'), concurrent: false, coMoons: 0,
        }]]),
      }),
    );
    expect(ctx.proposal).toBe('probe');
    expect(ctx.strike).toBe(true);
    expect(ctx.candidate).toMatchObject({ galaxy: 1, system: 2, position: 3, playerId: '42', bodyType: 3 });
    expect(ctx.why).toContain('landing');
  });
});

describe('deriveSpy — look-first doctrine + reports', () => {
  // Two watched bodies: one needs a PROBE (never scanned), one needs a LOOK
  // (never sighted) — the doctrine says the look leads.
  const bothPlansEnv = (over = {}) => env({
    players: ['42'],
    universePlanets: [{ coords: '1:2:3', player: 42 }],
    spiedByPlayer: {}, // never scanned → probe candidate exists
    galaxyMode: {},    // look plan live → never sighted → look candidate exists
    ...over,
  });

  it('a pending look outranks an ordinary probe', () => {
    const ctx = deriveSpy(bothPlansEnv());
    expect(ctx.proposal).toBe('look');
  });

  it('a strike probe cuts the line past pending looks', () => {
    const ctx = deriveSpy(bothPlansEnv({
      universePlanets: [{ coords: '1:2:3', player: 42, hasMoon: true }],
      strikes: new Map([['1:2:3:3', {
        coord: '1:2:3', bodyType: /** @type {3} */ (3), overrideKey: '1:2:3:3',
        freshAgeMs: 0, quiet: 1, total: 1,
        confidence: /** @type {'strong'} */ ('strong'),
        tier: /** @type {'newest'} */ ('newest'), concurrent: false, coMoons: 0,
      }]]),
    }));
    expect(ctx.proposal).toBe('probe');
    expect(ctx.strike).toBe(true);
    expect(ctx.strikeTier).toBe('newest');
  });

  // Both plans satisfied; one probe sent this session, its report not
  // ingested yet → the closing "Reports" nudge.
  const doneEnv = (/** @type {Record<string, number>} */ sentAt) => env({
    players: ['42'],
    universePlanets: [{ coords: '1:2:3', player: 42 }],
    spiedByPlayer: { 42: { '1:2:3': tsSecAgo(3_600_000) } },
    sentCoords: new Set(Object.keys(sentAt)),
    sentAt,
    galaxyMode: {},
    rings: { 42: { '1:2:3:1': [{ t: tsSecAgo(60_000), m: -1 }] } },
  });

  it('patrol looks join the plan; a system proposed by BOTH keeps the higher-priority entry', () => {
    const ctx = deriveSpy(env({
      players: ['42'],
      universePlanets: [{ coords: '1:2:3', player: 42 }],
      spiedByPlayer: { 42: { '1:2:3': tsSecAgo(60_000) } }, // probe plan satisfied
      galaxyMode: {}, // watch look for never-sighted 1:2 exists (priority ~0.65)
      patrolLooks: [
        { galaxy: 1, system: 2, label: '1:2', bodies: [], worst: 'none', priority: 0.1, why: 'patrol · 1 slot' },
        { galaxy: 7, system: 7, label: '7:7', bodies: [], worst: 'none', priority: 0.4, why: 'patrol · 2 slots' },
      ],
    }));
    expect(ctx.proposal).toBe('look');
    // The watch-driven 1:2 wins its own label; the patrol-only 7:7 remains.
    expect(ctx.look).toMatchObject({ galaxy: 1, system: 2 });
    expect(ctx.remaining).toBe(2);
  });

  it('a watch look carries the slots it is about (deduped, ascending) for the galaxy row marks', () => {
    const ctx = deriveSpy(env({
      players: ['42'],
      universePlanets: [
        { coords: '1:2:9', player: 42 },
        { coords: '1:2:3', player: 42, hasMoon: true },
      ],
      spiedByPlayer: { 42: { '1:2:3': tsSecAgo(60_000), '1:2:9': tsSecAgo(60_000) } },
      galaxyMode: {},
    }));
    expect(ctx.proposal).toBe('look');
    expect(ctx.look?.positions).toEqual([3, 9]);
  });

  it('a look with no body list (patrol) carries no positions', () => {
    const ctx = deriveSpy(env({
      patrolLooks: [
        { galaxy: 7, system: 7, label: '7:7', bodies: [], worst: 'none', priority: 0.4, why: 'patrol · 2 slots' },
      ],
    }));
    expect(ctx.proposal).toBe('look');
    expect(ctx.look?.positions).toBeUndefined();
  });

  it('reports close the loop: both plans empty + un-ingested session send', () => {
    const ctx = deriveSpy(doneEnv({ '1:2:3': NOW - 5 * 60_000 }));
    expect(ctx.proposal).toBe('reports');
    expect(ctx.pendingReports).toBe(1);
  });

  it('an ingested report NEWER than the send clears the nudge', () => {
    const ctx = deriveSpy({
      ...doneEnv({ '1:2:3': NOW - 5 * 60_000 }),
      spiedByPlayer: { 42: { '1:2:3': tsSecAgo(60_000) } }, // 1 min ago > send
    });
    expect(ctx.proposal).toBeNull();
  });

  it('a send with no report for 30+ min stops counting (a destroyed probe must not wedge the button)', () => {
    const ctx = deriveSpy(doneEnv({ '1:2:3': NOW - 31 * 60_000 }));
    expect(ctx.proposal).toBeNull();
  });

  it('renderSpy paints the reports face (calm, count, tap hint)', () => {
    const paint = renderSpyP({
      proposal: 'reports', candidate: null, look: null, remaining: 0,
      hasSources: true, pendingReports: 3,
    });
    expect(paint).toMatchObject({ text: 'Reports', subtext: '3 new', bg: BG_SPY_DONE });
  });
});

describe('renderSpy', () => {
  it('hasSources false → null (no button at all)', () => {
    expect(renderSpy({ proposal: null, candidate: null, look: null, remaining: 0, hasSources: false }))
      .toBeNull();
  });

  it('sources on but nothing proposed → null (the button leaves the FAB stack)', () => {
    // It used to paint an idle 'Reports · all scanned ✓' face and sit in the
    // stack advertising that it had no work.
    expect(renderSpy({ proposal: null, candidate: null, look: null, remaining: 0, hasSources: true }))
      .toBeNull();
  });

  it('a Look names just the system — no body count on the second line', () => {
    const p = renderSpyP(/** @type {any} */ ({
      proposal: 'look', candidate: null, remaining: 3, hasSources: true,
      look: { galaxy: 4, system: 151, bodies: 3 },
    }));
    expect(p.text).toBe('Look');
    expect(p.subtext).toBe('[4:151]');
  });

  it("a 'probe' proposal with no candidate → null rather than a done face", () => {
    expect(renderSpy({ proposal: 'probe', candidate: null, look: null, remaining: 0, hasSources: true }))
      .toBeNull();
  });

  it('candidate set → "Spy" paint with the coord in the subtext', () => {
    const paint = renderSpyP({
      proposal: 'probe',
      candidate: { galaxy: 1, system: 2, position: 3, playerId: '42' },
      look: null,
      remaining: 4,
      hasSources: true,
    });
    expect(paint.text).toBe('Spy');
    expect(paint.bg).toBe(BG_SPY_IDLE);
    expect(paint.subtext).toContain('1:2:3');
    // The remaining count moved from the subtext to the third "N left" line.
    expect(paint.hint).toContain('4');
    expect(paint.subMoon).toBe(false);
  });

  it('a moon candidate flags the subtext for the moon picture (no emoji in the text)', () => {
    const paint = renderSpyP({
      proposal: 'probe',
      candidate: { galaxy: 1, system: 2, position: 3, playerId: '42', bodyType: 3, name: 'Foe' },
      look: null,
      remaining: 1,
      hasSources: true,
    });
    expect(paint.subtext).toBe('Foe');
    expect(paint.subMoon).toBe(true);
  });
});

describe('renderSpy — probe pre-flight (Etap G)', () => {
  /** @type {import('../../../src/features/sendSpy/pure.js').SpyContext} */
  const ctx = {
    proposal: 'probe',
    candidate: { galaxy: 1, system: 2, position: 3, playerId: '42' },
    look: null,
    remaining: 4,
    hasSources: true,
  };

  it('enough probes on hand → normal "Spy" paint, no shortage hint', () => {
    const paint = renderSpyP(ctx, { have: 20, need: 20 });
    expect(paint.text).toBe('Spy');
    expect(paint.bg).toBe(BG_SPY_IDLE);
    // With enough probes the hint is the remaining-count ("N left"), NOT a
    // probe-shortage warning (have/need).
    expect(paint.hint).toBe('4 left');
    expect(paint.hint).not.toMatch(/probes/);
  });

  it('too few probes (but some) → hint shows have/need, still armable', () => {
    const paint = renderSpyP(ctx, { have: 5, need: 20 });
    expect(paint.text).toBe('Spy');
    expect(paint.hint).toBe('5/20 probes');
    expect(paint.subtext).toContain('1:2:3');
  });

  it('zero probes on hand → error "No probes" paint before the tap', () => {
    const paint = renderSpyP(ctx, { have: 0, need: 20 });
    expect(paint.text).toBe('No probes');
    expect(paint.bg).toBe(BG_SPY_ERROR);
    expect(paint.subtext).toContain('1:2:3');
  });

  it('a probe shortage cannot resurrect a button that has no work', () => {
    // preflight only ever DECORATES a real proposal. With nothing proposed the
    // answer stays "no button", however short of probes the planet is.
    expect(renderSpy({ proposal: null, candidate: null, look: null, remaining: 0, hasSources: true }, { have: 0, need: 20 }))
      .toBeNull();
    expect(renderSpy({ proposal: null, candidate: null, look: null, remaining: 0, hasSources: false }, { have: 0, need: 20 }))
      .toBeNull();
  });
});

// The FAB's needs-attention glow: `pulse` rides every state where something is
// queued as spy OR look ("there is something to scan/browse"), so the
// orchestrator can relay it blindly (paintZone → setFabModuleAlert) and only
// the done/idle/error states clear it.
describe('renderSpy — pulse contract', () => {
  /** @type {import('../../../src/features/sendSpy/pure.js').SpyContext} */
  const probeCtx = {
    proposal: 'probe',
    candidate: { galaxy: 1, system: 2, position: 3, playerId: '42' },
    look: null,
    remaining: 4,
    hasSources: true,
  };

  it('probe proposal pulses (plain, strike, and probe-shortage variants)', () => {
    expect(renderSpyP(probeCtx).pulse).toBe(true);
    expect(renderSpyP({ ...probeCtx, strike: true }).pulse).toBe(true);
    expect(renderSpyP(probeCtx, { have: 5, need: 20 }).pulse).toBe(true);
  });

  it('look proposal also pulses — a queued look is as actionable as a queued scan', () => {
    expect(renderSpyP({
      proposal: 'look',
      candidate: null,
      look: { galaxy: 2, system: 40, bodies: 3 },
      remaining: 3,
      hasSources: true,
    }).pulse).toBe(true);
  });

  it('the no-probes error state never pulses', () => {
    // The other two former cases here (no targets / all scanned) no longer paint
    // at all — they return null and the button leaves the stack, so there is no
    // paint whose pulse could be asserted.
    expect(renderSpyP(probeCtx, { have: 0, need: 20 }).pulse).toBeUndefined();
  });
});

describe('deriveSpy — priority ranking (Etap G)', () => {
  it('proposes the highest-danger watched player\'s planet first', () => {
    const ctx = deriveSpy(
      env({
        players: ['10', '80'],
        universePlanets: [
          { coords: '1:1:1', player: 10 },
          { coords: '2:2:2', player: 80 },
        ],
        spiedByPlayer: {},
        dangerByPlayer: { 10: 10, 80: 80 },
      }),
    );
    expect(ctx.candidate).toEqual({ galaxy: 2, system: 2, position: 2, playerId: '80', bodyType: 1 });
    expect(ctx.remaining).toBe(2);
    expect(typeof ctx.why).toBe('string');
  });
});

describe('deriveSpy / renderSpy — collection hints', () => {
  // One watched planet, scanned an hour ago (fresh): no probe is due, and the
  // look plan is muted by env()'s default galaxyMode.
  const freshEnv = (over = {}) => env({
    players: ['42'],
    universePlanets: [{ coords: '1:2:3', player: 42 }],
    spiedByPlayer: { 42: { '1:2:3': tsSecAgo(3600_000) } },
    ...over,
  });

  it('a "rate" hint proposes a second scan of a fresh planet, worded on the button', () => {
    expect(deriveSpy(freshEnv()).proposal).toBe(null);
    const ctx = deriveSpy(freshEnv({ hints: new Map([['1:2:3', 'rate']]) }));
    expect(ctx.proposal).toBe('probe');
    expect(ctx.probeHint).toBe('rate');
    expect(renderSpy(ctx, { have: 5, need: 5 })?.hint).toBe('measure rate');
  });

  it('a "hub" hint cuts the line past a pending look; a "rate" hint does not', () => {
    const withLook = { galaxyMode: {} }; // look plan live → never sighted → a look is pending
    expect(deriveSpy(freshEnv({ ...withLook, hints: new Map([['1:2:3', 'rate']]) })).proposal).toBe('look');
    const ctx = deriveSpy(freshEnv({ ...withLook, hints: new Map([['1:2:3', 'hub']]) }));
    expect(ctx.proposal).toBe('probe');
    expect(renderSpy(ctx, { have: 5, need: 5 })?.hint).toBe('hub window');
  });

  it('a look inside a collection window says so', () => {
    const ctx = deriveSpy(freshEnv({
      galaxyMode: {},
      sysLookSec: { '1:2': Math.floor(NOW / 1000) - 30 * 60 },
      collectionWindows: { 42: { untilMs: NOW + 3600_000 } },
    }));
    expect(ctx.proposal).toBe('look');
    expect(ctx.look?.collection).toBe(true);
    expect(renderSpy(ctx, { have: 5, need: 5 })?.hint).toBe('collection window');
  });
});
