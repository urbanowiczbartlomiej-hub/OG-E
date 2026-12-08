// @ts-check

// Gone-body marks — reactive store, keyed `"g:s:p"` (planet) / `"g:s:p:3"`
// (moon). See `domain/goneBodies.js` for what a mark means and where it comes
// from.
//
// Written in-game by the Spyglass button (checkTarget refusals of its own probe
// targets, galaxy looks newer than the universe snapshot); read by that button
// (to stop proposing the body) and by the dashboard dossier (to tag the row).
// A reactive store because the button repaints the moment a mark lands.
//
// Persisted to `chrome.storage.local` under a per-universe key
// (`<universeId>:oge_goneBodies`) so the dashboard origin can read it. Marks
// only matter until the next universe.xml regeneration (about weekly); hydrate
// drops anything older than {@link MAX_AGE_MS} as storage hygiene — the readers
// already ignore marks older than the snapshot.

import { createStore } from '../lib/createStore.js';
import { persist } from '../lib/persist.js';
import { chromeStore } from '../lib/storage.js';
import { currentUniverseKey } from './universeKey.js';

/** @typedef {import('../domain/goneBodies.js').GoneMap} GoneMap */

const GONE_BODIES_KEY_BASE = 'oge_goneBodies';

/**
 * @param {string} universeId e.g. `'s163-pl'`.
 * @returns {string}
 */
export const goneBodiesKeyFor = (universeId) => `${universeId}:${GONE_BODIES_KEY_BASE}`;

const currentKey = () => currentUniverseKey(GONE_BODIES_KEY_BASE, goneBodiesKeyFor);

/** Marks older than this are pruned on hydrate (two universe regenerations). */
const MAX_AGE_MS = 14 * 24 * 3600_000;

const DEBOUNCE_MS = 200;

/** @type {import('../lib/createStore.js').Store<GoneMap>} */
export const goneBodiesStore = createStore(/** @type {GoneMap} */ ({}));

/** @type {(() => void) | null} */
let disposeFn = null;
/** @type {() => void} */
let resolveHydrated = () => {};
/** @type {Promise<void>} */
let hydratedPromise = Promise.resolve();

/**
 * Resolves once hydrate settled. Writers MUST wait for it: a write that lands
 * before the load is wiped when the load resolves (same race as
 * `state/colonizeDecisions.js`).
 * @returns {Promise<void>}
 */
export const whenGoneBodiesHydrated = () => hydratedPromise;

/**
 * Wire the store to chrome.storage.local. Idempotent.
 * @returns {() => void}
 */
export const initGoneBodiesStore = () => {
  if (disposeFn) return disposeFn;
  hydratedPromise = new Promise((resolve) => {
    resolveHydrated = resolve;
  });
  disposeFn = persist({
    store: goneBodiesStore,
    load: async () => /** @type {GoneMap | null | undefined} */ (await chromeStore.get(currentKey())),
    save: (value) => chromeStore.set(currentKey(), value),
    debounceMs: DEBOUNCE_MS,
    onHydrate: () => {
      const cutoff = Date.now() - MAX_AGE_MS;
      const cur = goneBodiesStore.get();
      const kept = Object.fromEntries(Object.entries(cur).filter(([, m]) => m && m.at > cutoff));
      if (Object.keys(kept).length !== Object.keys(cur).length) goneBodiesStore.set(kept);
      resolveHydrated();
    },
  });
  return disposeFn;
};

/**
 * Tear down the persist wiring. Idempotent.
 * @returns {void}
 */
export const disposeGoneBodiesStore = () => {
  if (disposeFn) {
    disposeFn();
    disposeFn = null;
  }
  hydratedPromise = Promise.resolve();
  resolveHydrated = () => {};
};

/**
 * Read a universe's marks (the dashboard, which has no store wiring).
 * @param {string} universeId
 * @returns {Promise<GoneMap>}
 */
export const readGoneBodies = async (universeId) => {
  const raw = await chromeStore.get(goneBodiesKeyFor(universeId));
  return raw && typeof raw === 'object' ? /** @type {GoneMap} */ (raw) : {};
};
