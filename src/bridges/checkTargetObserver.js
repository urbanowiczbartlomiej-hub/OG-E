// MAIN-world bridge that observes the game's `action=checkTarget` XHR and
// republishes the result as a DOM CustomEvent.
//
// Why this module exists:
//   The game issues a `checkTarget` XHR every time the user edits the
//   coord input on the fleetdispatch page. The response tells the game
//   which mission buttons to light up (colonize, spy, attack, ...) and
//   whether the target slot is inhabited. Several OG-E features — notably
//   "stale target detection" in colonize scheduling and expedition-slot
//   redirects — need that same information in the ISOLATED world.
//
//   We can't re-issue the request ourselves (TOS-critical: OG-E never
//   originates game traffic). Instead we piggy-back on the game's own
//   XHR: xhrObserver gives us the body and response text, we parse them
//   into a structured detail, and we dispatch
//   `oge:checkTargetResult` on `document`. Isolated-world listeners pick
//   up the detail via `event.detail` and act on it.
//
// What this module does NOT do:
//   - Fire the request. The game fires it; we observe it. Never call
//     `fetch` / `XMLHttpRequest` from here.
//   - Persist anything. This is a pure observer → event pipe. Consumers
//     in ISOLATED world own any state derived from the event.
//   - Trust the response beyond shape checks. The game's response can
//     theoretically change; we parse defensively (type-check each field,
//     fall back to a safe default) so a malformed response doesn't blow
//     up the event dispatch.

/** @ts-check */

import { observeXHR } from './xhrObserver.js';
import { CHECK_TARGET_RESULT_EVENT } from '../lib/ogeEvents.js';

/**
 * @typedef {object} CheckTargetResultDetail
 * @property {number} galaxy Target galaxy coordinate, parsed from the
 *   request body (the game's own form field).
 * @property {number} system Target system coordinate, parsed from body.
 * @property {number} position Target position coordinate, parsed from body.
 * @property {number | null} type Target type from the body (`1` planet,
 *   `2` debris, `3` moon), or `null` when absent / non-numeric.
 * @property {number | null} errorCode First `error` code from
 *   `response.errors[]`, or `null` on success / no errors. Consumers
 *   pattern-match on specific codes (`140016` reserved, `140035` no ship,
 *   ...) and read the rest of target state from `window.fleetDispatcher`
 *   (populated by the game's own response handler).
 * @property {Record<string, boolean> | null} orders Mission-permission map
 *   from `response.orders` (e.g. `{ "7": true }` ⇒ colonize allowed), or
 *   `null` when absent. The fleet courier reads this to gate mission arming.
 * @property {Record<number, number> | null} ships Fleet composition from the
 *   request body's `am<shipId>=<count>` pairs (e.g. `am203=12433` ⇒ 12433
 *   Large Cargo) — the game serialises the step-1 ship selection into every
 *   checkTarget request. `null` when the body carried no `am*` pair. The
 *   fleet-ownership layer uses this to recognise AGR routine-7 expeditions
 *   (position 16 + Pathfinder) without knowing the fleet1 state.
 *
 * Dispatched on BOTH success AND failure responses. On success
 * `errorCode` is `null`; on failure it carries the first error code
 * from `response.errors[]`.
 */

/**
 * Parse a URL-encoded form body into a plain key → string map.
 *
 * The game's checkTarget request is `application/x-www-form-urlencoded`,
 * something like `galaxy=4&system=30&position=8&type=1`. `URLSearchParams`
 * would work too, but rolling it by hand keeps zero dependencies on
 * browser globals (and makes the `+` → space behaviour explicit).
 *
 * Non-string input returns an empty map — defensive for cases where the
 * caller passes `null`, `undefined`, or some other body type (the game
 * never does, but `XMLHttpRequest#send` accepts many types).
 *
 * @param {unknown} body
 * @returns {Record<string, string>}
 */
const parseFormBody = (body) => {
  /** @type {Record<string, string>} */
  const out = {};
  if (typeof body !== 'string') return out;
  for (const pair of body.split('&')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx < 0) continue;
    const rawKey = pair.slice(0, eqIdx);
    const rawVal = pair.slice(eqIdx + 1).replace(/\+/g, ' ');
    try {
      out[decodeURIComponent(rawKey)] = decodeURIComponent(rawVal);
    } catch {
      // Malformed percent-encoding — skip this pair rather than letting
      // decodeURIComponent throw and kill the whole dispatch.
    }
  }
  return out;
};

/**
 * Track the installed unsubscribe so repeated `installCheckTargetObserver`
 * calls are no-ops that return the same tear-down function. Under normal
 * content-script lifecycle this is installed exactly once, but module
 * hot-reload paths (Firefox temporary add-ons reload the whole page) can
 * re-execute this file — the idempotency guard keeps observer counts
 * from doubling.
 *
 * @type {(() => void) | null}
 */
let unsubscribeFn = null;

/**
 * Install the checkTarget observer. Idempotent — a second call returns
 * the same unsubscribe without registering a second observer.
 *
 * The observer:
 *   1. Fires on `load` for any URL containing `action=checkTarget`.
 *   2. Parses the JSON response; bails silently on invalid JSON. Dispatches
 *      on BOTH success and failure responses (failures carry `errors[]`
 *      with the error code consumers need) — it does NOT filter on
 *      `status === 'success'`.
 *   3. Parses the form body to pull out `galaxy` / `system` / `position`;
 *      bails if any coordinate is missing or non-numeric.
 *   4. Dispatches `oge:checkTargetResult` on `document` with a
 *      {@link CheckTargetResultDetail} payload.
 *
 * Bailing silently (rather than logging) is deliberate: this XHR fires
 * on every keystroke the user makes in the coord input, so a cold miss
 * (user typed `4.3` mid-edit) is normal and must not spam the logger.
 *
 * @returns {() => void} Unsubscribe function. Calling it detaches the
 *   observer; subsequent checkTarget responses no longer dispatch.
 */
export const installCheckTargetObserver = () => {
  if (unsubscribeFn) return unsubscribeFn;

  const unsub = observeXHR({
    urlPattern: /action=checkTarget/,
    on: 'load',
    handler: ({ body, response }) => {
      if (typeof body !== 'string' || !response) return;

      /** @type {any} */
      let parsed;
      try {
        parsed = JSON.parse(response);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      // NOTE: we deliberately do NOT filter on `status === 'success'`
      // here. Dispatching on BOTH success and failure responses is the
      // contract — failure responses carry `errors[]` with the error
      // code consumers need (e.g. 140016 for a slot reserved for
      // planet-move). Filtering would hide those.
      const params = parseFormBody(body);
      const galaxy = parseInt(params.galaxy, 10);
      const system = parseInt(params.system, 10);
      const position = parseInt(params.position, 10);
      // `parseInt('', 10)` → NaN, falsy; `parseInt('0', 10)` → 0, also
      // falsy. All three coordinates are 1-indexed in OGame (galaxy 1+,
      // system 1+, position 1-16), so treating 0 as invalid here is the
      // same constraint the game enforces client-side.
      if (!galaxy || !system || !position) return;

      // Extract first error code from `response.errors[]`. The server
      // ships entries as `{ error: <number>, message: <string> }`. We
      // only carry the first numeric code — consumers pattern-match on
      // specific values (140016 reserved, 140035 no ship). On success
      // the array is absent or empty, yielding `null`.
      /** @type {number | null} */
      let errorCode = null;
      if (Array.isArray(parsed.errors)) {
        for (const err of parsed.errors) {
          if (err && typeof err.error === 'number') {
            errorCode = err.error;
            break;
          }
        }
      }
      // Consumers that care about success/failure read `errorCode === null`
      // as the signal (we no longer carry a `success` flag in the detail).

      // The `orders` map says which missions the target permits (e.g.
      // `{ "7": true }` ⇒ colonize allowed). The fleet courier reads it to
      // decide whether to arm a mission — authoritative even when the target
      // was applied through AGR's fleet1 row (which leaves fd.orders empty).
      /** @type {Record<string, boolean> | null} */
      let orders = null;
      if (parsed.orders && typeof parsed.orders === 'object' && !Array.isArray(parsed.orders)) {
        orders = {};
        for (const k of Object.keys(parsed.orders)) orders[k] = Boolean(parsed.orders[k]);
      }

      // Fleet composition: every `am<digits>` body field is a ship count
      // from the step-1 selection. Zero counts are kept out of the map (the
      // game normally omits them; a literal `am204=0` carries no signal).
      /** @type {Record<number, number> | null} */
      let ships = null;
      for (const key of Object.keys(params)) {
        const m = /^am(\d+)$/.exec(key);
        if (!m) continue;
        const count = parseInt(params[key], 10);
        if (!Number.isFinite(count) || count <= 0) continue;
        if (!ships) ships = {};
        ships[parseInt(m[1], 10)] = count;
      }

      const typeNum = parseInt(params.type, 10);
      const type = Number.isFinite(typeNum) ? typeNum : null;
      /** @type {CheckTargetResultDetail} */
      const detail = { galaxy, system, position, type, errorCode, orders, ships };

      document.dispatchEvent(new CustomEvent(CHECK_TARGET_RESULT_EVENT, { detail }));
    },
  });

  unsubscribeFn = () => {
    unsub();
    unsubscribeFn = null;
  };
  return unsubscribeFn;
};

/**
 * Test-only: reset the module-level `unsubscribeFn` so each test starts
 * with a clean slate. Production code never needs this.
 *
 * @returns {void}
 */
export const _resetCheckTargetObserverForTest = () => {
  if (unsubscribeFn) unsubscribeFn();
  unsubscribeFn = null;
};
