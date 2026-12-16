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

## Task state when this line is read (keep updated)

- Ledger file: `scratch/agents/memory-egress-directives.md` (this file) — **tracked** (checked: not ignored; `scratch/agents/` already holds the two committed plan docs), so it is committed with checkpoint A and survives any local loss.
- Done: research/bookkeeping doc `docs/research-memory-archetypes.md`; data-catalog fixes (F1 entity-ledger §1.18, F3 stale AiriSystemEvent block).
- Next: commit A (research doc + catalog); then RFC `docs/rfcs/0007-memory-egress.md` (four planes per D1–D4: event/mem0, relational/Zep, structural/OpenViking, conversation/DSH; egress spine typed events; findings F2/F4/F5 get rules; DevLog F7 gets its answer); commit B; rosetta-stone pointer lines for the new docs; final status report.
- Not authorized / not started: any code change, any push, any RFC-0004 implementation phase.
