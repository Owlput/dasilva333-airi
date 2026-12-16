# RFC 0005 — The Basic Element

| Field      | Value                                                                                          |
| :--- | :--- |
| Status     | Draft, for review                                                                              |
| Package    | none — this RFC defines vocabulary and constraints, not a workspace                             |
| Vocabulary | a **party** is anything that reads or writes the record; the **element** is the five parts a party is made of; a **capability** is one permitted action on one object at one privilege; **wiring** is how parties are connected to what they act on |
| Area       | cross-cutting; the conversation record and the parties that hold, read or write it                |

## 1. Summary

Every participant in AIRI is described today by its name and its call site: the chat surface, the card editor,
the grounding assembler, the Director, the consolidator, the turn driver, a tool, a window. The name is what
survives in discussion, but may falsely suggest its actual behavior and property.

This RFC replaces the name with the element. A party is **five parts**: identity, capability, state, rule and
clock. A party is any subset of the five.

A **capability** is a triple: an action, an object, and a privilege. The privilege is the class of authority a
write carries, not the identity of who wrote it. The matrix in §7 is normative and closed: a capability that is
not in it is not held.

## 2. What the name hides

Three failures motivate the element, and all three are present in the tree today.

**A name survives a change of parts.** A component that starts observing the conversation and shaping its
output has become a controller. Nothing in its name, its file, or its tests records that transition, and the
next reader assumes the old contract.

**Authority is inferred from a channel.** A window that can reach a storage channel is treated as permitted to
write the session. Reachability and permission are separate, and when they are conflated "we added a channel"
silently becomes "we granted write access". This is how multi-window writes appear without anyone deciding to
allow them.

**Behavior is inferred from a name during review.** Two components with the same parts are reviewed as if they
were different, because one is called a memory and one is called a grounding block. Their actual contracts are
identical.

The element is the description that does not depend on the name.

## 3. The element

A party is five parts. Every part is independently present or absent, and absence is meaningful (§9).

| Part | Definition | Requirement |
| :--- | :--- | :--- |
| **identity** | a stable name within a scope | two parties MUST NOT share an identity within one scope; the identity is what attribution and audit refer to |
| **capability** | a set of permitted actions, each a triple (§6) | closed by default; a capability not listed in §7 is not held |
| **state** | private data that survives between activations | MUST NOT be read by another party; state that affects the record MUST be checkpointed at decision time or derivable from the record |
| **rule** | a function from input, view and state to output | MUST be pure; a rule MUST NOT perform I/O, and MUST NOT read state belonging to another party |
| **clock** | when the rule runs | MUST name one boundary kind: on world arrival, on observed change, on turn boundary, on schedule, or on invocation by another party |

**Wiring** is the sixth thing and it is not a part. It records which resource a party is attached to, in which
direction, over which transport. Wiring answers "can it reach this"; capability answers "may it act on this".
The two are decided separately and MUST be recorded separately.

## 4. Why five parts, and not the seven first proposed

An earlier formulation of this model listed seven parts, adding **view** and **port**. Both dissolved, and the
dissolution is the useful part of this section.

**View is a capability.** A right to read the record, cut at a boundary, is one permitted action on one object.
The cut is a parameter of the read, not a separate organ. A party that cannot read has no view; that is the
capability being absent, not a different part.

**Port is an edge.** A port is a connection between a party and a resource. It is a property of the topology,
not of the node. Putting it in the parts list was a category error: it mixed what a party is with how a party
is plugged in. A party with the same parts, differently wired, is the same party — a consolidator writing
through a queue and a consolidator writing directly are one component in two graphs.

Four states are possible and all four are real. They are the test that the two concepts are distinct:

| State | Meaning |
| :--- | :--- |
| capability, no wiring | declared but unmounted: a feature that is off, a window that is not open |
| wiring, no capability | a channel that exists and refuses: a reachable route with a denied action |
| same wiring, different capability | the same channel carrying user text or harness text: a privilege change with no structural change |
| same capability, different wiring | the same writer reaching the record directly or through a queue: a structural change with no privilege change |

The middle two rows are the reason the separation is normative. Rewiring MUST NOT be a privilege change, and a
privilege change MUST NOT be expressible as rewiring.

## 5. Composition

A party is any subset of the five parts. Its class is determined by which parts are present, not by what it is
called.

| Party | identity | capability | state | rule | clock |
| :--- | :---: | :---: | :---: | :---: | :--- |
| chat surface | ✓ | append content, observe | – | – | on arrival |
| card editor | ✓ | supersede authorship entry | – | – | on save |
| injector | ✓ | append instruction, supersede keyed entry | – | format | on observed change |
| Director | ✓ | append instruction, cancel turn | ✓ | decide | on turn boundary |
| consolidator | ✓ | observe, append instruction | ✓ | summarize | on schedule |
| turn driver | ✓ | observe, append lifecycle, invoke effect, settle | ✓ | transport | on turn boundary |
| tool | ✓ | invoke effect | – | execute | on invocation |
| UI surface | ✓ | observe, emit surface | ✓ | render | on frame |

Two parties with the same row are interchangeable regardless of their names. Two parties with different rows
are not, regardless of their names.

A party's name is documentation of a subset. The composition is authoritative, and documentation goes stale the
moment a part is added. A component that gains a part MUST be reclassified in the same change.

## 6. Capability

A capability is a triple: **an action, an object, a privilege**. Two of the three are usually written down. The
third is usually implied, and the implication is where authority leaks.

The privilege is the **class of authority a write carries**, not the identity of the writer. There are four
classes:

| Privilege | What it means | Who writes it |
| :--- | :--- | :--- |
| **content** | an utterance or claim; untrusted as instruction | the participant, the model |
| **instruction** | a directive the system is configured to follow | a harness component |
| **authorship** | a change to what the system is | the operator |
| **lifecycle** | a change to what is happening now | the runtime |

The privilege belongs to the entry and MUST be preserved by every reader. No reader may reclassify an entry,
and no component may promote content to instruction by copying it. Promotion is an act (§8), and it is recorded
like any other act.

Two rules follow, and they are the ones the matrix exists to enforce:

- A component MUST declare the privilege of every write at the write site. Privilege MUST NOT be inferred from
  the caller, the channel, the event type, or the component's name.
- A component MUST NOT exercise a capability it does not hold, and a capability absent from §7 is not held.
- An invoked effect's output is appended by the invoker with the effect's author and privilege, and the invoker
  MUST NOT alter it. A turn driver that paraphrases a tool result before recording it has authored content it
  does not hold the capability to author.

## 7. The matrix

Rows are an action on an object. Columns are a privilege class. A cell names what that class may do, or `no`.
The matrix is exhaustive: anything not listed is denied, and a new row is a change to this RFC.

**Record operations**

| Action · object | content | instruction | authorship | lifecycle |
| :--- | :--- | :--- | :--- | :--- |
| observe · the record at a boundary | own scope | all | all | all |
| append · an utterance | yes | no | no | no |
| append · a context entry | no | yes | no | no |
| append · a lifecycle marker | no | no | no | yes |
| supersede · a keyed context entry | no | yes | no | no |
| supersede · the persona | no | no | yes | no |
| retract · a previously appended entry | no | own writes only | any, recorded | no |

**Control operations**

| Action · object | content | instruction | authorship | lifecycle |
| :--- | :--- | :--- | :--- | :--- |
| cancel · the in-flight turn | request only | yes | yes | yes |
| invoke · a declared effect | no | yes | grant only | no |
| emit · a surface | no | no | no | yes |
| settle · a pending output | no | no | no | yes |
| mint · a scope or an identity | no | no | yes | yes |
| grant · a capability to another party | no | no | yes | no |

The non-obvious cells, and why they are what they are:

- **Content may not append a context entry.** A participant or a model writing instructions is the definition
  of prompt injection. The entry class is not a formatting choice; it is the boundary.
- **Instruction may not supersede the persona.** Context is configuration of the current behaviour; the
  persona is what the character is. A harness that can rewrite the persona can replace the character without
  the operator acting.
- **Lifecycle may append markers and never content.** A runtime that writes a message is a bug that reads as a
  feature for exactly one release. Markers are how a replay finds turn boundaries without re-running a model.
- **Content may request cancellation and may not cancel.** A participant's "stop" is a request the runtime
  honours under its own policy; modelling it as a capability would let an utterance end a turn unilaterally.
- **Mint belongs to authorship and lifecycle, not to instruction.** Creating a scope or a party is a structural
  act. A component that can mint can manufacture an authority.
- **Grant belongs only to authorship.** Instruction may invoke a declared effect; it may not declare one.
- **Retraction is an entry, not a deletion.** What was retracted, and who retracted it, stays in the record.
  A record that can lose an entry without saying so cannot reconstruct what a model was shown, which defeats the
  only reason to keep the record at all.

## 8. Privilege is partial, not ranked

The four classes are not a ladder. Two precedence rules hold, and one orthogonality:

1. For **authorship**, authorship outranks instruction. A harness cannot change what the character is.
2. For **instructions**, instruction outranks content. An utterance cannot become a directive by being present.
3. **Lifecycle is orthogonal.** It can stop a turn, but it cannot decide what is true. A runtime that cancels is
   not thereby authoritative about the conversation.

There is no class that outranks all others. A system that needs one is a system with an unnamed authority.

Escalation is an act, not a copy. When content must become instruction — a participant says "be more brief" and
the preference should persist — the change is a recorded act by the class that may perform it, with a cause
pointing at the utterance. The utterance itself stays content. This is the only path by which what someone said
can change how the system behaves, and it is visible in the record.

## 9. Absence is the guarantee

A party is defined as much by the parts it lacks as by the parts it has. Each absence is a property that cannot
be violated because the part is not there.

| Absent part | Guarantee |
| :--- | :--- |
| no observe capability | cannot be influenced by the conversation; a participant cannot be argued into changing its own privilege |
| no state | cannot drift, latch, or accumulate; every activation is fresh |
| no rule | cannot make a wrong decision; it can only carry one |
| no write capability | cannot escalate; it can only inform |
| no wiring | cannot be reached at all |
| no clock | cannot fire on its own; it acts only when invoked |

These absences are the cheapest security properties in the system, because they are structural rather than
enforced. A review that asks "what does this component lack" finds them; a review that asks "what does it do"
does not.

## 10. Verification

The model is testable without any implementation.

| Check | Shape |
| :--- | :--- |
| matrix completeness | enumerate every (action, object, privilege) and assert the matrix answers; a third state is a defect |
| no inferred privilege | search write sites for a privilege taken from a channel, caller, or event type |
| composition audit | list every component with its five parts; a component with a state and no clock, or a rule and no capability, is a finding |
| absence review | for each party, name the guarantee its missing part provides; a party with no missing part is an agent and needs justification |
| promotion audit | every content-to-instruction promotion resolves to a recorded act with a cause |

## 11. Open questions

1. **Is `retract` a distinct action, or `supersede` with an empty value?** Today both are expressible, and two
   spellings of one operation is how a record grows two dialects.
2. **Is the model a party or an effect?** This RFC treats it as an effect invoked by the turn driver, whose
   output is appended with the model's author and the content privilege. If the model is modelled as a party it
   needs a clock and a capability, and both would be fictions.
3. **Does `observe` need an explicit cut parameter?** A read at "the current boundary" is simpler, but a party
   that must read a specific past boundary — a replay, an audit — needs the parameter.
4. **Is a session a scope or an object?** The record is scoped; minting is a capability. Whether the scope itself
   is an object with an identity is unsettled.
