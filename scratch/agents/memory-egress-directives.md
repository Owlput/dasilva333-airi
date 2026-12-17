# Directive ledger — memory-egress exploration (open 2026-12-17)

Purpose: the owner's instructions **verbatim**, so a context checkpoint cannot paraphrase them into drift. The `lead` session appends each directive as received; interpretation lives in [`docs/research-memory-archetypes.md`](../../docs/research-memory-archetypes.md) (decision records D1–D4) and the RFC, never here.

## Standing conditions (as of ledger opening)

- File policy danger-full-access; **approval prompts disabled** → never set `sandbox_permissions`; a denied operation is a stop, not a retry path.
- Commits: **unsigned** authorized at agent-chosen checkpoints ("commit unsigned at checkpoint you feel appropriate"); gpgsign stays off per-commit only (`-c commit.gpgsign=false`), repo config untouched.
- **Never push.** Never rewrite history. Never discard work. `git status --porcelain` verbatim at handoff.
- Docs-only for this phase. "don't make changes that you can't track or revert" — everything stays inside git; `scratch/` may be ignored (checked: see status below).

## Owner's words, verbatim, in order

1. *(turn ~61, pre-checkpoint)* "can we bring back ModelCustomizer"
2. "now that we have the example of model driver sdk, what else can we extract for a more flexible architecture"
3. "none is of my interest. else?"
4. "be proud of yourself, you have forgotten but you did all of the plugin and inference provider job. now back to airi. how to make it more useful, to be more of a personal assistant that you can connect things with? your direction?"
5. "I still want to tidy up the internals first. find what goes in to the LLM, and what goes out as memory. abstract the interfaces"
6. "list all branches"
7. "spot something?"
8. "rename and merge" → done: RFC 0004/0005 adopted, commit `00947e5c8`
9. "rest yours to explore. you have mem0 for storing events, zep for graph and relational knowledge, openviking for structural knowledge. make use of the three. though don't make changes that you can't track or revert. produce document for your r bookkeeping. commit unsigned at checkpoint you feel appropriate." *(sent twice)*
10. "also don't forget you have dsh itself as a model for managing conversations and contexts"
11. "you probably need to keep my words as-is in your scratchpad in case you forget it"
12. "continue your research"
13. "you may setup a goal to keep things going in case you stopped for some reason. also you may make use of LLM and other neural networks in any part of the memory system. to do that you have to design explicit interfaces between components, like the model driver sdk do."
14. "don't name specific backends or providers. only name the behavior and the interfaces"
15. "be brief about current status in the docs" + "your motivation section is too long" *(two messages, 2026-12-17; applied to RFC 0007/0008 §2, then 0004)*
16. "same for 0004"
17. "commit" *(the owner's own one-line edit to RFC 0004's tokenizer non-goal)*
18. "let's start by prototyping something simple. first, I need a context manager that only pushes as messages come. text only. one entrypoint to append message, under only three roles: \"assistant\"|\"system\"|\"user\"."
19. "be as simple as possible, don't reuse existing code, start fresh"
20. "oh no don't put it in production codebase" *(prototype lives only under `scratch/`; nothing prototype-related may be written inside `packages/` or `apps/`)*
21. "maybe a fixed height, and pushing messages from bottom to top"
22. "remove “The model” section"
23. "I can't click on the button if you make the list grow indefinitely. cap the height"
24. "now a setting: context cap at n messages or n characters\n\nautomatically drop messages that exceed the cap, oldest first"
25. "what rules are worth setting up, record them as you go"
26. "don't forecast. for example, if n messages and n characters are both set, apply the most relaxed one or the most strict one." *(standing style condition: record and build what the model obeys now; no deferred-candidate lists, no future-system rationale. The both-caps example = settle current questions explicitly → answered: strictest binds, R6.)*
27. *(quoting the R5 rationale paragraph)* "bad example. if it is a problem worth considering, pick it out explicitly. cover as much cases as possible" *(standing: no buried rationale/veto prose; enumerate every behavior question as a named case with the module's answer, real alternatives marked ⟶ chose; sweep for uncovered cases each pass — this one exposed atomic cap validation, scoped id B8)*
28. *(quoting the R11 defensive-copy rule)* "bad example. only surface behavioral problem, not engineering or implementation." *(standing: case book = observable model behavior only; implementation properties — defensive copies, arity, encoding internals — are not cases. Applied: case book re-cut to C1–C24 behavior-only; C11 chars case rephrased off `String.prototype.length`)*
29. "If you add one entry to \"caps\", you will bump all numbering after it. keep the numbering scoped" *(standing: case ids scoped per section — A1…, B1…, C1…, D1… — insertions never renumber siblings; all prior C-ids remapped, log refs updated)*
30. "we should bring back implementation questions and decisions. so three broad categories: behavior, architecture, implementation. don't mix them" *(standing, refines 28: implementation/architecture decisions return but fenced in their own planes — doc re-cut to Part 1 BEHAVIOR (A/B/C/D unchanged), Part 2 ARCHITECTURE (AR1–AR8), Part 3 IMPLEMENTATION (IM1–IM8), each AR/IM citing the behavior it serves; plane-assignment test stated at the top; behavior tables scrubbed of API code-names)*
31. "no. composition over inheritance. wrapping is not suitable here" *(rejects the proposed caps-as-decorator decoupling — eviction reaches into buffer contents, so wrapping needs a private remove or duplicate storage. Applied: context composed of buffer + cap-policy collaborator; decide/execute split (AR10); B6/C4/B9 localized; suite unchanged)*
32. "direction is good, but not quite there. what triggers the eviction? does the manager has to be aware of the concept of eviction?" *(standing: the rule-holder owns the trigger, not the storage. Applied: composition inverted — the caps side HAS the buffer and IS the public context; buffer = push/takeFirst/all with no eviction concept; enforce runs only at the caps' mutation boundaries. New AR9–AR11, IM1/IM6 recut; 24-case suite byte-identical)*
33. "a push is a boundary of the cap? does the cap need to care about whether it is a push, or something else?" *(standing, refines 32: rules are functions of state, not of events — caps must never know which operation mutated the list. Applied: three roles — buffer (grammar+storage), caps (pure functions over material: set / evictCount / charCount), composite (the only head with sequencing; owns the obey-its-caps invariant, enforces at each of its mutating ops). C4 survivor restated list-wise; suite byte-identical a third time. AR9–AR11 rewritten)*
34. *"the last message of the list is never proposed" what does it mean?* *(comprehension check that caught rule-text jargon — "proposed" leaked the internal vocabulary of `evictCount`. Rewritten in both homes (module comment, IM5) as: the count walks from the front and stops at the last entry — a trim can never empty the list; newest-survives arrives via D1 (newest = last), not via push events. Standing lesson: state the mechanism first, name it after.)*
35. "now make the eviction \"asymmetric\": it can evict multiple messages from back to front if the cap is reached, so a queue like behavior is just one special case where evict count is 1." *(applied as: settle size = the state's excess, not the action's — counted by growing the kept suffix from the surviving (back) end to its first break, everything ahead released in one sweep; survivor floor kept, so "queue" needed no code path; direction of the COUNT is back→front while released messages remain oldest-first — flagged to owner, their own queue example requires it. New behavior case C7, IM5 rewritten; 21 prior checks byte-identical + 2 sweep checks)*
36. *(pasted browser console errors: cap-chars TypeError at line 280, then a TDZ cascade on 'scenarios')* *(root cause: ASI trap — the preceding statement ended `})` without a semicolon and the next line started with `[`, so the array literal parsed as a member access on undefined; the cap-listener crash aborted the script before `const scenarios` initialized, which is why the free-play click then hit the TDZ. Fixed by rewriting the loop as `for (const id of [...])`; swept file for sibling traps: none. Standing gap this exposed: the module-only runner never exercised the page shell — added `proto-page-load.mjs` (id cross-check + full script run against a fake DOM) to run after every shell change; boot render + 6 tabs verified clean)*
37. "add evicted reason" *(applied as behavior case C8: every settle reports the RULE — `character cap` / `message cap` / both when one break exceeds both — never the operation, per directive 33's state-not-events stance; append and setCaps now return `{ evicted, reason }`, reason null when nothing went; callouts show `EVICTED (message cap): user, assistant`; suite at 26 checks incl. both-cap break, load gate clean)*
38. "how is a \"mutating boundary\" defined" *(comprehension probe; answered and folded into AR10 as three clauses — closed (unreachable state makes boundaries enumerable, not detectable), enumerated (the composite's object-literal mutators ARE the set; new mutators join by ending in settle), attempt-scoped (refusals never reach settle; landed changes always enforce, no-ops included). Sharp consequence recorded: reads are non-boundaries, so over-cap survivorship is observable between boundaries and the oversized entry dies at the next one — boundaries correct, they do not prevent)*
39. "make the communication between message buffer and the other participants events" *(applied as a bus: buffer announces `message-added`/`messages-released`, caps publishes rulings `release-requested`; no part holds a reference to another (AR12). Two stances kept deliberately: the bus is SYNCHRONOUS so C5's return-the-cause-r party contract and C7's single-sweep atomicity survive unchanged, and the bus stays INTERNAL — AR4 amended, not reversed: outside delivery is still a return value. Caps shrank further — it now derives a size deque + total from announcements and never sees the list; buffer forwards rulings' reasons unread. AR10's "mutators must end with settle" discipline became structurally un-forgettable: the buffer cannot change silently. 28-check suite byte-identical; load gate clean)*
40. "how does the cap know the buffer length" *(comprehension probe on the event cut's seam — it doesn't: caps mirrors `sizes.length`/`charTotal` from announcements alone, aligned by shared-front releases and the synchronous bus; fidelity rests on AR10's no-silent-change clause, the acknowledged cost being one derived duplicate of length-like state. IM5 amended to name the mirror and its invariant outright)*

*(14 recorded 2026-12-17 evening. Applied as: normative text of RFCs 0004/0005/0007/0008 + rosetta lines describing them must speak only in behaviors/interfaces — no vendor, model, or runtime names. The research doc keeps external system names only as citation/attribution, since it is a survey of named sources, not a contract; owner may overrule that boundary. Sweep + commit F this turn.)*

*(13 recorded 2026-12-17; goal `goal-5ac90bfe` created the same turn: keep the exploration going; the LLM-usage permission is conditional on explicit driver-style interfaces — that is the research frontier now: inventory every neural call site in the memory system, then draft RFC 0008 — cognition ports.)*

## Task state when this line is read (keep updated)

- Ledger file: `scratch/agents/memory-egress-directives.md` (this file) — **tracked** (checked: not ignored; `scratch/agents/` already holds the two committed plan docs), so it is committed with checkpoint A and survives any local loss.
- Done: this F checkpoint — directive 14 applied. Swept RFCs 0004/0007/0008 + rosetta clean of vendor/model/runtime names (verified by grep; only RFC 0003's WebGPU *spec* citation kept, flagged to owner). Planes are now law-named (append-only event / bitemporal relational / tiered structural / transcript-canonical conversation); ports name lanes behaviorally (worker / local-model / remote-completion / fast-classifier). Rosetta §16 records the durable lesson incl. the research-doc-as-citation-only boundary.
- Remaining: owner review of RFCs 0004 (re-verified), 0007, 0008 + the 0003 WebGPU-spec question + whether the research doc's attribution names are acceptable.
- Docs phase CLOSED at `eef52e564` (tree was clean; 0004/0005/0007/0008 + research doc + rosetta + catalog all committed).

## Phase shift (2026-12-18): prototyping authorized

- Directives 18–19 open the prototype phase: the first prototype is a **push-only context manager** — text only, one append entrypoint, roles `assistant|system|user` only; built from scratch, explicitly **not** reusing `context-store.ts` / `ContextMessage` envelopes.
- Shape: prototype-skill LOGIC branch — one self-contained HTML file with the liftable pure module in a single `<script>` block; committed to the throwaway branch as primary source, decision later folded into real code.
- Standing: never push; commit unsigned at agent checkpoints remains owner's habit here but ask before committing code-phase artifacts unless directed.
