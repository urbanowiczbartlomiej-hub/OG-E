// Unit tests for the Fleet reminder button's face and its one timing rule:
// the phone alarm is pushed back only when it is DUE (last quarter before it
// rings, or already rang).

import { describe, it, expect } from 'vitest';
import { guardianFace, snoozeDue, ringProgress } from '../../src/features/alarmClock/guardianFace.js';

const NOW = 1_800_000_000;
const INTERVAL = 1200; // 20 min → the last quarter is the final 5 min
/** @type {Parameters<typeof guardianFace>[0]} */
const base = {
  mode: 'idle', name: 'W5', extra: 0, ringAt: NOW + 600, now: NOW,
  intervalSec: INTERVAL, phone: true,
  clock: (t) => `T${t - NOW}`,
};
/** @param {Partial<Parameters<typeof guardianFace>[0]>} o */
const face = (o) => guardianFace({ ...base, ...o });

describe('snoozeDue — the one snooze rule', () => {
  const due = (/** @type {number} */ ringIn) =>
    snoozeDue({ ringAt: NOW + ringIn, now: NOW, intervalSec: INTERVAL });

  it('not while the alarm is still far off', () => {
    expect(due(1200)).toBe(false);
    expect(due(301)).toBe(false);
  });

  it('in the last quarter before it rings, and once it has rung', () => {
    expect(due(300)).toBe(true);
    expect(due(10)).toBe(true);
    expect(due(-900)).toBe(true);
  });

  it('never for an unknown ring time', () => {
    expect(snoozeDue({ ringAt: 0, now: NOW, intervalSec: INTERVAL })).toBe(false);
  });
});

describe('ringProgress — the rim fill', () => {
  const at = (/** @type {number} */ ringIn) =>
    ringProgress({ ringAt: NOW + ringIn, now: NOW, intervalSec: INTERVAL });

  it('fills over the first three quarters and is full exactly when a tap starts to count', () => {
    expect(at(1200)).toBe(0);          // just set
    expect(at(750)).toBe(0.5);         // half-way to the last quarter
    expect(at(300)).toBe(1);           // the last quarter begins: due
    expect(at(10)).toBe(1);
    expect(at(-500)).toBe(1);          // rang — still due
    expect(at(5000)).toBe(0);          // pushed far ahead — never negative
  });
});

describe('guardianFace', () => {
  it('a pending alarm shows when it rings; a tap changes nothing yet, so only the hold is offered', () => {
    expect(face({})).toEqual({ main: 'Rings T600', sub: 'W5', hint: 'hold cancel' });
  });

  it('counts the other bodies on the second line', () => {
    expect(face({ extra: 2 }).sub).toBe('W5 +2');
  });

  it('in the last quarter it asks, keeps the ring time visible, and offers the push-back', () => {
    expect(face({ ringAt: NOW + 200 }))
      .toEqual({ main: 'Still here?', sub: 'W5 · rings T200', hint: 'tap +20m' });
  });

  it('once the time has passed it says it RANG, and how to get another ring', () => {
    expect(face({ ringAt: NOW - 60 })).toEqual({ main: 'Rang T-60', sub: 'W5', hint: 'tap +20m' });
  });

  it('after a tap: line 2 shows the push-back only when the tap made one', () => {
    expect(face({ mode: 'acked', snoozed: true, ringAt: NOW + 1200 }))
      .toEqual({ main: 'Rings T1200', sub: 'W5 · +20m', hint: 'tap → go' });
    expect(face({ mode: 'acked', snoozed: false }))
      .toEqual({ main: 'Rings T600', sub: 'W5', hint: 'tap → go' });
  });

  it('with no channel to the phone it never promises a ring', () => {
    expect(face({ phone: false })).toEqual({ main: 'No alarm', sub: 'W5', hint: 'hold cancel' });
  });

  it('on the body\'s own fleet page the tap is the fleet-save flow', () => {
    expect(face({ mode: 'onBody' })).toEqual({ main: 'Fleet save', sub: 'W5', hint: 'tap to prepare' });
    expect(face({ mode: 'ready' })).toEqual({ main: 'Send FS', sub: 'W5', hint: 'tap to send' });
    expect(face({ mode: 'sent' }).main).toBe('Saved');
    expect(face({ mode: 'busy' }).main).toBe('Wait…');
  });

  it('an interval that is not whole minutes is shown in seconds', () => {
    expect(face({ intervalSec: 90, ringAt: NOW - 1 }).hint).toBe('tap +90s');
  });
});
