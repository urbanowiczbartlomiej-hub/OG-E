// @ts-check

// AlarmClock producer — the single game-side writer of this universe's
// alarmClock state, and the driver behind both notification kinds.
//
// # What it does
//
// Whenever OGame's event box refreshes (`oge:eventBoxLoaded`, fired by
// `bridges/eventBoxObserver.js`), this module reads `#eventContent` — exactly
// the passive DOM read the badge feature does (see `features/badges.js`),
// no traffic to the game — and hands `sync/alarmClock.syncAlarmClock`:
//
//   - the clustered expedition return-flight WAVES (auto-detected), and
//   - every present fleet leg (`{ id, arrivalAt }`), so the AD-HOC
//     reconcile can drop alarmClock whose row has vanished.
//
// `syncAlarmClock` reconciles the per-universe gist file AND this
// universe's slice of the ntfy.sh queue (one message per future slot),
// for both kinds, in a single read-modify-write. ntfy holds the delayed
// pushes server-side; this module does NOT keep watch after the sync.
//
// # Arm / disarm / cancel
//
// The event-list UI (`./eventList.js`) doesn't touch the gist itself — it
// calls the {@link installAlarmClockProducer} API (`armAdhoc`, `disarmAdhoc`,
// `cancelWave`). Each enqueues a mutation and forces the next debounced
// run, so EVERY gist write goes through this one producer: a single writer
// means the wave and ad-hoc slices can never clobber each other. A
// mutation whose sync fails is re-queued (never silently lost).
//
// # Why it almost never calls the API
//
// We keep the last-synced scan signature (wave return-times + present-leg
// ids/arrivals) in memory and skip the gist round-trip whenever it
// matches. So the gist is only touched when something genuinely changed: a
// send, a re-send, a landing, a fleet recalled — or a user arm/disarm
// (which forces a run regardless). Comfortably inside GitHub's rate budget.
//
// # Triggers
//
//   - `oge:eventBoxLoaded` — the main driver. Dormant only while BOTH
//     kinds are disabled.
//   - alarmClock-setting change — forces one sync so a toggle/token edit
//     reaches ntfy immediately.
//   - arm/disarm/cancel — forces one sync carrying the mutation.
//
// All go through a short debounce so a burst coalesces.
//
// @see ../../domain/waves.js     — wave clustering (pure)
// @see ../../domain/adhoc.js     — ad-hoc reconcile (pure)
// @see ../../sync/alarmClock.js   — gist IO + reconcile + preview mirror
// @see ./eventList.js            — the event-list badge UI (API consumer)

/** @typedef {import('../../domain/waves.js').Wave} Wave */
/** @typedef {import('../../domain/adhoc.js').AdhocAlarmClock} AdhocAlarmClock */
import { extractFleetSaveCandidates } from './fleetSaveScan.js';
import {
  parseFsOffsets, reconcileFleetSaves, detectFsLandings, fsHintOkIds,
  GUARDIAN_SUPPRESS_TTL_SEC,
} from '../../domain/fleetSave.js';
import { denseCoords } from '../../domain/bodies.js';
import { NTFY_MAX_DELAY_SEC } from '../../sync/ntfyReconciler.js';
import { settingsStore } from '../../state/settings.js';
import { galaxyScanConfigStore } from '../../state/galaxyScanConfig.js';
import { alarmClockConfigStore } from '../../state/alarmClockConfig.js';
import { readFleetSaveEntries, writeFleetSaveEntries } from '../../state/fleetSaveSet.js';
import {
  readFleetReminders, readFleetReminderSlot, armFleetReminder, removeFleetReminder,
} from '../../state/fleetReminders.js';
import { writeNtfyHealth } from '../../state/ntfyHealth.js';
import { readFsSendHints } from '../../state/fsSendHints.js';
import { syncAlarmClock, ALARM_CLOCK_NTFY_TOKEN_KEY, isValidNtfyToken } from '../../sync/alarmClock.js';
import { parseUniverseId } from '../../lib/universeId.js';
import { writeFleetReminderRings } from '../../state/fleetReminderRings.js';
import { readWaveArmStatus, writeWaveArmStatus } from '../../state/waveArmStatus.js';
import { debounce } from '../../lib/debounce.js';
import { serverNow } from '../../lib/serverClock.js';
import { logger } from '../../lib/logger.js';
import { safeLS, chromeStore } from '../../lib/storage.js';
import { GAME } from '../../lib/gameDom.js';
import {
  EVENT_BOX_LOADED_EVENT, FLEET_REMINDER_CHANGED_EVENT, ALARM_CLOCK_SYNCED_EVENT,
  ARM_WAVES_EVENT,
} from '../../lib/ogeEvents.js';
import { isFleetdispatchPage } from '../shared/eventBoxGate.js';
import {
  readPending, writePending, pushPending, applyAdhocCmds, applyWaveCmds,
} from './pending.js';
import { addFleetSaveCancel, fleetSaveCancelOffsets } from './fleetSaveCancel.js';
import { addGuardianAck, guardianAckedLandings } from './guardianDismiss.js';

/**
 * Selector for expedition return-flight rows. Identical predicate to the
 * badge feature: own expedition mission (`15`) on its way home
 * (`return-flight="true"`). One such row exists per in-flight
 * expedition, carrying the home-return epoch in `data-arrival-time`.
 */
const RETURN_ROW_SELECTOR = GAME.EXPEDITION_RETURN_ROWS;

/**
 * Debounce window for the sync runner. Long enough to coalesce a burst
 * of event-box refreshes, short enough that a send registers promptly.
 */
const DEBOUNCE_MS = 1500;

/**
 * Self-retry after a failed sync: first delay, doubling per consecutive
 * failure up to the cap. A failed run used to wait for an UNRELATED trigger
 * (reload, event-box refresh, settings edit), so a just-clicked reminder sat
 * in "syncing" indefinitely and never reached ntfy. While the gist client is
 * backing off a rate limit, the retry lands just after the backoff lifts
 * instead (any call before that would throw without touching the network).
 */
const RETRY_MIN_MS = 10_000;
const RETRY_MAX_MS = 5 * 60_000;

/**
 * @typedef {import('../../domain/waves.js').ReturnEntry} ReturnEntry
 */

/**
 * Extract expedition return-flights from a DOM root. Pure-ish: reads the
 * DOM but holds no state and returns a fresh array, so it can be unit
 * tested against a happy-dom fixture (see the matching test).
 *
 *   - `id` — the `eventRow-<n>` id. THE wave member key: stable for the
 *     leg's whole life, so a member survives a mid-flight return-time
 *     change (see `domain/waves.js`).
 *   - `returnAt` — `data-arrival-time` parsed as an integer (epoch s).
 *     An attribute of the member, never its identity.
 *   - `origin` — `.coordsOrigin` text with brackets/whitespace stripped
 *     to a dense `"g:s:p"` (matches the coord normalisation badges uses).
 *
 * @param {ParentNode} [root=document]
 * @returns {ReturnEntry[]}
 */
export const extractReturnEntries = (root = document) => {
  /** @type {ReturnEntry[]} */
  const out = [];
  for (const row of root.querySelectorAll(RETURN_ROW_SELECTOR)) {
    const arrivalAttr = row.getAttribute('data-arrival-time');
    const returnAt = arrivalAttr ? parseInt(arrivalAttr, 10) : NaN;
    const origin = denseCoords(row.querySelector(GAME.COORDS_ORIGIN)?.textContent);
    out.push({ id: /** @type {HTMLElement} */ (row).id, returnAt, origin });
  }
  return out;
};

/**
 * Selector for every fleet leg currently in the event list — one
 * `<tr class="eventFleet" id="eventRow-<n>">` per in-flight leg (any
 * mission, any direction). The `eventRow-` id prefix is the stable
 * per-leg identity ad-hoc alarmClock key on; `data-arrival-time` is the
 * leg's arrival epoch.
 */
const PRESENT_ROW_SELECTOR = GAME.EVENT_FLEET_ROWS;

/**
 * Extract every present fleet leg as `{ id, arrivalAt }` — the
 * authoritative "what exists right now" set the ad-hoc reconcile matches
 * armed alarmClock against (vanished ⇒ the alarmClock is dropped). Pure-ish
 * DOM read, same passive style as {@link extractReturnEntries}.
 *
 * @param {ParentNode} [root=document]
 * @returns {import('../../domain/adhoc.js').PresentFleet[]}
 */
export const extractPresentFleets = (root = document) => {
  /** @type {import('../../domain/adhoc.js').PresentFleet[]} */
  const out = [];
  for (const row of root.querySelectorAll(PRESENT_ROW_SELECTOR)) {
    const id = /** @type {HTMLElement} */ (row).id;
    const arrivalAttr = row.getAttribute('data-arrival-time');
    const arrivalAt = arrivalAttr ? parseInt(arrivalAttr, 10) : NaN;
    if (id && Number.isFinite(arrivalAt)) out.push({ id, arrivalAt });
  }
  return out;
};

/**
 * Compact signature of one scan — the wave-candidate return-times, the
 * present fleet legs (id + arrival), and the ids of fleet-saves whose
 * earliest alarmClock slot has entered ntfy's 3-day schedulable window. Two
 * scans with the same signature need no gist round-trip (the reconcile
 * would be a no-op).
 *
 * The wave half is the raw return rows (`id:returnAt`), not clusters:
 * membership is keyed on the row id, and a member's return time CAN change
 * in flight (the expedition return-speed outcome), which must trigger a
 * sync so the wave's observed fields refresh. The present half (`id:arrivalAt` per leg) makes a
 * fleet appearing / landing / being recalled — which moves the ad-hoc
 * cleanup — trigger a sync too. The fleet-save half (`capReadyIds`) is the
 * ONE term that depends on wall-clock `now`: a save first seen more than 3
 * days out has every slot filtered by ntfy's cap, and its row's id+arrival
 * never change as time passes — so without this the no-op short-circuit
 * would skip the very sync that finally schedules it once it crosses into
 * range. Each id flips into the set exactly once (it never leaves), so this
 * adds at most one extra sync per fleet-save. All three halves are sorted
 * so DOM ordering noise doesn't produce a spurious mismatch.
 *
 * @param {ReturnEntry[]} returns  Every expedition return row observed now.
 * @param {import('../../domain/adhoc.js').PresentFleet[]} present
 * @param {string[]} [capReadyIds]  FS ids now inside the 3-day window.
 * @returns {string}
 */
export const signatureOf = (returns, present, capReadyIds = []) =>
  JSON.stringify({
    w: returns.map((e) => `${e.id}:${e.returnAt}`).sort(),
    p: present.map((f) => `${f.id}:${f.arrivalAt}`).sort(),
    f: [...capReadyIds].sort(),
  });

/**
 * Ids of fleet-save candidates whose EARLIEST alarmClock slot
 * (`arrivalAt + min(offset)`) is at most {@link NTFY_MAX_DELAY_SEC} ahead of
 * `now` — i.e. close enough that ntfy will accept its `X-Delay`. Folded into
 * {@link signatureOf} so a long fleet-save first detected beyond the cap (all
 * its slots dropped at queue time) re-syncs the moment it becomes
 * schedulable, instead of staying badge-only with no push ever queued.
 *
 * @param {import('../../domain/fleetSave.js').FleetSaveCandidate[]} fsCandidates
 * @param {number[]} offsetsSec  Parsed FS offsets, sorted ascending.
 * @param {number} now           Epoch SECONDS.
 * @returns {string[]}
 */
export const fsCapReadyIds = (fsCandidates, offsetsSec, now) => {
  const earliestOffset = offsetsSec.length ? offsetsSec[0] : 0;
  const horizon = now + NTFY_MAX_DELAY_SEC;
  return fsCandidates
    .filter((c) => Number.isFinite(c.arrivalAt) && c.arrivalAt + earliestOffset <= horizon)
    .map((c) => c.id);
};

/** localStorage key for the persisted last-successful scan signature. */
const sigKeyFor = (/** @type {string} */ universeId) => `oge_alarmClockSig_${universeId}`;

/**
 * Arm the fleet-reminder store for each detected landing (event-time LWW —
 * a repeat arm of the same landing is a no-op, and a landing older than the
 * user's dismiss loses; see `state/fleetReminders.js`). When anything actually
 * changed, announce it: same-page surfaces (guardian button, fleet1 chip)
 * repaint at once and the sync scheduler arms an upload of the FR slot.
 * `fromProducer` lets our own listener skip the echo (see the listener note).
 *
 * @param {import('../../domain/fleetSave.js').LandedFleetSave[]} landings
 * @returns {void}
 */
const armLandings = (landings) => {
  let changed = false;
  for (const l of landings) {
    if (armFleetReminder(l.bodyKey, l.landedAt)) changed = true;
  }
  if (changed) {
    document.dispatchEvent(
      new CustomEvent(FLEET_REMINDER_CHANGED_EVENT, { detail: { fromProducer: true } }),
    );
  }
};

/**
 * The producer's public handle: a dispose fn plus the event-list actions.
 * Each action persists its intent to localStorage (reload-safe, see
 * `./pending.js`) and forces the next sync.
 *
 * @typedef {object} AlarmClockProducer
 * @property {() => void} dispose
 * @property {(entry: AdhocAlarmClock) => void} armAdhoc    Arm (or re-arm) a fleet leg.
 * @property {(id: string) => void} disarmAdhoc           Cancel an armed leg.
 * @property {(waveId: string) => void} cancelWave        Tombstone an expedition wave.
 * @property {(waveId: string) => void} armWave           Set one wave's reminders (lifts a tombstone).
 * @property {(id: string, offsets: number[], expiresAt: number) => void} cancelFsSlot
 *   Suppress the given fleet-save offsets for `id` until `expiresAt` (epoch s).
 * @property {(bodyKey: string) => void} guardianDismiss
 *   Clear a body's fleet reminder (synced tombstone) + sweep its guardian push.
 * @property {(bodyKey: string) => void} guardianAck  Snooze a body's guardian push
 *   by the interval (the player tapped "I'm on it").
 * @property {string} universeId  This producer's universe id (for consumers).
 */

/** Idempotency sentinel — holds the producer handle while installed. */
/** @type {AlarmClockProducer | null} */
let installed = null;

/**
 * Install the alarmClock producer. Idempotent — a second call while
 * installed returns the existing handle.
 *
 * @param {{ onSynced?: () => void }} [opts]  `onSynced` is called after every
 *   run (success or failure) — a reliable same-tab signal for the event-list
 *   UI to re-read the freshly-written mirror, instead of depending on
 *   `chrome.storage.onChanged` firing in the writer's own context.
 * @returns {AlarmClockProducer}
 */
export const installAlarmClockProducer = (opts = {}) => {
  if (installed) return installed;
  const onSynced = opts.onSynced;

  const universeId = parseUniverseId(location.host);

  // Last scan signature we successfully synced — PERSISTED in localStorage
  // (per universe) so a reload whose event list is unchanged skips the
  // whole gist + ntfy round-trip. OGame reloads on every click, so without
  // this every click would re-sync. A failed sync never advances it, so
  // the next load retries; the pending queue + settings edits force a run
  // regardless.
  let lastSig = safeLS.get(sigKeyFor(universeId)) || '';
  // Forces the next run past the signature short-circuit (settings edits;
  // a queued user action is detected separately, below).
  let pendingForce = false;
  // Coarse in-flight guard. `doRun()` has several awaits (read state → poll
  // ntfy → reconcile → PATCH the per-universe alarmClock gist file); two
  // overlapping runs would both read+PATCH that file, last-write-wins, silently
  // dropping one run's notifyState / landed-FS / ad-hoc bookkeeping. So
  // serialize via the `run` wrapper below: while a run is in flight, remember a
  // trigger arrived and re-run once for the whole burst. Mirrors the
  // scheduler's `inFlight` lock (sync/scheduler.js). The guard lives OUTSIDE
  // `doRun` so it fires before `doRun` reads `pendingForce` — an overlapped
  // force intent therefore survives for the queued re-run.
  let running = false;
  let rerunQueued = false;
  // Presence gate. ToolDev toleration is conditional on NEVER reading the game
  // while the player is away. When the tab is hidden we skip the entire run (no
  // event-list read, no ntfy reconcile) and remember to reconcile ONCE on
  // return. `document.hidden` covers tab-switch, minimise, and — crucial on
  // mobile — app-switch / screen-lock.
  let pendingVisible = false;
  // Event-list authoritativeness gate. On fleetdispatch OGame fetches the
  // event list via a LATE XHR (the whole reason bridges/eventBoxObserver.js
  // exists) — a run before it lands reads an EMPTY `#eventContent`, and the
  // ad-hoc / fleet-save / wave reconciles all treat "absent" as "gone":
  // `reconcileAdhoc(prev, [])` permanently drops every armed entry (the exact
  // misuse domain/adhoc.js's header forbids). That was the "armed ad-hoc
  // vanishes after the next reload" loss: the arm reached the gist fine, and
  // the FOLLOWING load's initial run swept it against a not-yet-loaded box.
  // Off fleetdispatch the event list is server-rendered inline, so it is
  // authoritative from the start. No time-based fallback here on purpose —
  // a wrong "ready" wouldn't just disable a button, it would destroy state;
  // if the XHR never lands, the run simply waits for the next page view
  // (the pending journal keeps user intents durable meanwhile).
  let eventListLoaded = !isFleetdispatchPage();
  // Self-retry after a failed sync (see RETRY_MIN_MS). One timer at a time.
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null;
  let retryDelayMs = RETRY_MIN_MS;
  const scheduleRetry = () => {
    if (retryTimer !== null) return;
    // The reminders no longer touch GitHub (the ntfy queue is the state), so a
    // gist rate-limit backoff must not delay them — plain exponential retry.
    const delay = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (installed) { pendingForce = true; void run(); }
    }, delay);
  };
  const clearRetry = () => {
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
  };
  /**
   * A "Set ntfy" round did not reach ntfy. The command stays queued (the
   * self-retry keeps trying), but the button is told at once so the player
   * can see it and tap again instead of watching "Wait..." forever.
   *
   * @param {string} error
   * @param {number} now
   */
  const reportArmFailure = (error, now) => {
    const prev = readWaveArmStatus();
    writeWaveArmStatus({ ...prev, armable: Math.max(prev.armable, 1), error, at: now });
    document.dispatchEvent(new CustomEvent(ALARM_CLOCK_SYNCED_EVENT));
  };

  const doRun = async () => {
    const forceSettings = pendingForce;
    pendingForce = false;

    // Snapshot the persisted intent queue. Its length lets us clear ONLY
    // what we drained after a successful sync — anything the user clicks
    // during the await stays queued for the next run.
    const pending = readPending(universeId);
    const force = forceSettings || pending.length > 0;

    const s = settingsStore.get();
    // Fleet-save knobs are per-universe — read from the galaxyScanConfig store.
    // The wave enable + schedule are per-universe too — read from the
    // alarmClockConfig store. Only the master switch + token stay in Settings.
    const g = galaxyScanConfigStore.get();
    // Wave/ad-hoc config (incl. message templates) is per-universe — read from
    // the alarmClockConfig store. Fleet-save knobs are also per-universe and read
    // straight from `g`.
    const eff = alarmClockConfigStore.get();
    const config = {
      masterEnabled: s.alarmClockMasterEnabled,
      fsEnabled: g.fsEnabled,
      fsThreshold: g.fsThreshold,
      fsOffsets: g.fsOffsets,
      fsMinFlightSec: g.fsMinFlightSec,
      guardianEnabled: g.guardianEnabled,
      guardianIntervalSec: g.guardianIntervalMin * 60,
      ntfyToken: s.alarmClockNtfyToken,
      schedule: eff.alarmClockSchedule,
      adhocSchedule: eff.adhocSchedule,
      templates: eff.templates,
    };

    // Refresh the dashboard's push-topic mirror on EVERY run, BEFORE the gates
    // below. The dashboard derives its topic from this mirror alone, and the
    // full sync (which also mirrors it) is skipped when the event list is
    // unchanged — so without this an ordinary reload leaves the dashboard
    // showing "no token set" even though alarmClock are configured and pushes
    // are live. Decoupled from cloud sync too (no gist token needed).
    if (isValidNtfyToken(config.ntfyToken)) {
      void chromeStore.set(ALARM_CLOCK_NTFY_TOKEN_KEY, config.ntfyToken);
    }

    // Dormant unless the master switch is on — or something forces a push (a
    // settings toggle we must act on, e.g. the master just went off and we
    // must sweep, or a queued user action). Ad-hoc alarmClock are always on, so
    // the master switch alone makes the section active.
    const anyActive = config.masterEnabled;
    if (!anyActive && !force) return;

    // Event-list authoritativeness (see the gate's declaration): never
    // reconcile against a `#eventContent` that hasn't been populated yet — an
    // empty read here is "unknown", not "no fleets", and acting on it destroys
    // armed state. The DOM probe covers a late install that missed the XHR
    // event. Preserve the force intent for the run the loaded event triggers.
    if (!eventListLoaded && !document.querySelector(GAME.EVENT_CONTENT)) {
      if (forceSettings) pendingForce = true;
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const returns = extractReturnEntries();
    const present = extractPresentFleets();

    // Fleet-save CANDIDATES: every own leg with its ship count. The ship +
    // flight-time gates and the lock live in `reconcileFleetSaves` (run twice:
    // the token-free LOCAL pre-pass below, then again inside syncAlarmClock
    // against the gist's set). We extract them
    // AHEAD of the signature gate only so the signature can carry each
    // save's 3-day-cap readiness (`fsCapReadyIds`): a brand-new save first
    // seen beyond the cap has all its slots filtered, and nothing else about
    // its row moves the signature as it nears, so without this it would stay
    // badge-only forever. A threshold/offset/min-flight edit still forces a
    // run via the settings subscriber.
    const fleetSaveCandidates = extractFleetSaveCandidates();
    const fsOn = config.masterEnabled !== false && Boolean(config.fsEnabled);
    const capReadyIds = fsOn
      ? fsCapReadyIds(fleetSaveCandidates, parseFsOffsets(config.fsOffsets ?? ''), now)
      : [];

    const sig = signatureOf(returns, present, capReadyIds);
    if (sig === lastSig && !force) return;

    const adhocCmds = pending.filter((c) => c.kind === 'arm' || c.kind === 'disarm');
    const waveCmds = pending.filter((c) => c.kind === 'cancelWave' || c.kind === 'armWave' || c.kind === 'resendWave');
    const armAll = pending.some((c) => c.kind === 'armAllWaves');
    const adhocMutate = adhocCmds.length
      ? (/** @type {AdhocAlarmClock[]} */ entries) => applyAdhocCmds(entries, adhocCmds)
      : undefined;
    const waveMutate = waveCmds.length
      ? (/** @type {Wave[]} */ waves) => applyWaveCmds(waves, waveCmds, now)
      : undefined;

    // Durable per-slot FS cancellations (self-expiring; survives re-detection
    // of the still-in-flight fleet, unlike the once-drained pending queue).
    const fsCancelById = fleetSaveCancelOffsets(universeId, now);
    const guardianAcked = guardianAckedLandings(universeId, now);

    // ── LOCAL pre-pass (no gist, no token) ─────────────────────────────
    // Classify + publish the FS set and detect landings from purely local
    // state, BEFORE the cloud round-trip — so the badges, the event-list FS
    // badge and the fleet reminder all work with no gist token, and stay
    // correct through a failed sync. The send hints rescue a leg first
    // observed late (its remaining time under-reads its true duration).
    // A successful sync below then overwrites the entries with the
    // gist-reconciled set (which can carry locks made on another device).
    const minFlightOkIds = fsHintOkIds(
      fleetSaveCandidates, readFsSendHints(now), config.fsMinFlightSec ?? 0,
    );
    /** @type {import('../../domain/fleetSave.js').FleetSaveAlarmClock[]} */
    let localFs = [];
    if (fsOn) {
      const localPrev = readFleetSaveEntries();
      localFs = reconcileFleetSaves(localPrev, fleetSaveCandidates, {
        threshold: config.fsThreshold ?? 0,
        offsetsSec: parseFsOffsets(config.fsOffsets ?? ''),
        minFlightSec: config.fsMinFlightSec ?? 0,
        now,
        cancelledById: fsCancelById,
        minFlightOkIds,
      });
      // Judged on the SERVER clock: `arrivalAt` is a server epoch, and OGame
      // drops the row when ITS clock reaches it. On the OS clock a lagging PC
      // would see a landed one-way save vanish "before" its arrival and lose it.
      armLandings(detectFsLandings(
        localPrev, fleetSaveCandidates, Math.floor(serverNow() / 1000),
      ));
    }
    // `fsOn` gates the published set so a disabled FS leaves no stale markers.
    writeFleetSaveEntries(localFs);

    // Bail if a dispose landed after the debounce already fired but before we
    // reach the network round-trip. Guards against a stale run PATCHing the
    // per-universe gist post-teardown (and, after re-install, racing the new
    // producer for the same file — the last-write-wins loss the lock forbids).
    if (!installed) return;
    try {
      const res = await syncAlarmClock(
        config,
        {
          waveReturns: returns, present, adhocMutate, waveMutate, armAll,
          fleetSaveCandidates, fsCancelById, localFleetSave: localFs,
          guardianAcked, fleetReminders: readFleetReminders(),
          fleetReminderCleared: Object.fromEntries(
            Object.entries(readFleetReminderSlot().marks)
              .filter(([, e]) => !e.on).map(([bodyKey, e]) => [bodyKey, e.ts]),
          ),
        },
        now, universeId,
      );
      // A dispose can land WHILE syncAlarmClock's read→poll-ntfy→PATCH-gist
      // round-trip is in flight. Abort the post-teardown continuation before it
      // persists lastSig / rewrites the fleet-save set, so a stale run leaves
      // no trace after dispose (and can't clobber a re-installed producer's
      // state).
      if (!installed) return;
      if (res.ok) {
        // What ntfy would NOT take this round, for the in-game notice. Written
        // on EVERY successful sync — an empty map clears a stale alarm, so a
        // transient failure heals by itself instead of nagging.
        writeNtfyHealth(res.failedKinds ?? {}, now);
        // When each landed-fleet reminder rings — the Fleet reminder button
        // shows it. Written before the event below, which repaints the button.
        writeFleetReminderRings({ phone: true, rings: res.guardianRings ?? {} });
        // What the expedition button needs for "Set ntfy". A wave whose posts
        // failed stays armed (the next sync re-posts it), but the tap reports
        // the failure so the player can tap again.
        writeWaveArmStatus({
          armable: res.armableWaves ?? 0,
          phone: config.masterEnabled !== false,
          error: res.failedKinds?.wave ?? '',
          at: now,
          seenIds: returns.map((r) => r.id),
        });
        document.dispatchEvent(new CustomEvent(ALARM_CLOCK_SYNCED_EVENT));
        lastSig = sig;
        safeLS.set(sigKeyFor(universeId), sig);
        // Adopt the gist-reconciled FS set (a superset of the local pre-pass
        // when another device contributed locks) and arm any landing only the
        // gist's lineage knew about — e.g. an FS sent and locked on another
        // device that landed while this one was closed. Both are idempotent
        // against what the pre-pass already did.
        if (fsOn) {
          writeFleetSaveEntries(res.fleetSave ?? []);
          armLandings(res.landings ?? []);
        }
        // Drop the commands we applied; keep any the user queued meanwhile.
        writePending(universeId, readPending(universeId).slice(pending.length));
        retryDelayMs = RETRY_MIN_MS;
        clearRetry();
      } else {
        // Leave the pending queue intact and re-try. `no-ntfy-token` (no ntfy
        // token configured) is permanent until the player sets one — the
        // settings subscriber forces that run, so no timer for it.
        pendingForce = true;
        if (res.reason === 'no-ntfy-token') {
          // No channel to the phone at all — the button must say so, not
          // promise a ring that cannot come.
          writeFleetReminderRings({ phone: false, rings: {} });
          writeWaveArmStatus({ armable: 0, phone: false, error: '', at: now, seenIds: returns.map((r) => r.id) });
          document.dispatchEvent(new CustomEvent(ALARM_CLOCK_SYNCED_EVENT));
        }
        if (res.reason !== 'no-ntfy-token') {
          logger.warn(`alarmClock: sync not applied (${res.reason ?? 'unknown'}), will retry`);
          if (armAll) reportArmFailure(res.reason ?? 'sync failed', now);
          scheduleRetry();
        }
      }
    } catch (err) {
      // Network / gist error — keep pending, retry on our own timer (never
      // wait on an unrelated trigger; see RETRY_MIN_MS).
      pendingForce = true;
      logger.warn('alarmClock: sync failed, will retry', err);
      if (armAll) reportArmFailure(err instanceof Error ? err.message : String(err), now);
      scheduleRetry();
    } finally {
      // Tell the UI to re-read the (possibly just-written) mirror — reliable
      // in-tab signal, independent of chrome.storage.onChanged.
      if (onSynced) onSynced();
    }
  };

  // Serializing wrapper around `doRun` (see the `running`/`rerunQueued` note
  // above). At most one `doRun` is ever in flight; a trigger that lands during
  // a run is coalesced and drained once when the run finishes.
  const run = async () => {
    // Away from the tab → do nothing (no game read, no ntfy). Reconcile on return.
    if (document.hidden) { pendingVisible = true; return; }
    if (running) { rerunQueued = true; return; }
    running = true;
    try {
      await doRun();
    } finally {
      running = false;
      // Drain a coalesced mid-run trigger so its intent (a queued command /
      // forced settings edit) is acted on. Re-arms the debounce, so a burst
      // still collapses to a single extra run rather than spinning.
      if (rerunQueued) { rerunQueued = false; scheduleRun(); }
    }
  };

  // Guard on the install sentinel: lib/debounce.js is deliberately cancel-less,
  // so a dispose landing inside the 1.5s window can't cancel a pending fire.
  // Without this bail the debounced body would run() a full post-teardown gist
  // round-trip; worse, after dispose→re-install it would PATCH the same
  // per-universe file as the new producer, defeating the single-writer lock.
  const scheduleRun = debounce(() => { if (installed) void run(); }, DEBOUNCE_MS);

  const force = () => { pendingForce = true; scheduleRun(); };

  // User-command variant of `force`: runs IMMEDIATELY instead of arming the
  // 1.5 s debounce. The debounce exists to coalesce event-box refresh bursts;
  // a tap is a single deliberate act, and on OGame — which reloads on nearly
  // every click — those 1.5 s were routinely fatal: the navigation tore the
  // JS down before the sync started, deferring the ntfy publish/DELETE to the
  // next load's reconcile (and, for a cancel minutes before its fire time,
  // often past the point of no return — "gone from the UI, still fired on
  // ntfy"). The journal/durable records still cover a mid-sync kill; this
  // just stops the wait from being the thing that kills it. `run()` itself
  // serializes overlapping calls, so a double-tap coalesces safely.
  const forceNow = () => { pendingForce = true; void run(); };

  /** @param {AdhocAlarmClock} entry */
  const armAdhoc = (entry) => { pushPending(universeId, { kind: 'arm', entry }); forceNow(); };
  /** @param {string} id */
  const disarmAdhoc = (id) => { pushPending(universeId, { kind: 'disarm', id }); forceNow(); };
  /** @param {string} waveId */
  const cancelWave = (waveId) => { pushPending(universeId, { kind: 'cancelWave', waveId }); forceNow(); };
  /** @param {string} waveId */
  const armWave = (waveId) => { pushPending(universeId, { kind: 'armWave', waveId }); forceNow(); };
  // The expedition button's "Set ntfy" (ARM_WAVES_EVENT): arm every wave in
  // flight that has no reminders yet. A user tap → the immediate path.
  const onArmWaves = () => { pushPending(universeId, { kind: 'armAllWaves' }); forceNow(); };
  document.addEventListener(ARM_WAVES_EVENT, onArmWaves);
  /** @param {string} id @param {number[]} offsets @param {number} expiresAt */
  const cancelFsSlot = (id, offsets, expiresAt) => {
    addFleetSaveCancel(universeId, id, offsets, expiresAt, Math.floor(Date.now() / 1000));
    forceNow();
  };
  /** @param {string} bodyKey */
  const guardianDismiss = (bodyKey) => {
    // Clearing the reminder IS the dismissal: the tombstone lives in the
    // synced FR store, so it propagates to other devices instead of hiding in
    // a local suppression record. The forced sync then sweeps the body's
    // escalation push — it is no longer a live guardian entry. A user tap, so
    // it takes the immediate path (see forceNow) — a post-tap navigation must
    // not kill it.
    removeFleetReminder(bodyKey, Math.floor(Date.now() / 1000));
    document.dispatchEvent(
      new CustomEvent(FLEET_REMINDER_CHANGED_EVENT, { detail: { fromProducer: true } }),
    );
    forceNow();
  };
  /** @param {string} bodyKey */
  const guardianAck = (bodyKey) => {
    const now = Math.floor(Date.now() / 1000);
    addGuardianAck(universeId, bodyKey, now, now + GUARDIAN_SUPPRESS_TTL_SEC, now);
    forceNow();
  };

  const onEventBox = () => {
    // The eventlist XHR landed — from here on `#eventContent` is authoritative
    // for this page view (see the eventListLoaded gate).
    eventListLoaded = true;
    scheduleRun();
  };
  document.addEventListener(EVENT_BOX_LOADED_EVENT, onEventBox);

  // A fleet reminder toggled elsewhere (the fleet1 chip) must reach ntfy at
  // once — schedule its guardian push, or sweep it on un-toggle. Force a run
  // past the signature short-circuit: reminders aren't part of the scan
  // signature, so an ordinary debounced run could no-op them away. A user
  // tap, so it takes the immediate path (see forceNow) — a post-tap
  // navigation must not kill it. SKIP the events this producer dispatched
  // itself (landing arms, the dismiss command) — those runs already carried
  // the change to ntfy, and reacting again would add a pointless gist+ntfy
  // round-trip per landing.
  const onFleetReminderChanged = (/** @type {Event} */ e) => {
    if (/** @type {CustomEvent} */ (e).detail?.fromProducer) return;
    forceNow();
  };
  document.addEventListener(FLEET_REMINDER_CHANGED_EVENT, onFleetReminderChanged);

  // Reconcile once when the player returns to the tab — drains the run that
  // bailed while hidden (see `run`). While hidden, nothing here touches the game.
  const onVisibility = () => {
    if (!document.hidden && pendingVisible) { pendingVisible = false; scheduleRun(); }
  };
  document.addEventListener('visibilitychange', onVisibility);

  // Force a push on any alarmClock-setting change so master/token edits in
  // the in-game Settings panel propagate immediately. The wave enable +
  // schedule live in the per-universe alarmClockConfig store — watched below.
  /** @param {ReturnType<typeof settingsStore.get>} s */
  const pickAlarmClockSig = (s) =>
    JSON.stringify({
      m: s.alarmClockMasterEnabled, t: s.alarmClockNtfyToken,
    });
  let prevAlarmClockSig = pickAlarmClockSig(settingsStore.get());
  const unsubConfig = settingsStore.subscribe((next) => {
    const sig = pickAlarmClockSig(next);
    if (sig === prevAlarmClockSig) return;
    prevAlarmClockSig = sig;
    force();
  });

  // The wave enable + schedule + templates are per-universe — watch the
  // alarmClockConfig store (including its async hydrate) so a dashboard edit to
  // any of them propagates without a reload.
  /** @param {ReturnType<typeof alarmClockConfigStore.get>} r */
  const pickAlarmClockConfigSig = (r) =>
    JSON.stringify({ s: r.alarmClockSchedule, t: r.templates });
  let prevAlarmClockConfigSig = pickAlarmClockConfigSig(alarmClockConfigStore.get());
  const unsubAlarmClockConfig = alarmClockConfigStore.subscribe((next) => {
    const sig = pickAlarmClockConfigSig(next);
    if (sig === prevAlarmClockConfigSig) return;
    prevAlarmClockConfigSig = sig;
    force();
  });

  // The fleet-save knobs are per-universe, so they live in the galaxyScanConfig
  // store (B3) — watch it too, including the async hydrate that swaps the
  // initial default for the persisted/synced config, so a dashboard edit to a
  // threshold/offset propagates without a reload.
  /** @param {ReturnType<typeof galaxyScanConfigStore.get>} g */
  const pickFsSig = (g) =>
    JSON.stringify({
      f: g.fsEnabled, ft: g.fsThreshold, fo: g.fsOffsets, fm: g.fsMinFlightSec,
      ge: g.guardianEnabled, gi: g.guardianIntervalMin,
    });
  let prevFsSig = pickFsSig(galaxyScanConfigStore.get());
  const unsubScanConfig = galaxyScanConfigStore.subscribe((next) => {
    const sig = pickFsSig(next);
    if (sig === prevFsSig) return;
    prevFsSig = sig;
    force();
  });

  // Initial pass: the event box may already be populated when we install,
  // and a reload may have left a pending intent to finish.
  scheduleRun();

  installed = {
    dispose: () => {
      document.removeEventListener(EVENT_BOX_LOADED_EVENT, onEventBox);
      document.removeEventListener(ARM_WAVES_EVENT, onArmWaves);
      document.removeEventListener(FLEET_REMINDER_CHANGED_EVENT, onFleetReminderChanged);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubConfig();
      unsubScanConfig();
      unsubAlarmClockConfig();
      clearRetry();
      installed = null;
    },
    armAdhoc,
    disarmAdhoc,
    cancelWave,
    armWave,
    cancelFsSlot,
    guardianDismiss,
    guardianAck,
    universeId,
  };
  return installed;
};

/**
 * Test-only reset for the module-scope install sentinel.
 *
 * @returns {void}
 */
export const _resetAlarmClockProducerForTest = () => {
  if (installed) installed.dispose();
  installed = null;
};
