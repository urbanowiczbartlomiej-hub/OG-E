// @ts-check

// ntfy.sh queue reconciler. The only piece of OG-E that actually
// talks to ntfy.sh — everything upstream just hands us a wave + topic +
// token. There is no `wrangler`-deployed Worker any more; ntfy.sh's own
// queue is the cron.
//
// # Why "reconciler", not "scheduler"
//
// This module is NOT a timer-based scheduler (that's `sync/scheduler.js`,
// which owns debounces + the in-flight lock). It is a STATELESS reconciler:
// each pass polls ntfy's server-side scheduled queue and converges it to
// exactly one message per future slot of every live wave (see "The queue is
// the source of truth" below). The delay/cron lives entirely in ntfy's
// `X-Delay` queue; we just diff desired-vs-actual and post/cancel the
// difference. The name was changed from `ntfyScheduler` so it stops
// inviting the "two schedulers — merge them?" question (the answer is no;
// they share no mechanism).
//
// # How scheduling works on ntfy
//
// `POST https://ntfy.sh/<topic>` with the `X-Delay` header schedules the
// message for future delivery. The header accepts a Unix timestamp (or
// duration/natural-language; we always send an epoch second). ntfy holds
// the message in its server-side queue and pushes it at the scheduled
// moment, regardless of whether anyone is "watching". The publish
// response is JSON containing `id` — that's the cancellation handle:
// `DELETE https://ntfy.sh/<topic>/<id>` removes a scheduled message
// before delivery (no-op if it already fired or never existed).
//
// Hard constraints (from ntfy docs):
//   - minimum delay  10 seconds
//   - maximum delay  3 days
//
// The number of pushes per wave and their spacing come from the player's
// free-form schedule setting (parsed by `offsetsForSchedule`); the default
// is four messages over an hour (`0m, 10m, 30m, 60m`). The setting resolves
// to a list of offsets in seconds from the wave's locked base time
// (`baseAt`); slot i fires at `baseAt + offsetsSec[i]`.
//
// # The queue is the source of truth — {@link reconcileWaveQueue}
//
// We do NOT blindly POST six messages and trust a separate gist write to
// remember their ids. On mobile, *sending a fleet reloads the game page*,
// which tears the content script down mid-flight — so a "POST six, then
// write the ids to the gist" sequence routinely lost the gist write after
// only some POSTs had landed. The result was stacked partial schedules
// (7×, 5×, 3× …) and orphaned messages with no stored id to cancel.
//
// Instead, scheduling is an *idempotent reconciliation* against ntfy's own
// scheduled queue, which is durable and pollable. Each pass:
//
//   1. Polls the queue and keeps only THIS universe's messages (matched by
//      the `[universeId] …` title — never touches other servers' topics).
//   2. Posts only the future slots that are MISSING from the queue.
//   3. Cancels any of this universe's future messages that belong to NO
//      live wave (landed, dismissed, lost-write partials, base drift).
//
// A page reload is now harmless: the next load re-polls and converges to
// exactly one message per future slot of every live wave. There is no
// "immediate fire" path — past/too-soon slots are simply left alone; while
// a wave is landing the player is by definition in-game and needs no nudge.
//
// # No backoff (by design)
//
// Unlike the gist client (`sync/gist.js`, which retries with exponential
// backoff on a 429/5xx), the ntfy publish path has NO retry or backoff. It
// doesn't need one: scheduling is the idempotent reconciliation above, so a
// failed/aborted pass simply leaves the queue as-is and the NEXT reconcile
// re-converges. A non-2xx POST throws (caller surfaces the error); a 2xx
// with no readable `id` is logged via `lib/logger` and throws too — the
// message scheduled but we lost its cancellation handle, and the next
// reconcile re-discovers it by title (keep if it still matches a live slot,
// cancel otherwise). The reconcile loop IS the recovery mechanism.
//
// # Authentication
//
// ntfy.sh's free / Pro plans rate-limit anonymous publishers per IP, and a
// burst send fires several POSTs in quick succession — easily enough to
// trip the anonymous budget. That's why we make the user paste a personal
// access token: with it the per-IP budget no longer applies — the rate
// limit is per account. The token
// is mirrored from chrome.storage by the histogram tab and passed in
// here as a parameter; this module never reads storage directly.

import { parseDurationList, humanizeOffset, humanizeArrivalOffset } from '../domain/duration.js';
import { clockHHMM } from '../domain/clockFormat.js';
import {
  renderTemplate,
  iconFileFor,
  splitLabel,
  legDirection,
  defaultAlarmClockTemplates,
} from '../domain/alarmClockTemplates.js';
import { logger } from '../lib/logger.js';

/* global fetch */

/**
 * Why every ntfy request sends `X-Priority` explicitly.
 *
 * Browsers now attach the HTTP-level `Priority` request header (RFC 9218:
 * `Priority: i`, `u=4`, …) to fetches on their own — seen live on Firefox
 * Nightly 163, desktop and Android, 2026-11-28. ntfy reads ITS OWN priority
 * parameter from the headers `X-Priority`, `Priority`, `Prio`, `P` (in that
 * order, before the query string), so it took the browser's `i` for a
 * message priority / subscribe filter and refused every request with 400
 * "invalid priority parameter" (code 40007) — the queue poll failed first, so
 * no reminder could be scheduled at all. Sending `X-Priority` ourselves wins
 * that lookup on every request. ntfy answers preflights with
 * `Access-Control-Allow-Headers: *`, which covers it.
 */
/** Poll filter matching every priority, so the poll still returns the whole queue. */
const POLL_ALL_PRIORITIES = '1,2,3,4,5';

/**
 * Return the `auth=…` query-string parameter that authenticates the
 * request without an `Authorization` header.
 *
 * The value is the base64 of the ENTIRE `Authorization` header — for a
 * bearer token, `base64("Bearer " + token)` — url-safe (`+`→`-`, `/`→`_`)
 * with the `=` padding stripped. That is exactly what ntfy.sh documents:
 *
 *   echo -n "Bearer faketoken" | base64 -w0 | tr -d '='
 *
 * (its own example `?auth=QmFzaWM…` decodes to `Basic base64(user:pass)`,
 * confirming the value is the encoded header line, not bare credentials).
 *
 * # The bug this replaced
 *
 * We used to send `btoa(':' + token)` — the inner Basic-auth credential
 * blob with NO `Basic `/`Bearer ` scheme and NO outer base64. ntfy could
 * not parse it as an auth header, so it silently fell back to ANONYMOUS
 * publishing. Because our topic (`oge-<sha256(token)>`) is public and
 * unreserved, the POSTs still succeeded and notifications still arrived —
 * but they were never attributed to the account (the dashboard showed 0
 * sent) and were rate-limited per-IP, defeating the entire reason the
 * token exists (see the per-account rate-limit note below).
 *
 * Using query-param auth avoids the Firefox CORS restriction: ntfy responds
 * with `Access-Control-Allow-Headers: *`, which — per the Fetch spec — does
 * NOT cover `Authorization`. Content-script requests that include that header
 * fail the CORS preflight in Firefox even when the extension has declared
 * `host_permissions` for ntfy.sh. The `auth` query param is an ordinary
 * non-forbidden header-free alternative that passes through without issue.
 *
 * `btoa` is available as a global in browsers and in Node ≥ 16 (the project
 * requires Node ≥ 20), so no polyfill is needed.
 *
 * @param {string} token  ntfy.sh access token.
 * @returns {string}  Ready-to-append query param, e.g. `auth=QmVhcmVyIHRr…`.
 */
export const ntfyAuthParam = (token) =>
  'auth=' + btoa('Bearer ' + token).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// # Publishing needs no web origin (the declarativeNetRequest rule)
//
// Since 2026-12-16 ntfy.sh refuses every WRITE (POST / PUT / DELETE) that
// carries a foreign `Origin` or `Referer` header — HTTP 403
// `{"code":40399,"error":"blocked","origin":"ntlb"}`, sent WITHOUT CORS
// headers, so `fetch` rejects with a bare "Failed to fetch" and the status is
// never visible here. An access token makes no difference; reads (the queue
// poll, `/v1/account`) are not affected, which is why a token still validates
// while nothing can be scheduled. Measured: no Origin → 200; any Origin (game
// host, an extension origin) or a Referer alone → 403; ntfy's own origin → 200.
//
// The block also keys on Fetch Metadata: measured 2026-12-19 (later the same
// day), a write with NO Origin but `Sec-Fetch-Site: cross-site` → 403, while
// `Sec-Fetch-Mode: cors` or `Sec-Fetch-Dest: empty` alone → 200. Whether that
// check was there from the start or added that day is unknown — the first
// measurements did not send it.
//
// A content script cannot omit any of these (they are forbidden headers the
// browser sets itself), and an extension page sends its own extension origin —
// equally refused. So the manifest ships one static declarativeNetRequest rule
// (`src/dnr/ntfy.json`) that removes `Origin`, `Referer` and the three
// `Sec-Fetch-*` headers from write requests to `https://ntfy.sh/`.
// With `declarativeNetRequestWithHostAccess` it only applies where OG-E holds
// host access to the initiator too: game tabs and OG-E's own pages. The publish
// and cancel calls below rely on it and need no change of their own.

/** Per-request timeout for the ntfy queue poll and publish. */
const NTFY_TIMEOUT_MS = 30_000;

/**
 * Default wave alarmClock schedule, in seconds AFTER the wave returns —
 * `0m, 10m, 30m, 60m`. Used when the (free-form) schedule setting is empty
 * or all-garbage. Must stay in sync with the `alarmClockSchedule` default in
 * `state/settings.js`.
 *
 * Four nudges spanning an hour — long enough that an AFK player should
 * notice, short enough that an already-resent wave doesn't keep vibrating
 * into the next day. The player can override the cadence entirely from the
 * Settings panel; the number of pushes is simply the length of their list.
 */
export const DEFAULT_WAVE_OFFSETS_SEC = [0, 600, 1800, 3600];

/**
 * Resolve the wave-schedule SETTING to a list of OFFSETS (in seconds) from
 * the wave's locked `baseAt`; slot i fires at `baseAt + offsetsSec[i]`. The
 * setting is a free-form, minutes-first duration list (e.g.
 * `"0m, 10m, 30m, 60m"`, parsed by {@link parseDurationList}); negatives are
 * dropped — a wave alarmClock can't fire before the wave is back. Falls back
 * to {@link DEFAULT_WAVE_OFFSETS_SEC} when the parse yields nothing (empty /
 * all-garbage / a value left over from an older preset key). The number of
 * pushes per wave is the length of the list, and the escalation ladder is
 * spread across it by {@link priorityForSlot}.
 *
 * @param {string} [schedule]
 * @returns {number[]}
 */
export const offsetsForSchedule = (schedule) => {
  const offsets = parseDurationList(schedule ?? '', { signed: false });
  return offsets.length ? offsets : DEFAULT_WAVE_OFFSETS_SEC;
};

/** ntfy's documented minimum `X-Delay` value (anything smaller would be rejected). */
export const NTFY_MIN_DELAY_SEC = 10;

/**
 * ntfy's documented MAXIMUM `X-Delay` — three days. A alarmClock whose fire
 * time is further out than this can't be scheduled, so the UI blocks
 * arming it and the orchestration excludes it from the queue (defense in
 * depth). Exported so the event-list badge can grey out far-future fleets.
 */
export const NTFY_MAX_DELAY_SEC = 3 * 24 * 60 * 60;

/**
 * GitHub raw ref the notification icons are pinned to: the running
 * extension's version tag (`vX.Y.Z`) so the icon a push points at is
 * immutable per release. `X-Icon` is fetched by the ntfy *app*, not the
 * extension, so it must be a public URL — `moz-extension://` and `data:`
 * URIs do not work. We read the version from `chrome.runtime.getManifest()`
 * (available in both the content-script and the dashboard origins); in Node
 * tests `chrome` is absent, so we fall back to the `main` branch ref.
 * Computed once at module load.
 *
 * NOTE: a new icon file (e.g. `icon_red.png`) only resolves once the tag
 * that includes it is pushed — it must ship in the SAME release that first
 * references it, or the ntfy app gets a 404 and shows no icon.
 */
const ICON_REF = (() => {
  let ref = 'main';
  try {
    const c = /** @type {{ runtime?: { getManifest?: () => { version?: string } } }} */ (
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis)).chrome
    );
    const v = c?.runtime?.getManifest?.().version;
    if (typeof v === 'string' && v) ref = 'v' + v;
  } catch {
    // No chrome runtime (tests / unexpected context) — keep `main`.
  }
  return ref;
})();

/** @param {string} file @returns {string} public https URL of an icon in `icons/`. */
const iconUrl = (file) =>
  `https://raw.githubusercontent.com/urbanowiczbartlomiej-hub/OG-E/${ICON_REF}/icons/${file}`;

/** Default OG-E notification icon. */
const OGE_ICON_URL = iconUrl('icon128.png');

// (A standalone red-icon constant used to live here for auto-applying an
// urgent icon to max-priority alarmClock. It's gone now that the red icon is a
// selectable template preset — `resolveIconUrl(template.icon)` resolves it via
// `iconFileFor`, so per-kind icon choice covers the urgent case.)

/**
 * Resolve a template's preset icon id to its public https URL. The id→file
 * mapping is the pure {@link iconFileFor}; the URL wrapping (release ref)
 * lives here. Used by every kind so a custom icon choice reaches ntfy.
 *
 * @param {string} iconId  a `PRESET_ICONS` id.
 * @returns {string}
 */
const resolveIconUrl = (iconId) => iconUrl(iconFileFor(iconId));

/**
 * The ntfy push title for a universe. Doubles as the per-universe filter
 * when reconciling the shared topic's queue: messages whose title is not
 * exactly this belong to another OGame server and are never touched.
 *
 * @param {string} universeId
 * @returns {string}
 */
export const titleFor = (universeId) => `[${universeId}] Expeditions back`;

/**
 * Absolute fire times for a wave whose schedule is anchored at `baseAt`
 * (epoch seconds): `baseAt + offsetsSec[i]` for every offset in the
 * resolved schedule. Pure — exported for the tests.
 *
 * `offsetsSec` defaults to {@link DEFAULT_WAVE_OFFSETS_SEC}, so callers that
 * don't care about the schedule (and the tests) get the default cadence.
 *
 * @param {number} baseAt
 * @param {number[]} [offsetsSec]  Offsets from `baseAt`, in seconds.
 * @returns {number[]}
 */
export const alarmClockFireTimes = (
  baseAt,
  offsetsSec = DEFAULT_WAVE_OFFSETS_SEC,
) => offsetsSec.map((o) => baseAt + o);

/**
 * Fetch ntfy's currently-scheduled queue for `topic`. Each entry is one
 * undelivered scheduled message — i.e. `time` is strictly in the future.
 * Used by the OG-E Dashboard's AlarmClock tab to render the actual
 * upcoming push times (cross-referenced against the gist's per-wave
 * `scheduledMessageIds`) and by the orphan-cleanup sweep.
 *
 * # Why the explicit `time > now` filter
 *
 * `?poll=1&scheduled=1` returns ntfy's entire ~12 h message log, not
 * just future-scheduled messages: past delivered messages, scheduled
 * messages, AND `message_delete` audit events. We filter to:
 *
 *   - `event === 'message'` (drop keepalives + delete records), AND
 *   - `time > now` (drop past-delivered messages that are still in
 *     ntfy's cache but already fired — sweeping those just burns
 *     account quota on no-op DELETEs).
 *
 * Each undelivered entry contains:
 *
 *   - `id`   — ntfy message id (matches what `scheduleWaveAlarmClock`
 *              returned).
 *   - `time` — Unix epoch seconds the push will fire (for scheduled
 *              messages, this is the resolved `X-Delay` moment).
 *
 * Network failures throw; the caller renders a fallback in that case.
 *
 * @param {object} args
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.now    Epoch seconds; entries with `time <= now`
 *   are dropped.
 * @returns {Promise<Array<{ id: string, time: number, message?: string, title?: string }>>}
 */
export const fetchScheduledMessages = async ({ topic, token, now }) => {
  const url = `https://ntfy.sh/${topic}/json?poll=1&scheduled=1&${ntfyAuthParam(token)}`;
  // Timeout: a poll that never settles would wedge the alarmClock producer's
  // serialized run (and with it every later arm/disarm) until a reload.
  const res = await fetch(url, {
    headers: { 'X-Priority': POLL_ALL_PRIORITIES },
    signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ntfy poll ${res.status}: ${body.slice(0, 200)}`);
  }
  const text = await res.text();
  if (!text.trim()) return [];
  /** @type {Array<{ id: string, time: number, message?: string, title?: string }>} */
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (
        obj &&
        typeof obj.id === 'string' &&
        obj.event === 'message' &&
        typeof obj.time === 'number' &&
        obj.time > now
      ) {
        out.push(obj);
      }
    } catch {
      // Malformed line — skip rather than poison the whole fetch.
    }
  }
  return out;
};

/**
 * Cancel previously-scheduled messages. Per-message failures are
 * swallowed — a 404 on a message that already fired (or that ntfy
 * forgot) is the common case, not an error. Returns the count of ids
 * that the server accepted as deleted, so the caller can log/diagnose.
 *
 * @param {object} args
 * @param {string[]} args.ids
 * @param {string} args.topic
 * @param {string} args.token
 * @returns {Promise<number>}
 */
export const cancelWaveAlarmClock = async ({ ids, topic, token }) => {
  if (!ids || ids.length === 0) return 0;
  let ok = 0;
  for (const id of ids) {
    try {
      // `keepalive` lets the DELETE outlive a page unload: OGame reloads on
      // nearly every click, and a cancellation issued moments before a
      // navigation must still reach ntfy — otherwise the queued push fires on
      // schedule while the UI already shows it cancelled.
      const res = await fetch(`https://ntfy.sh/${topic}/${id}?${ntfyAuthParam(token)}`, {
        method: 'DELETE',
        // See POLL_ALL_PRIORITIES: shields the browser's own `Priority` header.
        headers: { 'X-Priority': '3' },
        keepalive: true,
      });
      if (res.ok) ok++;
    } catch {
      // Network blip — drop. The message will fire on schedule if
      // it was still queued; not the end of the world.
    }
  }
  return ok;
};

/**
 * Publish one message at `fireAt`. Generic over notification kind: the
 * caller supplies the `title` (which doubles as the per-kind queue filter
 * — see {@link reconcileQueue}), `body`, `priority`, and `icon` URL.
 *
 * Splits the immediate vs delayed path: ntfy rejects `X-Delay` values
 * below {@link NTFY_MIN_DELAY_SEC}, so within that window we publish
 * without the header and let it deliver straight away.
 *
 * @param {object} args
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.fireAt    Absolute epoch seconds when this push should land.
 * @param {number} args.now
 * @param {string} args.title     Push title (also the per-kind queue filter).
 * @param {string} args.body      Notification body, baked in at post time.
 * @param {number} args.priority  ntfy priority (1–5).
 * @param {string} [args.click]   Click URL carrying the message identity.
 * @param {string} [args.icon]    Icon URL; defaults to the standard OG-E icon.
 * @returns {Promise<string>}     ntfy message id (the cancellation handle).
 */
const postMessage = async ({ topic, token, fireAt, now, title, body, priority, icon, click }) => {
  const delay = fireAt - now;
  /** @type {Record<string, string>} */
  const headers = {
    Title: title,
    // `X-Priority`, not `Priority`: ntfy checks it first, so a browser-set
    // HTTP `Priority` header (RFC 9218) can never override ours.
    'X-Priority': String(priority),
    Icon: icon || OGE_ICON_URL,
  };
  if (delay >= NTFY_MIN_DELAY_SEC) headers['X-Delay'] = String(fireAt);
  // The message's identity (domain/ntfyQueue.js) — read back by every device's poll.
  if (click) headers['X-Click'] = click;

  // `keepalive` lets the publish outlive a page unload (OGame reloads on
  // nearly every click; an arm issued right before a navigation must still
  // schedule). Bodies are short message texts — far under the 64 KB
  // keepalive budget.
  const res = await fetch(`https://ntfy.sh/${topic}?${ntfyAuthParam(token)}`, {
    method: 'POST',
    headers,
    body,
    keepalive: true,
    signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`ntfy publish ${res.status}: ${detail.slice(0, 200)}`);
  }
  const json = /** @type {{ id?: string }} */ (await res.json().catch(() => ({})));
  if (!json.id) {
    // A 2xx with no readable `id` means the message DID schedule on ntfy
    // (the POST succeeded) but we have no cancellation handle for it — a
    // latent orphan. There is no backoff/retry here (see header "No backoff");
    // we surface it via the logger and throw so this reconcile pass aborts.
    // The next reconcile poll re-discovers the message by its title and folds
    // it back into the queue (keep if it matches a live slot, cancel if not),
    // so the orphan self-heals without a dedicated retry path.
    logger.warn('ntfy publish: 2xx response missing id (orphaned schedule; next reconcile will reconcile by title)');
    throw new Error('ntfy publish: response missing id');
  }
  return json.id;
};

/**
 * One scheduled "series" handed to {@link reconcileQueue}: a stable
 * identity plus the future fire slots it wants on the queue. Each slot
 * carries the message to publish at that moment.
 *
 * @typedef {object} QueueSlot
 * @property {number} fireAt    Absolute epoch SECONDS to deliver at.
 * @property {string} body      Notification body (baked in at post time).
 * @property {number} priority  ntfy priority (1–5).
 * @property {string} [icon]    Icon URL (baked in at post time); optional —
 *   {@link postMessage} falls back to the standard OG-E icon.
 *
 * @typedef {object} QueueSeries
 * @property {string}     id     Identity; the reconcile keys returned ids by it.
 * @property {QueueSlot[]} slots Desired future slots, in fire order.
 */

/**
 * Reconcile ONE notification kind's slice of the shared ntfy queue so it
 * holds exactly one message per FUTURE slot of every supplied series — no
 * more, no less. This is the whole scheduling contract; callers expand
 * their domain objects (waves, ad-hoc fleets, …) into {@link QueueSeries}
 * and store the returned id sets.
 *
 * Idempotent and self-healing. Safe to run on every sync and after any
 * number of interrupted prior runs (the mobile page-reload case):
 *
 *   - **Kind + universe isolation.** Only messages whose title is exactly
 *     `title` are considered "ours". The topic is shared across OGame
 *     servers AND across notification kinds (it's derived from the ntfy
 *     access token), so every other server's schedule AND every other
 *     kind's schedule (waves vs ad-hoc use different titles) is invisible
 *     here and never cancelled.
 *   - **Post the gaps.** For each series, each slot wants a message at
 *     `slot.fireAt`. We post only the slots far enough in the future to
 *     schedule (`>= now + NTFY_MIN_DELAY`) AND absent from the queue.
 *     Slots already queued are reused by their existing id.
 *   - **Sweep the rest.** Any of our future messages whose fire time
 *     matches no live slot is cancelled — that covers finished/landed
 *     items, user-dismissed items, lost-write partials, and time drift.
 *
 * Pass `series: []` (e.g. feature disabled) to cancel everything queued
 * for this title.
 *
 * Per-message POST failures throw (the caller retries next tick); per-id
 * cancellation failures are swallowed inside {@link cancelWaveAlarmClock}.
 *
 * Note: slots are matched to queued messages by fire TIME, so two slots
 * of the same kind sharing the exact same epoch second collapse to one
 * message (set semantics) — the same property the wave path always had.
 *
 * @param {object} args
 * @param {QueueSeries[]} args.series  Live series for this kind.
 * @param {string} args.topic
 * @param {string} args.token  ntfy.sh access token (sent as a query param, not Bearer).
 * @param {number} args.now    Epoch SECONDS — injected for testability.
 * @param {string} args.title  Exact push title for this kind; doubles as the
 *   "ours" queue filter. Different kinds MUST use different titles.
 * @param {Array<{ id: string, time: number, title?: string }>} [args.queue]
 *   Pre-fetched scheduled queue (from {@link fetchScheduledMessages}). When
 *   given, we skip the poll and filter this snapshot — lets one sync
 *   reconcile multiple kinds (waves + ad-hoc) off a SINGLE ntfy poll, which
 *   matters because OGame reloads the page (and re-runs the producer) on
 *   every click. Posts under one title don't affect another's filter, so
 *   sharing the snapshot across kinds is safe.
 * @returns {Promise<{ idsBySeries: Record<string, string[]>, posted: number, cancelled: number }>}
 *   `idsBySeries` maps each series id to its slot message ids in fire order.
 */
const reconcileQueue = async ({ series, topic, token, now, title, queue }) => {
  const all = queue ?? await fetchScheduledMessages({ topic, token, now });
  const ours = all.filter((m) => m.title === title);

  // time -> id for a message already queued under this title (first wins).
  /** @type {Map<number, string>} */
  const queuedByTime = new Map();
  for (const m of ours) if (!queuedByTime.has(m.time)) queuedByTime.set(m.time, m.id);

  // Every future slot is "wanted" — protected from the sweep even when
  // it's too soon to (re)schedule, so a message about to fire is never
  // yanked out from under itself.
  /** @type {Set<number>} */
  const wantedTimes = new Set();
  for (const s of series) for (const slot of s.slots) if (slot.fireAt > now) wantedTimes.add(slot.fireAt);

  /** @type {Record<string, string[]>} */
  const idsBySeries = {};
  let posted = 0;
  for (const s of series) {
    /** @type {string[]} */
    const ids = [];
    for (const slot of s.slots) {
      if (slot.fireAt < now + NTFY_MIN_DELAY_SEC) continue; // past / too-soon to schedule
      let id = queuedByTime.get(slot.fireAt);
      if (!id) {
        id = await postMessage({
          topic, token, fireAt: slot.fireAt, now,
          title, body: slot.body, priority: slot.priority, icon: slot.icon,
        });
        queuedByTime.set(slot.fireAt, id);
        posted++;
      }
      ids.push(id);
    }
    idsBySeries[s.id] = ids;
  }

  const orphanIds = ours
    // second clause sweeps same-time duplicates (concurrent-producer race): a
    // non-winner queued at a wanted time whose id isn't the per-time winner.
    .filter((m) => !wantedTimes.has(m.time) || queuedByTime.get(m.time) !== m.id)
    .map((m) => m.id);
  const cancelled = await cancelWaveAlarmClock({ ids: orphanIds, topic, token });

  return { idsBySeries, posted, cancelled };
};

/**
 * Render context for one expedition-wave slot. We can't expose fleet count /
 * origins: the schedule is queued the instant the FIRST expedition of a wave
 * is detected — before the rest of the burst is sent — precisely so a browser
 * close mid-send still leaves alarmClock queued. So `{returnTime}` (when the
 * wave returns) plus the slot index are the only details we can state
 * honestly (see `domain/alarmClockTemplates.TEMPLATE_FIELDS.wave`).
 *
 * @param {string} universeId
 * @param {number} baseAt  Wave's locked schedule anchor (epoch s).
 * @param {number} i       Zero-based slot index.
 * @param {number} total   Total slots in this wave's schedule.
 * @returns {Record<string, string | number>}
 */
const waveCtx = (universeId, baseAt, i, total) => ({
  server: universeId,
  // A wave is always an Expedition series; exposing `{mission}` keeps the
  // three editors uniform (see `domain/alarmClockTemplates` COMMON_FIELDS).
  mission: 'Expedition',
  returnTime: clockHHMM(baseAt),
  index: i + 1,
  total,
});

/**
 * Reconcile this universe's EXPEDITION-WAVE slice of the queue. Thin
 * wrapper over {@link reconcileQueue}: expands each wave into a series of
 * slots (fire times from the active preset, priority from the normalized template),
 * and maps the generic result back to the historical `idsByWave` shape so
 * existing callers/tests are unaffected.
 *
 * `baseAt` is the wave's locked schedule anchor. The caller persists it on
 * first sight and feeds it back unchanged, so the slot times stay stable
 * across scans even as the earliest live return drifts.
 *
 * Pass `waves: []` (feature disabled) to cancel everything wave-related
 * queued for this universe.
 *
 * @param {object} args
 * @param {Array<{ id: string, baseAt: number }>} args.waves  Live, non-dismissed waves.
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.now         Epoch SECONDS — injected for testability.
 * @param {string} args.universeId  OGame server id; the title prefix + queue filter.
 * @param {number[]} [args.offsetsSec]  AlarmClock offsets (seconds from each wave's
 *   `baseAt`) for the active schedule. Defaults to
 *   {@link DEFAULT_WAVE_OFFSETS_SEC} so callers/tests get the default cadence.
 * @param {import('../domain/alarmClockTemplates.js').AlarmClockTemplate} [args.template]
 *   The wave message customisation (body / icon / priority). Defaults to the
 *   built-in wave template (reproduces the historical message).
 * @param {Array<{ id: string, time: number, title?: string }>} [args.queue]
 *   Pre-fetched queue snapshot (see {@link reconcileQueue}) — lets the
 *   caller share one poll across kinds.
 * @returns {Promise<{ idsByWave: Record<string, string[]>, posted: number, cancelled: number }>}
 */
export const reconcileWaveQueue = async ({
  waves, topic, token, now, universeId,
  offsetsSec = DEFAULT_WAVE_OFFSETS_SEC,
  template = defaultAlarmClockTemplates().wave,
  queue,
}) => {
  const icon = resolveIconUrl(template.icon);
  /** @type {QueueSeries[]} */
  const series = waves.map((w) => {
    const times = alarmClockFireTimes(w.baseAt, offsetsSec);
    return {
      id: w.id,
      slots: times.map((fireAt, i) => ({
        fireAt,
        body: renderTemplate(template.body, waveCtx(universeId, w.baseAt, i, times.length)),
        priority: template.priority,
        icon,
      })),
    };
  });
  const { idsBySeries, posted, cancelled } = await reconcileQueue({
    series, topic, token, now, title: titleFor(universeId), queue,
  });
  return { idsByWave: idsBySeries, posted, cancelled };
};

/**
 * The ntfy push title for this universe's AD-HOC fleet alarmClock. Distinct
 * from {@link titleFor} (the wave title) so the two kinds never sweep each
 * other on the shared topic, and prefixed with the universe id so other
 * servers' ad-hoc alarmClock stay invisible here too.
 *
 * @param {string} universeId
 * @returns {string}
 */
export const adhocTitleFor = (universeId) => `[${universeId}] Fleet`;

/**
 * Shared render context for one fleet LEG — ad-hoc and fleet-save expose the
 * IDENTICAL per-fleet wildcard set, so the common fields live here. Splits the
 * label into `{mission}`/`{coords}`, names the leg via {@link legDirection},
 * and locale-formats `{shipCount}`. The per-slot timing (`{offset}`,
 * `{index}`, `{total}`) is layered on by each caller (their reference points
 * differ: ad-hoc words it for "arrival", fleet-save for "landing").
 *
 * @param {string} universeId
 * @param {{ label: string, arrivalAt: number, shipCount?: number,
 *   origin?: string, originName?: string, target?: string, targetName?: string }} e
 * @returns {Record<string, string | number>}
 */
const legCtxBase = (universeId, e) => {
  const { mission, coords } = splitLabel(e.label);
  return {
    server: universeId,
    label: e.label,
    mission,
    coords,
    origin: e.origin ?? '',
    originName: e.originName ?? '',
    target: e.target ?? '',
    targetName: e.targetName ?? '',
    direction: legDirection(coords, e.origin ?? '', e.target ?? ''),
    shipCount: Number.isFinite(e.shipCount) ? Number(e.shipCount).toLocaleString() : '',
    arrivalTime: clockHHMM(e.arrivalAt),
  };
};

/**
 * Render context for one AD-HOC slot: the shared leg base plus this slot's
 * arrival-relative `{offset}` (worded for "arrival" — see
 * {@link humanizeArrivalOffset}) and its position in the scheduled series.
 *
 * @param {string} universeId
 * @param {Parameters<typeof legCtxBase>[1]} e
 * @param {number} fireAt  Epoch SECONDS this slot fires.
 * @param {number} i       Zero-based slot index within the scheduled series.
 * @param {number} total   Count of slots actually scheduled for this entry.
 * @returns {Record<string, string | number>}
 */
const adhocCtx = (universeId, e, fireAt, i, total) => ({
  ...legCtxBase(universeId, e),
  offset: humanizeArrivalOffset(fireAt - e.arrivalAt),
  index: i + 1,
  total,
});

/**
 * Reconcile this universe's AD-HOC slice of the queue. Each armed entry is a
 * MULTI-slot series fired at each of its `fireAts` (the per-universe ad-hoc
 * schedule resolved against the leg's arrival — see `domain/adhoc.js`). The
 * body is rendered from the ad-hoc
 * {@link import('../domain/alarmClockTemplates.js').AlarmClockTemplate} against the
 * shared wildcard set (`{server}`, `{mission}`, `{coords}`, `{origin}`,
 * `{originName}`, `{target}`, `{targetName}`, `{direction}`, `{shipCount}`,
 * `{arrivalTime}`, `{offset}`, `{index}`, `{total}`); priority + icon come from
 * the template. `{label}` stays in context as an unadvertised back-compat alias.
 *
 * Same idempotent reconcile as waves/fleet-save, under the ad-hoc title, so
 * arming on mobile survives the send-reload and the queue self-heals. Slots
 * beyond ntfy's 3-day cap are dropped here (so `{total}` counts the queued
 * series, not the raw schedule). Pass `entries: []` to cancel every ad-hoc
 * alarmClock queued for this universe.
 *
 * @param {object} args
 * @param {Array<{ id: string, fireAts: number[], arrivalAt: number, label: string,
 *   origin?: string, originName?: string, target?: string, targetName?: string,
 *   shipCount?: number }>} args.entries
 *   Armed entries (the label is the `${mission} → [${coords}]` string; the
 *   origin/target/ship metadata feeds the matching wildcards).
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.now         Epoch SECONDS.
 * @param {string} args.universeId
 * @param {import('../domain/alarmClockTemplates.js').AlarmClockTemplate} [args.template]
 *   Ad-hoc message customisation; defaults to the built-in ad-hoc template.
 * @param {Array<{ id: string, time: number, title?: string }>} [args.queue]
 *   Pre-fetched queue snapshot (see {@link reconcileQueue}) — lets the
 *   caller share one poll across kinds.
 * @returns {Promise<{ idsByEntry: Record<string, string[]>, posted: number, cancelled: number }>}
 */
export const reconcileAdhocQueue = async ({
  entries, topic, token, now, universeId,
  template = defaultAlarmClockTemplates().adhoc,
  queue,
}) => {
  const icon = resolveIconUrl(template.icon);
  /** @type {QueueSeries[]} */
  const series = entries.map((e) => {
    // Filter to the slots we'll actually schedule FIRST (3-day cap), so
    // `{index}`/`{total}` count the queued series — mirrors fleet-save.
    const slots = e.fireAts.filter((fireAt) => fireAt <= now + NTFY_MAX_DELAY_SEC);
    return {
      id: e.id,
      slots: slots.map((fireAt, i) => ({
        fireAt,
        body: renderTemplate(template.body, adhocCtx(universeId, e, fireAt, i, slots.length)),
        priority: template.priority,
        icon,
      })),
    };
  });
  const { idsBySeries, posted, cancelled } = await reconcileQueue({
    series, topic, token, now, title: adhocTitleFor(universeId), queue,
  });
  return { idsByEntry: idsBySeries, posted, cancelled };
};

/**
 * The ntfy push title for this universe's FLEET-SAVE alarmClock. Distinct
 * from both {@link titleFor} (waves) and {@link adhocTitleFor} (ad-hoc) so
 * the three kinds never sweep each other on the shared topic, and prefixed
 * with the universe id so other servers' FS alarmClock stay invisible here.
 *
 * @param {string} universeId
 * @returns {string}
 */
export const fsTitleFor = (universeId) => `[${universeId}] Fleet save`;

/**
 * Render context for one fleet-save slot: the shared leg base plus this slot's
 * landing-relative `{offset}` (before / at / after landing — see
 * {@link humanizeOffset}) and its position in the scheduled series, so the push
 * reads honestly on its own.
 *
 * @param {string} universeId
 * @param {Parameters<typeof legCtxBase>[1]} e
 * @param {number} fireAt    Epoch SECONDS this slot fires.
 * @param {number} i         Zero-based slot index within the scheduled series.
 * @param {number} total     Count of slots actually scheduled for this save.
 * @returns {Record<string, string | number>}
 */
const fsCtx = (universeId, e, fireAt, i, total) => ({
  ...legCtxBase(universeId, e),
  // `landTime` stays as an UNADVERTISED back-compat alias (= `arrivalTime`) so a
  // body saved before the wildcard cleanup still renders (it's no longer a chip).
  landTime: clockHHMM(e.arrivalAt),
  offset: humanizeOffset(fireAt - e.arrivalAt),
  index: i + 1,
  total,
});

/**
 * Reconcile this universe's FLEET-SAVE slice of the queue. Each detected FS
 * is a MULTI-slot series fired at each of its `fireAts` (the relative-offset
 * schedule resolved against the leg's arrival), at the priority from the
 * normalized template — an FS is high-value, so it rings as urgently as a
 * player-armed alarmClock.
 *
 * Same idempotent reconcile as waves/ad-hoc, under the distinct FS title, so
 * a send-reload on mobile self-heals. Slots beyond ntfy's 3-day cap are
 * dropped here (ntfy would reject the `X-Delay` and the producer would retry
 * forever); past / too-soon slots are skipped inside {@link reconcileQueue}.
 * Pass `entries: []` to cancel every FS alarmClock queued for this universe.
 *
 * @param {object} args
 * @param {Array<{ id: string, arrivalAt: number, label: string, shipCount?: number, fireAts: number[] }>} args.entries
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.now         Epoch SECONDS.
 * @param {string} args.universeId
 * @param {import('../domain/alarmClockTemplates.js').AlarmClockTemplate} [args.template]
 *   Fleet-save message customisation; defaults to the built-in FS template.
 * @param {Array<{ id: string, time: number, title?: string }>} [args.queue]
 *   Pre-fetched queue snapshot (see {@link reconcileQueue}) — lets the caller
 *   share one poll across kinds.
 * @returns {Promise<{ idsByEntry: Record<string, string[]>, posted: number, cancelled: number }>}
 */
export const reconcileFleetSaveQueue = async ({
  entries, topic, token, now, universeId,
  template = defaultAlarmClockTemplates().fleetSave,
  queue,
}) => {
  const icon = resolveIconUrl(template.icon);
  /** @type {QueueSeries[]} */
  const series = entries.map((e) => {
    // Filter to the slots we'll actually schedule FIRST, so `{index}`/`{total}`
    // count the queued series — not the raw offset list (slots beyond ntfy's
    // 3-day cap are dropped, and would otherwise inflate `{total}`).
    const slots = e.fireAts.filter((fireAt) => fireAt <= now + NTFY_MAX_DELAY_SEC);
    return {
      id: e.id,
      slots: slots.map((fireAt, i) => ({
        fireAt,
        body: renderTemplate(template.body, fsCtx(universeId, e, fireAt, i, slots.length)),
        priority: template.priority,
        icon,
      })),
    };
  });
  const { idsBySeries, posted, cancelled } = await reconcileQueue({
    series, topic, token, now, title: fsTitleFor(universeId), queue,
  });
  return { idsByEntry: idsBySeries, posted, cancelled };
};

/**
 * Universe-scoped title for the bare-fleet GUARDIAN push. Distinct from the
 * other kinds so they never sweep each other on the shared topic, and prefixed
 * with the universe id so other servers' guardian pushes stay invisible here.
 *
 * @param {string} universeId
 * @returns {string}
 */
export const guardianTitleFor = (universeId) => `[${universeId}] Bare fleet`;

/**
 * Whether a queue message's title is a GUARDIAN push (for ANY universe). The
 * dashboard's cross-kind orphan sweep uses this to LEAVE guardian messages
 * alone: the guardian is state-free in the gist (no stored ids to match a
 * message against), so the generic "cancel anything not in our id set" sweep
 * would otherwise tear down a live guardian push as a phantom orphan. The
 * in-game guardian reconcile owns these by title instead. Pattern must stay in
 * sync with {@link guardianTitleFor}'s `[<id>] Bare fleet` format.
 *
 * @param {string} [title]
 * @returns {boolean}
 */
export const isGuardianTitle = (title) => /^\[[^\]]*\] Bare fleet$/.test(title ?? '');

/**
 * Reconcile this universe's GUARDIAN slice of the queue: ONE single-slot push
 * per landed (exposed) fleet-save, fired at `fireAt` (= touchdown + interval).
 * Same idempotent reconcile as the other kinds, under a distinct title, so a
 * send-reload self-heals. Slots beyond ntfy's 3-day cap are dropped here;
 * past / too-soon slots are skipped inside {@link reconcileQueue}. Pass
 * `entries: []` to cancel every guardian push queued for this universe.
 *
 * @param {object} args
 * @param {Array<{ bodyKey: string, coords: string, fireAt: number }>} args.entries
 * @param {string} args.topic
 * @param {string} args.token
 * @param {number} args.now         Epoch SECONDS.
 * @param {string} args.universeId
 * @param {Array<{ id: string, time: number, title?: string }>} [args.queue]
 *   Pre-fetched queue snapshot — lets the caller share one poll across kinds.
 * @returns {Promise<{ idsByEntry: Record<string, string[]>, posted: number, cancelled: number }>}
 */
export const reconcileGuardianQueue = async ({ entries, topic, token, now, universeId, queue }) => {
  const icon = resolveIconUrl(defaultAlarmClockTemplates().fleetSave.icon);
  /** @type {QueueSeries[]} */
  const series = entries.map((e) => ({
    id: e.bodyKey,
    slots:
      e.fireAt <= now + NTFY_MAX_DELAY_SEC
        ? [
            {
              fireAt: e.fireAt,
              body: `Bare fleet exposed at [${e.coords}] — re-save it.`,
              priority: 5,
              icon,
            },
          ]
        : [],
  }));
  const { idsBySeries, posted, cancelled } = await reconcileQueue({
    series, topic, token, now, title: guardianTitleFor(universeId), queue,
  });
  return { idsByEntry: idsBySeries, posted, cancelled };
};

// ── Queue-as-state API (docs/ntfy-queue-plan.md) ─────────────────────

/**
 * One message on the topic as the queue-as-state orchestration reads it.
 *
 * @typedef {object} RawQueueMessage
 * @property {string} id
 * @property {number} time   Fire time, epoch SECONDS (past = delivered).
 * @property {string} [title]
 * @property {string} [click]
 */

/**
 * Poll the WHOLE topic: queued (future) messages AND the ones ntfy still keeps
 * after delivery (~12 h on ntfy.sh). Delivered messages matter now that the
 * queue is the state — they prove which series exist (armed, classified) and
 * which slot plan a series has, even after some of its slots already fired.
 *
 * @param {object} args
 * @param {string} args.topic
 * @param {string} args.token
 * @returns {Promise<RawQueueMessage[]>}
 */
export const fetchQueue = async ({ topic, token }) => {
  const url = `https://ntfy.sh/${topic}/json?poll=1&scheduled=1&${ntfyAuthParam(token)}`;
  const res = await fetch(url, {
    headers: { 'X-Priority': POLL_ALL_PRIORITIES },
    signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ntfy poll ${res.status}: ${body.slice(0, 200)}`);
  }
  const text = await res.text();
  /** @type {RawQueueMessage[]} */
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj.id === 'string' && obj.event === 'message' && typeof obj.time === 'number') {
        out.push({
          id: obj.id,
          time: obj.time,
          ...(typeof obj.title === 'string' ? { title: obj.title } : {}),
          ...(typeof obj.click === 'string' ? { click: obj.click } : {}),
        });
      }
    } catch {
      // Malformed line — skip rather than poison the whole poll.
    }
  }
  return out;
};

/**
 * Publish one identified reminder. Thin export of the module's publisher.
 *
 * @param {Parameters<typeof postMessage>[0]} args
 * @returns {Promise<string>} The new message id.
 */
export const postReminder = (args) => postMessage(args);

/**
 * Cancel messages by id (best-effort, per-message failures swallowed).
 *
 * @param {{ ids: string[], topic: string, token: string }} args
 * @returns {Promise<number>} How many DELETEs succeeded.
 */
export const cancelReminders = (args) => cancelWaveAlarmClock(args);

/**
 * Message body + look for one slot of one series, from the per-kind template.
 * `i`/`total` are the slot's place in the series plan.
 *
 * @param {object} args
 * @param {'ad' | 'fs' | 'wv' | 'fr'} args.kind
 * @param {string} args.universeId
 * @param {number} args.anchor   Arrival / wave base / landing, epoch SECONDS.
 * @param {number} args.fireAt
 * @param {number} args.i
 * @param {number} args.total
 * @param {import('../domain/alarmClockTemplates.js').AlarmClockTemplate} [args.template]
 * @param {Parameters<typeof legCtxBase>[1]} [args.leg]  Ad-hoc / FS leg metadata.
 * @param {string} [args.coords]  FR: the body's coordinates.
 * @returns {{ title: string, body: string, priority: number, icon: string }}
 */
export const renderReminder = ({ kind, universeId, anchor, fireAt, i, total, template, leg, coords }) => {
  const defaults = defaultAlarmClockTemplates();
  if (kind === 'wv') {
    const t = template ?? defaults.wave;
    return {
      title: titleFor(universeId),
      body: renderTemplate(t.body, waveCtx(universeId, anchor, i, total)),
      priority: t.priority,
      icon: resolveIconUrl(t.icon),
    };
  }
  if (kind === 'fr') {
    return {
      title: guardianTitleFor(universeId),
      body: `Bare fleet exposed at [${coords ?? ''}] — re-save it.`,
      priority: 5,
      icon: resolveIconUrl(defaults.fleetSave.icon),
    };
  }
  const e = leg ?? { label: '', arrivalAt: anchor };
  if (kind === 'ad') {
    const t = template ?? defaults.adhoc;
    return {
      title: adhocTitleFor(universeId),
      body: renderTemplate(t.body, adhocCtx(universeId, e, fireAt, i, total)),
      priority: t.priority,
      icon: resolveIconUrl(t.icon),
    };
  }
  const t = template ?? defaults.fleetSave;
  return {
    title: fsTitleFor(universeId),
    body: renderTemplate(t.body, fsCtx(universeId, e, fireAt, i, total)),
    priority: t.priority,
    icon: resolveIconUrl(t.icon),
  };
};

/**
 * The push title each reminder kind is published under for this universe.
 *
 * @param {string} universeId
 * @returns {Record<'ad' | 'fs' | 'wv' | 'fr', string>}
 */
export const titlesFor = (universeId) => ({
  ad: adhocTitleFor(universeId),
  fs: fsTitleFor(universeId),
  wv: titleFor(universeId),
  fr: guardianTitleFor(universeId),
});
