// @ts-check
import { describe, it, expect } from 'vitest';
import {
  classifyRefusal,
  goneFromSystemScan,
  applyGoneDelta,
  liveGoneMarks,
  withoutGoneBodies,
  goneKey,
  GONE_LABEL,
} from '../../src/domain/goneBodies.js';
import { ERR_NO_MOON, ERR_RESERVED, ERR_TOKEN_SPENT } from '../../src/domain/fleetPlan.js';

const PLANET = 1;
const MOON = 3;

describe('goneKey', () => {
  it('keys a planet by its coords and a moon with a :3 suffix', () => {
    expect(goneKey('1:2:3', false)).toBe('1:2:3');
    expect(goneKey('1:2:3', true)).toBe('1:2:3:3');
  });
});

describe('classifyRefusal', () => {
  it('leaves a spiable body alone', () => {
    expect(classifyRefusal({ type: PLANET, errorCode: null, orders: { 6: true, 1: true } })).toBeNull();
    expect(classifyRefusal({ type: MOON, errorCode: null, orders: { 6: true } })).toBeNull();
  });

  it('reads an empty slot (only Colonize left) as a moved planet', () => {
    expect(classifyRefusal({ type: PLANET, errorCode: null, orders: { 7: true, 6: false } })).toBe('moved');
  });

  it('reads a reserved slot (140016) as an abandoned planet', () => {
    expect(classifyRefusal({ type: PLANET, errorCode: ERR_RESERVED, orders: null })).toBe('abandoned');
  });

  it('reads an inhabited slot we may not spy as taken', () => {
    expect(classifyRefusal({ type: PLANET, errorCode: null, orders: { 3: true } })).toBe('taken');
  });

  it('reads a moon without Espionage, or "no moon" (140000), as a lost moon', () => {
    expect(classifyRefusal({ type: MOON, errorCode: ERR_NO_MOON, orders: null })).toBe('moonGone');
    expect(classifyRefusal({ type: MOON, errorCode: null, orders: { 6: false } })).toBe('moonGone');
  });

  it('never marks on a refusal about the player or the request, not the body', () => {
    // vacation, spent token, unknown code — the body is still there.
    for (const errorCode of [140008, ERR_TOKEN_SPENT, 999999]) {
      expect(classifyRefusal({ type: PLANET, errorCode, orders: null })).toBeNull();
      expect(classifyRefusal({ type: MOON, errorCode, orders: null })).toBeNull();
    }
    // "no moon" said about a planet target is not about that planet.
    expect(classifyRefusal({ type: PLANET, errorCode: ERR_NO_MOON, orders: null })).toBeNull();
  });

  it('does not guess without an orders map', () => {
    expect(classifyRefusal({ type: PLANET, errorCode: null, orders: null })).toBeNull();
  });
});

describe('goneFromSystemScan', () => {
  const universe = [
    { coords: '1:100:4', player: 7, hasMoon: true },
    { coords: '1:100:6', player: 7 },
    { coords: '1:100:8', player: 9, hasMoon: true },
    { coords: '1:101:4', player: 7 }, // another system — never touched
  ];
  const NOW = 5_000;

  it('marks an empty slot moved and a destroyed one abandoned', () => {
    const r = goneFromSystemScan('1:100', {
      4: { status: 'empty' },
      6: { status: 'abandoned' },
    }, universe, NOW);
    expect(r.set).toEqual({
      '1:100:4': { kind: 'moved', at: NOW, pid: 7 },
      '1:100:6': { kind: 'abandoned', at: NOW, pid: 7 },
    });
    expect(r.clear).toEqual([]);
  });

  it('marks a slot that now belongs to someone else as taken', () => {
    const r = goneFromSystemScan('1:100', {
      6: { status: 'occupied', player: { id: 55, name: 'x' } },
    }, universe, NOW);
    expect(r.set['1:100:6']).toEqual({ kind: 'taken', at: NOW, pid: 7 });
  });

  it('marks a missing moon and clears the planet still in place', () => {
    const r = goneFromSystemScan('1:100', {
      4: { status: 'occupied', player: { id: 7, name: 'a' } },
      8: { status: 'occupied', player: { id: 9, name: 'b' }, flags: { hasMoon: true } },
    }, universe, NOW);
    expect(r.set).toEqual({ '1:100:4:3': { kind: 'moonGone', at: NOW, pid: 7 } });
    expect(r.clear.sort()).toEqual(['1:100:4', '1:100:8', '1:100:8:3']);
  });

  it('ignores slots the observation does not cover and other systems', () => {
    const r = goneFromSystemScan('1:100', {}, universe, NOW);
    expect(r).toEqual({ set: {}, clear: [] });
  });
});

describe('applyGoneDelta', () => {
  it('returns the same map when nothing changes', () => {
    const map = { '1:1:1': { kind: /** @type {const} */ ('moved'), at: 1 } };
    expect(applyGoneDelta(map, { set: {}, clear: ['9:9:9'] })).toBe(map);
    // Same kind again keeps the FIRST sighting.
    expect(applyGoneDelta(map, { set: { '1:1:1': { kind: 'moved', at: 2 } }, clear: [] })).toBe(map);
  });

  it('adds, replaces a changed kind, and clears', () => {
    const map = {
      '1:1:1': { kind: /** @type {const} */ ('moved'), at: 1 },
      '1:1:2': { kind: /** @type {const} */ ('abandoned'), at: 1 },
    };
    const next = applyGoneDelta(map, {
      set: { '1:1:1': { kind: 'taken', at: 3 }, '1:1:3:3': { kind: 'moonGone', at: 3 } },
      clear: ['1:1:2'],
    });
    expect(next).toEqual({
      '1:1:1': { kind: 'taken', at: 3 },
      '1:1:3:3': { kind: 'moonGone', at: 3 },
    });
    expect(map['1:1:2']).toBeDefined(); // input untouched
  });
});

describe('liveGoneMarks', () => {
  const map = {
    old: { kind: /** @type {const} */ ('moved'), at: 100 },
    fresh: { kind: /** @type {const} */ ('moved'), at: 300 },
  };

  it('keeps only marks made after the universe snapshot', () => {
    expect(Object.keys(liveGoneMarks(map, 200))).toEqual(['fresh']);
  });

  it('keeps everything when the snapshot time is unknown', () => {
    expect(liveGoneMarks(map, undefined)).toBe(map);
  });
});

describe('withoutGoneBodies', () => {
  const planets = [
    { coords: '1:1:1', player: 7, hasMoon: true },
    { coords: '1:1:2', player: 7, hasMoon: true },
    { coords: '1:1:3', player: 8 },
  ];

  it('returns the input when no mark applies', () => {
    expect(withoutGoneBodies(planets, {})).toBe(planets);
  });

  it('drops a gone planet and clears a lost moon', () => {
    const out = withoutGoneBodies(planets, {
      '1:1:1': { kind: 'moved', at: 1, pid: 7 },
      '1:1:2:3': { kind: 'moonGone', at: 1, pid: 7 },
    });
    expect(out).toEqual([
      { coords: '1:1:2', player: 7, hasMoon: false },
      { coords: '1:1:3', player: 8 },
    ]);
  });

  it('does not apply a mark made for another player at that slot', () => {
    const out = withoutGoneBodies(planets, { '1:1:3': { kind: 'moved', at: 1, pid: 7 } });
    expect(out).toBe(planets);
  });
});

describe('GONE_LABEL', () => {
  it('has a short keyword for every kind', () => {
    expect(GONE_LABEL).toEqual({ moved: 'Moved', abandoned: 'Abandoned', taken: 'Taken', moonGone: 'No moon' });
  });
});
