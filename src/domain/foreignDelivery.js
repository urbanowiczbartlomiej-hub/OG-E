// @ts-check

// Foreign resource delivery — pure detector over a messages-page
// `rawMessageData` attribute bag (lib/rawMessageBag.js shape: `data-raw-*`
// names, `raw` prefix stripped, lower-cased as the game writes them).
//
// OGame files a "resources delivered by a foreign fleet" notice (message type
// 33, sender "Defense perimeter") on the RECEIVING side whenever a Transport
// mission lands resources on one of the player's bodies. The bag carries both
// ends: `sourceplayerid` / `sourceplayername` / `sourceplanetcoordinates` for
// the sender, `targetplayerid` / `targetplanetcoordinates` for the receiver
// (the player reading the inbox), `cargo` as JSON {metal, crystal, deuterium,
// food} and `timestamp` (epoch seconds). Receiving resources from ANOTHER
// player is "pushing" under the game rules, so a delivery whose source id
// differs from the target id is the case worth flagging.
//
// domain/ layer: no DOM, no storage, plain data in → plain data out.

/** Message type of the "resources delivered by a foreign fleet" notice. */
export const FOREIGN_DELIVERY_MESSAGE_TYPE = '33';

/**
 * @typedef {object} ForeignDelivery
 * @property {string} sourcePlayerId
 * @property {string} sourcePlayerName
 * @property {string} sourceCoords   e.g. "1:234:5" ("" when absent)
 * @property {string} targetCoords
 * @property {number} metal
 * @property {number} crystal
 * @property {number} deuterium
 * @property {number} food
 * @property {number | null} timestamp  epoch seconds
 */

/**
 * Non-negative finite number from an unknown JSON field, else 0.
 * @param {unknown} v
 * @returns {number}
 */
function amount(v) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Parse the `cargo` JSON. Malformed / absent → all zeros (the delivery is
 * still flagged: who sent it matters more than how much).
 * @param {string | undefined} raw
 * @returns {{ metal: number, crystal: number, deuterium: number, food: number }}
 */
export function parseCargo(raw) {
  /** @type {Record<string, unknown>} */
  let obj = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') obj = /** @type {Record<string, unknown>} */ (parsed);
    } catch {
      /* keep zeros */
    }
  }
  return {
    metal: amount(obj.metal),
    crystal: amount(obj.crystal),
    deuterium: amount(obj.deuterium),
    food: amount(obj.food),
  };
}

/**
 * The delivery a bag describes when it is a type-33 notice from a DIFFERENT
 * player, else null. Both ids must be present: a bag missing either cannot be
 * told apart from the player's own transport, and a false flag on the
 * player's own logistics would train them to ignore the marker.
 * @param {Record<string, string>} bag
 * @returns {ForeignDelivery | null}
 */
export function foreignDeliveryFromBag(bag) {
  if ((bag.messagetype ?? '').trim() !== FOREIGN_DELIVERY_MESSAGE_TYPE) return null;
  const src = (bag.sourceplayerid ?? '').trim();
  const dst = (bag.targetplayerid ?? '').trim();
  if (!src || !dst || src === '0' || src === dst) return null;
  const ts = Number(bag.timestamp);
  return {
    sourcePlayerId: src,
    sourcePlayerName: (bag.sourceplayername ?? '').trim(),
    sourceCoords: (bag.sourceplanetcoordinates ?? '').trim(),
    targetCoords: (bag.targetplanetcoordinates ?? '').trim(),
    ...parseCargo(bag.cargo),
    timestamp: Number.isFinite(ts) && ts > 0 ? ts : null,
  };
}

/**
 * Compact resource amount: 950 → "950", 12 500 → "12.5k", 1 000 000 → "1M",
 * 2 340 000 000 → "2.34G". Two significant decimals at most, trailing zeros
 * dropped.
 * @param {number} n
 * @returns {string}
 */
export function compactAmount(n) {
  const units = /** @type {const} */ ([
    [1e9, 'G'],
    [1e6, 'M'],
    [1e3, 'k'],
  ]);
  for (const [div, suffix] of units) {
    if (n >= div) return `${Number((n / div).toFixed(2))}${suffix}`;
  }
  return String(Math.round(n));
}

/**
 * Short cargo line for the marker, zero entries left out:
 * "M 1M · C 1M · D 1M". Empty string when nothing was carried.
 * @param {ForeignDelivery} d
 * @returns {string}
 */
export function cargoSummary(d) {
  /** @type {string[]} */
  const parts = [];
  if (d.metal) parts.push(`M ${compactAmount(d.metal)}`);
  if (d.crystal) parts.push(`C ${compactAmount(d.crystal)}`);
  if (d.deuterium) parts.push(`D ${compactAmount(d.deuterium)}`);
  if (d.food) parts.push(`F ${compactAmount(d.food)}`);
  return parts.join(' · ');
}
