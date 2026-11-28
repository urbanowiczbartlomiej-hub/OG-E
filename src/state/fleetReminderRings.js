// @ts-check

// When the phone will ring for each landed-fleet reminder — a small
// localStorage record so the in-game Fleet reminder button can SAY it
// ("Rings 21:53") instead of leaving the player to guess.
//
// Written by the alarm-clock producer after every sync, from what the sync
// actually put on (or found in) the ntfy queue — so it also reflects a snooze
// made on another device. The button may write one body's time optimistically
// right after its own tap, so the label answers the tap at once; the next sync
// overwrites it with the queue's truth.
//
// Nothing subscribes (the button re-reads on the events it already listens
// to), so this is a sanctioned plain key-owner over `safeLS` — no reactive
// store; see CLAUDE.md. Per-origin localStorage = per-universe scoping.

import { safeLS } from '../lib/storage.js';

/** localStorage key holding {@link FleetReminderRings}. */
export const FLEET_REMINDER_RINGS_KEY = 'oge-fleet-reminder-rings';

/**
 * @typedef {object} FleetReminderRings
 * @property {boolean} phone  Whether reminders can reach the phone at all
 *   (alarm clock on + a usable ntfy token). `false` ⇒ the button says so.
 * @property {Record<string, number>} rings  `bodyKey → epoch SECONDS` the
 *   reminder rings (past = it already rang).
 */

/** @returns {FleetReminderRings} */
export const readFleetReminderRings = () => {
  const v = /** @type {any} */ (safeLS.json(FLEET_REMINDER_RINGS_KEY, null));
  /** @type {Record<string, number>} */
  const rings = {};
  if (v && typeof v.rings === 'object' && v.rings) {
    for (const [k, t] of Object.entries(v.rings)) {
      if (typeof t === 'number' && Number.isFinite(t)) rings[k] = t;
    }
  }
  return { phone: v ? v.phone !== false : true, rings };
};

/**
 * @param {FleetReminderRings} value
 * @returns {void}
 */
export const writeFleetReminderRings = (value) => {
  safeLS.setJSON(FLEET_REMINDER_RINGS_KEY, { phone: value.phone, rings: value.rings });
};

/**
 * Record one body's ring time (the button's optimistic write after a tap).
 *
 * @param {string} bodyKey
 * @param {number} at  Epoch seconds.
 * @returns {void}
 */
export const setFleetReminderRing = (bodyKey, at) => {
  const cur = readFleetReminderRings();
  writeFleetReminderRings({ phone: cur.phone, rings: { ...cur.rings, [bodyKey]: at } });
};
