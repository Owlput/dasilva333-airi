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

*(13 recorded 2026-12-17; goal `goal-5ac90bfe` created the same turn: keep the exploration going; the LLM-usage permission is conditional on explicit driver-style interfaces — that is the research frontier now: inventory every neural call site in the memory system, then draft RFC 0008 — cognition ports.)*

## Task state when this line is read (keep updated)

- Ledger file: `scratch/agents/memory-egress-directives.md` (this file) — **tracked** (checked: not ignored; `scratch/agents/` already holds the two committed plan docs), so it is committed with checkpoint A and survives any local loss.
- Done: this E checkpoint — Zep field-level facts verified from the live [Key Concepts](https://help.getzep.com/concepts) page (edge-stamped fact invalidation, six context types, app-side assembly, provenance-by-episode, custom ontology) → research §1.2 + source ledger; **RFC 0004 re-verification pass complete** (§2.9 added to the RFC): all §2 claims hold, and the load-bearing prefix predicate turns out duplicated across five files with `session-message-merge.ts:75` already drifted to `includes('contextual information')` — standing bug, flagged.
- Remaining: OpenViking deep-dive URL guesses keep 404'ing (§1.3 stands on its cited pages); owner review of RFCs 0004 (re-verified), 0007, 0008. No code authorized; goal `goal-5ac90bfe` active.
- Not authorized / not started: any code change, any push, any RFC-0004 implementation phase.
