// @ts-check

// Config-driven floating button — the single structural home for the look
// and gestures shared by the dashboard's command buttons (sendExpedition,
// sendColony, dailyRun/Daily Run). It owns ONLY the view + input gestures:
//
//   • structure: one circular button (1 zone) or a vertically split
//     circle (2+ stacked zones), with the shared geometry/shadow/position;
//   • placement: a `module` config joins the unified FAB (the shell in
//     ./unifiedFab.js owns position/drag/visibility); a standalone button
//     restores a dragged position from `posKey` (clamped to the viewport)
//     or anchors bottom-right at `edgeOffset`;
//   • a per-zone label container painted via {@link Button#paintLines}
//     (1–3 stacked lines) WITHOUT clobbering the engraved ring / ripple
//     decoration — which is exactly why the single-zone button paints into
//     a dedicated `.oge-btn-label` span rather than its own textContent;
//   • per-zone background + a `dim` (greyed-out) flag;
//   • wiring: the engraved title ring + tap ripple (`decorateButton`),
//     drag (`installDrag`) with a tap/drag discriminator, and an optional
//     long-press gesture with a radial sweep indicator.
//
// What it deliberately does NOT do (per CLAUDE.md's layering): it never
// reads the game DOM, never touches XHR, and knows nothing about fleets,
// missions or stores. The caller passes `onTap` / `onHold` callbacks and
// drives `paintLines` / `setBg` / `setDim` from its own derive→render
// pipeline. The ids/classes here are OG-E's OWN injected surface, not the
// game's fragile contract.
//
// @see ./buttonChrome.js     — the engraved ring + ripple decoration.
// @see ./draggableButton.js  — the drag primitives.

import { decorateButton, appendNode } from './buttonChrome.js';
import { installDrag, restorePosition } from './draggableButton.js';
import { registerFabModule } from './unifiedFab.js';
import { whenEventBoxReady, isFleetdispatchPage } from './eventBoxGate.js';

// box-shadow and background are now driven by the .oge-host CSS class via
// the --rim custom property — no inline SHADOW constant needed here.

/** Class on the per-zone label container the paint methods write into. */
export const LABEL_CLASS = 'oge-btn-label';

/**
 * One stacked line in a zone label.
 *
 * @typedef {object} LabelLine
 * @property {string} text
 * @property {string} [em]            font-size in em of the zone base (default '1em').
 * @property {number} [opacity]       0..1 (default 1).
 * @property {number} [marginTop]     px gap above this line (default 0).
 * @property {number} [letterSpacing] px letter-spacing (default 0).
 * @property {boolean} [italic]       italic (the hint line wears it).
 * @property {LabelIcon} [icon]       sprite cell drawn after the text, about
 *   one line-height tall (e.g. the game's own planet / moon icon).
 */

/**
 * One cell of a sprite sheet, drawn inline after a label line. The sheet is
 * `cols` × `rows` equal cells; (`x`, `y`) picks the cell (0-based);
 * `aspect` is one cell's width / height.
 *
 * @typedef {object} LabelIcon
 * @property {string} src
 * @property {number} cols
 * @property {number} rows
 * @property {number} x
 * @property {number} y
 * @property {number} aspect
 */

/**
 * One clickable zone of the button.
 *
 * @typedef {object} ZoneConfig
 * @property {string} key                  stable handle used by paint/setBg/setDim.
 * @property {string} id                   element id (OG-E's own surface).
 * @property {string} [ariaLabel]
 * @property {string} bg                   initial rim/state colour (used as CSS --rim).
 * @property {(ev: MouseEvent) => void} onTap
 * @property {() => void} [onHold]         present ⇒ enables long-press on this zone.
 * @property {string | (() => string | null)} [holdLabel]  the keyword the zone
 *                                         SHOWS while held ("Skip", "Cancel"):
 *                                         what letting the hold finish will do.
 *                                         A function is asked at press time;
 *                                         null ⇒ the hold would do nothing now,
 *                                         so no preview.
 * @property {'top' | 'left' | 'right'} [sector]  which third of a `layout: 'y'`
 *                                         button this zone fills (ignored otherwise).
 * @property {string} [glyph]              inner SVG markup of the glass node
 *                                         lens glyph (see buttonGlyphs.js);
 *                                         omitted ⇒ no lens.
 * @property {number} [labelShiftY]        px to nudge this zone's label
 *                                         vertically (translateY; +down).
 *                                         Split buttons push labels AWAY from
 *                                         centre (-up on the top zone, +down on
 *                                         the bottom one) to clear the central
 *                                         glass lens. Applied to the label span.
 */

/**
 * @typedef {object} ButtonConfig
 * @property {string} id                   outer element id.
 * @property {string} title                engraved on the ring + hover title.
 * @property {string} ringId               unique id for the ring's arc path.
 * @property {number} size                 diameter in px.
 * @property {number} fontScale            zone base font-size = round(size * fontScale).
 * @property {import('./unifiedFab.js').FabModuleMeta} [module]
 *   present ⇒ the button joins the unified FAB: the shell owns position,
 *   drag and visibility (only the active module shows), and `posKey` /
 *   `edgeOffset` are ignored. The four command buttons all pass this.
 * @property {string} [posKey]             localStorage key for the dragged
 *                                         position (standalone buttons only).
 * @property {ZoneConfig[]} zones          1 zone ⇒ single circle; 2+ ⇒ split.
 * @property {'y'} [layout]                 `'y'` ⇒ three zones cut like the
 *                                         letter Y (top / lower-left / lower-right,
 *                                         see {@link Y_CUTS}) instead
 *                                         of stacked halves. Each zone names its
 *                                         `sector`.
 * @property {string} [focus]              `layout: 'y'` only: key of the zone
 *                                         that starts enlarged (see
 *                                         {@link Button#setFocus}); omitted ⇒
 *                                         three equal thirds.
 * @property {() => void} [onCenterTap]     present ⇒ the central node takes taps
 *                                         of its own (it is otherwise inert and
 *                                         a tap there falls to the zone below).
 * @property {number} [edgeOffset]         bottom-right anchor inset (default 20).
 * @property {number} [dragThreshold]      px before a gesture is a drag (default 8).
 * @property {number} [holdMs]             long-press duration (default 300).
 * @property {boolean} [gateUntilEventBox] present ⇒ the button starts VISIBLY
 *   disabled on `component=fleetdispatch` and enables once OGame's post-load
 *   eventbox XHR has landed (taps are swallowed until then). No-op off
 *   fleetdispatch. See {@link whenEventBoxReady}. The four command buttons
 *   pass this — they all read DOM that's stale until the eventbox is fresh.
 */

/**
 * @typedef {object} Button
 * @property {HTMLElement} el                              outer element.
 * @property {(key: string) => HTMLElement | null} zoneEl  a zone's element.
 * @property {(key: string, lines: LabelLine[]) => void} paintLines
 * @property {(key: string, text: string) => void} setText  single-line shortcut.
 * @property {(key: string, bg: string) => void} setBg
 * @property {(key: string, dim: boolean) => void} setDim
 * @property {(on: boolean) => void} setError  toggles the error-tinted
 *   node/glyph (see `.oge-host.is-error` in buttonChrome.js) — pairs with a
 *   `setBg(key, BG_ERROR)` call so the oczko/glyph reads error too, not just
 *   the rim + label.
 * @property {(disabled: boolean) => void} setDisabled  greys the fill +
 *   swallows taps (the readiness gate drives this; also callable directly).
 * @property {(pct: number) => void} setProgress  0 = empty, 1 = full circle on the progress arc.
 * @property {(key: string | null) => void} setFocus  `layout: 'y'` only:
 *   enlarge that zone's wedge (the others shrink, never below 90°); `null` ⇒
 *   three equal thirds. No-op on other layouts / unknown keys.
 * @property {(size: number) => void} resize                live diameter + font.
 * @property {() => boolean} wasDrag
 * @property {() => void} resetDrag
 * @property {() => void} dispose
 */

const DEFAULTS = {
  edgeOffset: 20,
  dragThreshold: 8,
  holdMs: 300,
};

/** Label scale of a Y third relative to a stacked half. */
const Y_FONT_FACTOR = 0.85;

/**
 * Geometry of the `layout: 'y'` button: three wedges cut from the centre.
 * Each row gives the three CUTS as angles, clockwise from straight up:
 * `[top|right, right|left, left|top]`.
 *
 * `none` is the plain Y — the stem straight down, the arms 60° either side of
 * straight up, 120° each. The other rows ENLARGE the zone the player used last
 * (a run is a series of taps on one zone, and three thirds are a small target
 * on a phone):
 *
 *   top    180 / 90 / 90   — the arms drop 30° each: the top is the upper half
 *   right  120 / 150 / 90  — the stem swings 30° to the left
 *   left   120 / 90 / 150  — mirrored
 *
 * Two rules hold for every row: the enlarged wedge CONTAINS its plain-Y self
 * (a finger that hit it keeps hitting it — the two-tap send stays safe), and no
 * wedge drops below 90°. A side zone leaves the top alone and takes the middle
 * of the bottom, the part nearest the thumb.
 */
const Y_CUTS = {
  none: [60, 180, 300],
  top: [90, 180, 270],
  right: [60, 210, 300],
  left: [60, 150, 300],
};

/** @typedef {'top' | 'right' | 'left'} YSector */

/**
 * A sector's wedge under a focus: its two edges, clockwise from straight up
 * (`to` may exceed 360 so that `from < to` always).
 *
 * @param {YSector} sector
 * @param {YSector | null} focus
 * @returns {{ from: number, to: number }}
 */
const yWedge = (sector, focus) => {
  const [a, b, c] = Y_CUTS[focus ?? 'none'];
  if (sector === 'right') return { from: a, to: b };
  if (sector === 'left') return { from: b, to: c };
  return { from: c, to: a + 360 };
};

/** Rim points per wedge — constant, so two clips always interpolate. */
const Y_CLIP_STEPS = 4;

/**
 * A wedge as a clip-path polygon: the centre plus {@link Y_CLIP_STEPS}+1 points
 * on a circle of radius 150 % (far outside the box — the round host clips the
 * rest). Every wedge has the SAME number of vertices, which is what lets CSS
 * animate one clip into another. clip-path also clips hit-testing, so a tap
 * lands on exactly one zone.
 *
 * @param {{ from: number, to: number }} wedge
 * @returns {string}
 */
const yClip = ({ from, to }) => {
  const pts = ['50% 50%'];
  for (let i = 0; i <= Y_CLIP_STEPS; i += 1) {
    const rad = ((from + ((to - from) * i) / Y_CLIP_STEPS) * Math.PI) / 180;
    pts.push(`${(50 + 150 * Math.sin(rad)).toFixed(1)}% ${(50 - 150 * Math.cos(rad)).toFixed(1)}%`);
  }
  return `polygon(${pts.join(', ')})`;
};

/**
 * Distance of every label's centre from the button's centre, in % of the
 * diameter — the same for all three wedges: the middle of the band between the
 * central lens (radius ~11.5 %) and the rim chrome (from ~44 %).
 */
const Y_LABEL_RADIUS = 28;

/** Label width along its own baseline, in % of the diameter (same for all). */
const Y_LABEL_WIDTH = 46;

/**
 * Where a Y wedge's label goes, computed from the wedge's bisector — no
 * per-wedge hand-tuned offsets. The label (one container: main line, caption,
 * icon, hint) is centred ON the bisector at {@link Y_LABEL_RADIUS}, and its
 * baseline runs TANGENT to that circle (perpendicular to the bisector), like
 * lettering on a coin: the bisector angle itself, folded into (−90°, 90°] so
 * no text is ever upside down — the lower labels get ∓60° with their tops
 * toward the centre. (A horizontal lower label overran the rim chrome.)
 *
 * @param {number} bisectorDeg  clockwise from straight up.
 * @returns {{ x: number, y: number, rot: number }}  x/y in %, rot in degrees.
 */
const yLabelAt = (bisectorDeg) => {
  const rad = (bisectorDeg * Math.PI) / 180;
  return {
    x: 50 + Y_LABEL_RADIUS * Math.sin(rad),
    y: 50 - Y_LABEL_RADIUS * Math.cos(rad),
    rot: ((((bisectorDeg + 90) % 180) + 180) % 180) - 90,
  };
};

/**
 * Paint up to N stacked lines into a zone's `.oge-btn-label` span. Only
 * the label span is cleared, so the sibling ring/ripple decoration (on a
 * single-zone button, that decoration shares the same host) survives.
 *
 * @param {HTMLElement} span
 * @param {LabelLine[]} lines
 * @returns {void}
 */
export const renderLines = (span, lines) => {
  span.textContent = '';
  const col = document.createElement('div');
  // Tight line-height so a primary that wraps to two lines (e.g. "All sent")
  // stays clear of the node oczko parked just above it.
  col.style.cssText =
    'display:flex;flex-direction:column;align-items:center;' +
    'justify-content:center;line-height:1.0;width:100%;';
  for (const line of lines) {
    const div = document.createElement('div');
    div.textContent = line.text;
    if (line.icon) {
      const { src, cols, rows, x, y, aspect } = line.icon;
      const h = 1.3; // em of this line
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.cssText =
        `display:inline-block;height:${h}em;width:${(h * aspect).toFixed(3)}em;` +
        'vertical-align:-0.35em;margin-left:0.15em;' +
        `background:url("${src}") no-repeat;` +
        `background-size:${cols * 100}% ${rows * 100}%;` +
        `background-position:${cols > 1 ? (x / (cols - 1)) * 100 : 0}% ${rows > 1 ? (y / (rows - 1)) * 100 : 0}%;`;
      div.appendChild(icon);
    }
    let css = `font-size:${line.em || '1em'};white-space:nowrap;`;
    if (line.opacity != null && line.opacity !== 1) css += `opacity:${line.opacity};`;
    if (line.marginTop) css += `margin-top:${line.marginTop}px;`;
    if (line.letterSpacing) css += `letter-spacing:${line.letterSpacing}px;`;
    if (line.italic) css += 'font-style:italic;';
    div.style.cssText = css;
    col.appendChild(div);
  }
  span.appendChild(col);
};

/**
 * Canonical stacked-label spec shared by every button so all three read
 * identically: a 1em primary on top, an optional 0.5em caption below, and
 * an optional 0.34em low-weight hint at the bottom. An omitted/empty
 * `sub`/`hint` drops that line. This is the single source of truth for the
 * label font sizes / opacities / spacing — pass the result to
 * {@link renderLines} (or `Button.paintLines`).
 *
 * `subIcon` (optional) is a sprite cell drawn right after the caption.
 *
 * @param {{ main: string, sub?: string, hint?: string, subIcon?: LabelIcon }} parts
 * @returns {LabelLine[]}
 */
export const labelLines = ({ main, sub, hint, subIcon }) => {
  // Two-word verdicts crowd the round rim at full size, so a few shared
  // labels wear a slightly smaller primary. Handled HERE (the single source
  // of truth for label sizes) so every feature shrinks them identically
  // without each paint site knowing about it:
  //   • 'Max fleets' — the shared fleet-cap verdict (see shared/statusTones.js)
  //   • "Can't send" — the lifeform blocked/failed verdict
  //   • 'Set password' — the abandon FAB with no password configured
  /** @type {Record<string, string>} */
  const SHRUNK_PRIMARY = { 'Max fleets': '0.9em', "Can't send": '0.85em', 'Set password': '0.75em' };
  // The Fleet reminder's faces carry a clock time ("Rings 00:28", "Rang 21:53")
  // — eleven characters, too wide for the round face at full size (they were
  // clipped at both rims). Matched by shape, since the time varies.
  const timed = /^(Rings|Rang) /.test(main) || main === 'Still here?';
  /** @type {LabelLine[]} */
  const lines = [{ text: main, em: SHRUNK_PRIMARY[main] || (timed ? '0.72em' : '1em') }];
  if (sub != null && sub !== '') {
    lines.push({ text: sub, em: '0.5em', opacity: 0.85, marginTop: 2, letterSpacing: 0.5, icon: subIcon });
  }
  if (hint != null && hint !== '') {
    // The hint is one nowrap line across a ROUND rim, so its length — not just
    // its size — decides whether it stays inside the button. Past this many
    // characters it steps down a size instead of bleeding outside the outline.
    // A backstop, not a licence: keep hints short at the call site.
    lines.push({
      text: hint,
      em: hint.length > 18 ? '0.28em' : '0.34em',
      opacity: 0.55,
      marginTop: 2,
      letterSpacing: 0.5,
      italic: true,
    });
  }
  return lines;
};

/**
 * Build, mount and wire a floating button from `cfg`. Returns a controller,
 * or `null` if a button with `cfg.id` is already mounted (idempotent
 * mount — mirrors the features' pre-existing guard).
 *
 * @param {ButtonConfig} cfg
 * @returns {Button | null}
 */
export const createButton = (cfg) => {
  if (document.getElementById(cfg.id)) return null;
  const yLayout = cfg.layout === 'y' && cfg.zones.length === 3;

  const edgeOffset = cfg.edgeOffset ?? DEFAULTS.edgeOffset;
  const dragThreshold = cfg.dragThreshold ?? DEFAULTS.dragThreshold;
  const holdMs = cfg.holdMs ?? DEFAULTS.holdMs;
  const single = cfg.zones.length === 1;
  // Single-zone labels run 1px smaller than the raw scale (the split
  // buttons keep theirs, which stay legible across two stacked halves).
  // A Y third is narrower than a stacked half, so its labels run smaller.
  const base =
    Math.round(cfg.size * cfg.fontScale * (yLayout ? Y_FONT_FACTOR : 1)) - (single ? 1 : 0) + 'px';
  // Unified-FAB members fill the shell's wrapper (which owns the fixed
  // position, the z-index and the drag); standalone buttons position and
  // stack themselves as before.
  const positionCss = cfg.module
    ? ['position:absolute', 'left:0', 'top:0']
    : ['position:fixed', 'z-index:99999'];

  /** @type {Map<string, HTMLElement>} zone key → zone element (click target). */
  const zoneEls = new Map();
  /** @type {Map<string, HTMLElement>} zone key → label span. */
  const labelEls = new Map();
  /**
   * Zone key → the greyable FILL element: the busy/disabled dim (and the
   * label that rides it) target THIS, never the host — so the rim, ring SVG
   * and brand-node lens stay vivid while a zone is dimmed. Split zones ARE
   * their own fill (`.zone`); a single button gets a dedicated `.oge-surface`
   * layer so dimming it doesn't drag the chrome down with it. Keeping the
   * label inside the fill means one element greys both, identically for 1-
   * and 2-zone buttons.
   *
   * @type {Map<string, HTMLElement>}
   */
  const fillEls = new Map();

  /** Y layout: the three seam lines, in {@link Y_CUTS} order. */
  /** @type {HTMLElement[]} */
  const seamEls = [];

  // ── structure ──────────────────────────────────────────────────────────
  /** @type {HTMLElement} */
  let outer;
  if (single) {
    const z = cfg.zones[0];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = cfg.id;
    btn.className = 'oge-host single';
    btn.tabIndex = -1;
    if (z.ariaLabel) btn.setAttribute('aria-label', z.ariaLabel);
    btn.title = cfg.title;
    // background and box-shadow are driven by .oge-host CSS via --rim.
    btn.style.cssText = [
      ...positionCss,
      'border-radius:50%',
      'border:none',
      'touch-action:none',
      'user-select:none',
      'cursor:pointer',
      `width:${cfg.size}px`,
      `height:${cfg.size}px`,
      `font-size:${base}`,
    ].join(';');
    btn.style.setProperty('--rim', z.bg);
    // Dedicated fill layer so the busy/disabled dim greys only the painted
    // surface + label, never the rim/ring/lens chrome (z-index:auto keeps it
    // below the ring and out of its own stacking context, so the label's
    // z-index still resolves above the ring). The host now carries only chrome.
    const surface = document.createElement('span');
    surface.className = 'oge-surface';
    btn.appendChild(surface);
    outer = btn;
    zoneEls.set(z.key, btn);
    fillEls.set(z.key, surface);
  } else {
    const wrap = document.createElement('div');
    wrap.id = cfg.id;
    wrap.className = yLayout ? 'oge-host split y' : 'oge-host split';
    wrap.title = cfg.title;
    // box-shadow is driven by .oge-host CSS via --rim (set to primary zone colour).
    wrap.style.cssText = [
      ...positionCss,
      'border-radius:50%',
      'overflow:hidden',
      'display:flex',
      'flex-direction:column',
      'touch-action:none',
      'user-select:none',
      'cursor:pointer',
      `width:${cfg.size}px`,
      `height:${cfg.size}px`,
    ].join(';');
    wrap.style.setProperty('--rim', cfg.zones[0].bg);
    for (const z of cfg.zones) {
      const half = document.createElement('button');
      half.type = 'button';
      half.id = z.id;
      half.className = 'zone';
      half.tabIndex = -1;
      if (z.ariaLabel) half.setAttribute('aria-label', z.ariaLabel);
      // background is driven by .oge-host .zone CSS via --rim.
      half.style.cssText = [
        'flex:1',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'text-align:center',
        'border:none',
        'cursor:pointer',
        `font-size:${base}`,
      ].join(';');
      half.style.setProperty('--rim', z.bg);
      wrap.appendChild(half);
      zoneEls.set(z.key, half);
      // A split half IS its own fill — it sits below the host's ring/lens.
      fillEls.set(z.key, half);
    }
    // Y: the three seams (stem down, arms up-left / up-right), drawn above
    // the wedges and fading into the central lens like the split seam.
    if (yLayout) {
      for (let i = 0; i < 3; i += 1) {
        const seam = document.createElement('span');
        seam.className = 'oge-y-seam';
        wrap.appendChild(seam);
        seamEls.push(seam);
      }
    }
    outer = wrap;
  }

  // Label container per zone (a span the paint methods rewrite, leaving the
  // ring/ripple decoration — appended to the host below — untouched). An
  // optional per-zone `labelShiftY` nudges the whole label toward centre;
  // it rides on the span so it survives every repaint.
  for (const z of cfg.zones) {
    const el = /** @type {HTMLElement} */ (fillEls.get(z.key));
    const span = document.createElement('span');
    span.className = LABEL_CLASS;
    if (yLayout) {
      // Placed (and re-placed on a focus change) by applyYFocus below.
      span.style.cssText = `position:absolute;width:${Y_LABEL_WIDTH}%;transform-origin:50% 50%;`;
    } else if (z.labelShiftY) span.style.transform = `translateY(${z.labelShiftY}px)`;
    el.appendChild(span);
    labelEls.set(z.key, span);
  }
  /**
   * Y layout: cut the three wedges for a focus — each zone's clip, its label
   * (centred on the wedge's own bisector) and the three seams. Called once at
   * mount and again by `setFocus`; CSS animates the difference.
   *
   * @param {YSector | null} focus
   */
  const applyYFocus = (focus) => {
    for (const z of cfg.zones) {
      const wedge = yWedge(z.sector ?? 'top', focus);
      const zone = zoneEls.get(z.key);
      if (zone) zone.style.clipPath = yClip(wedge);
      const span = labelEls.get(z.key);
      if (span) {
        const at = yLabelAt((wedge.from + wedge.to) / 2);
        span.style.left = `${at.x.toFixed(2)}%`;
        span.style.top = `${at.y.toFixed(2)}%`;
        span.style.transform = `translate(-50%,-50%) rotate(${at.rot}deg)`;
        // A shrunk (90°) wedge is a touch too narrow for the widest label
        // ('Send All'): its text runs slightly smaller there.
        span.style.fontSize = wedge.to - wedge.from <= 90 ? '0.9em' : '';
      }
    }
    // The seam element points straight DOWN at rotate(0), cuts are from UP.
    Y_CUTS[focus ?? 'none'].forEach((deg, i) => {
      const seam = seamEls[i];
      if (seam) seam.style.transform = `translateX(-50%) rotate(${deg - 180}deg)`;
    });
  };
  /** @param {string | null | undefined} key @returns {YSector | null} */
  const sectorOf = (key) => cfg.zones.find((z) => z.key === key)?.sector ?? null;
  if (yLayout) applyYFocus(sectorOf(cfg.focus));

  // The module colour drives the node oczko (and matches the module's FAB
  // satellite orb) independent of the live state `--rim`.
  if (cfg.module) outer.style.setProperty('--mod', cfg.module.color);
  // One shared brand node ("oczko") carries the command glyph. CSS parks it in
  // the upper section on a single-zone button and centred on the seam on a
  // split one; it mounts on the stable host so label repaints never wipe it.
  // A single button uses its only zone's glyph; a split one takes the first
  // zone that declares one.
  const lensGlyph = single
    ? cfg.zones[0]?.glyph
    : cfg.zones.find((z) => z.glyph)?.glyph;
  if (lensGlyph) appendNode(outer, lensGlyph);

  // ── mount + drag ────────────────────────────────────────────────────────
  // Unified-FAB members are mounted into (and dragged via) the shared shell;
  // standalone buttons place themselves and own their drag. Either way the
  // zones' click handlers consult the same wasDrag/resetDrag discriminator.
  /** @type {{ wasDrag: () => boolean, resetDrag: () => void }} */
  let drag;
  /** @type {(() => void) | null} */
  let unregisterFab = null;
  if (cfg.module) {
    const reg = registerFabModule({ meta: cfg.module, host: outer });
    drag = reg.drag;
    unregisterFab = reg.dispose;
  } else {
    restorePosition({
      element: outer,
      posKey: /** @type {string} */ (cfg.posKey),
      size: cfg.size,
      edgeOffset,
    });
    document.body.appendChild(outer);
    drag = installDrag({
      element: outer,
      posKey: /** @type {string} */ (cfg.posKey),
      dragThreshold,
    });
  }

  decorateButton({
    host: outer,
    zones: [...zoneEls.values()],
    title: cfg.title,
    ringId: cfg.ringId,
  });

  // ── long-press charge arc + hold timer — only zones that declared onHold. ─
  // The charge arc SVG element is appended by decorateButton; we animate its
  // stroke-dashoffset (100 = empty → 0 = full circle) instead of a conic-
  // gradient overlay div so the animation uses the rim colour automatically.
  const chargeArc = /** @type {SVGCircleElement | null} */ (
    outer.querySelector('.oge-ring-charge')
  );
  /** @type {number | null} */ let holdTimer = null;
  /** @type {number | null} */ let sweepRaf = null;
  let holdFired = false;
  let pressX = 0;
  let pressY = 0;

  const stopSweep = () => {
    if (sweepRaf !== null) {
      cancelAnimationFrame(sweepRaf);
      sweepRaf = null;
    }
    chargeArc?.setAttribute('stroke-dashoffset', '100');
    // Hide again so the round line-cap doesn't leave a stray dot (Chrome).
    if (chargeArc) chargeArc.style.visibility = 'hidden';
  };
  // ── hold preview: say WHAT the hold will do ─────────────────────────────
  // The charge arc alone says "something is loading", not what. So a zone
  // that names its hold (`holdLabel`) swaps its label to that keyword once the
  // press outlasts a tap; the arc still says how long. Letting go early
  // restores the label untouched. The previous label nodes are parked, not
  // re-rendered, so whatever the feature painted comes back exactly — unless
  // the feature repainted in the meantime (or in its onHold), in which case
  // its newer paint is kept.
  /**
   * @typedef {object} HoldPreview
   * @property {string} key
   * @property {ChildNode[] | null} parked  label nodes while the keyword shows.
   * @property {ChildNode | null} marker    the keyword’s own first node.
   * @property {number | null} revealTimer
   */
  /** @type {HoldPreview | null} */
  let preview = null;
  // Long enough that an ordinary tap never flickers the label; short enough
  // that the word is up well before a 2 s hold is half done.
  const revealMs = Math.min(250, holdMs / 4);

  /** Put the label back (if the keyword is still what the zone shows). */
  const endPreview = () => {
    const p = preview;
    if (!p) return;
    preview = null;
    if (p.revealTimer !== null) clearTimeout(p.revealTimer);
    const span = labelEls.get(p.key);
    if (span && p.parked && p.marker && span.firstChild === p.marker) span.replaceChildren(...p.parked);
  };
  /** @param {ZoneConfig} z */
  const startPreview = (z) => {
    endPreview();
    const text = typeof z.holdLabel === 'function' ? z.holdLabel() : z.holdLabel;
    if (!text) return;
    /** @type {HoldPreview} */
    const p = { key: z.key, parked: null, marker: null, revealTimer: null };
    p.revealTimer = window.setTimeout(() => {
      p.revealTimer = null;
      const span = labelEls.get(p.key);
      if (!span) return;
      p.parked = [...span.childNodes];
      renderLines(span, labelLines({ main: text }));
      p.marker = span.firstChild;
    }, revealMs);
    preview = p;
  };

  /** @param {HTMLElement} _zone */
  const startSweep = (_zone) => {
    stopSweep();
    if (chargeArc) chargeArc.style.visibility = 'visible';
    const t0 = performance.now();
    const tick = () => {
      const pct = Math.min((performance.now() - t0) / holdMs, 1);
      chargeArc?.setAttribute('stroke-dashoffset', String((1 - pct) * 100));
      if (pct < 1) sweepRaf = requestAnimationFrame(tick);
    };
    sweepRaf = requestAnimationFrame(tick);
  };
  const clearHold = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    stopSweep();
    endPreview();
  };

  // Readiness/disabled flag — set via setDisabled (the eventbox gate drives
  // it). While true the zones swallow taps and long-presses outright; the
  // greyed look comes from `aria-disabled` on the host (see buttonChrome.js).
  let disabled = false;

  // The brand node ("oczko") stays lit only while the button has a LIVE zone.
  // The busy/disabled dim greys the fill + label but not the chrome — fine on a
  // 2-zone button (only one half dims, the node + the other half stay lit), but
  // on a 1-zone button the lone bright node reads as an isolated island once its
  // only zone greys. So: when EVERY zone is dimmed (a single-zone button greyed
  // on tap, or any button fully disabled by the gate) the node greys with them;
  // otherwise it stays vivid. One rule, consistent for 1- and 2-zone.
  const nodeLens = /** @type {HTMLElement | null} */ (outer.querySelector('.oge-lens'));
  /** @type {Set<string>} zone keys currently dimmed via setDim. */
  const dimmedZones = new Set();
  const syncNodeDim = () => {
    if (!nodeLens) return;
    const allDim = cfg.zones.every((z) => dimmedZones.has(z.key));
    nodeLens.style.opacity = disabled || allDim ? '0.5' : '1';
  };

  // ── centre tap (optional) — same drag / disabled guards as a zone ──────────
  if (cfg.onCenterTap && nodeLens) {
    const onCenterTap = cfg.onCenterTap;
    nodeLens.style.pointerEvents = 'auto';
    nodeLens.addEventListener('click', (e) => {
      if (disabled) return;
      if (drag.wasDrag()) {
        drag.resetDrag();
        return;
      }
      e.stopPropagation();
      onCenterTap();
    });
  }

  // ── per-zone wiring ──────────────────────────────────────────────────────
  for (const z of cfg.zones) {
    const el = /** @type {HTMLElement} */ (zoneEls.get(z.key));

    if (z.onHold) {
      el.addEventListener('pointerdown', (e) => {
        if (disabled) return;
        holdFired = false;
        pressX = e.clientX;
        pressY = e.clientY;
        clearHold();
        startPreview(z);
        startSweep(el);
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          holdFired = true;
          stopSweep();
          /** @type {() => void} */ (z.onHold)();
          // After onHold, so a repaint it made wins over the parked label.
          endPreview();
        }, holdMs);
      });
      el.addEventListener('pointermove', (e) => {
        if (
          holdTimer !== null &&
          (Math.abs(e.clientX - pressX) > dragThreshold ||
            Math.abs(e.clientY - pressY) > dragThreshold)
        ) {
          clearHold();
        }
      });
      el.addEventListener('pointerup', clearHold);
      el.addEventListener('pointercancel', clearHold);
      el.addEventListener('pointerleave', clearHold);
      // Long-press on touch can raise the native context menu — suppress it.
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    el.addEventListener('click', (e) => {
      if (disabled) return;
      if (drag.wasDrag()) {
        drag.resetDrag();
        return;
      }
      if (z.onHold && holdFired) {
        holdFired = false;
        return;
      }
      e.stopPropagation();
      z.onTap(/** @type {MouseEvent} */ (e));
    });
  }

  const progressArc = /** @type {SVGCircleElement | null} */ (
    outer.querySelector('.oge-ring-progress')
  );

  // Teardown for the optional eventbox readiness gate (wired below the API).
  let stopGate = () => {};

  /** @type {Button} */
  const api = {
    el: outer,
    zoneEl: (key) => zoneEls.get(key) ?? null,
    paintLines: (key, lines) => {
      const span = labelEls.get(key);
      if (span) renderLines(span, lines);
    },
    setText: (key, text) => {
      const span = labelEls.get(key);
      // Routed through labelLines (not a bare [{ text }]) so the canonical
      // spec — including the 'Max fleets' shrink — applies to single-line
      // paints too; for every other text this renders identically.
      if (span) renderLines(span, labelLines({ main: text }));
    },
    setBg: (key, rim) => {
      const el = zoneEls.get(key);
      if (el) el.style.setProperty('--rim', rim);
      // Keep the host's outer glow in sync with the primary zone's colour.
      if (key === cfg.zones[0].key) outer.style.setProperty('--rim', rim);
    },
    setDim: (key, dim) => {
      // Dim the FILL (split half / single surface), not the host — keeps the
      // rim and ring at full strength while the zone greys out. The brand node
      // follows the aggregate (see syncNodeDim): lit unless EVERY zone is dim.
      // Un-dim REMOVES the inline value (never pins '1'): the disabled grey is
      // a CSS rule on the same element (`[aria-disabled] .zone/.oge-surface`),
      // and an inline '1' from a feature's routine repaint would override it —
      // exactly the bug where a gated button's label/fill stayed vivid while
      // only its oczko greyed.
      const el = fillEls.get(key);
      if (el) el.style.opacity = dim ? '0.5' : '';
      if (dim) dimmedZones.add(key);
      else dimmedZones.delete(key);
      syncNodeDim();
    },
    setDisabled: (d) => {
      disabled = d;
      if (d) outer.setAttribute('aria-disabled', 'true');
      else outer.removeAttribute('aria-disabled');
      syncNodeDim();
    },
    setError: (on) => {
      outer.classList.toggle('is-error', on);
    },
    setFocus: (key) => {
      if (yLayout) applyYFocus(sectorOf(key));
    },
    setProgress: (pct) => {
      const clamped = Math.max(0, Math.min(1, pct));
      progressArc?.setAttribute('stroke-dashoffset', String((1 - clamped) * 100));
      // Empty → hide so the round cap doesn't leave a permanent dot (Chrome).
      if (progressArc) progressArc.style.visibility = clamped > 0 ? 'visible' : 'hidden';
    },
    resize: (size) => {
      outer.style.width = size + 'px';
      outer.style.height = size + 'px';
      const px = Math.round(size * cfg.fontScale) - (single ? 1 : 0) + 'px';
      if (single) {
        outer.style.fontSize = px;
      } else {
        for (const el of zoneEls.values()) el.style.fontSize = px;
      }
    },
    wasDrag: () => drag.wasDrag(),
    resetDrag: () => drag.resetDrag(),
    dispose: () => {
      clearHold();
      stopGate();
      if (unregisterFab) unregisterFab();
      else outer.remove();
    },
  };

  // Eventbox readiness gate: on fleetdispatch hold the button visibly
  // disabled until OGame's post-load eventbox XHR lands (or a fallback
  // fires), so a tap never acts on a half-hydrated page. No-op elsewhere.
  if (cfg.gateUntilEventBox && isFleetdispatchPage()) {
    api.setDisabled(true);
    stopGate = whenEventBoxReady(() => api.setDisabled(false));
  }

  return api;
};
