# OG-E fair-play & toleration classification

> **The source of truth is the OGame Origin ToolDev team's own guardrail,
> [`AGENTS.md`](../AGENTS.md)** (vendored verbatim from
> `github.com/Rivenscryr/origin-tooldev-agents`). This document is *not* a
> parallel rulebook — it only records **how OG-E maps onto that guardrail**, plus
> a short list of OG-E's **own, stricter** internal rules. Where this file and
> `AGENTS.md` ever seem to conflict, `AGENTS.md` wins.
>
> Canonical compliance doc (DRY: the forum submission and
> `amo-reviewer-notes.txt` link here instead of restating it).

## Cross-check against `AGENTS.md`

OG-E was audited against **every** rule in `AGENTS.md`; the mapping is clean.

| `AGENTS.md` rule | OG-E status |
|---|---|
| §1.1 Automation / macros (1 click = 1 action) | Structural invariant — every fleet/action button is strictly 1:1; no multi-target / "spy-all" button exists. |
| §1.2 Scheduling / delayed **game** actions | No timer fires a game action. |
| §1.3 Auto-refresh / polling the game | No timer reloads the game or polls the game server. The one `location.reload` (`features/abandon`) is a one-shot settle after the player's own 3-tap abandon, not a loop. The colony FAB's "has the landing been processed?" wait reads the game's own unread-messages counter from the DOM (the game refreshes it itself on its websocket push) — no request of ours, and the reload stays the player's tap. |
| §1.4 Auto-registered alarms / webhooks | No auto-registered alarm on in-game events. The alarm-clock push is a **player-set, per-instance reminder** (§1.4's allowed case) whose fire time is derived from the player's own action; it is **presence-gated** so OG-E never tracks the game while the player is away. Full reasoning, per reminder kind, with code pointers: [The alarm clock and §1.4](#the-alarm-clock-and-14--classification-green-by-the-rules-intent-read-this-first). Grep-verified zero `Notification` / `chrome.notifications` / `document.title` / favicon / audio. |
| §1.5 Alt UI / shortcuts / lobby bypass | None. Two redirect bridges rewrite only the game's own **response** navigation target (a URL the player could type). The ajax-token keeper repairs a variable the game itself failed to update, and corrects the same spent credential in an outgoing `checkTarget` when a sender replays one — a broken credential fixed, not a shortcut; a page reload achieves the same by hand. |
| §1.5.1 Direct probing (`miniFleet` / `sendFleet`) | **Zero `miniFleet`; OG-E never originates a `sendFleet`.** The Spyglass `sendSpy` button is 1 tap → pre-fill + one native dispatch for **one** planet. The dashboard scan surfaces are **display only** and carry **no send control** — data display is deliberately separated from the probe action, exactly the `AGENTS.md` model. |
| §1.6 Dark Matter imitation | No Commander-queue imitation, no premium-feature rebuild. |
| §1.7 Blocking / altering monetization | No hide / opacity / off-screen / image-swap of any ad, banner, Merchant, Officers, Shop, or footer; OG-E's menu highlights are purely *additive*. |
| §1.8 Paywalls / fees / injected ads | Free, open-source, no injected ads. |
| §1.9 Silent scraping | Only opt-in, token-configured egress (GitHub gist, ntfy); documented in `PRIVACY.md`. No covert exfiltration. |
| §4 Background calls fire only on page load | `apiContext` hydrates on load with a TTL cache, then reads the DOM as the player navigates — the exact "hydrate once, read the DOM" pattern §4 recommends. |
| §4.1 `accountInfo` polling | **Zero uses of `accountInfo` anywhere.** |
| §4.2 `cp` in background calls | `cp` is only ever **read** from the current URL for navigation; never injected into a background fetch. |
| §5 Toleration needed? | Yes (a browser extension running in the game page) — correctly self-assessed as needing toleration. |
| §6 API / community proxy | Only the public `/api/*.xml` files (which §6 permits **directly** per-universe), `credentials:'omit'`, TTL-cached — never polled. No non-public/report endpoint is touched. |

## OG-E's three structural invariants (each verified in the audit)

- **Never originates a game *request*, and modifies exactly one FIELD of one.**
  The MAIN-world bridges only **observe** the game's own XHRs and re-emit them as
  internal `oge:*` DOM events; the one `.send()` in the bridge tree is the native
  call forwarded verbatim (`bridges/xhrObserver.js`). The request count leaving
  the browser is always exactly what the page decided on. *(Three nuances, all
  narrow and documented: two redirect bridges rewrite the game's own **response**
  `redirectUrl` — a navigation target, not a request;
  `bridges/ajaxTokenKeeper.js` writes the server's freshest ajax token into the
  page's **own variables**; and that same keeper corrects the spent `token` field
  of an outgoing `checkTarget` when some sender replays one — a session
  credential, never a game input, never on `sendFleet`. See below.)*
- **One user click → at most one game request.** Every fleet/action button is
  strictly 1:1; multi-step flows are multi-**tap**, never one-tap-many-sends.
- **No background watching of the game.** No timer reloads the game page, no code
  reads the event list to alert about **hostile** fleets off-tab, no audio, no
  `document.title` / favicon mutation, no desktop `Notification`.

## OG-E's own, stricter internal rules (kept because they proved correct)

These go **beyond** what `AGENTS.md` requires — they only ever tighten the screw:

- **Presence-gating for the alarm clock.** The player-set reminder push is only
  ever armed while the player is present; OG-E never watches the game on their
  behalf while they are away. (More restrictive than §1.4, which permits
  player-set per-instance notifications outright.)
- **Wording never implies away-monitoring.** User-facing copy for the alarm clock
  says the player *sets* a reminder that *rings*; it never says OG-E "watches",
  "tracks", "monitors", or "fires on a timer". The appearance of an away-monitor
  is treated as a risk in itself, so the vocabulary stays on the player-set side.
- **Display is separated from the probe action.** The Spyglass dashboard shows
  intel (built only from reports the player opened + the public API read while a
  tab is open) but has **no** send/"send-all" control, and must never grow one —
  new probe targets always go through the game's own galaxy-view flow (§1.5.1).
- **Truth-in-wording on redirects.** OG-E never originates or modifies a game
  *request*; it rewrites only the *navigation target* of the game's own
  *response*. Docs state it that precise way rather than the looser "never touches
  a request".

## The ajax-token keeper — classification (GREEN, with one honest carve-out)

`bridges/ajaxTokenKeeper.js` exists because of a **game** bug, not a feature
wish: since 13.0 every `checkTarget` spends the session's single ajax token, and
the game applies the rotation at the very end of a long DOM-refresh callback —
one exception there and the page keeps sending a retired token until a reload,
refusing the player's every further target check
([mechanics](ogame-fleet-mechanics.md#the-ajax-token--one-rotating-value-per-session-130)).

Verdict per `AGENTS.md`: **Allowed.** Nothing in §1 or §4 is engaged —

| Concern | Why it does not apply |
| --- | --- |
| §1.1 automation / macros | No action is taken on the player's behalf. One tap still equals one action. |
| §1.2 scheduling | No timer, no queue, no deferred action. |
| §1.3 auto-refresh / polling | **Zero requests added.** Every request it touches was already going out. |
| §1.5 shortcut / advantage | None. A page reload produces the same fresh token by hand; the keeper only spares the player the reload. |
| §6 / §4 background calls | Not a network client — it never opens a connection of its own. |

**The main path touches no request.** The keeper writes the fresh token into the
page's own variables — `window.token` (what the game's `appendTokenParams()`
reads), the stale-by-design `fleetDispatcher.token`, the hidden `token` inputs —
i.e. it finishes the job the game's own `updateToken()` was interrupted doing.
The game then builds its requests exactly as it always did.

**The carve-out: one request FIELD, since 2026-07-29.** There is a second half
that substitutes a provably spent `token` inside an outgoing `checkTarget` body,
for the case where a sender keeps a PRIVATE copy that no amount of repairing
shared state can reach. It shipped **disabled** while the evidence said that case
did not occur here; the 2026-07-29 capture on s163-pl proved it does — the game's
own `checkTarget` spent `948c4f…` at +185 ms, and a third-party serialiser
(`am203,…,union,token`, token appended last — not the game's field order, not
ours) replayed the same value at +3257 ms and was refused. Three seconds is not a
race: nothing but the request itself was left to correct. So
`NORMALISE_OUTGOING` is now `true`, and **this is the one place OG-E edits a
field of a game request** rather than only reading it.

Why it stays inside `AGENTS.md`'s Allowed bucket:

- **It is a credential, not a game input.** `galaxy` / `system` / `position` /
  `type` / `union` / the ships — everything that expresses player INTENT — is
  passed through untouched. The one field corrected is the session's rotating
  anti-replay token, and it is corrected to the value **the server itself issued
  to this tab seconds earlier**.
- **No advantage, no automation.** The request count is unchanged (§1.3), no
  action is taken for the player (§1.1), nothing is scheduled (§1.2). The
  player's alternative today is to reload the page — which produces the same
  fresh token by hand. The keeper only spares them the reload (§1.5).
- **Scoped to the endpoint that spends the token.** `checkTarget` only — never
  `sendFleet`, so no repair can ever be part of a fleet leaving. Worst case is a
  re-validated target.
- **It can only move the token FORWARD.** It refuses a token whose provenance it
  cannot vouch for, and refuses to write a value that is not provably LATER in
  the observed issue sequence than the one being sent, so a keeper that has
  fallen behind declines instead of guessing.
- **It gives up rather than persist.** Three repaired-yet-refused requests and
  the substitution disarms itself for the rest of the page's life; `__ogeToken()`
  reports the counters and a masked decision trail for exactly this audit.

This is the point flagged earlier as **worth a ToolDev sign-off**, and that flag
stands: the classification above is OG-E's own reading, not an approval.

## Home watch, the huddled filter, the homeworld tag — classification (all GREEN)

Three 1.56 additions, sorted into `AGENTS.md`'s buckets before any code was
written:

- **Home watch** (`domain/homeWatch.js`, `features/homeWatch/`) — **Allowed**
  (§1.5.1 galaxy-view intel, §1.2 display). It proposes the player's OWN systems
  as ordinary Look targets and, when the player browses one, diffs the occupants
  against what the previous browse recorded. Every part of that is already in the
  Allowed set: the observation IS the player's own galaxy view (no request is
  originated — the count leaving the browser is unchanged), the diff is arithmetic
  over `state/scans`, and the output is display.
  The rule it must not trip is the third structural invariant, **no background
  watching of the game** — so, deliberately: no timer looks anything up, nothing
  reloads a page, the alert is a card on the dashboard plus the wording on the Spy
  FAB's own Look face, and there is no desktop notification, no push, no sound,
  and no off-tab hostile-fleet read. A player who never opens the game is never
  told anything. The feature is defensive-only and never proposes an attack.
- **Huddled ("miners") filter** (`domain/dangerScore.isMinerProfile`) — **Allowed**
  (§1.2). It is one boolean over geometry OG-E already computes from the public
  API's own `universe.xml`, used to filter a list the player is looking at. No new
  data source, no request, no automation.
- **Homeworld tag** (`domain/targets.playerPlanets`) — **Allowed** (§1.2). Reads
  the `id` attribute already present on each `<planet>` row of the public
  `universe.xml` and marks the lowest one. An inference over a published feed,
  rendered as a label; nothing is collected that the feed does not publish.

## Muting a prober on "Who's spying on you" — classification (GREEN)

**Allowed** (§1.2 display). `state/spyIgnored.js` holds a per-universe list of
player ids, and `domain/proximityDigest.js` drops them from the digest the two
spy surfaces render. Nothing is collected, no request is made, no game action is
taken — it is a filter over alerts the player had already opened, of exactly the
same kind as the huddled filter above.

Two properties are deliberate and worth keeping:

- **It suppresses the alert, not the assessment.** Muting does NOT touch the
  player's danger score, patrol classification or badge. The case it exists for
  is a strong neighbour whose scan the player already knows about and has
  accounted for — someone who remains exactly as capable of killing their fleet
  afterwards. Zeroing a threat is what `dangerScore`'s `friendly` short-circuit
  does for your alliance and your in-game buddy list, and that is a different
  decision with different consequences; conflating the two would let a cosmetic
  click blind the defensive tooling.
- **It is reversible and visible.** Every muted prober is listed by name under
  the table with a one-click unmute, and a window holding nothing but muted
  probers says so rather than reading as "no scans". A filter the player cannot
  see the effect of is a filter that lies to them.

## Foreign-delivery marker in the messages view — classification (GREEN)

**Allowed** (`AGENTS.md` §0, display only). `features/foreignDeliveryMark.js`
marks a type-33 "resources delivered by a foreign fleet" message whose sender
id differs from the receiver id: a red edge on the row and a visible strip
with the keyword *Foreign delivery*, the sender, both coordinates and the
cargo. The decision is the pure `domain/foreignDelivery.js` over the message's
own `rawMessageData` block, which the game already rendered into the page.

Checked against each rule it could touch:

- **§1.4 (notifications).** Not an alarm: no sound, no browser or desktop
  notification, no badge outside the messages page, no push channel. The mark
  exists only on a message the player has already opened the inbox to read,
  the same standing as highlighting a row in a report the player is looking
  at.
- **§1.1–1.3 (automation, scheduling, polling).** No game action, no request,
  no timer. It reacts only to messages the player's own navigation loaded; it
  never opens, deletes, answers or returns anything. Reporting the sender or
  sending the cargo back stays entirely the player's manual decision.
- **§1.9 (private data).** Nothing is stored or sent anywhere; the data is
  read from the DOM and painted next to itself.

Its purpose is compliance: receiving resources from another player is against
the game rules, so helping the player notice it and react is the opposite of
an unfair advantage. What would change this verdict: auto-reporting the
sender, a one-click "send it back" that pre-fills or dispatches a fleet
(§1.5), or alerting outside the messages page when such a message arrives
(§1.4).

## Colony roll model + lifeform-bonus read — classification (GREEN)

The Big Colony Hunting histogram's roll model (`domain/planetRoll.js`,
`features/dashboard/colonyModel.js`) and the bonus it needs
(`features/lfBonusCapture.js`), sorted into `AGENTS.md`'s buckets before
any code was written:

- **Roll model in the dashboard** — **Allowed** (§1.2 display). Arithmetic over
  the colony history OG-E already records; the output is a chart and a table.
- **Reading the Discoverer bonus** — **Allowed** (§4: "Reading data that's
  already on a page the player themselves opened is not a background call").
  The capture runs only on the lifeform bonuses page the player opened, reads
  one total and two page meta tags, and sends nothing.
- **The dashboard's `Read` button** — **Allowed**, by construction: it only
  OPENS that game page in a new tab (a normal page load by the player). It
  deliberately does NOT fetch the page in the background — a request fired from
  a click in the dashboard, outside a game page load, would be a forbidden
  background call (§4) and would show the player as active. The value is
  read-only in the dashboard: it can only come from that page.
- **Recording each new colony's diameter** (2026-11-22) — **Allowed** (§4,
  same reasoning as the field count). The diameter sits in the same sidebar
  tooltip the colony recorder already reads on a page the player loaded
  (`domain/planetTooltip.js`); keeping it adds no request, no timer and no
  page of our own — one more number from text already on screen.

## Daily Run: Drop / Up zone and the own-body pair leg — classification (GREEN)

**Allowed** (§1.1, one click = one game action). Sorted before any code was
written:

- **Drop / Up** (the button's third zone) — sends from the body you stand on to
  the other body at the SAME slot (own moon → own planet, or the reverse),
  through the same two-tap fleet form as Send All: tap 1 selects, tap 2 is the
  player's own dispatch. After a send it may redirect to the next body (the
  same post-send redirect Send All already uses). One body, one target, one
  send per tap pair — nothing is queued or chained.
- **The own-body pair leg** — when a route's target list contains the body
  you stand on, that target becomes a Deployment of the micro-fleet to the
  other body at the same slot (own moon → own planet, or the reverse) instead
  of being skipped. It is still ONE target picked for ONE tap pair, exactly
  like any other route target, and the target is always the player's own body.
  (It was an Espionage trip to position 16 until the game stopped accepting
  Espionage there in the 2026-12 patch.)

Neither reads anything new (the event list and the fleet form already on the
page) nor sends anything the player didn't tap.

## Travel mission on AGR's fleet form — classification (GREEN)

**Allowed** (§1.1, one click = at most one game action; §1.5, no shortcut
around the fleet-dispatch flow). Sorted before any code was written:

- **The Travel pick** — the game's own fleet form offers the Travel mission
  (id 16) at position 16, but AGR's replacement panel does not list it. OG-E
  adds the one missing mission pick to AGR's mission bar, shown as available
  only while the game's own target check allows it. A click selects the
  mission, exactly like the bar's other icons. It restores a control the game
  already has; it is not a new way to play.
- **The Fleet save substitution** — when the form was filled by AGR's Fleet
  save routine, the target is position 16 and the game allows Travel, OG-E
  selects Travel once. The game refuses Espionage there since the 2026-12
  patch, so without this the routine is left on a refused mission or on AGR's
  Expedition fallback. A mission the player then picks by hand stands.

Both only change which mission is selected in the form already on screen.
Neither dispatches, queues or chains anything: the send is still the player's
own click on the dispatch button. It reads nothing new — the target check is
the request the game (and AGR) already make.

## Spyglass: gone-body marks — classification (GREEN)

**Allowed** (reads only what the game already sent the player, §5 / §6). When
the game refuses Espionage on a probe target the Spyglass button just set (its
own checkTarget answer: only Colonize left, slot reserved, no moon), or a galaxy
view the player opened shows a watched planet's slot empty / taken / moonless,
OG-E remembers that body as gone and stops proposing it until the public
universe snapshot catches up. No request is made for it — it piggy-backs on the
checkTarget XHR the game fires itself and on galaxy pages the player browses —
and it sends nothing: it only removes a proposal, the next one is still one tap.

## Spyglass: Look row marks in the galaxy view — classification (GREEN)

**Allowed** (display of what the page already shows, §5). When the player taps
the Spyglass button's Look, the galaxy view it opens marks the rows the visit is
about — a watched player's bodies, or a newcomer in one of the player's own
systems — with a colour bar and one word. It is the same navigation the tap
always made (one tap, one system); the mark adds no request, clicks nothing,
reads nothing the rendered table does not already hold, and disappears once the
player moves on. Ordinary browsing of the galaxy view is left unmarked.

## Free-slot outlook under Positions — classification (GREEN)

**Allowed** (a calculator over data OG-E already holds, §5 / §6). The
Colonizations tab shows how many target slots are free per galaxy and how many
of the player's own abandoned slots the next two 03:00 cleanups release. It
reads only the extension's own storage (the cached public-API `universe.xml`
and `serverData.xml`, the decision log, stored scans). It sends no request,
runs no timer, and starts no game action. It is a count, not an alarm.

## Spyglass collection model, hub ranking, probe hints — classification (GREEN, one point for a ToolDev)

**What it is.** A calculator over espionage reports the player opened and
galaxy views the player browsed (`domain/collectionModel.js`,
`domain/hubModel.js`, `domain/collectionHints.js`). From a planet's stock and
its mine levels it estimates when the planet was last emptied; planets that
agree form a "sweep"; several sweeps give a rhythm; and it ranks which body
the fleet most likely stands on between fleet-saves. The dossier shows the
result.

**Why it is allowed.**

- **No new observation, no new request.** It reads only what is already in
  the extension's storage. It sends nothing, runs no timer, and never looks at
  the game on its own (§1.2, §1.3, §4).
- **Display is separate from the probe action** (§1.5.1). The dashboard shows
  the result and carries no send control.
- **The Spy button's two new proposals are still one tap, one probe** (§1.1):
  "measure rate" (scan one planet a second time) and "hub window" (the hub
  while a known collection window is open). They reorder which body the
  existing one-probe button proposes next; they add no send path, and the
  player sees the proposal only while looking at the button in the game.
- **"Collection window" looks are ordinary galaxy looks.** While a predicted
  window is open, the button proposes looking at that player's systems about
  every 20 minutes instead of at the configured cadence. A look is the player
  navigating to a galaxy view by a tap; OG-E opens nothing by itself and
  repeats nothing on a timer (§1.2, §1.3) — the proposal only changes when the
  player next loads a page and looks at the button.
- **No notification of any kind** (§1.4). A predicted collection time is an
  event driven by *another player's* actions, so it must never become a
  reminder, a push, or an ntfy message. It is shown in the dashboard and on
  the button, where only a present player can see it. Do not build an alert
  on it.
- **No covert egress** (§1.9). The model's inputs travel only where the
  reports already do: the player's own opt-in gist and the opt-in alliance
  share, both documented in `PRIVACY.md`.

**The point a ToolDev should weigh.** `AGENTS.md` §5 lists "activity
trackers" and "spy-report aggregators" as tools that need toleration. Spyglass
already is both; this change makes its inferences about another player
sharper (when they collect, where their fleet rests) without collecting
anything new. That is a difference of degree, not of kind, but it is the
developer's reading (2026-11-29) and has not been confirmed by ToolDev.

## The alarm clock and §1.4 — classification (GREEN by the rule's intent; read this first)

**One-line summary for a reviewer.** OG-E's alarm clock is a *phone alarm set
from the player's own fleet sends*. It never observes the game in the player's
absence, and it can never tell the player about anything they did not already
know when they sent the fleet. It is the digital form of what OGame players
have always done: send a fleet, read its arrival time, set an alarm.

### What §1.4 protects

`AGENTS.md` §1.4 draws its line at *"who registered the notification, and
how"*, and states its reason in one sentence:

> Automatically registered alarms designed to alert a player to in-game events
> (especially while away/inactive) are prohibited.

The forbidden thing is a **watcher**: a tool that keeps looking at the game for
the player and reports what happens there — an incoming attack, a finished
building, a fleet that arrived. Such a tool replaces the player's attention. It
gives an absent player information they would otherwise have had to be present
to get. That is the unfair advantage, and it is why the rule names webhooks and
Discord pings: they are how a watcher reaches someone who is away.

### What OG-E does instead: the analog-alarm principle

OG-E holds itself to one test, stricter than the rule's wording:

> **A reminder is allowed only if the player could have set the very same
> alarm on a kitchen timer at the moment they sent the fleet.**

Everything about the alarm clock follows from that:

| Property | A watcher (forbidden) | OG-E's alarm clock |
|---|---|---|
| What triggers it | Something happening in the game | The player's own fleet send |
| When its content is known | Only when the event occurs | Before the send: the game shows the flight time on the dispatch screen |
| Who needs to be present | Nobody — that is the point | The player, at their own game page, at the moment it is set |
| What runs while the player is away | The tool, reading the game | Nothing. The ring is a delayed message already stored at ntfy |
| Can it report an attack, a recall, any surprise | Yes | No — it cannot know one happened |
| If the game changes after it is set | It notices and reports | It still rings at the old time, like any clock |

A reminder is therefore **not a notification about an event**. Nothing is
detected at ring time; there is no event at ring time as far as OG-E knows. The
phone rings because a clock reached a time the player's own action fixed in
advance. It can be missed like any alarm: no signal, phone in another room,
battery flat. OG-E gets no second chance and does not try.

### "One player action, one reminder" — how each kind is registered

§1.4's allowed case is the player opting in *"for a specific, individual
event"*. In OG-E the registering act is the fleet send itself, done by hand,
one fleet at a time:

| Kind | The player's act that registers it | What gets set |
|---|---|---|
| **Ad-hoc** | Taps the bell on one fleet in the event list | That fleet's times |
| **Fleet-save** | Sends one fleet that meets the size and flight-time rule they configured | That fleet's landing times |
| **Expedition** | Taps "Set ntfy" on the expedition button after sending (or the wave bell in the event list, or Set on the dashboard wave card) | The time that wave returns |
| **Landed fleet** | The same fleet-save send (or a manual mark on one of their own planets) | One time after that fleet's landing |

No reminder exists for anything the player did not dispatch themselves. A
fleet counts only if it was launched from one of the player's own planets or
moons; hostile fleets, an alliance-mate's fleet flying to the player, and every
other event in the list are never turned into reminders. The per-kind settings (which fleets count as a
fleet-save, how many minutes before or after) are the player writing down, once,
the alarm they would otherwise set by hand after every send. They choose the
rule; each send is still their own individual act.

### How this is guaranteed in the code (verifiable)

- **No game request, ever.** The alarm clock reads the event list the *game*
  fetched and rendered for the page in front of the player
  (`src/features/alarmClock/producer.js`, driven by `oge:eventBoxLoaded` from
  `src/bridges/eventBoxObserver.js`, which only observes the game's own XHR).
  OG-E never requests the event list, never reloads, never polls.
- **Presence gate.** `producer.js` skips the whole run while the tab is hidden
  (`if (document.hidden) { pendingVisible = true; return; }`) — tab switch,
  minimise, phone screen lock — and reconciles once when the player returns.
- **No background component.** The extension has no background script, no
  alarm API, no service worker (`manifest.json`). With the game tab closed
  there is no OG-E code running that could look at anything.
- **The ring is pre-scheduled.** Each reminder is a delayed message posted to
  ntfy with a fixed delivery time (`X-Delay`, `src/sync/ntfyReconciler.js`).
  ntfy delivers it at that time; no OG-E code runs then.
- **Only the player's own dispatches.** A fleet-save candidate must carry the
  game's `friendly` mark AND be launched from one of the player's own bodies
  (`isOwnFleet` + `isOwnDispatch` in
  `src/features/alarmClock/fleetSaveScan.js`; own bodies are read from the
  planet list). The `friendly` mark alone also covers an ally's fleet flying to
  the player, so it is not enough on its own. Waves are the player's own
  expedition returns (`src/domain/waves.js`), and a wave is queued only
  once the player armed it by hand (`armedAt`; there is no auto-detect
  setting any more — see "Expedition waves: explicit tap" below).
- **Pushing an alarm back is the player's act too.** A landed-fleet alarm
  that is due (its last quarter, or already rang) is moved to "now + interval"
  only by the player: a tap on the button, or loading a game page with the tab
  visible — once per page load (`snoozeIfDue` / `applyPresence` in
  `src/features/alarmClock/guardian.js`, rule in `guardianFace.js`). The
  game's own event-box refreshes never trigger it, and an open tab the player
  walked away from pushes nothing back, so the alarm rings within one interval
  of the player leaving. In between, the button only repaints itself.
- **Why the event list and not the Send click.** The reminder is set when the
  game shows the sent fleet in the event list on the player's next page, not
  inside the click on "Send fleet". Functionally it is the same moment — the
  send reloads the page and the fleet is the first new row — but a click
  handler would be cut off by that very reload. The event list is simply the
  game's own receipt for the player's send.
- **No on-page or browser notification.** Grep-verified zero `Notification`,
  `chrome.notifications`, title or favicon flashing, audio.

### Where this sits against the letter of §1.4 (stated plainly)

Two details differ from §1.4's textbook example, and a reviewer should weigh
them knowingly rather than discover them:

1. **The example shows a click next to one fleet; two of the four kinds are
   registered by the send itself under a rule the player configured.** The
   opt-in is real and individual — no send, no reminder — but it is the
   dispatch, not a second click.
2. **The ring goes to an external channel (ntfy).** §1.4's edge note calls an
   external channel "closer to the line" because it can reach an absent player,
   and asks for a ToolDev's confirmation. A reminder that could not reach the
   player away from the screen would not be an alarm clock at all; what keeps
   it fair is that the *content* is something only the present player set.

This is the developer's interpretation of the rule's intent (2026-11-28). It
has not been confirmed by the ToolDev team; if they decide otherwise, the
narrower fall-backs are a per-kind switch (as before 1.76.0) or the per-fleet
tap only (the ad-hoc path).

### Expedition waves: explicit tap (2026-12-03)

**Verdict: Allowed — §1.4's textbook case.** Expedition reminders used to be
registered by the send itself under an "Auto-detect returning waves" switch.
That switch is gone: OG-E groups the returning expeditions into a wave (display
only), and nothing is queued for it until the player taps to set it:

- **"Set ntfy" on the expedition button.** Shown in place of "All sent" when
  every expedition slot is used, the alarm clock is on, and a wave in flight
  has no reminders yet. The tap sets the reminders for the waves in flight; it
  is not a game action (no request to the game), so §1.1's "one click = one
  action" is untouched. If it fails, the button offers the tap again.
- **The wave bell in the event list** — grey until set, tap to set; tap again
  to cancel. Same per-instance opt-in as the ad-hoc bell on a single fleet.
- **"Set" on the dashboard wave card** — the same tap, from the dashboard.

The reminder's content is still only the return time the player saw when
sending; the tap happens with the player present. This moves expeditions from
"registered by the send under a configured rule" to the per-instance click
§1.4 gives as its allowed example.

### What would break this classification (do not build)

- Arming an expedition wave (or any reminder) without the player's own tap
  or send — e.g. bringing back an "auto-detect" that queues waves by itself.

- Any reminder derived from an event the player did not cause (hostile fleets,
  another player's actions, finished builds or research).
- Any reading of the game while the tab is hidden, or by a background script.
- Any reminder whose content is first learned after the player has left.
- Re-checking the game at ring time, or a "still true?" follow-up fetch.

## What OG-E never does (all grep-verified)

- No origination of a game **request**, and no modification of one beyond the
  response *navigation-target* rewrite in two bridges plus the ajax-token
  keeper's single `checkTarget` **credential** field — above. No game input
  (target, mission, ships, resources) is ever rewritten anywhere.
- No automatic page refresh / meta-refresh / reload-on-timer.
- No audio (`new Audio` / `.play()` / `AudioContext` — zero occurrences).
- No `document.title` / favicon mutation.
- No browser/desktop `Notification` / `chrome.notifications`.
- No reading of the event list to alert about **hostile** fleets off-tab.
- No hiding / obscuring / resizing / opacity / off-screen of any OGame banner, ad
  bar, premium/Dark-Matter content, Merchant/Officers/Shop, menu item, or footer.
- No Dark-Matter feature imitation.
- No telemetry/analytics; the only outbound hosts are the game's public API
  (read-only), the user's GitHub gist (opt-in), and ntfy.sh (opt-in).
