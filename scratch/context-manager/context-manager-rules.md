# Context-manager case book

Sidecar to [`context-manager-prototype.html`](./context-manager-prototype.html) (throwaway, one dedicated directory: `scratch/context-manager/`). Three planes, **never mixed**:

- **BEHAVIOR** — what the context does, observable from the outside. The question is behavioral if you could notice the answer by pushing and reading.
- **ARCHITECTURE** — where the seams are and who owns what. The question is architectural if changing the answer changes the module's surface: its entrypoints, parameters, ownership, or what it refuses to know.
- **IMPLEMENTATION** — how today's code satisfies the two above. The question is implementation if the code could change without touching any behavior or surface.

Numbering is scoped per section (`A1…`, `B1…`, `C1…`, `D1…`, `AR1…`, `IM1…`) — adding a case never renumbers its siblings, so citations stay valid. Decidable behaviors are executed by [`proto-context-check.mjs`](./proto-context-check.mjs). Problems with a real alternative are marked **⟶ chose**, naming what was not taken. Owner directives: "record them as you go"; "don't forecast — if it is a problem worth considering, pick it out explicitly"; "keep the numbering scoped"; "three broad categories: behavior, architecture, implementation. don't mix them."

## Part 1 · BEHAVIOR

The tables answer the **chat-facing surface** — what a caller sees through the facade (AR14); the page and the runner speak only through it. Where a fact is owned by the generic core below the facade, it is said here in the core's words too.

### A · append

| # | case | behavior |
|---|---|---|
| A1 | a message under `assistant`, `system`, or `user` with text | goes in at the end |
| A2 | any other role | refused — nothing pushed, nothing evicted |
| A3 | text that is not present and non-empty | refused — same |
| A4 | whitespace-only text | goes in verbatim — not stripped, not refused |
| A5 | text identical to an earlier message | goes in as its own entry — no dedupe |
| A6 | several messages in ONE append | the one entrypoint accepts a batch: every item passes the grammar before any is stored (a poisoned batch pushes nothing, evicts nothing — C3 extended to items), the whole arrival is ONE state change — one settle, not a loop of settles, and with a rest point the two provably differ (cap 10/rest 5: fourteen singles land at 8, the same fourteen as one batch land at 5 — the boundary is information). Empty batch refused; batch order = arrival order (D1). ⟶ **append widens to accept many** rather than a second verb — one doorway, two shapes |

### B · caps

| # | case | behavior |
|---|---|---|
| B1 | more messages than the message cap | oldest evicted down to exactly the cap |
| B2 | more text than the character cap | oldest evicted down to exactly the cap |
| B3 | exactly at a cap | fits — over means strictly greater |
| B4 | both caps set, only one exceeded | ⟶ **the strictest binds**: exceeding either triggers eviction; the other never gets a vote. Not taken: most-relaxed (evict only when both exceeded) |
| B5 | both caps exceeded at once | eviction continues until neither is exceeded |
| B6 | what a "character" is | not the manager's problem: every entry arrives with a **size hint in the caller's units**, and the manager takes it at face value — never measuring, never recounting, so a lying hint is simply obeyed. "Character," as a unit, is the chat layer's definition: the facade sets hint = text length (IM2). What remains the manager's own: role names never count, characters are not tokens and carry no meaning |
| B7 | setting only one cap | the cap left out stays as it was |
| B8 | a cap given as negative, fractional, or not a number | the whole setting is refused; caps and messages stay exactly as they were |
| B9 | cap of 0 | allowed; behaves as 1 |
| B10 | a rest point without, or above, its cap | rest point defaults to the cap (no separate concept until one is set, C9); an explicit rest above its cap — now or after a later cap change strands a kept one — makes the WHOLE setting invalid (same atomic refusal as B8: nothing applied) |

### C · eviction

| # | case | behavior |
|---|---|---|
| C1 | which end goes | oldest first |
| C2 | which roles go | none privileged — `system` evicts like any other. After the generic cut this is not its own fact but one instance of **total payload-blindness**: the rule side never receives the payload at all — role, text, even the payload's existence are invisible to it (AR13, AR14) |
| C3 | a refused push | evicts nothing — refusal comes before any change |
| C4 | a push that by itself exceeds the character cap | it evicts every older message, then **survives alone, context over cap** — ⟶ **the cap is a ceiling on the past, not a veto on the present**: the message that just arrived is never the one deleted. Not taken: evict-the-survivor (one oversized push empties the context) |
| C5 | what happens to evicted messages | every one is handed to whoever triggered the eviction, at that moment, together with a reason (C8); nothing vanishes silently |
| C6 | later setting the caps higher | nothing comes back — eviction is final |
| C7 | how many leave per settle | the excess, all of it, in one sweep — tightening the caps past three messages releases all three in that same step. ⟶ **k is the state's excess, not the action's**: the FIFO queue (one out per change) is only the ordinary case where the excess is one, not a limit on the settle. Excess is measured against where the state is meant to come to rest (C9). The one-entry survivor floor (C4) still holds under any sweep |
| C8 | which reason is reported with an eviction | the rule, never the operation, and the **cause, never the depth**: every cap the context currently exceeds (`character cap`, `message cap`, or both) — a rest point below a cap deepens the sweep but never appears in the report. A push and a cap change seeing equivalent state report identically; no eviction ⇒ no reason. In the core's own words the size rule reports as `size cap`; the facade restates it as `character cap` (AR14) |
| C9 | may eviction settle below the cap | yes, when the container asks where to rest: an optional **rest point** per dimension — the trigger stays exceeding the cap, the sweep then runs to at-or-under the rest point (cap 10, settle 5: eleven entries drop six in one ruling, then silence until the cap is exceeded again). Default rest point = the cap, which is every case above unchanged; the survivor floor still beats the rest point (a sweep can land one 10-char entry "at rest" above a rest point of 8). ⟶ **rest point as a cap-owned number set with the cap** (a stance of the container, AR2). Not taken: per-operation argument (sender would own the ceiling's depth); not taken: fixed fraction of the cap ("halve" is a second concept where the plain number already answers) |

### D · order and life

| # | case | behavior |
|---|---|---|
| D1 | what orders the context | arrival, nothing else — no timestamps, priority, or sequence numbers |
| D2 | how you refer to a message | by position only; after an eviction positions shift with no trace of the lost prefix |
| D3 | what reading the context gives | the current messages, in order |
| D5 | reading under someone else's limits | **not a primitive — a helper.** `windowView(messages(), limits)`: a function of the list read, living outside the contract (a plain module-level function, not a method). It re-derives "fits" from the visible material rather than consulting the caps — convenience is allowed to drift from the verdict, because it can never *become* one: no state, no ruling, deletion changes zero behavior. Its house style is convenience-shaped too: fields it does not take are shrugged at, not refused — **refusing is contract behavior** — and omitted limits mean uncapped for this look. The floor carries over (an unreachable window still shows the newest entry). ⟶ cut twice from the proposal I brought (43): first "derive it from `messages`", then "not even a method" |
| D4 | reload / restart | an empty context; nothing persists |

## Part 2 · ARCHITECTURE

| # | question | decision |
|---|---|---|
| AR1 | the module's surface | one write entry accepting a single entry or a batch (A6), one setting, two reads — the measure exists so no caller re-derives a total from the list, and it is the ONLY read with that privilege: windowing is a helper over the list read (D5), not a fifth method. After the generic cut this surface never grew a chat method: what the outside calls append/setCaps/messages/charCount is the facade riding on top (AR14). ⟶ a surface this small: not taken: a verb-rich context object (`pop`, `remove`, `edit`, `clear`) — every extra verb is a new behavior to answer cases for |
| AR2 | where caps live | on the context, set at creation and changed by the setting entrypoint — not per-push parameters. Each push stays a pure event; the ceiling is the container's stance, not the sender's |
| AR3 | what the manager refuses to offer | no removal, editing, or reordering at all — push-only is contractual, not stylistic (grounds A1, C1; surface per AR1) |
| AR4 | how evictions reach the outside | returned by the operation that caused them, then the manager forgets them (grounds C5, C6) — the event bus is INTERNAL wiring (AR12) and stops at the composite's edge: callers subscribe to nothing, no evicted-log survives inside. ⟶ not taken: events as the outward delivery channel (callbacks to subscribers) — the caller's contract stays a return value |
| AR5 | how many contexts a manager knows | one — its own. Multi-context or session management is the caller's (the page holds exactly one) |
| AR6 | who owns the role set | the **chat facade** (AR14), not the manager: the core's payload is opaque — feed it a 'tool' role, no role at all, or a number, and it stores it gladly (the page's bypass button does exactly that). The facade closes the union to three roles and refuses the rest: A2 is the enforcement point, one layer above the module. ⟶ not taken: keeping roles in the core — the owner's cut (46): the manager "no longer cares 'who' sends the message" |
| AR7 | lifecycle | the caller's: the creation entrypoint makes a context, letting it go ends it. No `dispose` concept; D4 (nothing persists) is an ownership stance, not just an outcome |
| AR8 | the module's boundary | pure model — no view code, no page state. The demo page is a disposable shell; the model's questions can all be answered without it (this doc + the runner) |
| AR9 | who composes whom | three roles, no ownership between the parts — a **buffer** (storage + entry shape `{message, size}`, the hint validated), **caps** (the ceiling, expressed purely over numbers handed to it), a **composite** (the doorway) — composed by a shared **bus** (AR12): the composite wires it, and each part takes the bus as its only dependency; no part can name or reach another. ⟶ an independent composite root. Not taken: caps owning the flow (`install(buffer)` defining `append`) — that left caps knowing a push had just happened; not taken: buffer-side hooks or decorator wrapping (31) — hooks mean the buffer calls its listeners; announcements mean it doesn't know anyone listens |
| AR10 | what is a mutating boundary | three clauses, no runtime detection: **closed** — state is unreachable from outside (closures; reads copy, IM3), so boundaries are enumerable rather than detectable; **announced** — after the event cut (AR12) the settle is no longer a step each mutator must remember to end with: the buffer cannot change silently — every landed change announces itself and the ruling cascade runs on the announcement. Forgetting to enforce is now structurally impossible, not a discipline; adding a mutator only means routing through the buffer. **attempt-scoped** — a refused attempt throws before any announcement and never settles (C3, B8). Reads are never boundaries — consequence: an over-cap survivor (C4) is observable BETWEEN boundaries and is released at the NEXT one (it is now the oldest); boundaries correct over-cap, they do not prevent it |
| AR11 | does the caps conceptually know events? | no — it is a pure function of material, and after AR12 it knows even less: it never sees the list at all, only announcements of facts (`a message of size n joined`, `these left`), from which it derives everything (size deque + total, IM5). It cannot tell a push from an import and carries no such word. Consequence: adding import/merge/undo to the composite grows only its doorway; both parts stay verbatim |
| AR12 | how do the parts communicate | events on a shared bus, the sole channel (AR9). Vocabulary, three names: the buffer announces `messages-added {entries}` (the entry records — one envelope however many arrived) and `messages-released {evicted, reason}` — forwarding the ruling's reason unread, like a stamped envelope; the caps publish rulings `release-requested {count, reason}`. The bus is **synchronous and in-order** by choice: async delivery would break C5's "at that moment" and C7's single-sweep atomicity — the whole cascade completes inside the caller's operation, so the outside world (AR4) still sees plain return values. **Fault model:** the bus is local, total, and loss-free — this is an assumption, not a property: caps' mirror (IM5) shifts correctness onto it, and a single dropped announcement makes the system over-cap while believing itself compliant (demonstrated: `proto-lossy-check.mjs` — silent, permanent, confidently-wrong). The one in-process loss mode is a throwing listener aborting delivery — unheard-of today (announcements carry only validated data), but it is the contract listeners must not break. If the channel ever crosses an async boundary, caps' derivation must fall back from mirroring to reading material at judgment time (events-as-triggers). ⟶ not taken: the previous cut — direct calls mediated by the composite, caps handed the whole list |
| AR13 | what goes in and what goes out | the full I/O map below; one-line shape: **material enters as records, circulates between the parts as numbers plus one label, and leaves as records again** — material passes into the rule side only as the size hint carried with it, never re-measured, and the rule side manufactures no material, only commands about it |
| AR14 | what knows about chat | nothing in the manager — that is the generic cut (46): the core door trades in `{message, size}` — an opaque payload plus a hint — and touches neither. Chat is a **facade derived from `messages`** (47): a helper of exactly the standing D5 established for `windowView` — outside the contract, holding no storage of its own, deletable without altering a single core behavior. It owns the chat grammar (three roles, non-empty text), defines the unit (hint = `text.length`), and translates vocabulary **both directions**: chat cap names in, size cap names out; the core's `size cap` refusal and reason leave as `character cap`. The page's bypass button is the demo: the same tool-role entry the facade throws on, the core accepts. Consequence: every chat word in Part 1 is facade-speak; C2's role-blindness and AR6's moved ownership are one fact — the core is payload-blind |

### AR13 · the I/O map

**Door (caller ⇄ composite — everything the system is):**

| call | in | out |
|---|---|---|
| `append(message, size)` or `append([{message,size}…])` | message: **anything** — opaque, untouched; size: a finite number ≥ 0, believed without measurement; a batch = one boundary, all-or-nothing (A6) | `{ evicted [{message,size}… oldest-first], reason ∈ {message cap, size cap, both} }`; refusal: throw — nothing in, nothing out (C3) |
| `setCaps({maxMessages, maxSize, evictToMessages, evictToSize})` | up to four limits: integers ≥ 0 or ∞, each rest ≤ its cap; omitted = kept | same `{evicted, reason}` shape; refusal: throw, no pair applied (B8, B10) |
| `messages()` | — | fresh copies of the ENTRIES (`{message, size}` pairs) in arrival order (IM3) |
| `totalSize()` | — | one number: the sum of accepted hints (B6) |

*Outside the door but inside the block:* two helpers of the primitives — the **chat facade** (AR14: chat grammar, `size = text.length`, cap-name and reason translation, all defined on top of the door above) and `windowView(msgs, limits)` (D5). Both touch no state, refuse nothing of the core's refusing, publish nothing; helpers may drift from the verdict and may be deleted, primitives may not.

**Wire (bus — all inter-part traffic, three envelopes):**

| event | from → to | payload | what the reader actually uses |
|---|---|---|---|
| `messages-added` | buffer → caps | the full entries (one, or a whole batch — one envelope either way) | caps reads only each `size` hint, at face value — payloads cross unread (C2/AR6 structural, B6) |
| `release-requested` | caps → buffer | `{count, reason}` | buffer splices `count`; forwards `reason` stamped-unread (AR12) |
| `messages-released` | buffer → caps, composite | `{evicted, reason}` | caps: drops the deque's head + total; composite: captures for the return value (AR4) |

**Inverse map — what each head never sees:** buffer: limits, caps vocabulary, reasons' meaning, and any chat grammar · caps: the list, the payloads (roles, text, structure — all of it), callers, operations — numbers only, both directions · caller: bus, deque, parts · and nobody, anywhere, receives material from the rule side: caps commands removals, never writes a message (B7: what leaves is the buffer's original entries, verbatim).

## Part 3 · IMPLEMENTATION

| # | question | today's answer |
|---|---|---|
| IM1 | buffer structure | a plain array behind two methods — `push(list)` (SHAPE check on EVERY item before ANY is stored: `{message, size}` present, hint a finite number ≥ 0; insert; announce the whole arrival in one envelope — length-one is just its common case) and `all()` (for the composite's reads) — plus one subscription: a ruling arrives as "release the first `count`", executed with `splice(0, count)` and announced; the reason rides through unread (AR12). Removal exists as a list operation; eviction as a concept still doesn't exist in this head, and neither does any grammar beyond the pair shape (serves C1, A6, AR10) |
| IM2 | character counting | lives in the FACADE, nowhere else: its entry step sets `size: text.length` — UTF-16 code units, so `'😀'` costs 2 (serves B6; grapheme clusters deliberately not attempted). The core only ever adds hints it was handed (`sizeTotal` from `messages-added`, minus the same hints on release), so the unit has exactly one author (serves AR14) |
| IM3 | read view | map each entry to a fresh plain object — the caller can't scribble on the buffer through the read (serves D3) |
| IM4 | cap validation | integer ≥ 0 or infinity, checked before any assignment in both entrypoints, thrown as plain `Error` (serves B8, C3's ordering) |
| IM5 | survivor, cap 0, sweep size, reason, depth | caps judge at announcement time over derived state — a deque of sizes plus a running total, fed by the event stream alone (add pushes a size; release drops from the head, tracking the buffer by construction). Mirror fidelity is exactly AR10's no-silent-change clause: the deque and the list share only the front end and only announcements; caps never reads `length` of anything it doesn't own. Two stages per judgment: TRIGGER/REASON from the whole (`sizes.length > messageCap`, `sizeTotal > sizeCap` — C8); DEPTH from a kept-suffix scan grown to the rest points (`explicit ?? cap`) — at the first break the count is `sizes.length - max(kept - 1, 1)`, the floor carrying C4 (and with it B9) over any rest point; a ruling with count 0 is never published. With rest defaults, both stages read the same two caps — why every pre-C9 case survived byte-identical. Counting from the back is why "queue" needed no special case anywhere in the code. The window helper (D5) is deliberately NOT this head's second consumer — `windowView` re-derives from `messages()` output outside the contract, so "fits" has one authoritative home (the verdict) and one convenience copy allowed to drift |
| IM6 | module shape | five factories — bus (`on`/`emit`, ~10 lines, synchronous), buffer, caps, composite, chat facade — plus one plain function (`windowView`); all pure closures, no class, no `this`; composite wires bus → caps → buffer (every subscription registered before the first mutation) and keeps the only remaining sequencing knowledge: it clears its capture before each operation and reads the bus's `messages-released` to build the return value (serves AR4, AR9, AR12, AR7, AR8). The facade sits above, holding no state but its ROLES list, translating names on the way in and restating errors on the way out (serves AR14) |
| IM7 | refusal channel | throw; the page catches and renders REJECTED — no error codes or result wrappers (serves A2, A3) |
| IM8 | model/page contract | the runner lifts the module out of the HTML between two marker comments; the markers are the seam between the liftable part and the disposable shell (serves AR8) |

## Decision log

| date | change | cases |
|---|---|---|
| 2026-12-18 | push-only, text-only, three roles, one entrypoint | A1–A5 |
| 2026-12-18 | caps by count or characters, drop oldest first | B1–B6, C1–C6 |
| 2026-12-18 | both-caps question settled: strictest binds | B4 |
| 2026-12-18 | oversized push wiped the context → survivor rule; cap 0 degenerates to 1 | B9, C4 |
| 2026-12-18 | sweep found invalid caps silently misbehaving → refused atomically | B8 |
| 2026-12-18 | case book recast behavioral-only; implementation properties pulled out | all |
| 2026-12-18 | numbering scoped per section so insertions never renumber | all |
| 2026-12-18 | three planes restored — architecture (AR) and implementation (IM) sections added, each case citing the plane it serves; behavior ids unchanged | AR1–AR8, IM1–IM8 |
| 2026-12-18 | coupling sweep found caps welded into the push entrypoint → context re-cut as composition (buffer + cap policy, decide/execute split); wrapper proposal rejected by owner; 24-case suite passes unchanged | AR1, AR9, AR10, IM1, IM2, IM5 |
| 2026-12-18 | trigger question settled: eviction belongs to the rule-holder, not the storage — composition inverted so the caps side owns the buffer and fires the trigger; buffer keeps no concept of eviction; suite byte-identical again | AR9, AR10, AR11, IM1, IM6 |
| 2026-12-18 | refinement: caps owning the flow still knew about pushes — split into buffer / caps / composite; enforcement is the composite's invariant, caps expressed purely over state; C4 restated list-wise with no behavior change; suite byte-identical a third time | AR9, AR10, AR11, IM5, IM6 |
| 2026-12-18 | eviction made asymmetric: settle sized by the state's excess, counted as longest-fitting suffix from the surviving end; queue k=1 demoted to special case — all 21 prior checks byte-identical, sweep cases added | C7, IM5 |
| 2026-12-18 | evictions carry a reason — the cap(s) the kept-suffix scan broke, same-state reports identical whether a push or a cap change caused them; reason null when nothing left | C5, C8, IM5 |
| 2026-12-18 | buffer↔participants communication cut to events on a synchronous bus — caps now derives from announcements and never sees the list; AR4's return-value contract for the OUTSIDE kept (bus stops at the composite's edge); the "mutators end with settle" discipline became structurally un-forgettable; 28-check suite byte-identical | AR4, AR9–AR12, IM1, IM5, IM6 |
| 2026-12-18 | lossy-channel probe: dropped announcement demoed → mirror diverges silently and permanently ("confidently wrong" class) — bus's locality/synchrony recorded as the FAULT MODEL, listeners-must-not-throw stated as contract, events-as-triggers named as the loss-tolerant fallback | AR12, IM5 |
| 2026-12-18 | eviction may settle below the cap: optional rest point per dimension (trigger = exceeding the cap, depth = settling to the rest, default rest = cap); cause/depth separation clarified C8; pair consistency refused atomically; 28 prior checks byte-identical, 6 rest-point checks added | B10, C7, C8, C9, IM5 |
| 2026-12-18 | full I/O map written down as AR13: door (4 methods), wire (3 envelopes), inverse map (what each head never sees) — material enters and leaves as records, circulates internally as numbers + one label | AR13 |
| 2026-12-18 | primitives completed by the owner, not by new verbs: append accepts a batch — one boundary, one ruling, atomic per item (A6; batch-of-6 lands at 5 where the same 6 singles end at 8); hypothetical fit cut from my proposal to a derived window read `view(limits)` off `messages` (D5) — no second eviction concept: caps answers both from one "fits". 28 prior checks byte-identical again, 13 new | A6, D5, AR1, AR13, IM1, IM5 |
| 2026-12-18 | demotion completed by owner: the view is a helper, not a primitive — `view` left the composite (surface back to four methods, verified) and caps' `keepCount` was deleted; `windowView(messages(), limits)` re-derives outside the contract, shrugs at fields instead of refusing them, drift-allowed by definition (refusing is contract behavior) | D5, AR1, AR13, IM5 |
| 2026-12-18 | manager made GENERIC (46): the door trades `{message, size}` — payload opaque, hint believed, never measured; roles/text/emptiness left the core for a chat FACADE derived from `messages` (47), helper-standing like `windowView`, translating cap names and reasons both ways; the page gained a bypass button proving the core accepts a tool entry. All 46 pre-cut check lines byte-identical — through the facade, which carries the old vocabulary — plus 7 raw-core check lines (suite now 53); lossy probe + load gate clean | B6, C2, C8, AR1, AR6, AR9, AR12, AR13, AR14, IM1, IM2, IM5, IM6 |
