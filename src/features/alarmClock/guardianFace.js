// @ts-check

// The Fleet reminder button's FACE — pure: which three lines it shows for a
// given situation. No DOM, no timers, no listeners (the pure-core rule).
//
// The button used to ask "You here?" and say "Snoozed" — true, but it hid what
// the player needs: THAT the phone will ring, WHEN, and what a tap or a hold
// does. So every face answers three things, one per line:
//
//   line 1  what happens     "Rings 21:53" / "Rang 21:53" / "Still here?"
//   line 2  where            the body's name (+n more)
//   line 3  what you can do  "tap +20m · hold cancel"
//
// @see ./guardian.js — reads the state and paints these lines.

/**
 * @typedef {object} GuardianFaceInput
 * @property {'idle' | 'acked' | 'onBody' | 'ready' | 'sent' | 'busy' | 'fsOff'} mode
 *   `idle`: the fleet sits bare, the player is elsewhere. `acked`: just tapped
 *   (snoozed; a second tap navigates). `onBody`: on that body's fleet page —
 *   the tap prepares the fleet-save. `ready` / `sent` / `busy` / `fsOff`: the
 *   two-tap send in progress.
 * @property {string} name      Body name, or its coords when unknown.
 * @property {number} extra     How many MORE bodies have a reminder.
 * @property {number} ringAt    Epoch SECONDS the phone rings (0 = unknown).
 * @property {number} now       Epoch SECONDS.
 * @property {number} intervalSec  The snooze / ring interval.
 * @property {boolean} phone    Whether reminders can reach the phone at all.
 * @property {boolean} pulsing  The player has gone quiet (ACK prompt showing).
 * @property {(epochSec: number) => string} clock  Formats a time as HH:MM.
 */

/** @param {number} sec @returns {string} e.g. `20m`, `90s`. */
const span = (sec) => (sec % 60 === 0 ? `${Math.round(sec / 60)}m` : `${sec}s`);

/**
 * @param {GuardianFaceInput} i
 * @returns {{ main: string, sub: string, hint: string }}
 */
export const guardianFace = (i) => {
  const where = i.extra > 0 ? `${i.name} +${i.extra}` : i.name;
  const by = span(i.intervalSec);

  if (i.mode === 'busy') return { main: 'Wait…', sub: where, hint: '' };
  if (i.mode === 'ready') return { main: 'Send FS', sub: where, hint: 'tap to send' };
  if (i.mode === 'sent') return { main: 'Saved', sub: where, hint: '' };
  if (i.mode === 'fsOff') return { main: 'FS off', sub: 'enable Fleet', hint: 'Save in AGR' };
  if (i.mode === 'onBody') return { main: 'Fleet save', sub: where, hint: 'tap to prepare · hold cancel' };

  if (!i.phone) return { main: 'No alarm', sub: where, hint: 'phone alarm is off · hold cancel' };

  const known = i.ringAt > 0;
  const pending = known && i.ringAt > i.now;
  if (i.mode === 'acked') {
    return {
      main: known ? `Rings ${i.clock(i.ringAt)}` : 'Snoozed',
      sub: `${where} · +${by}`,
      hint: `tap → go to ${i.name}`,
    };
  }
  if (!known) return { main: 'Bare fleet', sub: where, hint: `tap +${by} · hold cancel` };
  if (!pending) {
    // It already rang and nothing more is queued — say so, and how to get one.
    return { main: `Rang ${i.clock(i.ringAt)}`, sub: where, hint: `tap = ring in ${by} · hold cancel` };
  }
  if (i.pulsing) {
    return { main: 'Still here?', sub: `${where} · rings ${i.clock(i.ringAt)}`, hint: "tap = I'm here" };
  }
  return { main: `Rings ${i.clock(i.ringAt)}`, sub: where, hint: `tap +${by} · hold cancel` };
};
