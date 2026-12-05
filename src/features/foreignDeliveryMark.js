// @ts-check

// Foreign-delivery marker — makes a "resources delivered by a foreign fleet"
// message (type 33) from ANOTHER player stand out in the messages view.
//
// Taking resources from another player is against the game rules (pushing),
// and the notice is a plain grey "Defense perimeter" line drowned among
// hundreds of combat / expedition reports, so the player easily misses the
// one message they need to act on (report it, or send the cargo back). This
// feature passively marks that message where it already is: red edge + tint
// on the row, and a strip at its top with the keyword "Foreign delivery", the
// sender, both coordinates and the cargo — all visible text, nothing that
// lives only in a tooltip.
//
// Same reading model as features/targetsIngest: a MutationObserver picks up
// each `.rawMessageData` block as the messages UI renders it (the component
// fetches via fetch(), so the DOM is the robust source), and the pure
// detector in domain/foreignDelivery.js decides. Nothing is stored, nothing
// is sent, no request is made — see docs/fair-play.md.

import { foreignDeliveryFromBag, cargoSummary } from '../domain/foreignDelivery.js';
import { GAME } from '../lib/gameDom.js';
import { bagFromElement } from '../lib/rawMessageBag.js';
import { injectStyle } from '../lib/dom.js';

/* global MutationObserver, document */

const STYLE_ID = 'oge-foreign-delivery-style';
/** Class on the marked message row. */
const ROW_CLASS = 'oge-foreign-delivery';
/** Class on the injected strip. */
const STRIP_CLASS = 'oge-foreign-delivery-strip';

const CSS = `
.${ROW_CLASS} {
  box-shadow: inset 4px 0 0 #e0413a !important;
  background-color: rgba(224, 65, 58, 0.14) !important;
}
.${STRIP_CLASS} {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  box-sizing: border-box;
  width: 100%;
  flex: 0 0 100%;
  grid-column: 1 / -1;
  order: -1;
  margin: 0 0 4px;
  padding: 4px 8px;
  background: rgba(224, 65, 58, 0.22);
  border-left: 4px solid #e0413a;
  color: #ffd9d6;
  font-size: 12px;
  line-height: 1.4;
  white-space: normal;
  text-align: left;
}
.${STRIP_CLASS} .oge-fd-key {
  padding: 1px 6px;
  border-radius: 3px;
  background: #e0413a;
  color: #fff;
  font-weight: bold;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.${STRIP_CLASS} .oge-fd-who { font-weight: bold; color: #fff; }
`;

/**
 * Append a span with `text` (textContent only — the player name is untrusted).
 * @param {HTMLElement} parent
 * @param {string} cls
 * @param {string} text
 * @returns {void}
 */
function span(parent, cls, text) {
  const s = document.createElement('span');
  if (cls) s.className = cls;
  s.textContent = text;
  parent.appendChild(s);
}

/** rawMessageData blocks already handled. */
let seen = new WeakSet();

/**
 * Mark the message owning one rawMessageData block, when it is a foreign
 * delivery.
 * @param {Element} el
 * @returns {void}
 */
function mark(el) {
  if (seen.has(el)) return;
  seen.add(el);
  const d = foreignDeliveryFromBag(bagFromElement(/** @type {HTMLElement} */ (el)));
  if (!d) return;
  // List row normally; the block's own parent in a detail view without one.
  const row = /** @type {HTMLElement | null} */ (el.closest(GAME.MESSAGES_ROW) ?? el.parentElement);
  if (!row || row.classList.contains(ROW_CLASS)) return;
  injectStyle(STYLE_ID, CSS);
  row.classList.add(ROW_CLASS);

  const strip = document.createElement('div');
  strip.className = STRIP_CLASS;
  span(strip, 'oge-fd-key', 'Foreign delivery');
  span(strip, 'oge-fd-who', d.sourcePlayerName || `#${d.sourcePlayerId}`);
  if (d.sourceCoords || d.targetCoords) {
    span(strip, '', `[${d.sourceCoords || '?'}] → [${d.targetCoords || '?'}]`);
  }
  const cargo = cargoSummary(d);
  if (cargo) span(strip, '', cargo);
  row.insertBefore(strip, row.firstChild);
}

/**
 * Mark every foreign delivery at or under `root`.
 * @param {Document | Element} root
 * @returns {void}
 */
function sweep(root) {
  if (root instanceof Element && root.matches(GAME.MESSAGES_RAW_DATA)) mark(root);
  for (const el of root.querySelectorAll(GAME.MESSAGES_RAW_DATA)) mark(el);
}

/** @type {MutationObserver | null} */
let observer = null;

/**
 * Install the marker. Idempotent. Top-frame only (the messages UI is the
 * top-level page) — gated by the caller.
 * @returns {void}
 */
export const installForeignDeliveryMark = () => {
  if (observer) return;
  sweep(document);
  observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof Element) sweep(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
};

/**
 * Test-only: disconnect the observer and reset the de-dup set.
 * @returns {void}
 */
export const _resetForeignDeliveryMarkForTest = () => {
  if (observer) observer.disconnect();
  observer = null;
  seen = new WeakSet();
};
