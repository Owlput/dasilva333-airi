# RFC 0004 — Prompt Assembly Pipeline

| Field      | Value                                                                                          |
| :--- | :--- |
| Status     | Draft, for review                                                                              |
| Package    | `@proj-airi/stage-ui` (no new workspace)                                                       |
| Vocabulary | a **section** is one named contribution; a **band** is its position class; **stability** is how often it may change; **admission** decides whether a step reuses, appends or replaces; a **consumer** is a caller that assembles a request |
| Area       | `packages/stage-ui/src/stores/chat.ts`, `stores/chat/session-store.ts`, `stores/llm.ts`, `stores/modules/airi-card.ts`, `stores/chat/grounding-assembler.ts`, `stores/proactivity.ts`, `composables/use-producer.ts`, `stores/memory-text-journal.ts` |

## 1. Summary

AIRI assembles the same conversation prompt in seven places. The persona is a concatenation function. The
chat turn splices a live context block behind the persona, inside the tool loop. The grounding tail is
assembled block by block during a send. The proactivity heartbeat, the producer, the journal worker and the
VLM hop each rebuild a private copy of the same context block, and the producer's own source says so in a
comment.

Two facts follow. The prompt is not deterministic by construction: its layout is the order of statements in
four functions, so a new block can be inserted anywhere and nothing objects. And the layout contradicts the
project's own written law — stable prefix first, volatile tail last, which
[`proposal-prefix-cache-alignment.md`](../proposal-prefix-cache-alignment.md) §1 states and §4 was meant to
implement. That builder was never written: the settings store it imports and the builder it defines do not
exist in the tree.

This RFC defines one pipeline. A **section** declares what it contributes, in which band and with which
stability. Composition turns the active sections plus a context snapshot into a request: a frozen prefix,
monotonic history, and a tail of volatile blocks. **Admission** decides, per step, whether the tail is
reused, appended to, or replaced. Consumers stop owning layout and keep owning facts.

The shape is not novel: an ordered section registry with per-step admission is already proven in shipped
agent harnesses (the running one behind these very docs — surveyed in the research doc). What this RFC does
not take from that pattern is the append-only session log and projection layer that accompany it there,
because AIRI's prompt does not need durable history to be recomputed correctly.

This RFC supersedes §3 and §4 of the prefix-cache proposal (its settings store and its builder) and adopts
its §1 geometry as normative here. It supersedes nothing in the implementation, because none of it shipped.

The participants this RFC names — consumers, the driver, and the parties that supply sections — are defined by
the element in [RFC 0005](./0005-basic-element.md). This RFC uses that vocabulary and does not restate it.

## 2. Motivation — evidence from the current tree

### 2.1 The persona is a concatenation function

The persona prompt is produced by one function that builds a list of strings and joins them. Order is the
order of statements in that function; gating is inline, by tool permission, by a configured artistry
provider, and by whether a Dating Sim storyline is active. Adding a block means editing the function, and the
only record of the resulting layout is the function's current shape.

The same function is called from four places: the card store's computed prompt, the chat turn as a fallback,
the journal worker, and indirectly every consumer that reads the card store's prompt.

### 2.2 The volatile block sits in the frozen position

A send composes one combined context block — module contexts, environmental telemetry, Dating Sim climax,
dream, journal and artistry intrusions — and inserts it immediately behind the persona. That insertion is
inside the outer tool-round loop, and the block is recomputed on every round.

The consequence is positional, not stylistic: the first message after the persona differs on every round of
a tool loop, and it carries a live clock. A provider reuses a prefix only up to the first differing byte, so
a five-round turn re-tokenizes the entire conversation five times. The grounding blocks in the same request
are, by contrast, computed once per turn and are cache-stable.

Two channels in one request therefore have opposite cache properties, and the volatile one is in front.

### 2.3 One fact is emitted twice

Environmental telemetry appears twice in one request: as a grounding block before the user turn, and as an
`[ENVIRONMENTAL AWARENESS]` block inside the combined context block behind the persona. Both are gated on the
same flag and read the same sensor payload.

No code intends this. It is what two independent assembly sites do when neither owns the fact.

### 2.4 Four copies of the same block, already disagreeing

The module-context and environmental block exists in the chat turn, the proactivity heartbeat, the journal
worker and the producer. The producer's copy is introduced by a comment that says it replicates the chat
turn's injections, which is an accurate description of how it got there.

They have already diverged. The heartbeat keeps the whole session history when its prefix-cache option is on
and slices the last six messages otherwise, and adds its own framing. The journal worker builds its own
system prompt and appends its own context. The producer appends a JSON-schema instruction suffix that nothing
else has. A fifth consumer — an event loop, a Director pass, a new job — would copy the block a fifth time,
because that is the only pattern the tree offers.

### 2.5 Budgets and limits exist for one channel only

The grounding blocks are capped at a total and per block, and truncation is marked. Nothing caps the combined
context block, the persona, or any consumer's private block. The channel that is bounded is the one that was
easy to bound; the channel in the frozen position is unbounded.

### 2.6 The persona is refreshed by rewriting history

The refresh routine keeps the first and last persona blocks, prunes the intermediate ones, preserves blocks
it recognizes by literal prefix (`These are the contextual information retrieved`,
`[ENVIRONMENTAL AWARENESS]`, `[CONTEXT_AWARENESS]`), and writes the result back into the session.

So the stored history is not an append-only record of what the model saw; it is edited to keep the prompt
current. Two consequences are already visible. The literal prefixes are load-bearing: renaming a heading
causes context to be pruned as stale persona. And because multi-system prompts can accumulate, the dispatch
gateway needs a combination step to flatten them for single-system routes.

### 2.7 Determinism is asserted by tests, not enforced by the code

The prompt contract suite pins the order of the seven grounding blocks. The hierarchy suite pins the persona
at the first message across cold start, imported sessions, mid-session card mutation, every tool hop, and a
twelve-subsystem stress case. Those suites are the only statement of the layout.

They describe today's behavior accurately. They cannot prevent the next block from being inserted somewhere
that breaks the geometry, because the production code has no concept of geometry to violate.

### 2.8 Why a pipeline rather than a fifth patch

Each defect above is individually patchable: delete one duplicate, move one block, add one budget. That
leaves the shape untouched, and the shape is the defect — seven owners of one layout, one of them inside a
retry loop, none of them able to say what is stable.

The alternative is one owner of order, stability and admission, and callers that only supply facts. That is a
smaller change than the current code implies, because most of the text already exists; it is the placement
that moves.

### 2.9 Re-verification against the current tree (2026-12-17)

Every §2 claim re-checked post-merge; all hold, and §2.6 is worse than described. The pruning pass is
`refreshActiveSystemMessage` ([session-store.ts:904,943-944](../../packages/stage-ui/src/stores/chat/session-store.ts))
and the two literal prefixes it matches are **copy-pasted classification predicates in five separate files**:
session-store.ts:943-944, chat.ts:1300-1301 *and* 1453-1454 (two more copies), llm.ts:195-196 (the dispatch
gateway keeps its own copy), and session-message-merge.ts:70-75 — where the predicate has already **drifted**
(`content.includes('contextual information')` instead of `startsWith('These are the contextual information retrieved')`),
proving the load-bearing-literal failure mode empirically: two merge paths now classify the same message
differently. Emission sites multiply the literals again (chat.ts:1414/1420, proactivity.ts:644,
proactivity-telemetry.ts:247, use-producer.ts:206, memory-text-journal.ts:675, screen-watcher.ts:231,
grounding-assembler.ts:72). The suites named in §2.7 exist and pass as described
([prompt-contracts.test.ts](../../packages/stage-ui/src/stores/chat/prompt-contracts.test.ts),
[prompt-hierarchy-invariants.test.ts](../../packages/stage-ui/src/stores/chat/prompt-hierarchy-invariants.test.ts)).
Consequence for §6.2: the shared classifier (one `isContextBlock()` in the pipeline) is a P1 fix, and the
merge-path drift is a standing bug worth an issue regardless of this RFC's fate.

## 3. Goals and non-goals

**Goals**

1. One assembly path shared by every consumer: chat, proactivity heartbeat, producer, journal moments, VLM hop.
2. Layout as data: each section declares its band, its stability and its gate; composition derives the order.
3. The cache geometry is structural: frozen prefix, monotonic history, volatile tail, and per-round changes
   appended rather than inserted.
4. One fact, one section, one emission point. A fact has exactly one owner.
5. Composition is deterministic and a malformed composition fails loudly instead of being sent.
6. The persona becomes one owned node with a revision, instead of a pruning pass over stored history.
7. One budget policy for every tier, with truncation visible.

**Non-goals**

- No prompt persistence, prompt event log, projection or replay. The composed request is recomputed from the
  card and the session on every turn; determinism is what makes that sufficient.
- No catalog of sections. This contract fixes how a section behaves, not which subjects exist; the inventory
  belongs to the code that registers sections, and adding one is not a change to this contract.
- No plugin registry, dependency-injection container, scope shadowing or third-party sections.
- No template engine. Sections contribute text; template placeholders are not a language here.
- No change to ACT token grammar, marker parsing, the tool bridge dialects, speech handoff or captions.
- No renaming of the classification headings. They stay as written, with their role reduced to one migration
  pass (§8.3).
- No tokenizer. The budget unit remains characters, as today.
- No new settings UI. A layout the user can rearrange is a different problem, and this RFC does not open it.
- No provider-specific prompt dialect beyond the existing multi-system/single-system distinction (§6.4).
- No claim that a provider actually cached a prefix. The pipeline can guarantee layout; only the provider can
  report a hit, and this RFC does not pretend otherwise (§11.4).

## 4. The rules

Two rules produce the pipeline.

**A section states one fact.** It reads its own inputs and contributes text, or nothing. It MUST NOT read
another section's text, and it MUST NOT depend on being composed after another one. Composition is ordering,
not nesting.

**Behaviour is the whole contract.** The pipeline knows a section's band and its stability, and nothing else
about it. It does not know the section's subject, its purpose, its setting, or which feature it serves; those
belong to the section and to the consumer that selects it. Two sections with the same band and stability are
interchangeable to the pipeline, and that is the property that keeps the pipeline from growing a branch per
feature.

### 4.1 Ownership

| Concept            | Owner                                                        |
| :----------------- | :----------------------------------------------------------- |
| Persona text       | the character card                                           |
| Section order      | the pipeline's static band sequence                          |
| Dynamic facts      | the store that owns the fact, supplied to composition        |
| Admission outcome  | the pipeline                                                 |
| Budget enforcement | the pipeline                                                 |
| Multi-system merge | the dispatch gateway, at send time                            |
| Tool visibility    | the tool registry, filtered by the card's permitted tools     |
| Delivery to wire   | the dispatch gateway, unchanged                               |

## 5. Design

### 5.1 The section

A section is the unit of contribution. It MUST declare:

- an identity that is unique and stable across releases;
- the band it belongs to (§5.3);
- its stability class (§5.2);
- the text it contributes, or nothing when its gate is off;
- when its text mixes volatile and material content, an identity for the material part alone, so admission
  can tell a new fact from a new timestamp.

A section MUST NOT mutate the card, the session, or any store. A section MUST report a fault by failing; it
MUST NOT swallow an error and contribute an empty string, because "gated off" and "broken" are different
facts and only one of them is legal (§9.2).

### 5.2 Stability variants

Stability is a closed set of three. There is no fourth class, and no section may invent one.

| Variant | May change                                        | Consequence                                     |
| :------ | :------------------------------------------------ | :---------------------------------------------- |
| Static  | only on an explicit user or configuration action  | part of the prefix; a change forces a replace    |
| Turn    | between turns, never inside one                   | composed once per turn, admitted to the tail     |
| Round   | between steps of one turn                         | composed per step, admitted only on material change |

A section MUST NOT be declared static if anything other than a user action or a configuration change can
alter its text. Static is the strongest promise in this design: it is the promise the cache is built on.

### 5.3 Bands

Bands fix relative position and nothing else. A band says where a contribution sits, not what it is about.

| Band    | Defines                                        | Order |
| :------ | :--------------------------------------------- | ----: |
| Persona | the character's stable identity                | first |
| Acting  | how the character behaves and speaks           | second |
| Overlay | the active scenario a consumer has selected    | third |
| Tail    | every contribution that may change after this turn began | last |

The composed request MUST order bands exactly as above. Within a band, order is deterministic: a declared
priority, then the section identity as a tie-break. A section that belongs to no band is a composition fault,
and so is a duplicate identity.

A subject MAY appear in more than one band only as separate sections, because the bands answer different
questions: a stable identity statement and a per-turn reminder about the same subject are different
contributions with different stability.

### 5.4 The composed request

Composition produces one request with three regions, in this order:

1. **The prefix.** Every static section, as separate system messages, in band order. It MUST be byte-identical
   between user actions, because any difference invalidates reuse from that point onward.
2. **The history.** The session's messages, in order, unmodified by the pipeline.
3. **The tail.** Every non-static section, as separate system messages, in band order, placed after history
   and immediately before the current user message.

Composition MUST NOT merge the tail into the persona, MUST NOT place the tail before history, and MUST NOT
contribute more than one message per section.

### 5.5 Consumers

Every consumer is the same pipeline with a different profile. A profile decides which sections participate
and whether admission applies. A profile never changes what a band or a stability class means.

| Consumer               | Sections                                          | History                          | Admission |
| :--------------------- | :------------------------------------------------ | :------------------------------- | :-------- |
| Chat turn              | every eligible section                            | full, with tool rounds appended  | yes, per round |
| Proactivity heartbeat  | static bands, plus every turn and round section    | full or last six, per its option | no, one request |
| Producer suggestions   | static bands, round sections, plus its own instruction | truncated                     | no, one request |
| Journal moment         | static bands, round sections, plus its own instruction | none                          | no, one request |
| VLM hop                | persona band only                                 | last six non-system messages     | no, one request |

The profile is data, not a flag on a section: that the producer sends fewer contributions is a property of
the producer, not of a section, and a consumer profile MUST NOT change what a band or a stability class
means.

### 5.6 Where composition runs

Composition is a pure capability: it reads a resolved snapshot and produces ordering, with no store access,
no framework runtime, no rendering, and no environment branching beyond development assertions. Stores
resolve facts and hand them over; the pipeline decides layout. That separation is what lets the layout be
tested in isolation against recorded requests, without booting a store.

## 6. Tiers

### 6.1 The frozen prefix

The prefix is every static section. It changes when the user changes the character, the acting configuration,
the storyline, or a tool permission. It MUST be byte-identical between those events.

A static section MUST NOT interpolate a clock, a session id, a random id, a counter, or a device value. If a
section needs one of those, it is not static, and it belongs in the tail.

### 6.2 History

History is the session's messages, in order, and composition does not rewrite them. Two existing rewrites
remain outside this pipeline: the reasoning fallback that replaces an empty speech string, and history
compaction. Assistant messages keep their raw orchestration content so token behavior survives, and inline
markdown images in older history are replaced by a text stand-in before sending, as today.

Tool rounds append to history between steps. That is an append, not an insertion, and it preserves the prefix
through the previous step's messages.

### 6.3 The tail

The tail is every non-static section, appended after history and immediately before the current user message,
one system message per section. Keeping sections separate is what lets a truncation in one block leave
another intact, and what keeps the shape a provider sees the same as today.

The tail MUST NOT be inserted before history and MUST NOT be merged into the persona. Those are the two
placements this RFC exists to prevent, and both are what the current code does.

### 6.4 Multi-system and single-system routes

Routes differ in how many system messages they accept: several take many, some single-model local routes
take exactly one. Composition
always produces the multi-system shape. The dispatch gateway keeps its combination step as the only
adaptation, with one change: it classifies blocks by the routing category composition assigns them, not by
matching heading text.

The merge MUST keep every persona and instruction block, deduplicated by text, and the last context block,
which is what it does today. It MUST NOT reorder or re-render anything; it is a flattening, not a second
composition.

## 7. Admission

Admission exists because a turn can contain several steps, and only the tail may differ between them.

### 7.1 Outcomes

| Outcome | Condition                                                                    | What the step sends                                    |
| :------ | :--------------------------------------------------------------------------- | :----------------------------------------------------- |
| Reuse   | every tail section reports the same material identity as the admitted one     | prefix, history, and the admitted tail                  |
| Append  | at least one material identity differs, and the route accepts appended blocks | prefix, history, the admitted tail, and the new blocks  |
| Replace | the route accepts one system message, or a replacement trigger fired          | prefix, history, and one flattened tail block           |

Append is the normal case for a round-class section that genuinely changed. Reuse is the normal case for
everything else, and it is why a contribution staged for one step must stop being re-sent on every later step.

### 7.2 Supersession

An appended block MUST say what it supersedes, in one stable sentence that names the earlier block rather
than describing its content. A model reading two reminders in one conversation has to know which is current;
making it infer that from values is how a companion starts acting on yesterday's battery level.

The wording belongs to the section, not to the pipeline: a section that can be superseded owns the sentence.

### 7.3 A staged contribution is admitted once

A contribution staged for a turn — one that a consumer prepares before the first step and consumes when the
turn settles — is turn stability and is admitted at the first step. Later steps reuse it, because it is
already in the conversation the model is reading.

Today such a block is recomposed into the combined context block on every round, so a five-round turn sends
the same paragraph five times. The staging, commit and rollback semantics are unchanged; only the repeated
emission goes away.

### 7.4 Material change

A round-class section can change between steps, and it is also the class most likely to be noisy: a clock
tick is not a new fact, and a section that appends a block every step has no admission benefit.

Such a section MUST supply its material identity separately from its text, and the pipeline MUST compare that
identity rather than the text. A section whose output embeds a clock or an elapsed counter MUST exclude that
part from its material identity; a section whose output embeds a real state change MUST include it.

The pipeline MUST NOT decide which fields are material. That answer belongs to the section, for the same
reason the pipeline does not know what the text means.

### 7.5 Replacement triggers

A replace is forced when the prefix changes for any reason: the card was edited, the storyline was switched,
a tool permission changed, or the consumer started a new series — a new session, a fork, or a resumed session
whose prefix differs from what the model last saw.

A replace is also forced when the route cannot accept appended system blocks (§6.4). The route's capability
is resolved once per turn, not per step.

### 7.6 The admission record is per turn and in memory

The pipeline keeps the admitted material identities and the admitted tail for the current turn only. Nothing
is persisted: a resumed session re-derives its tail, and that is correct, because the tail describes now, not
then. Persisting an admitted tail would make the first request after resume describe a moment that has passed.

## 8. The persona node

The persona is the one section the contract treats specially, because it is the only one every consumer
sends and the only one whose freshness has to survive a card edit.

### 8.1 One node, one revision

A session holds exactly one persona message, and it is the first message of the request. It carries a
monotonically increasing revision number that is internal: it is stripped before sending, alongside the other
internal fields the dispatch path already removes.

### 8.2 Refresh

A refresh replaces that one node in place, and only when its text actually changed. It does not prune, does
not reorder, and does not rewrite any other message. The revision increments only on a real change, so "did
the persona change under this session" becomes a value rather than an inference.

This is the change that removes the reason for the current refresh routine's head-and-tail retention.

### 8.3 Legacy normalization

A session written before this RFC may hold several persona blocks and context blocks identified only by
heading. Loading such a session runs a one-way normalization: keep the first persona, remove the intermediate
persona blocks, leave recognized context blocks in place, then stop using the recognition path.

The classification headings remain readable during that pass and nowhere else afterwards. A section heading
is then free to change without silently deleting context, which is not true today.

### 8.4 What is deleted

The pruning branch of the refresh routine, the "keep the last persona block" rule, and the use of literal
heading prefixes as a classification system outside the legacy pass. The refresh routine remains the entry
point; what it does becomes "replace one node if its text changed".

## 9. Budgets and failure

### 9.1 One budget policy

| Region  | Per block | Total | Behavior on overflow |
| :------ | --------: | ----: | :------------------- |
| Prefix  |         — |     — | never truncated; a persona that does not fit is a configuration problem, not a composition one |
| History |         — |     — | compaction's responsibility, unchanged |
| Tail    |      2500 |  7000 | truncate the offending block, mark it, then stop admitting further blocks |

The tail limits are today's values, preserved. The policy applies to the whole tail instead of to the
grounding subset, which is the difference.

### 9.2 Failure classes

| Class             | Example                                                | Outcome |
| :---------------- | :----------------------------------------------------- | :------ |
| Composition fault | duplicate identity, a section in no band, an empty persona | the turn fails with a visible error |
| Required fault    | a static section fails                                 | the turn fails with a visible error, and the event ledger records which section |
| Optional fault    | a turn or round section fails                          | the section is dropped, the turn proceeds, and the event ledger records the drop (§9.3) |
| Empty             | a gated-off section contributes nothing                | omitted silently, which is legal and expected |

A companion whose memory search fails still answers. A companion whose persona cannot be composed does not,
and pretending otherwise is how a prompt silently loses its character.

### 9.3 Dropped sections are visible

A dropped optional section appends an event-ledger entry naming the section and the failure class. This is
the one place where a prompt failure becomes observable without a developer console, and it is the reason the
failure policy can be lenient for optional sections at all.

## 10. Tool schemas

Tool schemas stay a wire field, not prompt text. Composition does not render schemas; it renders the
instructions that reference them, which is why the coupling needs one rule:

A tool-gated instruction section and the tool filter MUST share one predicate over the card's permitted
tools. Today the persona builder gates the artistry and journal instructions on that list, while the dispatch
gateway filters the schemas on the same list in a different place. One predicate, used by both, is what
prevents an instruction that promises a tool the request does not declare.

The tool set MUST be resolved once per turn and held for that turn. A resolver consulted per tool round — as
the bridge currently does — can return a different set on the third round than the first, which makes the
schemas and the instructions disagree mid-turn for no reason.

## 11. Verification

### 11.1 Characterization fixtures

Before any layout moves, record the requests produced by: a plain turn; a grounded turn; a turn with
short-term and lifetime memory; a turn with retrieval matches; a Dating Sim turn; a vision-forward turn; a
bridged second round; and a five-round turn. The records are the evidence that phase 1 changed nothing.

### 11.2 Existing suites

| Suite | Relation |
| :--- | :--- |
| `prompt-contracts.test.ts` | the grounding-order case keeps its blocks in relative order and gains the module-context block; the environment block is no longer duplicated, so the case asserts one environmental block where it previously had one plus a combined copy |
| `prompt-hierarchy-invariants.test.ts` | the persona-at-first-message cases and the multi-hop cases keep their intent; the twelve-subsystem case's exact sequence changes, and its intent — deterministic composition with every subsystem on — is what must survive |
| `grounding-assembler.test.ts` | unchanged; the formatters stay, and composition calls them |

New coverage is required for ordering, duplicate-identity rejection, band rejection, tie-breaking, omission,
and the three admission outcomes.

### 11.3 Empirical cache evidence

`scripts/validate-prefix-cache.js` compares two requests and reports exact overlap and the divergence
boundary. It MUST be run on the fixtures of §11.1 before and after phase 2, and the per-round overlap
reported. The claim this RFC makes is testable there and nowhere else: round 2 of a tool loop should overlap
round 1 up to the appended tail instead of diverging at the first message.

### 11.4 What is not claimed

The pipeline guarantees layout. It cannot guarantee a provider reused a prefix: that depends on the
provider's cache granularity, its retention window, and its own accounting, none of which AIRI observes
today. Any future claim of a measured cache hit or a latency win must come from a provider report or an
experiment, not from this design.

## 12. Migration and rollout

| Phase | Work | Exit criterion |
| :--- | :--- | :--- |
| 0 | Record the fixtures of §11.1 from the current code | Requests recorded for every listed case |
| 1 | Build the pipeline with the band and stability contract, and an adapter that reproduces today's layout exactly | Every fixture compares byte-identical; no test changed |
| 2 | Route the chat turn through composition; assign the existing contributions to bands by their change frequency; delete the duplicate environmental block | Fixtures differ only where §7 permits; the overlap validator shows the expected result; the two affected suites are updated deliberately |
| 3 | Replace the refresh routine with the single persona node (§8); bring the four consumer copies onto the pipeline (§2.4) | Legacy normalization works on a pre-RFC session; the heartbeat, producer and journal build through the pipeline; no copy of the context block remains |

Phase 1 is the only phase that can merge without a behavior change, and it is therefore the phase that should
be reviewed most carefully: it is the one that proves the pipeline can reproduce what it replaces.

The assignment in phase 2 is mechanical: a contribution that changes only on a user action is static, one
that changes between turns is turn, and one that can change between steps is round. No contribution is
assigned a band because of its subject; it is assigned a band by where its position belongs relative to the
persona and the history.

## 13. Rejected alternatives

- **Keep patching the chat turn.** Fixes each symptom and leaves seven owners. The next consumer copies the
  block a fifth time.
- **Build the proposal's context builder.** It imports a settings store that does not exist, threads booleans
  through every call site, and defines a second composition path. Two layouts in one codebase is how the
  geometry got lost.
- **Adopt an event-sourced prompt log.** Justified for a harness that resumes unattended work across
  processes; unjustified for a desktop companion whose prompt is cheap to recompute and whose session history
  already lives in local storage.
- **One merged system string for every provider.** Simple, and it throws away the multi-system shape that
  the routes AIRI uses most already accept natively.
- **Everything in the tail.** Removes the cache problem and the persona's priority with it; several providers
  weight the system prefix, and the persona is not telemetry.
- **A template language for prompts.** Unvalidated templates turn a typo into a silent behavior change. The
  sections are code, and code that fails loudly is the better prompt language here.
- **Per-section budgets only.** A total budget is what prevents an unbounded tail; per-block caps alone let
  twenty blocks of 2499 characters through.
- **Enumerate the sections in this document.** A catalog would make every new contribution a contract change,
  and would invite the pipeline to grow a branch per subject — which is the failure this RFC is written to
  stop.

## 14. Known gaps

- Characters are the unit, not tokens. A budget in characters is exact about bytes and approximate about cost.
- Provider cache granularity is unmodeled. A provider with a coarse block size reuses less than the layout
  suggests, and nothing here compensates.
- Admission cannot see the provider's cache. It optimizes a necessary condition, not a sufficient one.
- A staged contribution admitted once loses per-step re-emphasis. A model that ignored the block on step one
  does not see it again in the same turn; that is the intended trade, and it is a behavior change (§7.3).
- Legacy normalization is one-way and runs once per session. A session reopened after a downgrade keeps the
  normalized shape.

## Appendix A — request order

| Position | Today                                                        | After |
| :------- | :----------------------------------------------------------- | :---- |
| First    | persona                                                      | persona, byte-stable |
| Second   | combined context block — recomposed each round, live clock   | history begins |
| Middle   | history                                                      | history continues |
| Before the current user message | grounding blocks                     | tail blocks, appended only when a material fact changes |
| Last     | current user message, then any tool round messages           | current user message, then any tool round messages |

## Appendix B — order of events for one turn

1. The consumer resolves the card and a context snapshot, and composes once with its profile.
2. Composition renders every eligible section, applies band order, rejects a composition fault, and produces
   the prefix, history and tail. The tail is admissible.
3. The consumer sends step 1. Admission has no prior tail to reuse, so the step sends the tail whole.
4. Between steps, composition re-renders only turn and round sections. Admission compares material identities
   and returns reuse, append or replace.
5. A tool continuation appends its assistant and tool messages to history. The prefix is untouched.
6. On persistence, the turn's message is stored with its raw orchestration content. The admission record is
   discarded, not stored.
7. On the next turn, composition starts again from the card and the session. Nothing about the previous
   turn's tail survives except what the history already records.
