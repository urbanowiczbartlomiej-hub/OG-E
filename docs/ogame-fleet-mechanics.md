# OGame fleet mechanics — reverse-engineered reference

OG-E has no access to OGame's source or docs. Everything here is
reverse-engineered game knowledge that several features (fleet-save reminders,
planet status markers) depend on. This is the **single home for the game
*rules*** — in-code comments point here instead of repeating them. For the exact
marker classification, the authoritative source is the code:
[`src/features/badges/pure.js`](../src/features/badges/pure.js).

## The ajax token — TWO rotating values per session (13.0+)

Diagnosed 2026-07-27 from a HAR of a **13.0.0-r5** universe, re-checked against
the shipped bundle. The section below describes the **page** token; the chat
owns a second, independent one — see
[the next section](#there-are-two-token-namespaces-not-one), and read it first
if you are about to touch anything that reads or writes a token.

- Since 13.0 `action=checkTarget`
  **spends** the token it was sent and returns a fresh one as `newAjaxToken`.
  Replaying a spent value is refused with
  `{"error":100,"message":"LOCA_ERROR_INQUIRY_NOT_WORKED_TRYAGAIN"}` — the red
  "please try again" box on the fleet1→fleet2 step. The refusal says **nothing
  about the target**; the identical request with the rotated token succeeds, and
  the refusing response itself carries a usable fresh token.
- `eventlist/fetchEventBox` + `catchEvents` only **echo** the current token —
  they do not rotate it.
- The value lives in a **global `token`**: `FleetDispatcher.updateToken()`
  writes it, `appendTokenParams()` reads it. The constructor's
  `this.token = cfg.token` is the page-load copy and is **never refreshed**, so
  `fleetDispatcher.token` is permanently stale by design.
- `updateToken(data.newAjaxToken)` sits at the **END** of
  `FleetDispatcher.fetchTargetPlayerData`'s callback, after ~10 DOM-refresh
  calls (`refreshDataAfterAjax`, `refreshStatusBarFleet`, `validateMissions`,
  `refreshFleet2`, …). An exception in any of them **strands the rotation**: the
  page then keeps sending a retired token on every later request until a full
  reload. This is why a per-click retry cannot fix it — the repeat re-reads the
  same stranded value.
- Ordering fingerprint that identifies who sent a `checkTarget`: the game
  serialises `am*, galaxy, system, position, type, token, union` (token BEFORE
  union). A body with the token appended **last** is neither the game's nor
  OG-E's.
- **The refusal happens during page INITIALISATION**, which is what makes it so
  easy to miss. One measured load of a 13.0 universe (HAR, 2026-07-28), offsets
  from page start:

  | +ms | request | token |
  | --- | --- | --- |
  | 190 | `eventlist/fetchEventBox` | echoes `8d88fe` |
  | 244 | `fleetdispatch/checkTarget` (the game's own field order) | sends `8d88fe`, **rotates to `bcccc0`** |
  | 644 | `fleetdispatch/checkTarget` (token appended LAST — third party) | replays `8d88fe` → **error 100** |
  | 811 | `DOMContentLoaded` | — |

  Anything installed at `document_idle` arrives ~170 ms after the damage is
  done — hence OG-E's MAIN-world entry runs at `document_start`.

OG-E's answer is [`src/bridges/ajaxTokenKeeper.js`](../src/bridges/ajaxTokenKeeper.js)
— it learns each rotation from responses the page already made and keeps the
page's token holders in step (see that file's header, and
[`fair-play.md`](fair-play.md) for the classification).

### There are TWO token namespaces, not one

**We had this wrong until 2026-09-06**, and the wrong version is the intuitive
one, so it is written down here as well as the truth: reading the fleet code
(and this document's own earlier wording) it looks like a session owns exactly
one ajax token, rotated by whichever endpoint happens to spend it. It owns two.

| namespace | variable | rotated by | read by |
| --- | --- | --- | --- |
| page | global `token` | every ordinary component | everything: fleet dispatch, alliance, messages, empire, … |
| chat | `window.ajaxChatToken` | `game/index.php?page=ingame&component=chat&asJson=1` (the `chatUrl` global) — **only** this URL | the chat's own requests only |

What makes this a trap rather than a footnote:

- Both are 32-char hex strings — **shape tells you nothing** about which one a
  value is.
- Both live behind the **same** `game/index.php` entry point, so a URL filter
  written as "the game's ajax endpoints" catches both.
- The chat spells its value with the **same JSON field name** as everything
  else: `window.ajaxChatToken = data.newAjaxToken`. So a response scanner keyed
  on `newAjaxToken` cannot tell the namespaces apart on content either.

Cross-writing a chat token into the page global is **terminal for the tab, not
transient**, because of how the failure lands:

- The server answers a request bearing the wrong token with the HTML error page
  `An error has occured!` and **HTTP 200** (the same 200-on-refusal habit
  documented under [A refused send still answers HTTP 200](#a-refused-send-still-answers-http-200)).
- Callers use `$.getJSON`, so that body never parses, so the success callback —
  which is the only thing that would have adopted a fresh `newAjaxToken` and
  healed the global — **never runs**. One bad write locks the component out
  until a full page reload.

Observed on the alliance component (`component=alliance`), where every tab does
`$.getJSON(target.attr('rel'), { token: token }, …)`: `fetchOverview`,
`fetchManagement`, `fetchBroadcast`, `fetchApplications` and `fetchClasses` all
died together, all replaying the same wrong token, and stayed dead. The same
shape applies anywhere else the page token is sent.

Also worth knowing while you are in here: `Alliance.prototype.updateToken`
assigns the bare global (`token = newtoken`), and the page declares
`var token = "…"` **twice** in its inline scripts. Both are the same global —
there is no shadowing to exploit or worry about.

## checkTarget — when the game fires it, and when it does NOT

Diagnosed 2026-11-21 while chasing a colonize button that kept re-proposing
slots the server had already refused. The verdict for a target is only ever as
fresh as the last `action=checkTarget` the GAME chose to make — and it skips
more of them than you would expect.

It fires:

- on a coord change in the target inputs (the game debounces keystrokes, but
  any settled new coordinate triple gets one);
- on the fleet1 → fleet2 transition, for the target fleet1 is holding;
- **once during page initialisation**, for the target the page came up
  pre-filled with — about 244 ms in, i.e. before `DOMContentLoaded` and well
  before anything a content script loads asynchronously can be ready. The
  measured timeline is in the token section above; the point here is that the
  page's FIRST verdict arrives unprompted, for a target nobody typed.

It does NOT fire:

- for **unchanged** coordinates. Re-applying the same target the page already
  checked (a back-button re-entry, a retry on the same slot, re-typing what is
  already in the box) produces no request and therefore no new verdict. Waiting
  on one is waiting forever — the response you want was already spent on the
  first attempt.

Consequence for anything that reads those verdicts: a refusal is visible exactly
once, in the response to the one request that happened to carry it. There is no
way to ask again for the same coords, and no way to make the game ask.

### 140016 "reserved" dominates a young universe

On a server opened days earlier (observed 2026-11), `140016` was by far the
most common refusal when aiming at empty positions — enough that a run would
walk through a long string of them before finding a free slot, and the next run
would hit a fresh string of new ones. It is a temporary hold (see the refusal
table below), not an occupied slot: the position reads empty in the galaxy view
and in the API, which is exactly why it keeps getting proposed. The rate falls
off as the colonization rush settles.

### What a vanished body's slot accepts (the universe snapshot lags it)

The public `universe.xml` regenerates about **once a week**, so a planet its
owner **relocated** or **abandoned**, or a moon that was **given up or
destroyed**, stays listed under the old coords for up to 7 days. A tool that
proposes targets from the snapshot will keep proposing a body that is gone.
What the fleet form then allows (observed in game, 2026-12):

- **relocated** planet — the old slot is simply **empty**: the only mission the
  form offers is **Colonize**. Espionage, attack, transport are all gone. Where
  the player went is not visible until the next snapshot.
- **abandoned** planet — the slot is held by the game until its release (see
  Colonization, `140016`): **no mission at all** can be sent there for the next
  day or two.
- **moon** given up or destroyed — the planet below may be fine, but a moon
  target has no Espionage any more.

Both a checkTarget answer for that slot (its `orders` map, or `140016`) and a
galaxy-view look newer than the snapshot reveal the change at once; the
snapshot itself only catches up on its next regeneration. (Which exact orders
map / error code each case returns is OG-E's reading of the cases above — not
yet confirmed code by code in game.)

## Fleetdispatch hydrates in TWO stages — `fleetDispatcher` first, its ship list later

`window.fleetDispatcher` is constructed early: by `DOMContentLoaded` the object
exists and most of its scalar fields (`currentPlanet`, `fleetCount`,
`maxFleetCount`, `expeditionCount`) already read true. **Its `shipsOnPlanet`
array does not.** The game fills that from its own ready handler, which runs
after any listener registered at `document_start` — so a read taken on
`DOMContentLoaded` can hand you `shipsOnPlanet: []` on a planet with a full
hangar. Observed on slow/mobile loads, 2026-11.

- **The wrong intuition** (and it is a comfortable one): *"`fleetDispatcher`
  exists, therefore its ship list is real."* It is not. The presence of the
  object says nothing about the state of the array — the two arrive at
  different times, and nothing on the object flags which stage you caught.
- So **an empty `shipsOnPlanet` is ambiguous**: "not hydrated yet" and
  "this planet genuinely has nothing" look identical. The only cheap
  discriminator is time — on a planet that has ships the list fills within a
  few hundred ms of load, and once the page reaches
  `document.readyState === 'complete'` an empty list is the planet's real
  state.
- There is **no second chance by default**: the page re-publishes its
  dispatcher state on `action=checkTarget`, which only fires once somebody
  picks a target. A planet view nobody has aimed from never issues one, so a
  reader that caches the first read keeps the pre-hydration value for the
  entire page view — not for a moment, but until the next navigation.

Related timing, same page: the event-list XHR can land **~600 ms before**
`DOMContentLoaded` (see the measured HAR offsets in the ajax-token section
above — `fetchEventBox` at +190 ms, `DOMContentLoaded` at +811 ms). A
readiness gate keyed on the event list therefore opens while the rest of the
page is still hydrating; it is a statement about the event list, not about the
page.

## Event list — how OGame generates fleet rows

Every fleet movement shows as one or more rows in the event list
(`#eventContent`), each with a direction-stable `origin` (the launcher) + `dest`
(the mission target) and a `data-return-flight` flag.

- **Two-way missions** (attack, ACS attack, transport, espionage, recycle, moon
  destruction, expedition, discovery) return to the launcher by design, so they
  generate **two rows at send time**: an outbound (`return-flight=false`) and a
  return (`return-flight=true`). Expeditions/discovery hold at the target, so
  their return row's time only firms up once they start coming home.
- **One-way missions** — deployment ("Stacjonuj", type 4) and colonisation
  (type 7) — leave the fleet at the destination, so they generate **one row**
  (outbound only).

A fleet **lands** at the **dest** on an outbound leg, and back at its **origin**
(home) on a return leg. OG-E attaches a marker to *where the leg lands*.

### Counting FLEETS, not rows (measured on a live ticker)

Because a two-way mission owns two rows, **row count ≠ mission count**, and the
ratio changes with the mission's phase:

| phase | rows present |
| --- | --- |
| dispatched, still flying out | outbound **+** return (2) |
| arrived / holding at the target | return only (1) |
| flying home | return only (1) |

The **return row is the one invariant**: exactly one per in-flight two-way
mission, from dispatch until the fleet is home. So "how many are in the air" is
`count(return rows)` — never `count(rows)`, and never `count(outbound rows)`.

Two wrong models, both plausible, both measured false against a live account
(6 planets, 2 expeditions each — 18 rows, 12 expeditions, 12/12 slots):

1. *"One mission = one row."* Over-counts by 2× every mission still flying out.
   A per-planet cap of 2 therefore read as "full" after a **single** send.
2. *"The return leg swaps the cells, so attribute each leg to the end that is
   the planet."* The cells do **not** swap — they are direction-stable — so this
   under-counts to **zero** for anything holding or flying home, silently
   freeing a slot that is still occupied.

Third-party skins can make this harder to see: AntiGame Origin restyles the
game's return row (adding `ago_events_reverse`) rather than adding a row of its
own, and OGame numbers the two rows of one fleet as consecutive ids
(`eventRow-655960` / `eventRow-655961`), which reads like a duplicate at a
glance.

### Expedition slot accounting

An expedition occupies one of the account's expedition slots
(`Expeditions: n/max` in the fleet-dispatch header) for its **whole round trip**
— outbound, the hold at the expedition point, and the flight home — and the slot
is released only when the fleet lands. Its target is **position 16** of the
launching planet's own system, a slot no planet can occupy (a system holds
positions 1-15), so `[g:s:16]` in a `dest` cell is always the expedition point
and never somebody's body.

### An expedition's return time is NOT fixed at send

**The wrong intuition, and we held it in writing for several releases:** *"each
in-flight expedition has a fixed, deterministic return time the moment OGame
accepts the send; that timestamp never changes in flight."* It is false, and it
is the kind of false that survives a long time, because it is true of every
other mission.

An expedition resolves its outcome at the END of its hold at the expedition
point, and some of those outcomes change the flight home: the fleet comes back
faster, or it is delayed. When that happens the return row's
`data-arrival-time` **jumps** — by minutes, not seconds — part-way through the
flight. The row is updated in place; nothing else about it moves.

Consequences for anything that tracks expeditions:

- **The arrival time is an attribute of a leg, never its identity.** Anything
  keyed on it will see one fleet vanish and a different fleet appear at the
  moment the outcome lands.
- Two expeditions sent seconds apart, to the same point, with the same ships,
  can therefore come home far apart. "Sent together" does not mean "returns
  together", and it does not even mean "returns in send order".
- The jump can be large enough to leave any sensible grouping window, so a
  grouping threshold cannot be made wide enough to absorb it without also
  merging things that are genuinely unrelated.

**How often it happens (measured).** On one Discoverer account (s163-pl,
687 expeditions, 2026-10-01…05, no expedition item active) **7.6 %** of
expeditions came back **delayed** and **1.5 %** came back **early** — so roughly
**one return in eleven moves**. In a wave of 15 expeditions that is ~1.1 delayed
fleet per wave, which matches the player's own experience ("usually one or
two"). The full outcome table is in
[Expedition outcomes](#expedition-outcomes--measured-frequencies) below.

Still not measured: the MAGNITUDE distribution of the jump. We know it reaches
double-digit minutes; we do not know the shape.

### Expedition outcomes — measured frequencies

Source: one Discoverer-class account on s163-pl, from an OGame Tracker export
(~65 800 expeditions in total). The two windows compare the same account with
and without the bronze **Expedition Computer** item; *which* window had the item
is inferred from its expiry date, not read from the game, so treat the column
labels as very likely rather than certain.

| Outcome | without item (1–5 Oct 2026, n = 687) | with item (24–30 Sep 2026, n = 1207) |
|---|---:|---:|
| Resources | 35.2 % | 40.8 % |
| Ships found | 16.7 % | 20.6 % |
| Dark Matter | 7.4 % | 7.6 % |
| Nothing | 28.0 % | 21.0 % |
| Delay (late return) | 7.6 % | 4.6 % |
| Combat (pirates/aliens) | 2.0 % | 1.6 % |
| Fleet lost | 0.3 % | 0.3 % |
| Early return | 1.5 % | 2.3 % |

What the comparison shows about the game:

- **The Expedition Computer moves the odds, not the size of a find.** The
  average resource find was the same in both windows (~70 M in 3:2:1 metal
  units), and so was the average ship find (~28–29 M). The item shifts outcomes
  from *nothing* / *delay* into *resources* / *ships*.
- **An item that removes the delay does not necessarily remove the delay
  outcome.** The "100 % delay reduction" item sets the extra delay time to zero,
  so the fleet returns on schedule, but the expedition report may still say it
  was delayed. Anything that counts delays from reports will over-count them
  while such an item is active. (Reported by the player; not cross-checked
  against event-list timestamps.)
- **Ships found are budgeted on metal + crystal.** Over >60 000 expeditions,
  the deuterium value of the ships found ran at ~8.2 % of their M+C value with a
  Battlecruiser as the largest ship in the fleet, and ~9.2 % with a Destroyer or
  Reaper. So the cap on a ship find appears to count M+C, and the deuterium
  carried by the ships comes on top of it.

### Event rows: the event id and the fleet id are different things

Each in-flight leg is one `<tr class="eventFleet" id="eventRow-<n>">`. That
`<n>` is the **event** id, one per LEG; `data-fleet-id` is the **fleet** id,
shared by a fleet's outbound and return legs (which is why OGame numbers the
two rows of one fleet consecutively — see the note above about this reading
like a duplicate).

For a two-way mission the return row is the invariant: exactly one, from
dispatch until the fleet is home. Its event id is therefore the natural handle
for following one in-flight expedition across page loads.

**Not verified:** whether that event id survives a return-time change (the
outcome above). The expectation is yes — it is the same event record being
updated, and the row is rewritten in place rather than replaced — but nobody
has watched a specific id across the jump. If it turns out the id rotates, the
fallback handle is `data-fleet-id`, which is bound to the fleet rather than
the leg.

## A refused send still answers HTTP 200

`action=sendFleet` reports failure **in the body, not in the status code**: a
send the server declines comes back `200` with
`{"success":false,"errors":[{"error":<code>,"message":"…"}]}`, and the page
renders that message as the red banner above fleet2. So "the click went through"
and "a fleet left" are different facts, and only the response body separates
them — a caller that clicks the dispatch control and assumes a launch will
report sends that never happened.

Codes seen so far:

| code | meaning |
| --- | --- |
| `140026` | not enough deuterium for this flight (*Niewystarczająca ilość paliwa!*) |
| `140016` | target reserved — a planet move (24 h cooldown), and also a slot we abandoned that the game has not released yet (see Colonization) |
| `140035` | no colony ship in the fleet |
| `140008` | player on vacation |
| `612` | every fleet slot in use |
| `100` | spent ajax token — see above; says nothing about the fleet |

Whether a refusal is worth retrying elsewhere depends on **what it is about**.
`140026` is about the launching body — its deuterium — so another planet may
well fly. A full slot list is about the account and will refuse identically
everywhere. The slot counters (`fleetCount` / `maxFleetCount`,
`expeditionCount` / `maxExpeditionCount` on `fleetDispatcher`) tell those apart
without needing a code for every server message.

## Recall ("Zawróć")

Only a leg still flying **to its target** (outbound, not yet arrived) can be
recalled. On recall the fleet reverses and flies home; the new home-arrival is
`now + time-already-elapsed-outbound`.

- **Two-way mission recalled:** the return row already existed — it **stays**
  (same id), only its arrival **time** moves earlier. The outbound is abandoned.
- **One-way mission recalled:** there was no return row — one is **created**
  (a new id). The fleet is now a return flight heading home.

So a return row is the norm for *every* two-way mission from the start; recall is
just an *extra* way a one-way mission acquires one.

**A return leg itself cannot be recalled.** So when a return row leaves the event
list, the fleet is home, whatever arrival time an observer stored earlier. The
trap: a recall moves the return arrival EARLIER (e.g. an espionage to 16 recalled
after an hour comes home after another hour, not at the original return time).
An observer that missed the recall still holds the old, later time, so "the row
vanished before its arrival" reads like a recall, when it was really a landing.
Only an OUTBOUND row vanishing early means a recall, and even then the fleet's
`data-fleet-id` usually lives on in a return row. (Identity matters: a
two-way recall keeps the row id — any lock/marker tied to it survives, only the
time refreshes; a one-way recall is a brand-new id.)

## Phalanx — and the routes it can't see

The Sensor Phalanx lets another player scan a system and **read the exact arrival
and return times** of fleets moving to/from a body there. That lets an attacker
land an attack the *second* your fleet touches down — too fast for you to fire
another request to re-save it. The fleet is then destroyed and looted at that
instant. This is why the **landed** moment is the dangerous one.

Two locations **cannot be phalanxed**:

- **Moons** — a fleet leaving from / arriving at a moon is invisible to phalanx.
- **Position 16** ("boundless space" / the expedition slot) — no player can sit
  there and it can't be scanned.

## Fleet-save (FS)

A fleet-save keeps a valuable fleet *in motion* (or parked on a safe body) so an
incoming attack hits an empty planet. The dangerous moment is **touchdown**: the
instant the fleet lands it sits exposed until you move it again.

Because phalanx-visible landings can be timed by an attacker, good fleet-saves
use **undetectable routes**: launch from a **moon**, and/or send to **position
16**. The fleet then rounds-trips through deep space and comes home with a
return time nobody else can read.

**Espionage to position 16 is gone (2026-12 patch).** Until then the game
allowed expedition *or espionage* at 16, and a small espionage to 16 was the
standard phalanx-proof shuffle — a short round trip that targets no player.
Since the 2026-12 patch the game no longer accepts Espionage to 16. Anything
older that says "espionage → 16" (the marker table below, old fleet-save notes)
describes the pre-patch game: such fleets can no longer be launched.

**Travel (mission 16) replaces it.** The same patch added a mission the game
calls `MISSION_TRAVEL`, id **16** ("Podróż" in the PL client): fly to the
coordinates and back, with no event at the target. Observed on the fleet form
(2026-12, test universe):

- For a target at position 16 the target check returns exactly two allowed
  missions, `orders[15]` (Expedition) and `orders[16]` (Travel); the target is
  named "boundless space" as before.
- Travel has **no holding time** (the holding / expedition-time row stays
  hidden) and **cargo is allowed**, so resources can ride along — it is a full
  fleet-save, not just a ship shuffle.
- It is a plain round trip: total flight = 2 × one-way, where an expedition
  to the same slot adds its holding time on top.
- The native form has a normal mission button for it (`#button16` /
  `#missionButton16`), shown like any other when `orders[16]` is true.

- In the event list a Travel fleet's return leg is an ordinary own-fleet row:
  `data-mission-type="16"`, `data-return-flight="true"`, a `.friendly`
  countdown, origin = the launching body, destination = the position-16
  coords; the mission tooltip reads "Travel (R)". So anything that keys on
  "own round-trip return leg" (fleet-save detection, landing markers) treats
  it exactly like the old Espionage → 16.

- Both legs are listed from the moment of the send, like any round trip: an
  outbound row and a return row whose `eventRow-` id is the outbound's + 1
  (observed: outbound arriving at `sent + 973 s`, return at `sent + 1946 s`
  — exactly twice the one-way time, nothing spent at the destination).

Not yet observed: which other targets allow Travel (only position 16 was
checked).

A **Deployment between a planet and its own moon** (same slot, moon-side
invisible to phalanx) remains the other short own-body shuffle — but it is
one-way: the fleet stays on the other body unless recalled.

**AGR 13.2.0 does not know mission 16.** Its fleet2 panel replaces the native
one and builds the mission bar from a fixed list without 16; its Fleet save
option offers missions 1–9 and 15 only. On fleet2 its Fleet save routine keeps
a position-16 mission only when it is Expedition or Espionage, and it accepts
Espionage at all only when the body has probes — so "Espionage → 16" now ends
either on a mission the game refuses, or (no probes on the body) on AGR's
**Expedition fallback with the send enabled**. AGR does accept mission 16 once
picked, because it validates the pick against the target check's `orders` map
alone; it also takes an initial pick from a `mission=` page-URL parameter.

## How OG-E maps this to planet markers

`features/badges` paints a tiny status marker beside each of your bodies, on the
body where each leg **lands** (return → home, outbound → target), if it is yours.
Authoritative logic lives in `pure.js`; this is the summary.

| Marker | Meaning |
|---|---|
| 🟥 red **square** | incoming attack — a foreign aggressive fleet (attack / ACS-attack / espionage / moon-destroy) landing at you |
| 🟡 "FS" (text) | fleet-save **in motion** — detected by ship-count + flight-time (an espionage → 16 too, but only when it passes the same thresholds; a lone probe parked on 16 gets no marker) |
| 🟠 "FS" (text) | a detected fleet-save that **landed** and sits exposed — durable (no timer), synced cross-device; clears only when the fleet re-saves/departs that body or you dismiss the landing |
| 🔴 red **circle** | your attack / spy on a real player |
| 💙 blue heart | your expedition |
| 🟢 green | logistics (transport / deploy / ACS defend) |
| 🔵 blue | recycle |

- **Mine = round** (plus a heart for expeditions, "FS" rendered as text); the
  **external threat = square** (the odd, angular, "from-outside" shape).
- **Priority** — one marker per category, **max 3 per body**, highest wins:
  `threat → FS → my-aggression → expedition → logistics → recycle`. Usually 1
  marker, sometimes 2, rarely 3 (the critical "landed FS + incoming attack" on
  one body always fits).
- **Excluded** (never marked): colonisation (7) and discovery (18) — sent in
  bulk, pure noise; and foreign *friendly* arrivals.
- **Position 16 rule:** a mission there targets no player, so it is never
  aggression — espionage → 16 is flagged FS (covert save), expedition → 16 is a
  heart. Below the FS detection threshold a small espionage → 16 still shows
  yellow "FS" (the maneuver), but the orange landed-state and ntfy reminders
  stay threshold-gated.

The markers are purely passive: every byte is read from the event list OGame
itself renders. OG-E never queries the server.

## Galaxy view — what one slot can hold (`galaxyContent`)

The galaxy view's `fetchSolarSystemData` answer lists every position 1..15 as
`{ position, planets: [...], player, availableMissions, positionFilters }`.
`planets[]` holds every space object at that position, discriminated by
`planetType`:

| `planetType` | Object | Notes |
|---|---|---|
| 1 | planet | carries `playerId`, `activity` |
| 2 | debris field | never a colony |
| 3 | moon | carries `playerId`, `activity`, diameter in `size` (a string) |
| 4 | **Orion anomaly** | no `playerId`; `anomalyLevel`, `anomalyLevelColor`, `difficulty`, `isPvp`, `despawnIn` (seconds), its own `activity`, `availableMissions` |

An **empty** position still carries a `player` block: the placeholder
`{ playerId: 99999, playerName: <localised "deep space"> }` (Polish: "Bezgraniczna
dal"). It is never a real player.

**Orion anomalies (game version with Orion, 2026-12).** An anomaly is a
temporary space object that belongs to no one. Two shapes were observed:

- **In an empty slot:** `planets` holds only the anomaly, `player` is the 99999
  placeholder and `positionFilters` still reads empty. The anomaly can show a
  fresh activity marker (`showActivity: 15`).
- **Sharing a player's slot:** the planet and moon come first, the anomaly last.
  `player` is the real owner and the anomaly still has no `playerId`.

*Wrong intuition, corrected:* "every live entry in `planets[]` is somebody's
body". It held until Orion. Counting an anomaly as a planet makes an empty slot
read as colonised by player 99999 (a stranger "moving in"). It also lets the
anomaly's activity marker stand in for a planet's whenever it is listed first.
An anomaly must be dropped from `planets[]` before the slot is classified.

## The activity marker ("aktywka") — exact encoding

Confirmed on live payloads (2026-07-04); consumed by the Spyglass routine
tracker (`domain/routine.js`, `domain/activityObs.js`). OGame tracks activity
**per body** — a planet and its moon carry independent markers.

The galaxy view (`fetchGalaxyContent` JSON) exposes, per planet/moon, an
`activity: { showActivity, idleTime }` block:

| Game state          | JSON                               | Meaning                                    |
|---------------------|------------------------------------|--------------------------------------------|
| fresh dot, no digit | `showActivity: 15, idleTime: null` | interacted with **0–15 min** ago (exact minute hidden) |
| minute shown        | `showActivity: 60, idleTime: N`    | interacted with **exactly N minutes** ago (15 ≤ N ≤ 60) |
| no marker           | `showActivity: false`              | no interaction in the last **60 min** (or never) |

So the resolution is: a coarse "<15" band, the **exact minute** in the 15–60
band, nothing past 60 — the ceiling is 60, not 45/59. A spy report's
`data-raw-activity` mirrors the same encoding (`'*'` = <15 min, a number = the
minute, `-1` = none — **not** "1 minute ago").

**The marker means "this body was interacted with", NOT "the player is
online".** It fires on: the owner's own actions, the owner's fleet returning
(incl. a fleet-save landing), an incoming resource delivery or attack, and
**incoming espionage — including OG-E's own probes** (a re-scan within 15 min
shows the activity the previous probe caused). Any consumer must therefore
discount self-induced markers (see `domain/activityObs.js` / the read-side pass
in `domain/routine.js`) and must never label the signal "online".

## Catching a landed fleet-save via the activity marker (the aggressor's tell)

The single most common aggressor tactic: catch a **returning fleet-save that
landed on a moon while its owner is offline** — the fleet sits exposed until the
owner logs in to re-save it, so it can be spied and destroyed. The activity
marker gives it away, using the "activity ≠ online" asymmetry **offensively**:

- A human *playing* leaves marks on **several** bodies (they hop planets, use
  their main). So a lone fresh marker on **one moon**, with **every other body
  of that player quiet** (no marker, i.e. >60 min), is not a human at the
  keyboard — it's a **mechanical event on that moon**, and the most common one is
  a fleet-save touchdown.
- The signal is **NOW-only**: the moon marker fades after ~60 min, so it must be
  read fresh and acted on fast.
- It is a **candidate, not a certainty** — the same marker fires for a foreign
  attack/probe on that moon or a brief owner login. A probe (one deliberate tap)
  is what confirms the fleet. The tool's copy says *"possible fresh fleet — spy
  to confirm"*, never *"fleet is there"*.

**OG-E detection — `domain/fleetLanding.js` (`detectFleetLanding`).** Pure, over
the galaxy activity rings (`state/activityObs`) the player gathered passively.
Fires when: exactly ONE of a watched player's bodies is *fresh-active* (a
positive marker seen within `FRESH_LOOK_MS`), it is a **moon**, and ≥1 other body
is *recently-seen quiet* (a `-1` look within `QUIET_COVERAGE_MS`). Two honesty
gates are load-bearing: **coverage** (we can only call the other bodies "quiet"
if we LOOKED at them recently — bodies with a stale/no look are `unknown` and
lower the coverage the UI shows; never over-claim), and the **self-induced skip**
(a fresh moon we probed ourselves within `SELF_WINDOW_MS` is our own light, not a
landing — belt-and-braces over the ring's append-side discount). A hit boosts
that moon to the top of the probe plan (`scanPriority.STRIKE_BOOST`, past the
scan-bodies filter and the freshness gate) so the FAB proposes spying it first,
and flags it on the dashboard (🎯 row marker + dossier banner). It **respects
scan-'off'** (an explicit "don't probe this player" wins; the flag still shows)
and never auto-sends — the confirming probe is one deliberate tap.

## Colonization — position size re-roll & slot release

Colonizing an empty position generates a planet whose size (field count) is
**randomly drawn** from that position's range. The draw is **per-colonization,
not per-slot**: the *same* `g:s:p` gives a *different* size every time it is
colonized. So the standard strategy is to **abandon a small roll and
re-colonize the exact same slot** to roll for a bigger planet — the retained
old field count carries no information about the next roll. (OG-E has no
planet-size data from the public API — the API never exposes fields — so this
size knowledge only ever comes from visiting the planet.)

**A slot is not released the instant you give it up.** OGame frees an abandoned
position on its **daily cleanup sweep at 03:00** (server time), and only for
planets abandoned **at least 24h earlier**. Until that sweep a colony ship sent
there is refused; after it the position is colonizable again (a fresh re-roll).
OG-E's model: the slot re-enters the candidate pool at the **first 03:00 that is
≥ 24h after give-up** (see `domain/colonizeDecisions.abandonRecolonizableAt`).
The weekly `universe.xml` lags this by up to 7 days and may still list a freed
slot as ours, so the picker overrides that stale occupancy with the local
"freed" fact.

**That model is not the whole story — observed 2026-11-22 on a young universe.**
Two positions abandoned on 2026-11-20 at ~15:56 were still refused on 2026-11-22
**after** 03:00 — the moment the rule above says they are free. The refusal came
back as `140016` ("reserved"), the same code as a planet-move hold, not a code
of its own, and it showed up both on checkTarget and on the send itself. So
either the hold after a give-up is longer than "first 03:00 ≥ 24h" on some
servers, or the sweep does not release every slot it should. We do not yet know
which, nor how long the hold really lasts.

**A colonization is processed well AFTER its arrival time.** Measured
2026-11-25 on a busy young universe, six landings in a row: the colonization
report was filed **10–16 s** after the fleet's `data-arrival-time` (10, 10, 12,
16, 14, 12 s). Until then the server has not created the planet, so a full page
load in that gap serves a `#planetList` without the new colony. Pages loaded
4–6 s after the report always had it. The wrong intuition was *"a page loaded
a second or two after arrival already shows the colony"*. OG-E's first
version waited a fixed 2 s and kept offering a reload that came too early.
Shortly after landing, the planet count can look one short of the astrophysics
cap while the server is in fact still creating the colony.

How the open page learns about it, without any request of its own:

- The report is a message of type **30** ("Raport osiedleń"), in the Economy
  sub-tab (`getMessagesList` with `activeSubTab=3`). Its `rawMessageData`
  carries `data-raw-coords` / `data-raw-targetPlanetCoordinates` (the colonized
  slot), `data-raw-colonizationSuccessful` (`'1'` on success, empty on failure),
  and a `data-raw-timestamp` that marks when the server **processed** the
  landing, not the arrival itself.
- When a report is filed, the server pushes
  `42/frontendactions,["refreshMessagesData",{"type":"refreshMsgData"}]` over
  the game's own socket.io connection (port 24465). The game's handler does
  only one thing with it: `reloadComponent('newmessagesindicator')`, one GET
  that re-renders `#newmessagesindicatorcomponent` with the new unread count
  in `data-new-messages`. A growing counter on an open page is therefore the
  server saying "a report was just filed". It does not say which kind.

The wrong intuition worth writing down: *"once the release time has passed, the
`abandoned` record is just history, and a later `reserved` about the same slot
can never conflict with it."* It can. A given-up slot that the game keeps
holding past our computed release produces exactly that pair — an old
`abandoned` and a fresh `reserved` for the same coordinates — and anything that
treats `abandoned` as final will quietly bring the slot back into play.

**Measured on a real universe** (s163-pl, 1474 recorded colonizations over 106
days): **375 distinct slots**, one of them re-colonized **9 times**, and **319
slots produced more than one distinct field count** across their re-rolls. Field
counts ranged **182–387**. That is the re-roll rule above, quantified — and the
reason the histogram keeps every observation including abandoned ones (small
rolls are abandoned fast, so pruning them would empty the left tail).

**The home planet is not a colonization draw.** Every account starts with one
planet handed out at registration; its field count comes from the game's starter
rules, not from the per-colonization re-roll above, and it sits at the small end
— nobody would keep a *colony* that size. It is also, at that moment, a
completely empty planet (`0/x` fields used), so it looks exactly like a fresh
colony to any "nothing built yet" test. That combination is a trap for a
field-size dataset: it is the one planet that passes such a gate on a brand-new
account, and it drags a young distribution down.

Two rules make it identifiable without reading names (which are localised and
renameable): **you cannot abandon your last planet, and the home planet cannot be
abandoned at all**. So an account showing exactly ONE planet in the planet bar is
always sitting on its starting planet, and the second planet an account ever owns
is by definition a colony.

**How a planet's field count is built up.** In order:

1. the **natural roll** for the position. For position 8 it is **156–252,
   mean 204, σ = 16**, and its shape is NOT normal (see below);
2. **diameter bonuses**, which multiply the planet's **diameter**, never its
   field count:
   - Discoverer player class: **+10 % diameter**. The Kaelesh lifeform tech
     *Discoverer Enhancement* raises Discoverer class bonuses by a summed
     percentage `E` (+0.2 % per level per planet, boosted by the lifeform tech
     multipliers), so this term is `+10 % · (1 + E)`;
   - Researcher alliance class: **+5 % diameter** (not boosted by `E`).

   The two class bonuses **add** (`1 + 0.10·(1+E) + 0.05`); they do not
   multiply (`(1 + 0.10·(1+E)) × 1.05`). The question was open on the Polish
   forum since 2021, with an estimate that it needed 20 000–50 000
   colonizations. It did not: knowing the centre of the natural roll is
   enough. On 926 colonizations with the bonus read from the game (+20.37 %),
   the additive model gives a natural mean of 203.1 ± 0.5, the multiplicative
   one 200.6, and the likelihood favours addition by 25.8 log-units (about
   10¹¹ : 1). Every other variant tried — `E` also boosting the Researcher
   part, the Researcher 5 % applied to fields instead of diameter, the server
   bonus added before the multiplier — is off by 7 to 30 standard errors.

   The game rolls a **diameter**, and the field count is derived from it:
   **`fields = floor((diameter_km / 1000)²)`** before the server's bonus
   fields. Checked on eight bonus-free planets of another server (position 1,
   +30 bonus fields). Seven match to the field. Two of them, 152.87 → 182
   and 141.99 → 171, show the game **truncates** rather than rounds. The
   eighth had 19 extra fields from a level-3 Terraformer. Fields therefore
   grow with the **square** of the diameter, so

   ```
   m      = 1 + 0.10 · (1 + E) + 0.05      (diameter multiplier)
   fields ≈ natural · m²                    (before steps 3–6)
   ```

   Example: `E = 53 %` gives `m = 1.203` and `m² = 1.447`, so a +20 %
   diameter bonus means **+45 % fields**. The wrong model, *"the bonus
   percentage is added to the field count"*, underestimates big rolls by
   dozens of fields. The game shows the Discoverer part directly: on the
   *Lifeform bonuses* page the Discoverer class section lists "planet size"
   as base 10 % and "with bonus" 10 % × (1 + E), next to the class total E;
3. the server's flat **bonus fields** (+30 on s163-pl), added as a constant
   after the multiplier. It is a server setting (`bonusFields` in
   `serverData.xml`), not part of the roll, and it applies to EVERY planet
   retroactively: the "Orion" update (2026-11-30, ~10:00 CET) raised it from
   30 to **70** on every server, and every existing planet showed +40 fields at
   once (confirmed in game on all of one account's planets; s280-pl and s284-pl
   both report 70). A field count recorded before that date is therefore 40
   lower than the same planet today — compare like with like;
4. **items** that add fields;
5. the **Terraformer**, which adds fields as it levels and itself occupies one
   field per level. Two measurements, level 3 = **+19** and level 14 = **+91**,
   fit **+6 per level plus +1 on every even level**, i.e. `floor(6.5 · L)`.
   The variant *"+1 on every odd level"* also gives 91 at level 14 but 20 at
   level 3, so it is out. Hence level 15 = +97, not +98 (not yet observed);
6. the Kaelesh lifeform's **Bio-Modifier**: **+2 fields per level**, active only
   while that planet's lifeform is Kaelesh. Switch the lifeform away and the
   fields disappear. Existing buildings stay, but nothing more can be built
   while the planet is over capacity. (Wrong figure once used in a model:
   "+200 per level".)

Only step 1 is random. That is why a planet is re-rolled for its natural roll
and everything else is stacked on afterwards. Because step 2 stretches the
whole scale, a target "10 fields below the maximum" in final fields is only
`10 / m²` ≈ 7 natural fields below 252 — much rarer than it sounds (next
subsection).

**Confirmed by the player** (the class percentages and how `E` applies) and
**measured**: on one Discoverer + Researcher account on s163-pl, 1818 position-8
colonizations (Apr–Nov 2026, `E` rising from ~47 % to ~53 %) back-solved through
`(fields − 30) / m²` give a natural mean of **203.9** and σ **16.5** — the
published 204 / 16, which were not used in the fit — and a monthly mean that
stays flat while `E` grew. Under either wrong model the monthly mean would
drift.

**Relocating a planet keeps its field count — always** (confirmed by the
player). Only the **temperature** changes: it is set anew within the
temperature range of the destination position, exactly as for a planet
colonized there. The wrong belief, *"relocation can improve the size"*, is
false. Rolling a large planet
on a high-field position and relocating it to a cold one for deuterium is
therefore a normal strategy.

**A dispatched colonizer does not always become a colony.** The fleet may be
recalled, the account may be at its colony cap, or some other event may stop the
colony forming — in which case no size is ever recorded and the position was
never actually taken. OG-E therefore treats a colonize send as a **hold, not a
commitment**: if no colony is recorded within ~4h of dispatch (and after the
fleet would have arrived), the slot returns to the candidate pool
(`domain/colonizeDecisions.sentExpiresAt`).

### Planet ids (cp) — one counter per universe

Every planet and moon gets an id (`cp`) from a counter that is **per
universe**, shared by planets and moons, and only ever grows. Each universe's
counter starts at the same base: in all 21 Polish universes checked
(`universe.xml`, 2026-11-13) the lowest ids are 33 620 176–33 620 179 (the
admin and team planets), plus a planet with id 1. A moon always has a higher
id than its planet.

**The wrong intuition:** *"cp ids come from one global counter across all
servers, so the same number never appears twice."* Because every universe
starts at ~33.62 million, ids on any server look like one continuous sequence.
They are not: 32 714 of 218 167 ids exist in two or more universes at the same
time. A **server merge assigns new ids** too — an account's next colony after
a merge was numbered 1.4 million lower than its last one on the old server.

What the counter does tell you is how many planets and moons a universe has
created: one mature universe went from 34.90 to 35.04 million in seven months
(~530–670 a day); a freshly merged one used 6 000–13 000 a day.

**Size is not a function of the id.** On 2398 colonizations of one account,
the natural roll shows no dependence on cp (residues mod 2…624, the gap to
the previous own colony), on time of day, galaxy or system, and none on the
previous roll (lag-1 correlation −0.05 ± 0.02 in cp order, sign not stable
between servers; 1 619 re-rolls of the same slot, r = −0.02). Seeding a
Mersenne Twister with the cp, in any of 140 simple variants, predicts no
better than chance.

### The natural roll is a sum of three uniform draws, not a bell curve

The position-8 roll behaves like the **sum of three independent uniform
draws** on the **field scale**, each about 32 fields wide (Irwin–Hall, n = 3, on 156–252). That
distribution has exactly mean 204 and σ = 96/√36 = 16, hard bounds, and a
**cubic** tail at each end:

```
P(natural ≥ x) ≈ (253 − x)³ / 202 800        near the top (x ≥ ~221)
```

(The 253 treats the drawn size as continuous on [156, 253), so a planet shown
as 252 is any draw in [252, 253).) Each field closer to the maximum is therefore
far harder than the last: relative odds 1 : 8 : 27 : 64 : 125 for 1, 2, 3, 4, 5
fields from the edge.

| Natural ≥ | One in (sum of 3) | One in (normal 204/16) |
|---:|---:|---:|
| 240 | ~90 | ~80 |
| 245 | ~390 | ~190 |
| 247 | ~940 | ~250 |
| 250 | ~7 500 | ~450 |
| 252 | ~203 000 | ~670 |

**The wrong intuition:** *"the roll is normally distributed with mean 204 and
σ 16"*. That describes the middle well, so it survives casual checks, but
it overstates the top: 250 by ~17×, 252 by ~300×. The same three numbers
(252 ≈ 200 000 tries, 250 ≈ 7 500, 247 ≤ 1 000) were posted independently
on the Polish forum by a player who had studied the distribution, and they
match the sum-of-three model almost exactly.

Measured on the same 1818 colonizations: **excess kurtosis −0.41** (sum of
three: −0.40; normal: 0), skew −0.02. Goodness of fit favours the sum of three
(KS 0.022 vs 0.030 for the normal, χ² 12.2/10 bins vs 26.0/12). The highest
natural roll in the set was ~249, and nothing reached 250. The normal model
expected ~4 such rolls, the sum of three ~0.07.

**On the field scale, not the diameter scale.** Since fields are diameter², a
sum of three draws on the *diameter* would be a different distribution of
fields: mean 201.4, skew +0.10. Simulated, it is rejected by the same data:
mean **203.9 ± 0.4** against 204.0 for the field-scale model, and skew −0.02
± 0.06 against +0.00. So the game draws a diameter in a way that makes
**diameter²** (the field count) a sum-of-three. In practice: compute odds on
fields, not on kilometres.

**The bonus multiplies the REAL-valued roll, not a whole number.** With one
fixed bonus (+20.37 % diameter, ×1.44889 fields) on 514 colonizations, 29 of
the 97 distinct field counts seen (281, 288, 291, 294, …) cannot come from
`floor(N × 1.44889) + 30` for any whole N — consecutive whole rolls skip about
every third value. Only a fractional roll produces them, so the game computes
`floor(S × m²)` on the continuous draw S and truncates once, at the end.
The practical top is `floor(252 × m²) + bonus fields` (395 at ×1.44889); the
sliver of a "252" draw above 252 could add one more field, at ~1 in 3 million.

**Not a sum of three WHOLE numbers.** A natural reading of "sum of three
draws" is three whole numbers (e.g. 52–84 each) added up. On a second sample
(569 colonizations at one fixed +20.37 %), 194 of them show a field count that
such a whole-number roll could never produce, so that variant is ruled out.
Parity carries no signal: 50.8 % of those counts are even.

**Not a mean of three whole numbers either** — corrected 2026-11-22. On 569
colonizations a mean of three whole draws (steps of ⅓ field) and a continuous
draw looked equally good (log-likelihood −2565.0 vs −2564.1), and the note
above once left the question open. With 926 colonizations at the same fixed
bonus the ⅓ lattice loses by 7.5 log-units; in 400 simulations where the
lattice was true, none scored that low. A ⅙ lattice is ruled out the same
way; anything finer than ~0.1 field is indistinguishable from continuous with
field counts alone. It matters at the top: a ⅓ lattice would make a natural
252 one in ~913 000 colonizations instead of ~203 000. The three draws also
have **equal widths** (best fit 31/31/38 % of the range, no better than
equal; a 50/25/25 split loses 12 log-units).

**The top edge is known only to about half a field.** The formulas above
treat the roll as continuous on [156, 253). On 2398 colonizations the data
lean slightly towards [156, 252] (natural mean 203.8 ± 0.3 against 204.5;
free-edge fit puts the top at 252.7, 95 % 251.5–253.9). Two standard errors
is not a verdict, but the edge matters for the tail: 247+ is one in 939 with
the top at 253 and one in 1 573 with it at 252; 250+ one in 7 500 or 24 600.
The diameter (whole km, ~0.04 field near the top) resolves this, which is
why OG-E records it with each new colony.

**Histogram noise, for scale.** With ~2 000 colonizations spread over ~90
one-field bars, a bar holds ~22 colonies and swings ±5 (±20 %) by chance alone;
measured, the bars' dispersion against the model is 1.00 — pure noise. Halving
that wobble takes four times the colonizations.

The field range of every position is in the table below.

### Position table — fields, temperature, energy, deuterium

Per-position parameters before any bonus, from a community reference table
compiled on the Polish forum (2021-07-12). Every cell that can be checked
independently was checked on transcription: each field σ equals
`(max − min) / 6` (the sum-of-three model above), every temperature range is
40 °C wide, and the satellite and deuterium columns are reproduced exactly by
the two formulas below. P1 96–172 and P8 156–252 also match our own data.

| Pos | Fields min | avg | max | σ | Max temp °C | Satellite energy | Deuterium factor | Mine bonus |
|---:|---:|---:|---:|---:|---|---|---|---|
| 1 | 96 | 134 | 172 | 12.67 | 220…260 | 60…66 | 0.56…0.40 | crystal +40 % |
| 2 | 104 | 140 | 176 | 12.00 | 170…210 | 51…58 | 0.76…0.60 | crystal +30 % |
| 3 | 112 | 147 | 182 | 11.67 | 120…160 | 43…50 | 0.96…0.80 | crystal +20 % |
| 4 | 118 | 163 | 208 | 15.00 | 70…110 | 35…41 | 1.16…1.00 | — |
| 5 | 133 | 182 | 232 | 16.50 | 60…100 | 33…40 | 1.20…1.04 | — |
| 6 | 146 | 194 | 242 | 16.00 | 50…90 | 31…38 | 1.24…1.08 | metal +17 % |
| 7 | 152 | 200 | 248 | 16.00 | 40…80 | 30…36 | 1.28…1.12 | metal +23 % |
| 8 | 156 | 204 | 252 | 16.00 | 30…70 | 28…35 | 1.32…1.16 | metal +35 % |
| 9 | 150 | 198 | 246 | 16.00 | 20…60 | 26…33 | 1.36…1.20 | metal +23 % |
| 10 | 142 | 187 | 232 | 15.00 | 10…50 | 25…31 | 1.40…1.24 | metal +17 % |
| 11 | 136 | 173 | 210 | 12.33 | 0…40 | 23…30 | 1.44…1.28 | — |
| 12 | 125 | 156 | 186 | 10.17 | −10…30 | 21…28 | 1.48…1.32 | — |
| 13 | 114 | 143 | 172 | 9.67 | −50…−10 | 15…21 | 1.64…1.48 | — |
| 14 | 100 | 134 | 168 | 11.33 | −90…−50 | 8…15 | 1.80…1.64 | — |
| 15 | 90 | 127 | 164 | 12.33 | −130…−90 | 1…8 | 1.96…1.80 | — |

- **Fields** are natural (no class bonus, no server bonus). Class bonuses
  multiply them by `m²` (see above): Researcher alone ×1.1025, Discoverer alone
  ×1.21, both ×1.3225, before any Discoverer Enhancement.
- **Max temp** is the planet's maximum temperature, drawn uniformly within the
  40 °C band (σ 11.54). Satellite energy and the deuterium factor are given at
  both ends of that band.
- **Solar satellite energy** = `floor((140 + T) / 6)`, where `T` is the max
  temperature.
- **Deuterium production factor** = `(360 − T) / 250` (= `1.44 − 0.004·T`),
  multiplying the synthesizer's base output. Cold outer positions produce up to
  ~2× the deuterium of P1.
- **Mine bonus** is the position bonus to base production: metal on P6–P10
  (peak +35 % on P8), crystal on P1–P3.
- Position 8 has both the widest field range and the metal peak. That is why it
  is the standard position to roll big planets on, and relocation (field count
  kept, temperature re-set) is how such a planet is moved somewhere cold for
  deuterium.

## Planet identity — the `cp` counter

Every body OGame creates gets a **`cp` id from one server-wide, monotonically
increasing counter**. It is not per-player and not derived from coordinates.
Three consequences OG-E depends on:

- **`cp` is the only stable identity for a planet *instance*.** Coordinates are
  not, because the same `g:s:p` gets re-colonized repeatedly (see the re-roll
  section above) and each re-colonization is a *different planet* with its own
  field count. In the measured universe, 1474 colonizations occupied only 375
  distinct coordinate slots, and 319 of those slots carried conflicting field
  counts across re-uses. Any dedup or cross-device merge keyed on coords instead
  of `cp` would therefore collapse ~75% of the histogram dataset and silently
  bias it.
- **A re-colonization mints a NEW, higher `cp`.** So "same slot, new planet" is
  detectable without any timestamp.
- **Consecutive colonizations usually get consecutive `cp`.** Because the
  counter is global, other players' colonizations interleave — but on a quiet
  server a player colonizing several slots in a row lands on an unbroken run.
  Measured: **1178 of 1473 gaps between sorted `cp` values were exactly 1**,
  collapsing the whole set into **296 contiguous runs** (longest 24). This is
  what makes a run-length index over `cp` dramatically smaller than the ids
  themselves (13.3 KB → 1.4 KB in that dataset); see
  [`src/domain/cpRanges.js`](../src/domain/cpRanges.js).

Timestamps are **not** a substitute for `cp` as an identity: OG-E stamps its own
observation time, so two devices observing the same fresh planet produce two
different values, and a batch of planets recorded in one page-load shares a
single value.

## Flight distance — the arithmetic that ranks "who can reach me"

OGame's flight distance between two coordinates (the value that drives flight
time, and therefore every "is this neighbour a threat" judgement):

| relation | distance |
| --- | --- |
| different galaxy | `20000 × Δgalaxy` |
| same galaxy, different system | `2700 + 95 × Δsystem` |
| same system, different position | `1000 + 5 × Δposition` |
| same position | `5` |

Both axes wrap on a **donut** server (galaxy 9 → 1 is ONE hop; system 499 → 1 is
one step), and the game always flies the wrapped shortest path — so a naive
`Math.abs` delta hides exactly the closest aggressors. The server's own donut
flags say whether each axis wraps.

**The galaxy count is per server, so the wrap point is too.** Older universes
have 7 galaxies; the universes formed by the November 2026 merge have 9
(serverData `galaxies`). A wrap computed on the wrong count turns the far edge
into a neighbour: on a 9-galaxy donut galaxy 7's neighbours are 6 and 8, and
galaxy 1 is three hops away — on a 7-galaxy one it would be the next galaxy.
Read the count from serverData; never assume one.

**The comparison that is easy to get wrong:** one galaxy hop costs 20000, which
equals `2700 + 95 × 183` — so **"1 galaxy away" is FARTHER than 182 systems away
inside your own galaxy**, and almost exactly as far as "200 systems" (21700).
A neighbour one galaxy over is not a near neighbour. OG-E got this wrong once,
colouring "1 gal" as near while "200 sys" read as far, by thresholding each axis
separately instead of reducing both to a distance first.

Constants and the reduction live in
[`src/domain/geometry.js`](../src/domain/geometry.js) (`GALAXY_STEP`,
`SYSTEM_BASE`, `SYSTEM_STEP`, `GALAXY_IN_SYSTEMS`, `flightDistance`) — that is
the ONE place coordinates become distance; never re-derive it per feature.

## Flight time and fleet speed — from distance to seconds

Flight time for one leg, in seconds:

```
t = round( ( 3500 / s · √(10 · d / v) + 10 ) / U )
```

- `d` — flight distance (section above);
- `v` — the speed of the **slowest ship in the fleet**: a fleet always flies at
  its slowest member, so a faster cargo ship gains nothing while a slower escort
  is in it;
- `s` — the speed setting as a fraction (`1.0` = 100 %, `0.9` = 90 %…);
- `U` — the server's fleet speed factor for that mission type (peaceful, war or
  holding). **Expeditions fly at the peaceful factor.**

Checked against the game: a Reaper fleet at v ≈ 45 500 from position 15 to the
expedition point (position 16, `d = 1005`) on a peaceful ×2 server gives 827 s
= **13:47** each way, which is what the game shows. The fixed-speed RIP formula
in [`src/domain/geometry.js`](../src/domain/geometry.js) (`niszczHours`) is the
same equation with `v = 310`, `s = 1`, `U = 1`.

**An expedition's round trip** is `t_out + hold + t_back`. The hold is the
duration you choose at send, and it is **not divided by `U`**: with a 1 h hold
the same Reaper fleet needs 87:34 on peaceful ×2, ~78:24 on ×3 and ~73:48 on ×4.
The faster the server, the more the fixed hold dominates the cycle.

### Speed bonuses add up on the ship's BASE speed

```
v = v_base · (1 + drive bonus + lifeform bonuses + class bonuses)
```

Every bonus is a percentage of the ship's **base** speed, summed. None of them
multiplies a speed that already includes another bonus. Drive research gives
+10 % (Combustion), +20 % (Impulse) or +30 % (Hyperspace) of base speed per
level, so a Reaper (base 7 000) gains +2 100 per Hyperspace Drive level.

**The wrong intuition:** *"a lifeform speed bonus multiplies the final speed."*
It does not, and the difference was measured. With a test fleet whose
lifeform Telekinetic Drive bonus was +3.61 %, the additive model predicted a
4:01 flight and the multiplicative one ~3:58. The game showed **4:01**. The same
additive rule was confirmed for the Researcher alliance-class bonus, the
lifeform Plasma Drive and the Large Cargo Overclock.

**The Researcher alliance-class expedition speed bonus applies in BOTH
directions**: the flight out and the flight home. (It was once assumed to apply
only one way.)

## Highscore types — which `type` is built, lost and destroyed

The public `highscore.xml?category=1&type=N` feed (players) numbers its tables:

| `type` | Table |
|---|---|
| 0 | Total |
| 1 | Economy |
| 2 | Research |
| 3 | Military (current fleet + defence; carries the `ships` count) |
| 4 | Military **lost** |
| 5 | Military **built** |
| 6 | Military **destroyed** |
| 7 | Honour |

The three lifetime military tables are tied by an accounting identity:

```
built (5) = current military (3) + lost (4)
```

**The wrong intuition:** *"type 5 is destroyed, type 6 is lost."* OG-E shipped
with exactly that for a long time, so its "kill history" was really a
"built ever" history: it rewarded anyone who builds and loses a lot (miners
and expedition players burning cargo ships), and the unused "lost" feed was
really the kills. Nothing in the XML names the table, so the mapping has to be
measured — and the identity above is what tells the tables apart, because only
one assignment satisfies it.

Measured on one mature server (about 1200 ranked players), among players with
a non-trivial score:

- `type5 = type3 + type4` holds within 2 % for **78 %** of players. Every other
  pairing of the three tables (`5 = 3 + 6`, `6 = 3 + 4`, `4 = 3 + 5`, …) holds
  for **under 3 %**.
- `type5 ≥ type3` for **99 %** of players — a "built ever" total can not be
  below what you currently own. The same test passes for only 59 % with type 4
  and 30 % with type 6.
- Where the identity misses, built is usually the larger side (14 % of players,
  by a median of ~19 % of built; 8 % miss the other way). The cause is not
  established: units that leave without combat (scrapping) would explain the
  first, and the three files being regenerated at different moments, or
  defence repaired after a fight, the second. Treat both as hypotheses.

Destroyed (6) is its own quantity, not derivable from the other three:
destroyed ÷ built has a median of ~0.12 and passes 1.0 for fewer than one player
in ten. That ratio is the cleanest public "this account lives off combat"
signal. A pure-defence account still scores destroyed points — its defence
shooting down attackers counts — so a high destroyed total alone does not
prove offence.

How much the wrong table mattered: ranking players by built instead of
destroyed kept ~78 % of the top decile the same, but moved 14 % of all players
by more than 20 percentile points.

The feed constants live in [`src/state/apiCache.js`](../src/state/apiCache.js)
(`HS_TYPE_DESTROYED`, `HS_TYPE_LOST`).

## Mine output, storage and the collection sawtooth

**Hourly output of a mine at level `L`** (before the player's own bonuses),
times the universe's economy speed (`<speed>` in `serverData.xml`):

| Resource | Formula | Plus basic income |
|---|---|---|
| Metal | `30 · L · 1.1^L` | 30 |
| Crystal | `20 · L · 1.1^L` | 15 |
| Deuterium | `10 · L · 1.1^L · (1.44 − 0.004 · Tmax)` | 0 |

**Position bonus** on the mine's own output: metal +35 % on position 8, +23 %
on 7 and 9, +17 % on 6 and 10; crystal +40 % on 1, +30 % on 2, +20 % on 3.
Deuterium falls with the planet's maximum temperature, which follows the
position (about 240 °C on 1 down to −110 °C on 15, ±20 °C per planet).

**Plasma technology** adds 1 % metal, 0.66 % crystal and 0.33 % deuterium per
level. The collector class adds 25 % to mine output. Lifeforms, items, crawlers
and officers add more, and none of those is visible in a spy report — so the
formula is a floor for the real rate, never the rate itself.

**Storage capacity** at level `L` is `5000 · floor(2.5 · e^(20·L/33))`.
Production of a resource stops when its storage is full. A stock ABOVE the
capacity is therefore only possible by delivery (a transport, a deployment) —
mines cannot overfill.

**Moons produce nothing.** Any resources on a moon were brought there.

**What this makes of a planet's stock.** A player has to move production to
safety, so a planet's stock is a sawtooth: it grows at the mine rate and drops
to about zero at a collection. Stock ÷ rate is the time since the last
collection. The hidden bonuses scale every planet of one player alike, so
planets collected together show the same stock-in-hours even when the rate
itself is unknown; the real rate can be measured from two reports of one body
with no collection between them (stock difference ÷ time difference).

**Measured on stored reports** (one universe, 47 players with at least one
report showing buildings, the rate not measured for any of them):

- Where a player collects everything at once, the planets agree closely: one
  player's four planets read 18.4 / 18.4 / 18.5 / 18.4 hours, another's six of
  nine fell within an hour of each other.
- Only 3 of the 47 showed such a sweep. Most had a single scanned planet, so
  there was nothing to compare; one large account showed sixteen planets
  emptied at sixteen different times (no common sweep at all).
- A planet with working mines and a stock of exactly zero occurs (sixteen
  planets of one account at once): production was off. It carries no timing.

**Wrong intuition, corrected.** "Fleet value" in a spy report includes solar
satellites and crawlers. They stand on every planet and never fly, so a naive
"where is the fleet" reading finds a fleet on every planet of a miner. Subtract
them before asking where the mobile fleet is.

The model lives in [`src/domain/collectionModel.js`](../src/domain/collectionModel.js)
and [`src/domain/hubModel.js`](../src/domain/hubModel.js).

## AntiGameReborn: "all" versus "most" on the fleet pages

AGR adds a second button beside the game's "select all ships" and "load all
resources": **most** (`#sendmost` on the ship page, `#mostresources` on the
cargo page). Read from AGR 13.2.0's own code:

- **Ships:** "most" selects, per ship type, `max(available − reserve, 0)`.
- **Resources:** "most" loads `available − reserve` per resource.
- **The reserve** is one AGR option, in its Fleet section: *"Remaining ships and
  remaining / preferred resources"*. It is the same for every planet. AGR's
  own Collect and Fleetsave routines read their reserves from two separate
  options of those routines.
- **With no reserve set, "most" equals "all".**
- **With a reserve at or above what the planet holds, "most" selects nothing**,
  and the game's "continue" button stays disabled — a state that looks like a
  hang to anything waiting for "continue" to enable.
- AGR's Polish labels for both "most" buttons read "select all" / "load all" —
  a translation slip, not a behaviour.

## Resource delivery by another player's fleet — message type 33

When a fleet of **another** player completes a Transport to one of your
bodies, the server files a message of type **33** (PL: "dostawa surowców przez
obcą flotę", sent by "Perymetr Obrony"; the title and sender are localised, the
type is not). Your own transports between your own bodies do not produce it.
Receiving resources from another player is what the game rules restrict as
"pushing", above all from a weaker player, so this is the message a player
must not miss.

Its `rawMessageData` carries everything without parsing the visible text:

- `data-raw-sourceplayerid` / `data-raw-sourceplayername` and
  `data-raw-targetplayerid` / `data-raw-targetplayername`: who sent it and who
  received it. The target id is your own player id.
- `data-raw-sourceplanetcoordinates` / `data-raw-targetplanetcoordinates`,
  with `…planettype` (`1` planet, `3` moon), `…planetid` and `…planetname`
  for both ends.
- `data-raw-cargo`: JSON `{metal, crystal, deuterium, food}`, the amounts
  delivered.
- `data-raw-resourcesbefore`: the same JSON shape, the target body's stock
  just **before** the delivery landed.
- `data-raw-timestamp` (epoch seconds) and `data-raw-date` (ISO, UTC).
