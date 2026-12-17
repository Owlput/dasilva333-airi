# RFC 0007 — Memory Egress

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Package    | `@proj-airi/stage-ui` (interfaces under `src/libs/memory/`; no new workspace yet) |
| Vocabulary | **egress** is one remembered thing arriving at the spine; a **plane** is one of four substrates with its own law; a **record** is what a plane persists; a **projection** is a derived record rebuildable from others; a **writer** is a party (RFC 0005 §3) whose only memory act is submitting an event |
| Area       | what goes out as memory — every writer today: chat turn, heartbeat, dreaming, tools, chat-channel adapters, artistry, UI components |
| Prior art  | [`docs/memory_lab/memory-schema-and-lifecycle-spec.md`](../memory_lab/memory-schema-and-lifecycle-spec.md) (record families, lifecycle actions — adopted by reference), [`docs/blueprint-semantic-search-integration.md`](../blueprint-semantic-search-integration.md) (ingress stays canonical there), [`docs/research-memory-archetypes.md`](../research-memory-archetypes.md) (this RFC's research ledger, cited below as "the research doc") |
| Companions | RFC 0004 (the input side consumes these planes), RFC 0005 (privilege and capability law is normative here, not restated) |

## 1. Summary

AIRI remembers things by calling a store from wherever the moment happens. There are five substrates (journal, event log, entity ledger, chips, lifetime) and no law about who may write what into which: 15+ direct ledger appends, two Vue components writing to the sacred journal, extraction actions with no validity bounds, and a relational store that silently escapes sync (research doc F1–F5). The same turn can become three differently-shaped records with three different trust assumptions, and nothing can answer "what was remembered, by whom, from what evidence."

This RFC puts one **spine** between writers and memory. A writer submits a typed **egress event** declaring its privilege (RFC 0005) and provenance; the spine alone routes it to **four planes**, each identified by its governing law — **event**: append-only, extraction never destructively rewrites, forgetting only through the journal's existing FSRS retention scoring; **relational**: bitemporal, episodes verbatim, claims as edges with validity intervals, provenance that survives merges; **structural**: tiered summaries over a browsable address tree, rebuildable by definition; **conversation**: the transcript is canonical, condensation is a sealed checkpoint, never a rewrite. These laws are catalogued with their external sources in the research doc; this contract states only the laws, so nothing here depends on an outside system's name or fate. Stores become plane adapters behind the spine; the plane interfaces are the abstraction — small, testable, and identical for every writer.

The four references are **architectural shapes, not dependencies** (research doc D1). No service, no graph DB, no filesystem — IndexedDB, unstorage, local workers, unchanged.

## 2. Motivation — the DevLog question answered first

[DevLog 2025-04-14](../content/en/blog/DevLog-2025.04.14/index.md) concluded that the commodity memory services of its day are "completely useless in role-playing and emotional AI." That verdict was about their **semantics** — a flat user-fact ontology with no first-person experience, no affect, no character-scoped worlds — and it was correct; it is why AIRI built its own memory. The verdict was never about their **geometry**, and the geometry is where AIRI's own implementation now leaks: bitemporal validity intervals beat PCL's unbounded `invalidate`; the tiered-tree shape names exactly what the lifetime artifact already invented unnamed; a single typed egress entry is exactly what the 15-write-site sprawl lacks.

This RFC takes the geometry and leaves the semantics where the DevLog left them: **in AIRI**. Chips, emotional exhaust, mood shifts, universes, and the sacred rule are not adopted from anyone — they are AIRI's *writers*, and they are precisely the writers the commodity shapes never had. The planes are substrates; meaning stays upstairs.

The lineage is closer than the archetype names suggest. The memory-lab archive already derived the same laws locally: [design-prospective-rich-journal.md](../memory_lab/design-prospective-rich-journal.md) §2's "Irreplaceable Journal" rule ("the Dreaming worker **derives** value… but **never overwrites or deletes** the original") is §3's rule 2; its contradiction policy in [memory-schema-and-lifecycle-spec.md](../memory_lab/memory-schema-and-lifecycle-spec.md) — "let event records preserve timeline truth / let fact records track current canonical belief" — *is* the division between the event plane (§6.1) and the relational plane (§6.2), found independently. That spec's five record families, six-tier authority ordering, and ten-stage lifecycle are this RFC's prior art (§5 maps to it); its Run-11 wishlist (PCL-v2 invalidation gate, recursive tree summarization, emotional-bias retrieval) is what phases P2 and P3 productionize. One reframe the lab did not make, and this RFC needs: its STMM/LTMM/DRMM tiers classify records by *mutability policy*, but a record's mutability follows from the **substrate law** of the plane that stores it — so STMM/LTMM/DRMM are roles writers play when submitting through the spine, not stores themselves (DRMM is already de-facto virtual: its records live in chips, the ledger, and the journal today).

Symptoms, verified (file:line in the research doc §2):

- **Ungoverned writes.** Journal entries authored from [assistant-item.vue](../packages/stage-ui/src/components/scenarios/chat/assistant-item.vue) and [user-item.vue](../packages/stage-ui/src/components/scenarios/chat/user-item.vue) at render time; `appendEvent` from five stores; a UI retry can double-write what the pipeline already recorded, because no layer owns "one thing, remembered once."
- **Provenance is inconsistent.** The entity ledger has the repo's best provenance (claims → evidence → `SourceRecord`); chips keep `citedText`; the journal keeps `source` strings; the event log keeps none. Retrieval unions them under drifting `kind` tags, some cast through `as unknown as` (F4).
- **Time is half-present.** PCL claims carry `invalidate`/`supersededPrevious` but no *when* — neither when-it-was-true nor when-we-learned-it. "Where does the graph think I worked in 2024?" is unanswerable.
- **The relational plane does not sync.** `local:entity-ledger/*` has no merge rule (F2): a second device rebuilds a life's knowledge graph from scratch or not at all.
- **Structure is a blob.** The lifetime artifact holds three genuine tiers (~1k distilled / ~7k base / chunk summaries) with a day watermark, but it is one record per character — unbrowsable, unscoped, unfindable short of loading it.

## 3. The rules

**One thing, one event, one routing.** A writer submits once; the *kind* picks the planes, never the writer (routing table §5). Submitting the same `eventId` twice stores it once (per-plane idempotence key).

**Derivation never destroys.** Extraction, dreaming, summarizing — all produce *new* records citing their evidence. No plane operation rewrites or deletes an earlier record's text; supersession, invalidation and retraction are appended states, per RFC 0005's matrix ("retraction is an entry, not a deletion").

**Provenance is structure, not prose.** Every derived record carries source refs resolvable by traversal to verbatim episodes (§6.2). A derived record with empty provenance is a rejected submission, not a warning.

**Projections are rebuildable or they are planes.** If a store can be recomputed from others (lifetime, node abstracts), it is a projection: it declares its inputs and a watermark, and losing it loses nothing unique. What cannot be recomputed (transcript turns, sacred entries, episodes) is canonical.

## 4. The spine

```
writer (a party, RFC 0005)
   │  submit(EgressEvent)            ← the only memory write in the app
   ▼
spine: validate → gate (§8) → route by kind → fan out
   ├──► EventPlane.append            (journal + log records)
   ├──► RelationalPlane.assert|invalidate|merge   (entity ledger)
   ├──► StructuralPlane.put|rebuild   (tiers, tree — projection)
   └──► ConversationPlane.append|seal (transcript, checkpoints)
```

The spine is a pure interface module (`libs/memory/egress.ts` + per-plane adapters); stores stay where they are. `recordMemory(event)` resolves to per-plane adapter calls; adapters are thin today (the existing stores gain no interface change until their phase migrates them) and are the only importers of the repos. Tests and future plugin connectors use the same seam — the "interface is the test surface" rule.

### 4.1 The event envelope

```ts
interface EgressEvent<T = unknown> {
  eventId: string // idempotence key; spine + adapters dedupe on it
  kind: EgressKind // §5's closed set
  privilege: 'content' | 'instruction' | 'authorship' | 'lifecycle' // RFC 0005 §6
  occurredAt: number // when it was true/happened in the world
  observedAt: number // when the spine received it (bitemporal pair)
  author: string // party identity (RFC 0005 §3), not a caller guess
  scope: { userId: string, characterId: string, universeId: string, sessionId?: string }
  provenance: SourceRef[] // required for every derived kind (§3, rule 3)
  payload: T
}
```

`privilege` is declared at the write site and validated against RFC 0005's matrix — the matrix row each kind maps to is in §5. A writer cannot infer privilege from its channel; the spine refuses a mismatch.

## 5. Kind → plane routing (closed set v1)

| Kind | Matrix act (0005) | Privilege | Planes | Payload sketch |
| :--- | :--- | :--- | :--- | :--- |
| `turn.exchanged` | append utterance | content | conversation (canonical), event (journal-sacred entry) | role, text, turnId, channel (chat/discord/heartbeat) |
| `observation.recorded` | append context entry | instruction | event | scene/sensor/vision note + refs |
| `artifact.created` | append context entry | instruction | event, structural (node ref) | image/selfie/vrma/card ref + caption |
| `claim.asserted` | append/supersede keyed entry | instruction | relational | SPO + qualifiers + validFrom + evidence refs |
| `claim.invalidated` | supersede keyed entry | instruction | relational | claimId, validTo, reason, supersededBy? |
| `affect.shifted` | append context entry | instruction | event (chip + exhaust records) | moodShift, chip content, cited refs |
| `system.notice` | append lifecycle marker | lifecycle | event (log projection only) | what today's `appendEvent` carries |
| `checkpoint.sealed` | append lifecycle marker | lifecycle | conversation, structural | span bounds, summary, watermark |

Adding a kind is a change to this table (as in RFC 0005: a new row is an RFC change). `affect.shifted` is the row no archetype has — the DevLog's point, kept as a first-class kind so emotion is *remembered*, not a side effect of dreaming. Mapping to the lab's record families (prior-art spec): fact → `claim.asserted`/`claim.invalidated`; event → `turn.exchanged` + `observation.recorded` (episodic half); session summary → `checkpoint.sealed`; profile summary → the structural plane's thread node (§6.3); journal/sacred → the event plane's journal side with lab authority tier 1 (§8).

## 6. The planes

### 6.1 Event plane — *what happened*

Canonical substrate: **the text journal** (`TextJournalEntry`), sacred rule intact. The spine appends; nothing updates entry text. FSRS fields stay the plane's internal retention state — reinforced by *new* citing events (a retrieval hit or a dream reaffirmation updates stability; that is bookkeeping, not a rewrite): the plane is ADD-only, context evolves by accretion. The **event log** (`AiriSystemEvent`, cap 500) is demoted to a bounded display projection of `system.notice` + lifecycle kinds; new `category`/`type` strings stop being a write API and become payload enums the spine validates. Today's 15+ `appendEvent` call sites migrate in P1; their allowlist is frozen-and-shrunk per the RFC-0002 guard discipline.

### 6.2 Relational plane — *who is what to whom, and since when*

Substrate: **the entity ledger**, upgraded to bitemporality: `ClaimRecord` gains `validFrom` / `validTo` (world time) alongside existing `dateInfo` (which becomes the parser's best guess of world time) and `observedAt` (learning time, from the envelope). PCL action mapping: `new`→assert, `reinforce`→add evidence to an existing interval (an idempotent union, never a text rewrite), `update`/`invalidate`→close the old interval (`validTo`) and assert the successor with `supersededBy` — history stays queryable ("what did she believe in 2024?" is a traversal). `SourceRecord` is promoted to the **episode** role: verbatim, immutable, referenced by every derived claim; entity merges move mentions and evidence unions (the ledger's canonicalization layer already normalizes honorifics/stutters — keep it as the prescribed-ontology half). Fix F2 in this plane's phase: journal-style `mergeArraysById`-compatible rules for claims/edges (asserts and invalidations are additive; per-claimId conflict resolves by `observedAt` LWW, never by text).

### 6.3 Structural plane — *what is known in total*

Substrate: **lifetime artifact + STMM day buckets**, reshaped into a tiered tree — and declared a **projection** (rule §3.5): rebuildable from the event + relational planes + transcript.

```
airi-memory://{characterId}/{universeId}/
  ├─ days/{YYYY}/{MM}/{DD}          ← L0 abstract (~256c, generated at day close),
  │                                     L1 recap (the STMM block), L2 = the day's journal/turn refs
  ├─ people/{canonical-entity}      ← L0 from the graph's edges, L2 = claims + episodes
  └─ thread                          ← L0 = distilledContent, L1 = baseContent, L2 = chunkSummaries
```

Node records: `{ uri, abstract, overview?, bodyRef?, updatedAt, watermark }` persisted under `local:memory/tree/{characterId}` (new key — data-catalog entry ships with the implementing phase). `find(query, scopeUri)` scopes retrieval to a subtree (composes with the blueprint's search plans; it does not replace them). Generation is the dreaming pass's job, incrementally, driven by the existing `lastConsumedDay` watermark — durable background work gets a checkpoint and a bounded resume, never a silent full rebuild (the law the conversation plane's harness exemplifies).

### 6.4 Conversation plane — *what was said, and what it condensed to*

The session transcript is canonical and **append-only**. Two existing rewrites become projections: history compaction emits a `checkpoint.sealed` record (span bounds + summary + boundary marker) that *shadows* the turns it summarizes instead of mutating stored history; the persona refresh becomes RFC 0004's §8 single-node replace (this RFC depends on that — RFC 0004 §2.6's "stored history is edited to keep the prompt current" is the exact violation this plane outlaws). A checkpoint is regenerable from its span; a span is never rewritten to fit a checkpoint. RFC 0004's admission machinery then composes "transcript through checkpoint boundary + checkpoint tail" as a deterministic read — no new machinery beyond honoring the boundary.

## 7. Consumers

Search (`memory-text-journal.search`) keeps its union but returns a typed **plane envelope** — `{ plane, ref, score, provenance }` — replacing the drifting kind tags (F4); the blueprint's ranking/fusion applies unchanged to envelopes. Grounding blocks built by RFC 0004 sections cite envelope refs, which makes "what entered this prompt and from which plane" a ledger-observable fact (RFC 0004 §9.3's drop-visibility rule gets real provenance for free). The Memory hub UI reads envelopes + the tree; the event-log view keeps its bounded display records.

## 8. Gates, consent, sync

**Write gating** replaces scattered `extensions.airi.grounding*Enabled` *write-side* meanings: the spine holds one table of `kind × plane → allowed by card/config` (e.g. a card may accept third-party-channel turns into the event plane but never into the graph). Read gating stays where it is (0004 profiles). Where two records of different authority conflict, resolution follows the lab's tier order — manual/user-authored journal over explicitly observed facts over sourced events over summaries over speculation ([memory-schema spec, Authority Model](../memory_lab/memory-schema-and-lifecycle-spec.md): "Higher-authority records should be harder to overwrite and easier to cite"); the envelope's `privilege` (§4.1) is the machine-checkable half of that ordering.

**Sync (BYOS/outbox).** Event plane: unchanged (journal already merges). Relational: merge rules added (§6.2, F2) — the graph becomes a first-class synced store. Conversation: sessions already sync; checkpoint records live under the session key space so they ride it. Structural: **not synced as truth** — flagged `derived: true`; a new device rebuilds the tree from synced inputs (bounded by the watermark) rather than merging trees. This is the research doc's D1 offline-first law expressed as a sync rule: sync what happened, derive what it means.

## 9. Verification

- **Characterization before any move** (RFC 0004 §11.1 doctrine): record today's writes per scenario (chat turn, dream pass, heartbeat, discord turn) as spine fixtures; P1 must reproduce byte-identical store contents through the adapters.
- **Invariant suites** at the plane interface (the interface is the test surface): double-submit dedupe; empty-provenance rejection; invalidation closes intervals without text change; checkpoint regen equals original span summary within tolerance; tree rebuild from empty equals synced inputs.
- **Guards**: extend the freeze-and-allowlist mechanism (as `scripts/architecture-guards/legacy-patterns.json` does for renderers) with memory rules — no `.vue` imports of journal/ledger write APIs; `appendEvent` importable only by the event-plane adapter (allowlist shrinks per phase; a stale entry fails the check).
- **Catalog duties**: every new key (`local:memory/tree/*`) lands in the data-catalog in the phase that writes it; the test-catalog gains each new suite the same phase.

## 10. Migration (freeze-and-guard, one plane at a time)

| Phase | Work | Exit criterion |
| :--- | :--- | :--- |
| P0 | Spine skeleton + envelopes + routing table; shadow-mode recording at today's call sites (stores still written directly) | Fixtures captured; shadow log shows every current write classified into a kind — an unclassifiable write is a finding, not a TODO |
| P1 | Event plane: journal + log writers move behind adapters; UI writes (F5) rerouted; guard allowlist frozen | Byte-identical contents vs fixtures; components import nothing but the spine |
| P2 | Relational bitemporality (§6.2) + merge rules (F2) + PCL migration pass (stamp `validFrom = observedAt`, unbounded `invalidate` → closed intervals) | Temporal queries answer on migrated ledgers; sync test covers claim/invalidation merge |
| P3 | Structural tree + L0 generation + watermark rebuild (tiered shape; lifetime becomes the thread node) | Rebuild-from-empty equals shipped artifact; `find(scope)` used by the memory hub |
| P4 | Conversation checkpoints + envelope retrieval (F4 retired) | RFC 0004 §8 lands persona-node; compaction is a sealed checkpoint; grounding blocks carry provenance |

Order rationale: the event plane is the smallest legal step (it mostly *stops* bad writes), the relational plane carries the data-integrity risk (sync), the structural plane depends on both being clean, checkpoints ride on 0004's persona work.

## 11. Rejected alternatives

- **Adopt an external memory service as the backend.** Externalizes the user's life data; needs servers the desktop product doesn't ship; their role-play semantics fail the DevLog test outright. Shapes, not dependencies (D1 — the survey in the research doc carries the citations, not this contract).
- **One unified record store.** Merging the planes collapses four different laws (append-only, validity intervals, rebuildable, canonical transcript) into the weakest one; RFC 0005's "absence is the guarantee" dies with it.
- **Rewrite retrieval too.** Ingress is already specced and benchmarked (blueprint); this RFC changes only what reaches the substrates and how envelopes are typed. Two rewrites at once is how migrations stall.
- **Convention without a spine.** The four consumer copies already drifted under the current convention (RFC 0004 §2.4); a rule no interface enforces is the rule that broke.
- **Persisting admitted tails / prompt snapshots.** Non-goal inherited from RFC 0004: the request is recomputed; only *remembered* things are durable.

## 12. Open questions

1. **Chips' home.** Echo chips are dream products with citations (event-plane-like) *and* they mutate the graph (relational inputs). v1 routes `affect.shifted` to the event plane and lets the graph consume it; the lab treats DRMM as its own mutable tier, which v1 rejects (§2 reframe) — but if chip-editing UI grows, do chips become first-class relational-adjacent records?
2. **Image journal.** `artifact.created` payloads reference blobs by key — does the structural tree gain a `works/` branch (gallery-as-knowledge), or stay conversation/event only?
3. **Director notes and provisioning sessions.** Both are checkpoint-shaped (`checkpoint.sealed` + §6.3's watermark). Fold their bookkeeping under one job-ledger law later, or keep them bespoke? (the checkpointed-workload law argues yes, eventually.)
4. **Universe as partition vs scope.** §4.1 carries `universeId` in scope; §6.3 partitions the tree by it. If cross-universe knowledge ever needs to leak (a person who exists in two universes), partition choice is load-bearing.
5. **The 500-cap law.** The event log's cap is display ergonomics today; once it is a projection, should it size by time window instead, so "recent activity" means the same across machines?
