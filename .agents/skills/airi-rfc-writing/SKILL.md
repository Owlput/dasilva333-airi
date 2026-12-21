---
name: airi-rfc-writing
description: >-
  Write or revise AIRI RFCs under docs/rfcs as settled, behaviour-only contracts
  with normative rules and state models. Use for RFC drafting and revision;
  implementation changes use the affected domain skill.
---

# RFC writing

An AIRI RFC defines the behaviour a contract requires. It is not a proposal essay, implementation design, review record or changelog.

## Before drafting

- Read `docs/project-specialized-skills.md` for skill and catalog rules.
- Read the latest RFCs under `docs/rfcs/` for numbering and house format. Use [RFC 0009](../../../docs/rfcs/0009-multimodal-media-input.md) as the current behaviour-only reference. Older RFCs contain code blocks and rationale; do not copy those habits.
- Read the relevant docs and source only to learn constraints and names. Use them to decide what the RFC must require, not to narrate current code or add an evidence section.
- Use the next unused four-digit RFC number without filling an earlier gap. Name the file `NNNN-kebab-case-title.md` and head it `# RFC NNNN — Title`.
- When revising, change every rule, state and outcome the decision touches. Remove superseded wording instead of appending a correction.

## Settle the contract first

Decide the required behaviour before writing. Ask for user direction only when a choice needs their authority; do not hand the choice to the reader. Put no questions, options, TBDs or future-work branches in the RFC.

- Choose one behaviour and state it with MUST, MUST NOT, MAY, or a sparing SHOULD.
- State what the contract guarantees, who owns what, what may be observed, what is forbidden and what happens on every boundary.
- Remove every sentence whose only job is to explain why the rule exists. State the rule, not its benefit or its comparison with another choice.
- Do not include rejected alternatives, discussion, rationale, motivation, current-state narrative, changelog, migration plan, risks, future work or open questions.
- Describe only behaviour. Code blocks, type or interface declarations, field or method names, data structures, file layouts and API shapes are not part of an RFC. State the required effect or quality in ordinary language.
- Do not prescribe an implementation placement or technology. When placement matters, require equivalent behaviour in every supported placement, such as work running in the caller's process or in a separate process. Do not name a platform's page, window, helper type, library or algorithm as the rule.
- State limits, ordering, timing, ownership, coverage, refusal, loss and cleanup as observable requirements.

## House shape

Use numbered headings and this order. Omit a section only when the contract has no subject for it.

1. A metadata table with Status, Scope and any Companion RFC links that constrain this contract.
2. **1. Summary** — what the contract governs, its main activities or participants, and what a caller can observe.
3. **2. Scope** — short In scope and Out of scope bullet lists.
4. **3. Terms** — only words the contract uses with a particular meaning. A compact term-and-meaning table works well.
5. **4. Rules** — the flat normative invariants that apply throughout. Put a rule in the section that owns its detail only when it is specific to that section.
6. **Behaviour sections** — one per activity or relationship, ordered from the boundary inward. Cover what applies: inputs and permissions, targets and outputs, time and coverage, provenance and ownership, streams and results, pressure, cancellation, failure and release.
7. **States and outcomes** — the final section, with a state model for every long-lived thing the contract defines.

Use the imperative for requirements. Define a term at first use and use it consistently. Link another RFC only when its contract governs part of this one. Follow `docs/project-specialized-skills.md` when adding or changing a discoverable skill.

## State model

The final section MUST make the lifecycle explicit for each long-lived participant: the run or request, capture or sessions, outputs, transcript parts, and the controller connection. Use a table with State, what is true in that state, and the next state.

- Give each state a clear entry condition, behaviour and exit. Mark the initial and terminal states.
- Make every terminal state final. Name terminal outcomes separately from states when appropriate, such as completed, failed and stopped.
- Say what happens on normal completion, validation or permission refusal, limits, source or device loss, cancellation, failure, repeated stop and loss of the controller.
- Say what survives and what is discarded at each ending. State when outputs close, when a result becomes available or unavailable, and when resources are released.
- Say whether concurrent runs are independent and whether a stopped run can resume. Include a paused state only when pause is part of the contract; a slow consumer or backpressure is ordinary running behaviour.
- Check every transition against the prose above. No section may promise a transition the state table forbids.

## Before handoff

Read the RFC once against this list:

- Every actor, capability, limit, denial, omission, cancellation and failure has a stated result.
- Original, derivation and transcript are distinct where the contract needs them; time, coverage and attribution survive every conversion.
- Every rule has one subject and one requirement. Requirements do not contradict each other or their state transitions.
- There are no code blocks, type or API shapes, fixed execution placements or other implementation choices.
- There are no rationale clauses, alternatives, questions, TODOs, changelogs or superseded sections.
- Headings are numbered, local links resolve and the state tables account for every state named in prose.
- After editing, run `git status` and report the exact pending files. Leave commits and pushes to the user.

## References

- [RFC 0009 — Multimodal Media Input](../../../docs/rfcs/0009-multimodal-media-input.md) — the behaviour-only house example, including terms, rules, evidence, outputs and states.
- [RFC 0002 — Model Driver Contract](../../../docs/rfcs/0002-model-driver-contract.md) — ownership and contract vocabulary; its older code-and-rationale style is not the template.
- [Specialized skills authoring rules and catalog](../../../docs/project-specialized-skills.md)
- [Rosetta Stone](../../../docs/rosetta-stone.md)
- `writing-for-agents` — document mechanics and discovery wording when the RFC is itself a skill or pointer.
