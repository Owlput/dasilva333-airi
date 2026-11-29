# Live values — the whole lifecycle

`HostServices.sharedValue` is the SDK's second storage port. It carries the value a control is moving right now:
in memory, in every window running the driver, versioned per key, never persisted. This document follows one value
from the moment a window creates its hub to the moment it is committed, discarded, or its last window goes away —
including the late-joining window, two writers racing, a slow or suspended receiver (§9), how a window repairs a
value it missed (`sync`), and every way a message can be refused.

The contract shape is `HostSharedValueInterface` (`src/contract/host-services.ts`), the implementation is
`src/host/shared-value.ts`, and the driver in this tree that uses it is `packages/model-driver-live2d` (the profile
body, `settings.view`, `settings.model.{modelId}.parameters`). The decision is
[P3-D27](./DECISIONS-PHASE3.md#p3-d27--a-drivers-cross-window-live-values-are-a-host-service-versioned-and-never-persisted);
the commit boundary is [P3-D28](./DECISIONS-PHASE3.md#p3-d28--storage-is-a-commit-the-driver-makes-not-a-stream-the-host-schedules)
and, for the profile body, [P3-D29](./DECISIONS-PHASE3.md#p3-d29--the-profile-body-is-a-draft-and-the-panel-says-when-it-differs-from-the-record).

## 1. Two ports, one edit

| | `sharedValue` | `storage` |
| :--- | :--- | :--- |
| Medium | process memory, per window | IndexedDB via unstorage, shared by every window |
| Read | synchronous (`get`) | asynchronous (`get`, a backend round trip) |
| Write | `set`, returns nothing | `set`, resolves when stored |
| Cross-window | yes, every window running the driver | yes, because the backend is shared, but not live |
| Survives a reload | no | yes |
| Who writes it | a control while it moves | the driver when the interaction is over (or on Save) |

A live value **shadows** the record it mirrors. Every driver read helper is live-first: while a draft exists, it is
what a mount draws and what a panel edits, even though the record still holds the previous value.

## 2. The objects

| Object | Scope | Where it is made |
| :--- | :--- | :--- |
| `DriverSharedValueHub` | one per **window**, keyed by driver id inside | `createDriverSharedValueHub()` in `createModelDriverAdapter` (`src/host/adapter.ts`); a window with several drivers has one hub and one facade per driver over it |
| `HostSharedValueInterface` | one per `(window, driver)` | `createDriverSharedValue(hub, driverId)`, handed to the driver as `services.sharedValue` (`createDriverWindowServices`) |
| `SharedValueChannel` | one per `(window, driver)` | opened lazily by the hub, `new BroadcastChannel('airi:model-driver:{driverId}:shared')`; `undefined` in Node (no `window`) |
| `Entry` | one per `(driver, key)` the window has written or received | `{ value, removed, version, writer }` in the hub's map; the same shape a `sync` exchange carries |
| watchers | one set per `(driver, key)` | created by `watch`, removed by its unsubscribe |
| messages | four kinds, one wire revision | `set` and `remove` (a write), `sync` (a request), `report` (a retransmission of what a holder has); the kind is checked before any field |

Two handles of one driver in one window share the hub, so a panel and the preview mount in the same window see each
other synchronously. A second driver in that window is namespaced by `driverId` inside the same hub and has its own
channel.

A host that constructs its own container without a hub gets an in-memory hub with **no channel** (the default in
`createDriverWindowServices`): live values work in that window and nowhere else. That is the honest default for a
single-window host, not a silent failure.

## 3. What a version is

```ts
// on every local write
clock = Math.max(clock, now()) + 1
version = clock

// on every decoded message, before the comparison
clock = Math.max(clock, message.version)
```

`now()` is wall time (`Date.now`), and the hub seeds `clock` from it at construction. The seeded clock is what lets a
window that opened **after** other writes still produce a version above values it never received; a counter starting
at zero would have its first writes ignored by every window that was already there. Because each write is
`max(clock, now) + 1`, a window's own writes strictly increase even inside one millisecond.

A receiver keeps a write when it is newer than the entry it holds:

```ts
!entry
|| incoming.version > entry.version
|| (incoming.version === entry.version && incoming.writer > entry.writer)
```

`writer` is a random per-window id minted by the hub. It exists only to break a same-version tie the same way in
every window: with a tie, the higher id wins in *both* windows, instead of each keeping its own copy forever.

The relation is a total order on `(version, writer)`. A window that has received a set of writes therefore ends on
the maximum of that set regardless of arrival order — an older write arriving later loses. Convergence needs only
that every window eventually receives the winner, which is what a broadcast channel gives and a lost message
delays. A `sync` request and its reports carry entries with the version they already have, so they enter the same
comparison and can only adopt; they never mint one (§4.10).

## 4. Lifecycle, in order

### 4.1 Creation

The adapter makes one hub per window at startup. Nothing is opened and no memory is used per key until a facade
writes or watches.

The hub mints `writer` once (`Math.random().toString(36).slice(2)` — a tie-break, not a security boundary) and seeds
`clock` from `now()`.

### 4.2 Opening the channel

The channel for a driver opens on the **first** of:

- `set` or `remove` (the write must be posted),
- `watch` (the window must be able to receive even if it never writes).

`get` does **not** open it: a window that only reads keeps no socket. The channel stays open until the hub is
disposed. In Node the factory returns `undefined` and is cached, so no channel is ever created and no handle keeps
the process alive.

### 4.3 A local write (`set`)

1. `clock = max(clock, now()) + 1`, `version = clock`.
2. The entry is replaced: `{ value, removed: false, version, writer }`.
3. Every watcher of that `(driver, key)` in **this** window is called synchronously with the value. One that throws
   is contained; the others still run.
4. The message is posted to the channel (opened here if needed):
   `{ v: 1, kind: 'set', key, value, version, writer }`.

The local half is already done before step 4, so a value that cannot be cloned still lives in the writing window;
the `postMessage` throw is reported through the hub's `onError`, which the adapter turns into a host log line.

Ordering inside a window is therefore: memory → watchers → network. A panel's own preview and a sibling mount in the
same window update before the message is even posted.

### 4.4 Delivery in another window

1. `decode` runs first. A message is trusted only when `v === 1`, `kind` is `set` or `remove`, `key` is a non-empty
   string, `version` is an integer ≥ 1, and `writer` is a non-empty string. The decoder **rebuilds** the message from
   those fields, so a stray field (a stale build's extra payload) cannot reach a receiver; a `remove` never carries a
   value through.
2. `clock = max(clock, version)` — this window's next write must beat a version it merely saw.
3. The entry is compared with the rule in §3. Equal-or-older writes are dropped here, before anything is notified.
4. An accepted entry is stored and the watchers are called with the value (`undefined` for a removal).

The receiver never re-posts, so a write cannot bounce. The message carries no driver id: the channel is the driver's
address, and a message on driver X's channel is applied to X.

### 4.5 Reading

`get(key)` answers from this window's map only: no backend, no channel, no await. It returns `undefined` when the
key was never written here, was removed, or the value is genuinely `undefined`.

It returns the exact object the writing code passed in (same window) or the structured clone the transport produced
(another window). Values are expected to be plain and small; the driver's helpers normalize to plain objects before
they publish.

### 4.6 Watching

`watch(key, handler)` registers in this window and returns an unsubscribe. It fires:

- on every local `set` / `remove` of that key,
- on every **accepted** remote write,
- never on a write that lost the version comparison,
- never as a replay of what already exists.

The last point is deliberate and is why a mount seeds itself from storage before it subscribes: a new watcher is not
told the current value by the transport, because `BroadcastChannel` does not replay and the hub keeps no per-watcher
snapshot.

A watcher that throws is skipped for that event; it does not affect its siblings or the write.

### 4.7 Removal

`remove(key)` is a write with `kind: 'remove'`, `removed: true` and a new version. The entry stays, so its version
keeps ordering later writes; only its value is gone. Locally, watchers hear `undefined`; remotely the same after the
version check.

A later `set` with a higher version revives the key. Nothing is deleted from the map.

The driver's watchers currently ignore `undefined` (`watchProfileBody`, `watchViewSettings`,
`watchModelParameters`): a removal means "nothing is editing this", not "the record is gone", so a mount keeps the
look it has applied.

### 4.8 The driver's commit

The commit is **not part of this port**, and nothing here knows it happened. The driver reads the live value and
writes the record through `storage`:

- `commitProfileBody` (profile body): `live → writeProfileBody → returns the written body`. The appearance panel
  commits only when the user presses **Save** (P3-D29).
- `commitViewSettings` / `commitModelParameters`: the render and parameters panels commit on the end of an
  interaction (P3-D28).

A commit does **not** clear the live value. That is what keeps the mount drawing the same value across the write and
makes a reload-free Save seamless; the live value simply equals the record afterwards, so `dirty` is false and a
fresh read returns the same body. If no window writes again, the live value is still memory and disappears with the
last window — the record is the part that survives.

The flip side is a rule every writer of a record must respect: **live wins over storage on every read**. A driver
path that changes a record the live value mirrors must either publish the live value too, or accept that a draft
keeps shadowing the new record until it is replaced or its window closes. In this driver, `writeProfile` (import,
profile creation) does not publish, and `removeProfile` leaves any live body in memory; a mount that is still
drawing it keeps doing so, and a commit refuses with `profile-gone` because the record is gone.

### 4.9 A window that opens later

There is no automatic replay and no handshake on subscribe. A new window starts with an empty map:

1. A mount seeds itself from `storage` (`readProfileBody`, `readViewSettings`, `readModelParameters` are live-first
   with a storage fallback), or a panel does the same on load.
2. It opens its channel when it first watches or writes.
3. It receives the **next** write of each key, from any window, and applies it per §4.4.
4. If it needs the value that exists now — not the next one — it calls `sync` (§4.10). The driver does that after a
   mount subscribes and when the appearance panel opens.

So a window opened mid-drag either catches the next pointer move or asks for the current entry; its own first write
is above everything it has seen *and* above its wall clock, which is what lets it take over without a handshake.

### 4.10 Repairing disagreement: `sync`

Disagreement is a delivery symptom. With everything delivered, the time-seeded clock and the writer tie-break leave
every window on the same value; a window can still fall behind — it opened after a write, its channel was not open
yet, or a message was lost — and then two copies exist that no later write reconciles by itself.

`sync(key)` repairs that **without minting a version**:

1. The requester posts `{ kind: 'sync', key, entry }`, carrying **its own entry** (or `null` when it holds nothing).
2. Every window applies that entry with the ordinary rule, and each holder **broadcasts** `{ kind: 'report', key,
   entry }` with the entry it holds — the same value, the same version.
3. Every receiver applies a report with the same rule; a report is never answered with another report.

One round therefore moves every entry to every window: the requester's entry reaches everyone in step 1, and each
holder's entry reaches everyone in step 2. Every window that receives all the messages ends on the maximum by
`(version, writer)` — the same value — because the relation is a total order and no entry was altered on the way.
A report older than the receiver's entry is dropped like any stale write, and a report equal to it is dropped too, so
windows that already agree apply nothing and no watcher runs.

What it is not:

- **Not a merge.** Two windows holding different edits are two writes; the version order picks one and discards the
  other, exactly as an ordinary concurrent write would. `sync` cannot invent a value that is both.
- **Not an election.** Nothing is minted, so asking cannot promote a reader's stale copy over an editor's newer one.
  Bumping a report's version would do exactly that: the last reporter would win.
- **Not a guarantee.** A window that misses a report stays behind until the next sync or write, and a peer running a
  build that predates these kinds ignores the request, so a mixed build degrades to "learn on the next write".

The driver calls it where hydration matters: `Live2DMount.vue` asks for the profile body, the view settings and the
parameters after it subscribes, and the appearance panel asks when it opens — so a window that started after a drag
still shows the unsaved draft. It is not called from `get`: a read stays a local read (§4.5).

### 4.11 Death

- **A value** has no TTL and no eviction. It lives while any window's hub holds it. Its entry is dropped when the
  hub is disposed, or when nothing is left to read it — memory only.
- **A window's hub** is disposed by the adapter's `dispose`: every channel is closed, and the entry and watcher maps
  are cleared. The adapter clears its services and entries first, so no facade writes into a disposed hub on the
  normal path; the hub does not guard against a post-dispose write, and a later `set` would reopen a channel.
- **A value nobody committed** is lost. If the last window that held a draft closes, the draft is gone and the record
  is what the next window seeds from. That is the cost of a live value and the reason the appearance panel says
  "unsaved changes".

## 5. A drag across two windows, then a save

```text
Settings window                                  Actor window
────────────────                                 ────────────
input (scale = 1.4)
  ├─ body.value = {…}
  ├─ sharedValue.set('model.…profile.…body', v)
  │    ├─ entry v=1761…01 writer=ab12   (local)
  │    ├─ local watchers (preview mount) → draws 1.4
  │    └─ post {v:1, kind:'set', …}
  │                                     →  onmessage
  │                                        decode ok, clock = v
  │                                        newer? yes → entry
  │                                        watchers (stage mount) → draws 1.4
  ├─ dirty = true                       (stage keeps following every input)
…
Save pressed
  └─ commitProfileBody
       ├─ live = {scale: 1.4, …}
       ├─ storage.set('model.…profile.…', {…body})
       └─ stored = returned body; dirty = false
                                          (nothing arrives: a commit is not a live write)
```

A second writer in the actor window, in the same millisecond, ties on `version`; the higher `writer` wins in both
windows, and the loser's window adopts the winner's value when the winner's message arrives.

## 6. Failure modes

| Situation | What happens | Where it is visible |
| :--- | :--- | :--- |
| Value is not structured-cloneable | local entry and local watchers stand; `postMessage` throws; `onError` is called (the adapter logs); other windows never hear it | host log, other windows unchanged |
| Message from another wire revision | dropped before any field is read | nothing (by design) |
| Malformed message (no key, bad version, unknown kind, no writer) | dropped | nothing |
| Write older than the held entry | dropped; watchers not called | nothing |
| A window missed a write (opened late, channel not open, message lost) | its copy is older and stays that way until a repair; `sync(key)` makes every holder broadcast its entry, and the round settles every window that receives the messages | a window that adopts a newer entry runs its watchers; one already on it sees nothing |
| A window was suspended while a write happened | it runs no tasks, so it misses the write and no sender retries; it converges at the next hydration or the next write, and nothing repairs it on resume (§9) | a value that keeps shadowing the record in that window until it reloads |
| A `sync` reaches a build that predates the kinds | dropped as an unknown kind; the requester learns nothing from it | nothing — the next ordinary write still arrives |
| Two writes, same version | higher `writer` wins in every window that received both | both windows converge |
| Watcher throws | that watcher is skipped for the event | other watchers unaffected |
| No `BroadcastChannel` (Node, one-window host) | hub works locally; no channel exists | cross-window values absent |
| System clock stepped backwards | each window's clock never regresses (`max`), but a window **created after** the step can write below values held elsewhere until it receives one; those writes lose there and its own copy stays until an accepted message bumps its clock | rare; the next delivered write or a reload settles it |
| Write after `dispose` | not supported: the map was cleared, a new channel would open | adapter bug, not a driver path |
| Draft never saved, window closes | the value dies with the hub; the record is unchanged | appearance panel's amber state was the warning |
| Record removed elsewhere | live body stays in memory and keeps shadowing; a commit answers `profile-gone` | panel notice |

## 7. Invariants

1. **A local write is immediate; delivery is not.** Watchers in the writing window fire before the message is posted.
2. **A write stands even if it cannot be posted.** The transport failing changes nothing about the local value.
3. **A receiver never re-posts.** No echo, no loop.
4. **A refused write never reaches a watcher.** The version check happens before notification.
5. **Per key, the winner is the maximum write by `(version, writer)`.** Windows that received the same writes agree,
   whatever the order.
6. **`get` is local and synchronous.** No backend, no channel, no await.
7. **The channel is the address.** One per driver per window; the message carries no driver id.
8. **Nothing here is durable.** A live value is memory; `storage` is the record.
9. **A version is compared per key, never across keys.** The hub's clock is shared by its keys so it is monotone, but
   only one key's versions are ever ordered against each other.
10. **A `sync` mints nothing.** A request carries the requester's entry and a report carries the reporter's, both with
    the version they already had; only `set` and `remove` create one. Asking therefore cannot outrank an edit.
11. **A report is never answered.** The exchange terminates: one request, one report per holder, no further messages.
12. **One round converges every receiver.** Every entry reaches every window that receives the messages, so all of
    them end on the same maximum; a lost message leaves only its own receivers behind until the next sync or write.

## 8. What this port deliberately does not do

- **No automatic replay or handshake.** A subscription does not ask for a snapshot and the transport does not replay;
  `sync(key)` is the explicit repair, called where hydration matters. A handshake on every subscribe would make each
  mount open a request/response round for data a subsequent write would have delivered anyway.
- **No persistence, caching or TTL.** Entries last as long as the window; nothing is written to disk.
- **No authority.** A live value is whatever the last writer said; there is no leader, lock or compare-and-swap.
  The version makes concurrent writers converge, not serialized.
- **No authentication.** Any same-origin window can post to the channel, exactly as with the app's other
  `BroadcastChannel`s; the driver id keeps two drivers apart, not two applications.
- **No cross-key ordering.** Two keys can be read in any relative order; a driver that needs a consistent set must
  publish the set as one value (which is what the profile body is).
- **No coalescing.** Every accepted message runs the watchers, so a receiver that was busy replays the intermediate
  values it missed rather than only the last one. The hub is a transport; collapsing values is a decision each
  consumer makes about its own frame. §9.1 has the design for doing it in a view, and why it is not shipped.
- **No repair after a gap.** A subscription asks for nothing, and a window that was suspended is not re-synced; it
  converges at its next hydration or the next write. §9.2 is the design, and P3-D30 is why it waits.

## 9. Slow receivers, and what was not built

A slow window is a normal state, not a fault: a renderer mid-load, a window that is occluded and throttled, a machine
under load. The hub does nothing special for one, and it cannot: `post` is fire-and-forget, `entries` holds one copy
per key no matter how many windows exist, and there is no acknowledgement, no peer table and no backpressure. A slow
receiver is invisible to the writer and pays its own cost.

**A slow but running receiver lags, then converges.** Delivery is a task on the receiver's queue and is ordered per
sender, so the window receives every write and applies each one that is strictly newer (`apply`). It ends on the same
maximum as everyone else — never wrong, only late.

**What it pays is a replay of the intermediate values.** `apply` calls the watcher once per accepted entry, so a
backlog applies message by message. The three live keys the Live2D driver uses have very different weights:

| Key | What one apply does |
| :--- | :--- |
| `settings.model.{modelId}.parameters` | a field assignment (`view.ts`, `applyParameterOverrides`) |
| `settings.view` | a field assignment, `ticker.maxFPS`, and `applyShadow()` |
| `<profile>.body` | normalize, `fit()` (`model.update(0)` + `getLocalBounds()`), and a forced `app.render()` |

A three-second drag at pointer rate is ~180 writes, so a window that missed them replays ~180 forced renders back to
back when it finally runs. The burst is heavier than the steady state, and it blocks that window's own message
handling because the watcher runs inside `receive` — a slow window gets slower before it catches up.

**A suspended receiver is a different fault, and nothing repairs it.** A window that runs no main thread (a frozen or
hung renderer, one the platform has suspended) runs no message tasks, so it misses the writes entirely and no sender
retries. It converges at a hydration point — the mount's three `sync` calls and the appearance panel's one — or on the
next write. Nothing listens for `visibilitychange`. If the last write of a session is the one it missed, it keeps its
older value until it reloads; and because every read helper is live-first, it also keeps ignoring the committed
record, not merely displaying an old one.

**Two consequences worth knowing.** A live value has no tombstone and no TTL, so when the newest holder closes, an
older copy in a lagging window becomes the maximum among survivors: a draft that was discarded by closing its window
can be resurrected by a slow peer, and since a record writer never publishes a live value (P3-D27), nothing pushes it
back. And no message ever marks a value stale, so a lagging window cannot tell that it is behind — it has to be told
(`sync`) or reload.

### 9.1 Coalescing a receiver's applies (designed, not built)

The proposal was to stop applying on the message and apply on the frame: dirty flags set by the watchers, one
`flush()` at the top of the ticker callback, nothing at all when no flag is set.

It is not a latency regression, because the browser presents at the next vsync rather than when a canvas draw returns.
A `pointermove` task runs before that frame's rAF callbacks, so today's `app.render()` inside the handler and a flush
inside the ticker callback are composited by the *same* present; the mid-handler render is a second full frame drawn
into a buffer the ticker was about to draw anyway. The view is already frame-sampled everywhere else — parameter
overrides and view settings are fields the pipeline reads per frame, `model.update(delta)` runs per ticker — so the
profile is the outlier, not the rule.

Two cases would change timing, both outside the interactive path: a mount capped with `maxFps` would apply at its cap
instead of forcing a render past it, and a paused mount (ticker stopped) would hold the change until it resumed, so
`requestApply()` would flush immediately when the ticker is not started. `capture()` and `capturePreview()` render on
demand and would flush first. A **leading-edge** variant — apply the first message of a burst synchronously, collapse
the rest into the frame — keeps today's single-edit timing exactly and still turns a 180-message backlog into one
render.

### 9.2 Repairing a window on resume (designed, not built)

An injected `resume` option (defaulting to `visibilitychange` and `focus`; absent in Node, like the channel factory)
would call `sync` once per key the window already holds — `entries` being exactly the set that can be stale. `sync`
mints no version, so a resume cannot outrank an editor, and the round still terminates in one report per holder. A
window that holds nothing is not served by this; it is hydrated at mount or panel open instead.

### 9.3 Why neither is in the tree

The profile record is written only when the user saves, and an in-memory value is read as a best-effort sample of what
other windows are doing, not as a synchronized model. Under that rule a receiver that converges late is correct, and
a window that stays stale until its next write or reload is a boundary rather than a fault. The write path is
untouched either way: one `set` per input event, one version, one message — nothing is debounced. Both designs are
recorded in [P3-D30](./DECISIONS-PHASE3.md#p3-d30--live-values-are-sampled-not-queued-no-coalescing-and-no-resume-repair-deferred).

What would reopen it: a reported stage that keeps a stale draft after the settings window was minimized, a live
payload that costs more than a field write (the profile body already does), or a measured stall in a window that was
merely occluded. This section is reasoning from the code paths, not a measurement — nobody has timed the backlog in a
real window.

## 10. Where the behaviour is pinned

`src/host/shared-value.test.ts` (15 assertions, a fake bus that reproduces "not to the sender" and deferred delivery):

- the channel is named after the driver;
- a local write is readable synchronously and reaches another window only on delivery;
- an older write is ignored and does not reach a watcher;
- two same-tick writes converge on one winner in both windows;
- a late-joining window's first write beats a value it never received;
- a window that opened after the last write asks with `sync` and adopts the report;
- the requester's entry travels with the request, so an empty peer learns it;
- three windows that disagree converge from one `sync`;
- windows that already agree adopt nothing and run no watcher — a sync mints no version;
- a report can carry a removal;
- a removal is a value in the sequence and a later write wins;
- a message from another wire revision, or a malformed one, is dropped undecoded;
- two drivers in one window stay apart;
- unsubscribing stops delivery but not the write;
- an unpostable value is reported and stays live locally.

The commit half is pinned in `packages/model-driver-live2d/src/settings.test.ts` (a preview writes no record, a
commit writes the live value once, a read prefers live) and `profile.test.ts` (`isProfileBodyEqual`, which is what the
appearance panel's dirty state is computed from). Browser delivery itself, and the two-window smoke, are manual: a
Node suite cannot mount a second Chromium window.
