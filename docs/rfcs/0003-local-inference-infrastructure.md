# RFC 0003 — Local Inference Infrastructure

| Field      | Value                                                                                              |
| :--- | :--- |
| Status     | Draft, for review                                                                                  |
| Area       | on-device inference in the renderer, and the desktop shell's power and window lifecycle              |
| Vocabulary | an **engine** is one family of local models; **residency** is its weights occupying device memory; the **gate** decides who runs; the **ledger** remembers what is resident (§3) |
| Supersedes | the implicit arrangement "every local engine owns its own scheduling, memory accounting and failure policy" |
| Reference  | the inference layer in this fork: one gate, one ledger, one lifecycle policy shared by nine of thirteen engines; unit suite green against mocked devices, no hardware validation |

## 1. Summary

AIRI runs neural models on the user's own machine: speech synthesis, transcription, language
generation, vision and classification. More than a dozen engines do so today, and each arrived with its
own answer to four questions that no engine should answer alone.

- Who gets to use the device, and in what order.
- How much memory may be held, and by whom.
- When loaded state goes away, and what happens when it does.
- What a failure means, and what the user is told about it.

The cost of leaving those questions to each engine is no longer hypothetical. Three symptoms recur.

**Ownership is duplicated.** Two windows that need the same engine each make their own copy. One engine
family elects a single owner; every other engine, the heaviest ones included, has no such arrangement.

**Reclamation is claimed, not performed.** Idle engines are retired on a timer and under memory
pressure. The retirement releases the host's bookkeeping and leaves the weights resident, so the next
request pays a full reload for memory that was never freed. The user experiences a stall and the device
experiences no relief.

**Failure speaks in dialects.** Running out of memory, losing the device, going silent, taking too long,
and being cancelled are five different things. Each engine used to decide which of them it had just
seen, and the host had to reconstruct the answer from a message string.

This RFC states the behaviour those four questions must have, so that any engine, present or future,
composes with the others without the host learning anything about the engine itself. It fixes what the
user observes and what the rest of AIRI may rely on. It does not choose a scheduler, a storage medium, a
transport, a runtime, or a library.

## 2. Goals and non-goals

**Goals**

1. One arbiter for all on-device work, so overlapping work cannot exhaust the device.
2. Ordering that follows what the user is waiting for, not what started first.
3. Residency that is real: a retired engine has released its memory, and the host's record says so.
4. One failure vocabulary, one settled outcome per request, and bounded recovery.
5. One resident copy of an engine per application, however many windows want it.
6. Honest status: what is loaded, on what device, and what is holding budget.
7. Degradation that is chosen, announced and stable, rather than discovered per request.

**Non-goals**

- No new inference backends and no model catalogue policy. What ships, and at what precision, stays out.
- No change to remote providers. Network-bound work is not scheduled by this contract.
- No storage medium, cache layout, keying or eviction policy for a given engine's artifacts.
- No wire format, transport, or message shape between windows.
- No UI design. The status surface is required to exist and to be truthful; where it is drawn is not
  decided here.
- No hard memory guarantee. The budget is an estimate, and §7 says so out loud.
- No autotuning, batching policy, or throughput optimisation.
- No load balancing across devices, and no support for more than one accelerator.
- No cancellation of acquisition. A download that has started runs to completion or fails.
- No priority between engines beyond the classes in §6. Two engines of equal class are equal.

## 3. The rules

Two rules produce the whole contract.

**Ask before you compute.** The device is shared, finite and contended. No engine begins heavy work
without being admitted, and admission is the host's to give.

**Only the holder can release.** Memory is returned by whoever allocated it. A bookkeeper that deletes
a record has released nothing; it has only forgotten.

| Concept        | Owner            | What it is                                                                  |
| :--- | :--- | :--- |
| Engine         | Local inference  | A family of models that runs on the user's own hardware.                    |
| Runtime        | Local inference  | The context in which one engine's weights and compute live.                 |
| Residency      | Local inference  | The fact that an engine's weights occupy device memory right now.           |
| Gate           | AIRI             | The single arbiter of on-device work.                                       |
| Ledger         | AIRI             | AIRI's record of what is resident and what holds budget.                     |
| Leader         | AIRI             | The window that hosts an engine on behalf of the whole application.         |
| Capability     | Platform         | A fact about the machine: acceleration support, memory class, fallbacks.     |
| Status         | AIRI             | What the user is shown about an engine, and what other components read.      |

| Responsibility                   | Owner           |
| :--- | :--- |
| Deciding what runs next          | AIRI            |
| Accounting for memory            | AIRI            |
| Loading and unloading            | Engine          |
| Returning memory                 | Engine          |
| Classifying a fault              | AIRI            |
| Recovering from a fault          | AIRI, bounded   |
| Choosing the device path         | AIRI, per engine capability |
| Persisting weights               | Engine-scoped   |

The split matters. An engine may know how to free what it holds; it must not decide whether a
competing request outranks another, and it must not be trusted to remember how much it holds.

## 4. Architecture

### 4.1 Actors

- The **gate** serialises device work. One per application.
- The **ledger** records residency and budget. One per application.
- The **leader** is the window that hosts a given engine. At most one per engine per application.
- A **runtime** is the engine's presence in a window. At most one per engine per window.
- The **status surface** presents state to the user and to other components. One per window, reading
  from one shared truth.

| Concept | Owner           | Count                             |
| :--- | :--- | :--- |
| Gate    | AIRI            | 1 per application                 |
| Ledger  | AIRI            | 1 per application                 |
| Leader  | AIRI            | at most 1 per engine per application |
| Runtime | Local inference | at most 1 per engine per window   |

The leader is AIRI's choice and is invisible to the engine. An engine is never asked to know which
window it is in, whether it is the first copy, or how many other windows are watching it. A window that
is not the leader does not host, and a request from such a window reaches the leader as a request.

### 4.2 Exchanges

Three kinds of exchange, and no fourth.

- **Requests** carry a result and can fail: load, run, unload, and a question about residency. Every
  request settles exactly once, into success or one fault from §9.1.
- **Notices** are pushed without a reply: the device was lost, pressure became critical, residency
  changed, the leader changed.
- **Observations** are latest-wins: progress while acquiring or compiling, and the current status of an
  engine. An observation is not a result and never settles a request.

A request that crosses a window boundary is still one request. It settles once, in the window that made
it, even when the leader that served it disappeared mid-flight (§8.3).

### 4.3 Time

The contract distinguishes three clocks, because they are confused constantly.

- **The idle clock** starts when an engine last produced useful work and expires into retirement (§5.4).
- **The patience clock** runs during one request and expires into a wedged-engine fault (§9.5).
- **The recovery clock** runs between attempts and grows with each one (§9.3).

An engine that is slow is not idle, and an engine that is idle is not wedged.

## 5. Residency

### 5.1 A load is one transaction

Acquiring weights, compiling them and warming them up are phases of a single transaction with a single
outcome. While it runs, the engine is *loading* and its progress may be observed. When it ends it is
either *ready* — with every weight it needs resident — or it failed and left nothing behind.

There is no partially ready engine. An engine that is ready can serve every request in its
capabilities; an engine that cannot must not describe itself as ready.

### 5.2 Reclamation is real

An engine is unloaded only when it has returned the memory it held. This is the central requirement of
this RFC and the one most easily faked.

> After an engine is retired, the memory it reported holding is available to another engine, without
> restarting the application.

The host MUST NOT treat the disappearance of an engine from the ledger as evidence of reclamation. The
ledger follows the engine, never the other way around: AIRI records a retirement only after the engine
confirms it, and an engine that cannot confirm must be treated as still resident (§5.3).

A bookkeeping-only retirement is a defect, not an optimisation. It converts a recoverable memory
situation into an unbounded one, because the application reloads on top of what it never freed.

### 5.3 The ledger never disagrees with reality

At any moment, the set of engines the ledger calls resident and the set of engines actually resident
are the same set. Where they can disagree — a failed unload, a runtime that died without notice, a
window that vanished — the ledger resolves toward *resident* and the disagreement is surfaced as a
fault rather than smoothed away.

For this to hold, every retirement path reports its outcome: the idle deadline, critical pressure, deep
hibernation, window teardown, and an explicit user request.

### 5.4 Idle is a deadline

An engine that has been asked for nothing for the idle window is retired. The window is long enough that
ordinary pauses in conversation do not thrash it, short enough that an unattended machine is not pinned.
The user may disable retirement; a machine that is never idle-retired is a choice, not an accident, and
the status surface says which choice is in force.

### 5.5 Hibernation is total

When the user has been absent for an extended period — a locked screen, a suspended machine — every
engine that is not serving live work is retired. Hibernation is the same requirement as §5.2 with a
different trigger, and it is subject to the same rule: memory actually returns.

Hibernation is not a teardown of the application and not a teardown of the runtime. It is the removal of
residency, and nothing else.

### 5.6 Rehydration is transparent and bounded

The user should not be able to tell that an engine was hibernated, beyond a short pause on the next
turn.

> Returning to use after a retirement loads the engine exactly once, from local state, without a network
> request.

Exactly once is the point. A return that loads twice — once to rehydrate, once because the first load
was not believed — is as wrong as one that never loads. A retirement that leaves the engine warm and
then reloads on top of it is worse than either.

### 5.7 Eviction never discards live work

An engine serving a request is never retired, by a timer or by pressure. When activity is uncertain, the
answer is *live*: a false negative costs a delayed eviction, a false positive costs the user's request.

A retirement that cannot proceed re-arms rather than loses its turn, so a busy engine is reconsidered
after it goes quiet instead of starving behind a permanently busy neighbour.

### 5.8 What is resident is attributable

At any moment the host can name the engines holding budget, the engine holding the device, and the
reason each is resident. This is what makes every other requirement in this section checkable, and what
lets the user decide to keep or drop an engine.

## 6. Arbitration

### 6.1 One gate

All device work passes the gate: loads and inference alike, for every engine. No two engines run
concurrently. Where the platform can genuinely overlap small work, that is a future decision (§13), not
an assumption an engine may make.

### 6.2 Priority is latency-inverted

Ordering follows what the user is waiting for, not what the pipeline suggests:

1. Output the user is listening to — speech synthesis — above everything else, because an interruption
   in audio is heard, while a slower transcription is merely late.
2. On-device judgement that gates the turn: generated language, or classification that decides what
   happens next.
3. Listening — transcription of what the user said.
4. Loading anything.
5. Background analysis that no one is waiting for.

Equal class means equal standing. No engine may be skipped indefinitely because work of its own class
keeps arriving.

### 6.3 Preemption is cooperative

Work that produces a sequence of units — audio segments, tokens, frames — yields the gate between
units. If higher-priority work is waiting, the yielding request pauses, the waiting request runs, and
the paused request resumes.

Resumption continues; it does not restart. A preempted request has already produced its first units, and
the user has already heard or read them.

### 6.4 Nothing starves

A request that keeps being outranked accrues standing until it outranks the work that is preempting it.
Bounded waiting is part of the contract; "it eventually runs" is not a guarantee unless it is bounded.

### 6.5 A load never runs beside an inference

Preparing an engine and using an engine are equally expensive and equally exclusive. A load may be
preempted by a synthesis request; a load may never overlap one.

### 6.6 Cancellation frees the gate

A request that is cancelled because the user stopped it, or because the turn moved on, settles as
cancelled — not as a fault — and the gate is released immediately. Work that has already started is not
interrupted mid-unit; it stops at the next yield point and its units are discarded.

### 6.7 Ordering is legible

The queue is observable: what holds the gate, what is waiting, in what order. A user-visible or
developer-visible view of that queue is the difference between a scheduling policy and a mystery.

## 7. Budget

### 7.1 Advisory, and honest about it

The budget is an estimate of what the device can hold, reduced by a safety margin. It is not a promise
and it must not be presented as one. What it buys is early warning: enough room to retire something
before the device refuses work outright.

### 7.2 Two levels

- **Warning** at most of the budget: telemetry, and a reason to prefer retirement when idle.
- **Critical** close to the budget: act.

### 7.3 Critical pressure acts once per event

At critical pressure the host retires the least-recently-used engine that is not serving live work, and
releases its memory for real (§5.2). One retirement per event: repeated allocation re-triggers pressure
and retires progressively, instead of a single event emptying the machine.

An engine with no way to be retired is skipped rather than counted as relief.

### 7.4 An unknown budget is not a budget

If the platform cannot report a usable estimate, the budget is unenforced. Unenforced is allowed; silent
is not. The status surface MUST distinguish "no pressure" from "not measuring", because the two are
indistinguishable to a user watching memory climb.

### 7.5 The estimate is established once, and stays true

The budget is derived from platform facts that become available asynchronously. Two requirements follow.

- A request admitted before those facts exist MUST NOT lock the session into an unenforced budget
  forever. Either the budget is re-established when the facts arrive, or the request waits.
- A change to the facts after the budget exists — a user override, a re-detection — MUST reach the
  budget in force, or be refused loudly. Accepting a setting that has no effect is a defect.

## 8. Ownership across windows

### 8.1 One copy

An engine is resident at most once per application. This is not an optimisation of the common case; it
is the property that makes §7 meaningful, because two copies are two budgets spent on one engine.

### 8.2 The leader is elected

The first window that needs an engine either becomes its leader or finds the one that already is. An
engine never chooses, and never has to know.

### 8.3 A leader can go away

A window closes, crashes, or is replaced. When the leader for an engine disappears:

- Requests already settled stay settled.
- Requests in flight settle once: they complete, or they fail with one fault from §9.1.
- A window that still needs the engine elects a new leader, which establishes residency again.

Being left waiting on a window that no longer exists is a defect.

### 8.4 Every window sees the same truth

Residency, state, device and progress are facts about the application, not about a window. A window
that did not load an engine still sees it as ready, and a window that is not the leader still sees
progress.

### 8.5 A follower never allocates

A window that cannot host — because another already does, or because it must not — refuses or forwards.
It does not quietly make a second copy. Where a request genuinely cannot be served, the fault names
that, instead of spending memory to avoid saying it.

## 9. Failure

### 9.1 One vocabulary

| Fault             | Meaning                                                                     |
| :--- | :--- |
| out of memory     | The device could not supply what the engine asked for.                       |
| device lost       | The device is gone or invalidated; the runtime cannot continue.              |
| timeout           | The engine produced nothing within its patience budget (§9.5).               |
| load failed       | Acquisition, compilation or warmup did not produce a ready engine.           |
| inference failed  | The engine was ready and a request did not succeed.                          |
| cancelled         | The caller stopped waiting. Not a fault, not retryable.                      |
| unknown           | Everything else, recorded as such rather than guessed into a category.       |

An engine may add detail to a fault. It may not add categories, and the host may not have to parse text
to know which of the seven it has.

### 9.2 One settled outcome

Every request ends in success or in exactly one fault. No request is left pending because a runtime
died, a leader vanished, or an acknowledgement went missing.

### 9.3 Recovery is bounded and observable

A failed runtime is restarted with a growing delay, up to a cap. A success resets the count. The
retries, the delays and the decision to stop are visible in logs; the user sees at most a state change.

### 9.4 Out of memory is terminal until something changes

Running out of memory is not retried automatically. An automatic retry after an out-of-memory fault is a
reload storm: it repeatedly fails at the most expensive point and takes the surrounding work down with
it.

An engine in this state stays failed until the user, or the host on the user's behalf, changes something
— a smaller model, a different device path, or an explicit retry. The state is reported, not hidden.

### 9.5 Silence is not slowness

A request has a patience budget: generous for the first unit, tighter between units once the engine has
proven it is working. Producing nothing for the whole budget is a wedged engine and is recoverable by
restart. Producing units slowly is not a fault and must not be restarted.

This distinction is the difference between recovering a hung engine in seconds and killing a working one
on every long sentence.

### 9.6 Device loss degrades, once

An engine that can run on more than one device path begins on the accelerated one. After repeated losses
on that path, subsequent loads for that engine use the fallback for the rest of the session, and the
status surface reflects it.

The number is small and the policy is sticky: the third attempt on a path that has failed twice is not
optimism, it is a loop.

### 9.7 A failure never holds the gate

Whatever happens to a runtime — crash, silence, timeout, cancellation — the gate is released. Waiting
out a fault's own budget while holding the single slot is the most expensive way an engine can fail.

### 9.8 A stopped engine is not a stopped application

AIRI keeps working with the engines that remain. What fails, fails visibly: the user is told which
engine, what happened, and what they can do. A silent fallback to behaviour the user did not choose is
worse than the failure it covers.

## 10. Acquisition

### 10.1 First use may acquire

An engine that is not cached is acquired on first use, which may mean a download. The cost is announced
before it starts, in size or in class, and the announcement is not optional because the user's disk and
network are being spent.

### 10.2 Progress is honest

While acquiring, progress is a fraction when the size is known and indeterminate when it is not. The
phases are named — acquiring, preparing, warming — so a user watching a stalled bar knows which kind of
stall it is.

### 10.3 Local state is enumerable and clearable

Cached weights, their size, and the fact that they are cached are visible to the user, who can clear
them. A cache the user cannot see is a cache the user cannot budget for.

### 10.4 A cache belongs to one engine

Artifacts are scoped so that one engine's cache cannot collide with another's, and evicting one does not
silently invalidate another. Where an engine holds a single slot by design, replacing its occupant
destroys the previous occupant and says so.

### 10.5 Partial is not ready

A partially acquired, partially compiled or partially warmed engine is not ready and is not advertised
as such. If it cannot complete, it leaves nothing that a later session will mistake for a working
install.

### 10.6 Reuse over re-acquisition

Loading the same configuration a second time makes no network request. The second load is allowed to be
slow; it is not allowed to be a download.

## 11. Status

### 11.1 One vocabulary

| State       | Meaning                                                        |
| :--- | :--- |
| idle        | Nothing resident.                                              |
| loading     | Residency is being established; a phase and progress are known. |
| ready       | Resident and able to serve every request in its capabilities.  |
| running     | Serving a request.                                             |
| error       | Failed, and stays failed until something changes (§9.4).       |
| unavailable | This machine cannot run the engine (§12).                      |
| terminated  | The engine has been shut down for this session.                |

An engine does not invent states, and the host does not infer them from messages.

### 11.2 The device reported is the device used

Status names the device path the engine actually ran on, after any fallback. Reporting the requested
path is how a user ends up believing they are on acceleration while they are not.

### 11.3 Status is shared and edge-triggered

A change is observed by every window that cares, once, in order. Polling for state that is known to
change is a symptom of a missing notice.

### 11.4 Residency is user-visible

The user can see which engines are resident, what they are estimated to hold, and which one holds the
device. This is the human half of §5.8 and the only way a user can act on the budget.

### 11.5 Status is not a log

Logging may be verbose. Status is a small, stable vocabulary with one current value per engine, and it
is the same value in every window.

## 12. Degradation and unavailability

### 12.1 Unavailable is a capability fact

An engine that this machine cannot run is *unavailable*, not failed. The distinction matters: a failure
invites a retry, and an unavailable engine will fail every retry.

### 12.2 The requirement is stated

The user is told what is missing — an acceleration capability, a memory class, a platform — and what
would make the engine available. "Unavailable" alone is not an answer.

### 12.3 Quality never drops silently

Where an engine has a slower or lower-fidelity path, choosing it is announced. Two things must be true:
the user knows which path is in force, and the switch happens once per session rather than per request.

## 13. Open questions

1. Whether the gate should admit two small engines concurrently on devices with headroom. Safety and
   throughput disagree, and the answer may differ by device class.
2. Whether the memory budget should be user-overridable in the settings surface, and how an override
   interacts with a device whose real capacity is unknown.
3. Whether a follower window may request retirement of an engine it is not using, and whether that
   request may preempt the leader's idle policy.
4. Whether hibernation should spare engines whose rehydration is free, at the cost of one rule instead
   of two.
5. Whether two engines that share one model at different precisions may share one resident artifact,
   and who owns it.
6. Whether a request's patience budget should adapt to observed unit rate after the first unit, instead
   of switching once from a first-unit budget to an inter-unit budget.

## Appendix A: The order of events for one spoken turn

1. A turn needs speech output and asks the host for it. The host determines whether an engine is
   resident; if not, it asks the leader — or becomes the leader — and begins one load transaction.
2. The load passes the gate, reports acquisition and preparation phases, and settles once: ready, or one
   fault.
3. The request is admitted by class. Synthesis outranks the transcription that produced the turn's
   input, which is why the reply is heard before the transcript settles.
4. The engine produces units. Between them it yields, so a higher-priority request may run and finish
   without resetting this one.
5. The gate is released and the request settles. Status returns to ready, and the idle clock starts.
6. If the user is absent long enough, or the machine is locked or suspended, hibernation retires the
   engine: the memory returns, the ledger records it, and status becomes idle.
7. The next turn repeats step 1, and the load comes from local state without a network request — once.
