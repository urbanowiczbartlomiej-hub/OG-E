// Unit tests for the Fleet reminder button's face — which three lines it shows.
// Every face must say what happens (when the phone rings), where, and what a
// tap or a hold does.

import { describe, it, expect } from 'vitest';
import { guardianFace } from '../../src/features/alarmClock/guardianFace.js';

const NOW = 1_800_000_000;
/** @type {Parameters<typeof guardianFace>[0]} */
const base = {
  mode: 'idle', name: 'W5', extra: 0, ringAt: NOW + 600, now: NOW,
  intervalSec: 1200, phone: true, pulsing: false,
  clock: (t) => `T${t - NOW}`,
};
/** @param {Partial<Parameters<typeof guardianFace>[0]>} o */
const face = (o) => guardianFace({ ...base, ...o });

describe('guardianFace', () => {
  it('a pending reminder shows when it rings and what tap / hold do', () => {
    expect(face({})).toEqual({ main: 'Rings T600', sub: 'W5', hint: 'tap +20m · hold cancel' });
  });

  it('counts the other bodies on the second line', () => {
    expect(face({ extra: 2 }).sub).toBe('W5 +2');
  });

  it('after a tap: the new ring time, the snooze on line 2, the second tap on line 3', () => {
    expect(face({ mode: 'acked', ringAt: NOW + 1200 }))
      .toEqual({ main: 'Rings T1200', sub: 'W5 · +20m', hint: 'tap → go to W5' });
  });

  it('once the time has passed it says it RANG, and how to get another ring', () => {
    expect(face({ ringAt: NOW - 60 }))
      .toEqual({ main: 'Rang T-60', sub: 'W5', hint: 'tap = ring in 20m · hold cancel' });
  });

  it('the quiet-player pulse has its own words and keeps the ring time visible', () => {
    expect(face({ pulsing: true }))
      .toEqual({ main: 'Still here?', sub: 'W5 · rings T600', hint: "tap = I'm here" });
    // Nothing to snooze once it rang — the pulse does not override "Rang".
    expect(face({ pulsing: true, ringAt: NOW - 60 }).main).toBe('Rang T-60');
  });

  it('with no channel to the phone it never promises a ring', () => {
    const f = face({ phone: false });
    expect(f.main).toBe('No alarm');
    expect(f.hint).toContain('hold cancel');
  });

  it('on the body\'s own fleet page the tap is the fleet-save flow', () => {
    expect(face({ mode: 'onBody' }).main).toBe('Fleet save');
    expect(face({ mode: 'ready' })).toEqual({ main: 'Send FS', sub: 'W5', hint: 'tap to send' });
    expect(face({ mode: 'sent' }).main).toBe('Saved');
    expect(face({ mode: 'busy' }).main).toBe('Wait…');
  });

  it('an interval that is not whole minutes is shown in seconds', () => {
    expect(face({ intervalSec: 90 }).hint).toBe('tap +90s · hold cancel');
  });
});
