// @ts-check

// Pure compute core of features/sendSpy/index.js — the espionage-scan FAB
// button. Mirrors features/sendColony/pure.js's split: this file owns the pure
// `deriveSpy(env)` → `renderSpy(ctx)` pipeline + the colour constants; index.js
// owns DOM paint, the courier-driven click handler, lifecycle, and the impure
// env capture.
//
// # What it computes
//
// The button proposes the TOP entry of the shared scan plan
// (`domain/scanPriority.buildScanPlan`): every watched player's planet that
// needs a scan — no report on file, report older than the user's re-scan
// cadence, or an explicit re-scan flag — ranked by
// danger × staleness × activity-window bonus. The dashboard's "suggested scan
// order" strip runs the SAME ranking, so both surfaces always agree on what's
// next. One tap sends one espionage fleet to that planet (via the shared
// fleetCourier — TOS: 1 click → 1 server action), then the button advances to
// the next. When nothing is left to scan it offers a "read reports" jump to
// the messages component (the user's PS request).
//
// No DOM, no timers, no storage, no `location` — the index.js orchestrator
// feeds everything through `env` and reads `location` at the call sites.

import { buildScanPlan } from '../../domain/scanPriority.js';
import { buildGalaxyPlan, galaxyStaleMs } from '../../domain/galaxyWatch.js';
import { flightDistanceBetween } from '../../domain/geometry.js';
import { TONE_ERROR } from '../shared/statusTones.js';

export { SPY_STALE_MS } from '../../domain/spyScan.js';

// Zone background colours (OG-E's own palette — not a game contract). The
// button's outer glow AND the brand-node's glyph ring are both driven by this
// colour (`--rim` / `--mod` in buttonChrome, mixed with transparent), so it has
// to be BRIGHT enough to actually cast a glow — the old `#3b3559` was so dark /
// desaturated that both halos vanished.
//
// ONE GOLD FAMILY. The first palette gave every state its own hue (indigo idle,
// slate-violet ready, azure Look, steel done, maroon error) — so the button
// changed identity per state, the glow hopped hues with it, and the oczko
// (always `--mod` = IDLE) matched the button in only one state. Now the spy
// identity is GOLD — a hue no other module wears (expedition #4aa8ff, colonize
// #12b3c2, daily #34d96e, lifeform #a78bfa) and the colour of OG-E's own brand
// lens — and every normal state is a shade of it, exactly how the other FABs
// speak (colony: teal idle → lit-teal ready): oczko, rim and glow stay one
// colour through idle/loading/Look/ready/done. The family sits on the PALE
// champagne side of gold on purpose: the Fleet-reminder button is a saturated
// orange (guardian RIM #f5851a), and a deeper gold read as its sibling. Only
// the two semantic states leave the family: error borrows the SHARED FAB error
// red, strike stays the hot "act now" orange-red (deliberately loud).
export const BG_SPY_IDLE = '#e6c054';
/** Armed "Send!" — the same gold, lit (the colony idle→ready treatment). */
export const BG_SPY_READY = '#f7dc66';
/** The shared FAB error tone (see shared/statusTones.js). */
export const BG_SPY_ERROR = TONE_ERROR;
/** "All scanned → read reports" end state — the gold, muted. */
export const BG_SPY_DONE = '#a68d4a';
/** The galaxy-LOOK proposal — even paler champagne; the label carries the verb. */
export const BG_SPY_LOOK = '#eed27f';
/** STRIKE — a fresh fleet-landing candidate. Hot orange-red: "act now". */
export const BG_SPY_STRIKE = '#d1571f';

/**
 * @typedef {{ galaxy: number, system: number, position: number }} Coords
 * @typedef {Coords & { playerId: string, bodyType?: 1|3, name?: string }} SpyTarget
 *   A body to scan: coords + owner id, the body type (1 planet / 3 moon — the
 *   FAB targets the right one), and the owner's resolved display name (for the
 *   button label; absent until the apiContext players map has it).
 * @typedef {import('../sendColony/pure.js').Paint & { subMoon?: boolean }} Paint
 *   `subMoon`: the subtext names a moon — the orchestrator draws the game's
 *   moon picture after it.
 */

/**
 * @typedef {import('../../domain/scanPriority.js').ScanPlanEnv
 *   & { playerNames?: Record<string, { name?: string }>,
 *       rings?: Record<string, Record<string, import('../../domain/activityObs.js').ActivityObs[]>>,
 *       galaxyMode?: Record<string, import('../../domain/scanMode.js').ScanMode>,
 *       rechecks?: Record<string, import('../../domain/fleetLanding.js').LandingRecheck>,
 *       sweeps?: Record<string, import('../../domain/fleetLanding.js').LandingSweep>,
 *       collectionWindows?: Record<string, { untilMs: number, provisional?: boolean }>,
 *       sentAt?: Record<string, number>,
 *       sysLookSec?: Record<string, number>,
 *       homeUnread?: number,
 *       homeHours?: number,
 *       patrolSystems?: number,
 *       patrolLooks?: import('../../domain/galaxyWatch.js').GalaxyPlanEntry[] }} SpyEnv
 *   The planner env (see domain/scanPriority.js): watched players, universe
 *   planet rows, per-coord report freshness (planets AND moons), rescan flags,
 *   session sent-coords, the clock, the planet/moon scan filter, the scan-mode
 *   map + cadence, and — when available — per-player danger (D), activity
 *   summaries, the player-id → name map for the label, the galaxy-view
 *   activity rings (`rings`, from state/activityObs — look freshness for the
 *   galaxy-look plan), and the per-player galaxy toggle (`galaxyMode` — a
 *   player switched off in "Watch via" gets no look proposals).
 */

/**
 * A proposed galaxy LOOK: one system to browse, refreshing every galaxy-watched
 * body in it (passive, undetectable by the targets).
 * @typedef {object} SpyLook
 * @property {number} galaxy
 * @property {number} system
 * @property {number} bodies   How many needs-sight bodies the visit covers.
 * @property {number[]} [positions]  Slots (1–15) of those bodies, ascending and
 *   deduped (a planet and its moon share one row) — what the galaxy view marks
 *   when the tap lands there. Absent when the look watches the system, not a
 *   body list (home / patrol).
 * @property {string} [why]
 * @property {boolean} [recheck]  An ambiguous-moon re-look window is open here
 *   (fleetLanding) — the Look face words the nudge instead of the "N left" count.
 * @property {boolean} [sweep]  This look completes an account sweep gating a
 *   strike verdict (fleetLanding full-sweep rule).
 * @property {boolean} [collection]  A watched player's collection window is
 *   open in this system (domain/collectionHints).
 * @property {boolean} [home]  A home-watch look — one of OUR systems
 *   (domain/homeWatch), so `bodies` may legitimately be 0.
 * @property {boolean} [patrol]  A patrol look — a territory system around one of
 *   our bodies (domain/patrol).
 * @property {number} [patrolLeft]  How many patrol looks (including this one)
 *   are still queued. Shown in the button's hint so the sweep reads as finite
 *   progress rather than an endless series of identical Look proposals.
 */

/**
 * How long a session probe-send waits for its report before the pending-
 * reports nudge stops counting it: a probe destroyed by the defender never
 * yields a report, and the nudge must not wedge the button forever.
 */
export const PENDING_REPORT_MAX_MS = 30 * 60 * 1000;

/**
 * How many of this session's probe sends have NO ingested report newer than
 * the send — "you probed, the reports are (or will shortly be) in your
 * messages, and OG-E hasn't seen them yet" (ingest happens when the messages
 * page is opened). Legacy no-time sends and sends older than
 * {@link PENDING_REPORT_MAX_MS} don't count (see the constant).
 *
 * @param {SpyEnv} env
 * @returns {number}
 */
export const countPendingReports = (env) => {
  const sentAt = env.sentAt || {};
  let n = 0;
  for (const key of Object.keys(sentAt)) {
    const at = sentAt[key];
    if (!(typeof at === 'number' && at > 0)) continue;
    if (env.nowMs - at > PENDING_REPORT_MAX_MS) continue;
    // Moon sent-keys are "g:s:p:3" (FOUR segments) — a bare `endsWith(':3')`
    // would misread every PLANET at position 3 as a moon.
    const parts = key.split(':');
    const moon = parts.length === 4 && parts[3] === '3';
    const coord = moon ? key.slice(0, -2) : key;
    const byPlayer = (moon ? env.spiedMoonsByPlayer : env.spiedByPlayer) || {};
    let tsSec = 0;
    for (const pid of Object.keys(byPlayer)) {
      const t = byPlayer[pid] ? byPlayer[pid][coord] : undefined;
      if (typeof t === 'number' && t > tsSec) tsSec = t;
    }
    if (!(tsSec * 1000 > at)) n += 1;
  }
  return n;
};

/**
 * The own PLANET a probe fleet should launch from — the smallest OGame flight
 * distance (donut-aware) to `target`. A galaxy LOOK is free from anywhere, but
 * a probe flight costs real minutes both ways: launching from whichever body
 * happens to be active can turn a 2-minute scan into a cross-galaxy crawl, so
 * the orchestrator switches to this planet before driving the courier. Moons
 * are skipped — the switch-and-send flow activates a planet. Distance ties
 * break toward the closer in-system position (the flight-distance model is
 * flat inside a system), then first-captured wins. `null` when we own no
 * planet (all-moons snapshot / empty capture).
 *
 * @param {{ galaxy: number, system: number, position: number }} target
 * @param {ReadonlyArray<import('../../domain/bodies.js').Body>} bodies
 * @param {{ galaxies?: number, systems?: number, donutGalaxy?: boolean, donutSystem?: boolean }} [bounds]
 * @returns {import('../../domain/bodies.js').Body | null}
 */
export const nearestLaunchPlanet = (target, bodies, bounds = {}) => {
  /** @type {import('../../domain/bodies.js').Body | null} */
  let best = null;
  let bestD = Infinity;
  let bestP = Infinity;
  for (const b of bodies || []) {
    if (!b || b.type === 3) continue;
    const d = flightDistanceBetween(b, target, bounds);
    const dp = Math.abs(b.position - target.position);
    if (d < bestD || (d === bestD && dp < bestP)) { best = b; bestD = d; bestP = dp; }
  }
  return best;
};

/**
 * @typedef {object} SpyContext
 * @property {'probe'|'look'|'reports'|'homeReport'|null} proposal  Which action
 *   the button proposes: a probe send (courier flow), a galaxy look (one-tap
 *   navigation), reading the fresh espionage reports (one-tap navigation to
 *   messages — the loop's closing step once both plans are empty), opening the
 *   dashboard on an unread home-watch arrival once the own-system sweep is
 *   complete ('homeReport'), or null when everything is done ("all scanned").
 * @property {SpyTarget | null} candidate   Next body to probe, or null.
 * @property {SpyLook | null} look          Top galaxy-look system, or null.
 * @property {number} remaining             Bodies + systems still needing attention.
 * @property {boolean} hasSources           Any WORK SOURCE is configured — a
 *   watched player, a Neighbours cadence, or a Patrol radius. Historically this
 *   was "the watch-list is non-empty", which silently made Neighbours and
 *   Patrol dead features for anyone who had starred nobody: both feed the LOOK
 *   plan and need no watch-list at all, yet the empty-list check painted (and
 *   above it, unmounted) the button anyway. Any ONE of the three is enough.
 * @property {boolean} [strike]             The probe proposal is a moon-strike
 *   candidate (painted distinctly).
 * @property {'lone'|'newest'|'any'} [strikeTier]  The strike's ladder rung —
 *   picks the hint wording ('any' concedes the owner may be around).
 * @property {number} [pendingReports]      Session probe sends whose report
 *   isn't ingested yet (see {@link countPendingReports}) — set with the
 *   'reports' proposal.
 * @property {number} [homeUnread]          Home-watch arrivals still flagged NEW
 *   — set with the 'homeReport' proposal.
 * @property {import('../../domain/collectionHints.js').ProbeHint} [probeHint]
 *   The collection-model hint behind a probe proposal: 'rate' (a second scan
 *   that measures the production rate) or 'hub' (the hub while a collection
 *   is due). Words the button's third line.
 * @property {string} [why]                 The proposal's wording-safe reason line.
 */

/**
 * Pure `env → SpyContext`: the TOP entries of BOTH intel plans — the probe
 * scan plan (`domain/scanPriority.buildScanPlan`) and the galaxy-look plan
 * (`domain/galaxyWatch.buildGalaxyPlan`) — unified into one "best next intel
 * action" by the LOOK-FIRST doctrine:
 *
 *   strike probe  →  looks  →  ordinary probes  →  reports  →  done
 *
 * Looks lead the ordinary probes on purpose: a look is free (no probes, no
 * fleet slot, the target never sees it) and it FEEDS the strike detector —
 * browsing before probing reads the account's activity while our own probes
 * haven't lit any markers yet, and the probes that follow fire on that fresh
 * picture. Only a STRIKE probe (a catchable fleet NOW — often the very
 * outcome of the look just done) cuts the line. Reports close the loop once
 * both plans are empty. Coords already probed this session are skipped by
 * the probe plan; a browsed system self-clears from the look plan the moment
 * its `oge:galaxyScanned` ingest lands.
 *
 * @param {SpyEnv} env
 * @returns {SpyContext}
 */
export function deriveSpy(env) {
  const { entries } = buildScanPlan(env);
  const watchLooks = buildGalaxyPlan({
    players: env.players,
    universePlanets: env.universePlanets,
    rings: env.rings,
    // Per-system browse times (state/scans) — the coverage floor that makes a
    // browsed system self-clear even when its every observation was dropped
    // (probe-discounted marker / empty relocated slot). Without it the FAB
    // loops "Look [g:s]" on such a system forever.
    sysLookSec: env.sysLookSec,
    rescan: env.rescan,
    nowMs: env.nowMs,
    staleMs: galaxyStaleMs(env.cadence),
    dangerByPlayer: env.dangerByPlayer,
    galaxyMode: env.galaxyMode,
    rechecks: env.rechecks,
    sweeps: env.sweeps,
    collectionWindows: env.collectionWindows,
  }).entries;
  // Patrol looks (domain/patrol, precomputed by the orchestrator) join the
  // watch-driven ones; a system proposed by BOTH keeps the higher-priority
  // entry (a watched player living inside the territory must not produce two
  // proposals for one navigation).
  /** @type {Map<string, import('../../domain/galaxyWatch.js').GalaxyPlanEntry>} */
  const byLabel = new Map();
  for (const e of [...watchLooks, ...(env.patrolLooks || [])]) {
    const cur = byLabel.get(e.label);
    if (!cur || e.priority > cur.priority) byLabel.set(e.label, e);
  }
  const looks = [...byLabel.values()].sort((a, b) => (
    b.priority - a.priority || a.galaxy - b.galaxy || a.system - b.system
  ));

  const top = entries.length ? entries[0] : null;
  const lookTop = looks.length ? looks[0] : null;

  // Home report: the defensive loop's LAST step. It fires only once the sweep of
  // our own systems is complete (no home look left in the plan) and nothing else
  // is proposed — so the button points at the dashboard exactly once, at the end,
  // instead of after every system. One tap opens the Spyglass tab, which paints
  // the arrivals and stamps them as seen, and the nudge is gone for good.
  //
  // Deliberately gated on an otherwise-idle button (the same rule the reports
  // nudge follows): a defensive read that is already gathered must never take the
  // button away from work that still needs doing.
  const homeLooksLeft = (env.patrolLooks || []).filter((e) => e.home).length;
  // Patrol looks still queued — the countdown the button shows. Counted off the
  // merged plan, not the raw env, so a system the watch-list plan also claimed
  // (deduped by label above) is not double-counted.
  const patrolLooksLeft = looks.filter((e) => e.patrol).length;
  if (!top && !lookTop && (env.homeUnread || 0) > 0 && homeLooksLeft === 0) {
    return {
      proposal: 'homeReport',
      candidate: null,
      look: null,
      remaining: 0,
      hasSources: hasWorkSources(env),
      homeUnread: env.homeUnread,
    };
  }

  // Reports close the loop: both plans empty + session probe-sends whose
  // report isn't ingested yet → one tap navigates to messages (which is also
  // what ingests them and advances the button).
  const pendingReports = countPendingReports(env);
  if (!top && !lookTop && pendingReports > 0) {
    return {
      proposal: 'reports',
      candidate: null,
      look: null,
      remaining: 0,
      hasSources: hasWorkSources(env),
      pendingReports,
    };
  }

  // Look-first: every pending look outranks every ordinary probe; only a
  // strike probe cuts the line (see the doctrine above). The RECHECK_BOOST
  // already orders an ambiguous-moon re-look first WITHIN the look plan.
  // A 'hub' hint cuts the line too: it is about THIS hour (a collection is
  // due), and a look taken first would spend the window.
  const pickLook = !!lookTop && !(top && (top.strike || top.hint === 'hub'));
  const name = top && env.playerNames ? env.playerNames[top.playerId]?.name : undefined;
  const why = pickLook ? lookTop?.why : top?.why;
  return {
    proposal: pickLook ? 'look' : (top ? 'probe' : null),
    candidate: top
      ? {
        galaxy: top.galaxy,
        system: top.system,
        position: top.position,
        playerId: top.playerId,
        bodyType: top.bodyType,
        ...(name ? { name } : {}),
      }
      : null,
    look: lookTop
      ? {
        galaxy: lookTop.galaxy,
        system: lookTop.system,
        bodies: lookTop.bodies.length,
        ...(lookTop.bodies.length
          ? { positions: [...new Set(lookTop.bodies.map((b) => b.position))].sort((a, b) => a - b) }
          : {}),
        ...(lookTop.why ? { why: lookTop.why } : {}),
        ...(lookTop.recheck ? { recheck: true } : {}),
        ...(lookTop.sweep ? { sweep: true } : {}),
        ...(lookTop.collection ? { collection: true } : {}),
        ...(lookTop.home ? { home: true } : {}),
        ...(lookTop.patrol ? { patrol: true, patrolLeft: patrolLooksLeft } : {}),
      }
      : null,
    remaining: entries.length + looks.length,
    hasSources: hasWorkSources(env),
    ...(!pickLook && top?.strike
      ? { strike: true, ...(top.strikeTier ? { strikeTier: top.strikeTier } : {}) }
      : {}),
    ...(!pickLook && top?.hint ? { probeHint: top.hint } : {}),
    ...(why ? { why } : {}),
  };
}

/**
 * Does the user have ANY Spyglass work source switched on?
 *
 * The Spyglass FAB serves three independent channels, and only the first one
 * involves the watch-list:
 *   - PROBE plan  — watched players (`players`)
 *   - LOOK plan   — Neighbours (`homeHours`) and Patrol (`patrolSystems`)
 *
 * Gating the whole button on `players.length > 0` therefore switched off two
 * features that were fully configured and had nothing to do with the
 * watch-list. This predicate is the shared, honest gate: the orchestrator uses
 * it to decide whether to MOUNT the button and {@link renderSpy} uses it to
 * decide whether to paint the dim "no targets" state, so the two can never
 * disagree again.
 *
 * Config presence, not work presence: with a source on but nothing due right
 * now the button correctly paints "all scanned ✓" instead of vanishing.
 *
 * @param {{ players?: string[], homeHours?: number, patrolSystems?: number }} env
 * @returns {boolean}
 */
export function hasWorkSources(env) {
  return (
    (env.players || []).length > 0 ||
    (env.homeHours ?? 0) > 0 ||
    (env.patrolSystems ?? 0) > 0
  );
}

/**
 * The home-watch nudge's paint — "N strangers moved in next to you and you have
 * not read about it". Pulses, because it is the one Spyglass state that is news
 * rather than work.
 *
 * Its own function (not inlined in {@link renderSpy}) because the orchestrator
 * paints it a second time, straight off the localStorage mirror, before any
 * async data has landed — see `state/spyFabCache.js`. Two call sites, one copy:
 * the optimistic first frame and the reconciled one must be pixel-identical or
 * the button visibly rewrites itself a second after it appears.
 *
 * @param {number} n  Unread arrivals.
 * @returns {Paint}
 */
export const homeReportPaint = (n) => ({
  text: 'Home',
  subtext: `${n} new`,
  hint: 'tap → dashboard',
  bg: BG_SPY_LOOK,
  pulse: true,
});

/**
 * Hold duration (ms) for the long-press "I have seen who moved in" gesture on
 * the Spyglass satellite — the shortcut that retires the home nudge without a
 * trip through the dashboard. Matches the skip hold on the expedition and
 * colony buttons (a deliberate 2 s press, with the shared button's radial
 * charge arc as feedback) so the FAB has ONE hold cadence, not three.
 */
export const HOLD_SEEN_MS = 2000;

/**
 * Pure `(SpyContext, preflight?) → Paint | null` for the idle / candidate /
 * done states. The armed "Send!" state is painted by the orchestrator (it owns
 * the courier step), the same split sendColony uses.
 *
 * **`null` means "there is nothing to show — take the button away"**, and the
 * orchestrator unmounts on it. It used to paint an idle "Reports · all scanned
 * ✓" face instead, which put a permanent button in the FAB stack advertising
 * that it had no work: the stack is scarce, shared space, and a control that
 * cannot do anything should not occupy it. Keeping the verdict HERE (rather
 * than re-deriving it in the orchestrator) means the mount decision and the
 * paint decision cannot disagree.
 *
 * `preflight` is the probe-availability readout (from the fleetdispatch
 * snapshot, when on that page): painting the shortage BEFORE the tap replaces
 * the old flow of discovering it via a failed select().
 *
 * @param {SpyContext} ctx
 * @param {{ have: number, need: number } | null} [preflight]
 * @returns {Paint | null}
 */
export function renderSpy(ctx, preflight) {
  // Nothing configured, or everything configured is up to date: no button.
  if (!ctx.hasSources) return null;
  if (!ctx.proposal) return null;
  // Home watch has unread news and the own-system sweep is finished — the one
  // moment the button points at the dashboard (see deriveSpy). Pulses: somebody
  // moved in next to you and you have not read it yet.
  if (ctx.proposal === 'homeReport') {
    return homeReportPaint(ctx.homeUnread ?? 0);
  }
  // Fresh reports await ingest — the loop's closing step (tap → messages).
  // Calm paint (no pulse): the intel is already yours.
  if (ctx.proposal === 'reports') {
    return {
      text: 'Reports',
      subtext: `${ctx.pendingReports ?? 0} new`,
      hint: 'tap → messages',
      bg: BG_SPY_DONE,
    };
  }
  // Galaxy look — one tap navigates to the system; browsing it refreshes every
  // galaxy-watched body there (passive, the target never sees it).
  if (ctx.proposal === 'look' && ctx.look) {
    const l = ctx.look;
    return {
      text: 'Look',
      // Just the system — how many watched bodies it holds is not worth a
      // glance (the look refreshes them all either way).
      subtext: `[${l.galaxy}:${l.system}]`,
      // Re-look nudge / account sweep: say WHY this look matters (it settles
      // or unlocks a strike verdict) instead of the generic remaining count.
      // The hint NAMES THE FEATURE that queued this look. A bare count (or the
      // old rhetorical 'who moved in?') left the user unable to tell why the
      // button was asking: Neighbours and Patrol both surface as 'Look', and
      // they mean very different things. Recheck/sweep still win — those say
      // something the feature name doesn't. Kept SHORT: the hint is the 0.34em
      // line on a round rim, so anything wordier bleeds outside the button
      // (see shared/button.js labelLines).
      hint: l.recheck
        ? 'moon order? · look now'
        : l.sweep
          ? 'strike? · sweep account'
          : l.collection
            ? 'collection window'
          : l.home
            ? 'neighbours'
            // The count needs no legend: it drops by one per tap, so what it
            // counts is self-evident after the second look.
            : l.patrol
              ? `patrol (${l.patrolLeft ?? 0})`
              : `${ctx.remaining} left`,
      bg: BG_SPY_LOOK,
      // A queued galaxy-look is exactly as actionable as a queued probe scan —
      // the FAB should nudge for it too, not just for 'spy' proposals.
      pulse: true,
    };
  }
  // A 'probe' proposal with no candidate cannot happen (the proposal is derived
  // FROM the candidate), but the plan is data — treat it as nothing to do.
  if (!ctx.candidate) return null;
  const c = ctx.candidate;
  // Line 2 is WHO we're about to scan (the player), not the raw coords — the
  // user reads the target by name; the coords still show on the armed "Send!"
  // confirmation (painted by the orchestrator). Falls back to coords when the
  // name isn't resolved yet. A moon body gets the game's moon picture after
  // it (`subMoon`, drawn by the orchestrator).
  const who = c.name || `[${c.galaxy}:${c.system}:${c.position}]`;
  const subMoon = c.bodyType === 3;
  if (preflight && preflight.have < preflight.need) {
    // Not enough probes on THIS planet for the armed order — say so up front.
    if (preflight.have <= 0) {
      return { text: 'No probes', subtext: who, subMoon, bg: BG_SPY_ERROR };
    }
    return {
      text: ctx.strike ? 'Strike' : 'Spy',
      subtext: who,
      subMoon,
      hint: `${preflight.have}/${preflight.need} probes`,
      bg: ctx.strike ? BG_SPY_STRIKE : BG_SPY_IDLE,
      pulse: true,
    };
  }
  // Strike — a moon-strike candidate: distinct hot paint + a 🎯 so the one
  // deliberate tap that confirms it reads unmistakably. The hint tracks the
  // signal's tier so the claim never outruns the evidence: 'lone' = the
  // classic just-landed signature, 'newest' = the trail points at a parked
  // fleet, 'any' concedes the owner may be around.
  if (ctx.strike) {
    const claim = ctx.strikeTier === 'any'
      ? 'owner around?'
      : ctx.strikeTier === 'newest'
        ? 'parked fleet?'
        : 'fresh landing?';
    return {
      text: 'Strike',
      subtext: `🎯 ${who}`,
      subMoon,
      hint: `${claim} · spy to confirm`,
      bg: BG_SPY_STRIKE,
      pulse: true,
    };
  }
  // Line 3 is the remaining count — "N left" (planets + moons still to scan).
  // `pulse` rides every probe-PROPOSAL paint (this one, strike, the probe
  // shortage above): "there is something to scan" is exactly the state the
  // FAB should nudge about — never Look/done/idle/error/mid-send.
  return {
    text: 'Spy',
    subtext: who,
    subMoon,
    hint: ctx.probeHint === 'hub' ? 'hub window'
      : ctx.probeHint === 'rate' ? 'measure rate'
        : `${ctx.remaining} left`,
    bg: BG_SPY_IDLE,
    pulse: true,
  };
}
