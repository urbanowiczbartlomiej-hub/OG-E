// @ts-check

// The Fleet reminder button's FACE and its one timing rule — pure: no DOM, no
// timers, no listeners (the pure-core rule).
//
// The button used to ask "You here?" and say "Snoozed" — true, but it hid what
// the player needs: THAT the phone will ring and WHEN. So every face answers,
// one short line each:
//
//   line 1  what happens     "Rings 21:53" / "Rang 21:53" / "Still here?"
//   line 2  where            the body's name (+n more)
//   line 3  what you can do  "hold cancel" / "tap +20m"
//
// # The snooze rule (one rule, two triggers)
//
// The phone alarm is pushed back to "now + interval" only when it is DUE —
// inside the last quarter before it rings, or after it already rang — and only
// by something the player does at the game: a tap on the button, or loading a
// game page. Earlier than that neither does anything: a reflex tap or ordinary
// clicking around must not spend an ntfy message each time (the free tier
// allows 250 a day). The effect is an alarm that stays quiet while you play and
// rings within one interval of you walking away.
//
// @see ./guardian.js — reads the state, applies the rule, paints these lines.

/**
 * Is the phone alarm due for a push-back? True in the last quarter before it
 * rings and once it has rung; false while it is still far off or unknown.
 *
 * @param {{ ringAt: number, now: number, intervalSec: number }} i  Epoch seconds.
 * @returns {boolean}
 */
export const snoozeDue = ({ ringAt, now, intervalSec }) =>
  ringAt > 0 && now >= ringAt - intervalSec / 4;

/**
 * The button's rim fill, 0…1: how close the alarm is to being DUE. It fills
 * over the first three quarters of the interval and is full exactly when a tap
 * (or a page load) starts to push the alarm back — so the rim answers "when can
 * I add time?", and a full, pulsing rim means "now". Stays full after the ring.
 *
 * @param {{ ringAt: number, now: number, intervalSec: number }} i
 * @returns {number}
 */
export const ringProgress = ({ ringAt, now, intervalSec }) => {
  if (ringAt <= 0 || intervalSec <= 0) return 0;
  const start = ringAt - intervalSec;        // the alarm was (re)set here
  const dueAt = ringAt - intervalSec / 4;    // the last quarter begins here
  return Math.min(1, Math.max(0, (now - start) / (dueAt - start)));
};

/**
 * @typedef {object} GuardianFaceInput
 * @property {'idle' | 'acked' | 'onBody' | 'ready' | 'sent' | 'busy' | 'fsOff'} mode
 *   `idle`: the fleet sits bare, the player is elsewhere. `acked`: just tapped
 *   (a second tap navigates). `onBody`: on that body's fleet page — the tap
 *   prepares the fleet-save. `ready` / `sent` / `busy` / `fsOff`: the two-tap
 *   send in progress.
 * @property {string} name      Body name, or its coords when unknown.
 * @property {number} extra     How many MORE bodies have a reminder.
 * @property {number} ringAt    Epoch SECONDS the phone rings (0 = unknown).
 * @property {number} now       Epoch SECONDS.
 * @property {number} intervalSec  The ring / push-back interval.
 * @property {boolean} phone    Whether reminders can reach the phone at all.
 * @property {boolean} [snoozed]  `acked` only: the tap pushed the alarm back.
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
  if (i.mode === 'onBody') return { main: 'Fleet save', sub: where, hint: 'tap to prepare' };

  if (!i.phone) return { main: 'No alarm', sub: where, hint: 'hold cancel' };

  const known = i.ringAt > 0;
  if (i.mode === 'acked') {
    return {
      main: known ? `Rings ${i.clock(i.ringAt)}` : 'Bare fleet',
      sub: i.snoozed ? `${where} · +${by}` : where,
      hint: 'tap → go',
    };
  }
  if (!known) return { main: 'Bare fleet', sub: where, hint: 'hold cancel' };
  // It already rang and nothing more is queued — say so, and how to get one.
  if (i.ringAt <= i.now) return { main: `Rang ${i.clock(i.ringAt)}`, sub: where, hint: `tap +${by}` };
  // About to ring: the one moment a tap changes the alarm, so it says so.
  if (snoozeDue(i)) {
    return { main: 'Still here?', sub: `${where} · rings ${i.clock(i.ringAt)}`, hint: `tap +${by}` };
  }
  return { main: `Rings ${i.clock(i.ringAt)}`, sub: where, hint: 'hold cancel' };
};
