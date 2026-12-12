// Unit tests for sendExpedition's pure helpers — currently the shipless-planet
// detector added for the OGame 1.13 AGR change (with no fleet on the planet AGR
// omits its Expeditions routine entirely, so the click handler must recognise
// "no ships" from the fleetDispatcher snapshot and hop onward instead of
// waiting out the routine timeout and painting a spurious "AGR exp off").
//
// @ts-check

import { describe, it, expect } from 'vitest';

import {
  isPlanetShipless,
  isCycleStart,
  chooseExpeditionStartCp,
  shouldOfferSetNtfy,
  NTFY_SET_LABEL,
  countUnseenExpeditions,
} from '../../src/features/sendExpedition/pure.js';

/**
 * Minimal snapshot factory — only the field under test varies; the cap
 * counters are irrelevant to shiplessness.
 *
 * @param {Array<{ id: number, number: number }>} ships
 * @returns {import('../../src/bridges/fleetDispatcherSnapshot.js').FleetDispatcherSnapshot}
 */
const snap = (ships) => ({
  currentPlanet: { galaxy: 4, system: 473, position: 15 },
  targetPlanet: null,
  orders: null,
  shipsOnPlanet: ships,
  expeditionCount: 0,
  maxExpeditionCount: 14,
  fleetCount: 0,
  maxFleetCount: 37,
});

describe('sendExpedition — isPlanetShipless (pure)', () => {
  it('reports shipless for an empty shipsOnPlanet', () => {
    expect(isPlanetShipless(snap([]))).toBe(true);
  });

  it('reports NOT shipless when any ship is present', () => {
    expect(isPlanetShipless(snap([{ id: 204, number: 100 }]))).toBe(false);
  });

  it('a null snapshot is unknown — do not short-circuit', () => {
    expect(isPlanetShipless(null)).toBe(false);
  });
});

describe('sendExpedition — isCycleStart (pure)', () => {
  it('is true only when nothing is in flight', () => {
    expect(isCycleStart(0)).toBe(true);
    expect(isCycleStart(1)).toBe(false);
    expect(isCycleStart(5)).toBe(false);
  });
});

describe('sendExpedition — chooseExpeditionStartCp (pure)', () => {
  it('picks the anchor at a fresh cycle when it is still on the list', () => {
    expect(
      chooseExpeditionStartCp({
        inFlight: 0,
        startCp: 42,
        startCpOnList: true,
        fallbackCp: 7,
      }),
    ).toBe(42);
  });

  it('falls back mid-cycle even with a remembered anchor', () => {
    expect(
      chooseExpeditionStartCp({
        inFlight: 1,
        startCp: 42,
        startCpOnList: true,
        fallbackCp: 7,
      }),
    ).toBe(7);
  });

  it('falls back when nothing is remembered yet', () => {
    expect(
      chooseExpeditionStartCp({
        inFlight: 0,
        startCp: 0,
        startCpOnList: false,
        fallbackCp: 7,
      }),
    ).toBe(7);
  });

  it('falls back when the remembered anchor is no longer on the planet list', () => {
    expect(
      chooseExpeditionStartCp({
        inFlight: 0,
        startCp: 42,
        startCpOnList: false,
        fallbackCp: 7,
      }),
    ).toBe(7);
  });

  it('propagates a null fallback (nowhere to go) unchanged', () => {
    expect(
      chooseExpeditionStartCp({
        inFlight: 1,
        startCp: 0,
        startCpOnList: false,
        fallbackCp: null,
      }),
    ).toBeNull();
  });
});

describe('"Set ntfy" confirmation copy', () => {
  it('says the outcome as one keyword', () => {
    expect(NTFY_SET_LABEL).toBe('Success');
  });
});

describe('shouldOfferSetNtfy', () => {
  it('offers only with alarm clock on, a phone channel and an armable wave', () => {
    expect(shouldOfferSetNtfy({ masterEnabled: true, phone: true, armable: 2, unseen: 0 })).toBe(true);
    expect(shouldOfferSetNtfy({ masterEnabled: false, phone: true, armable: 2, unseen: 0 })).toBe(false);
    expect(shouldOfferSetNtfy({ masterEnabled: true, phone: false, armable: 2, unseen: 0 })).toBe(false);
    expect(shouldOfferSetNtfy({ masterEnabled: true, phone: true, armable: 0, unseen: 0 })).toBe(false);
    // An expedition sent after the last sync: offer before that sync lands.
    expect(shouldOfferSetNtfy({ masterEnabled: true, phone: true, armable: 0, unseen: 1 })).toBe(true);
  });
});

describe('countUnseenExpeditions', () => {
  it('counts page rows the last sync did not see', () => {
    expect(countUnseenExpeditions(['eventRow-1', 'eventRow-2'], ['eventRow-1'])).toBe(1);
    expect(countUnseenExpeditions(['eventRow-1'], ['eventRow-1', 'eventRow-9'])).toBe(0);
    expect(countUnseenExpeditions([], [])).toBe(0);
  });
});
