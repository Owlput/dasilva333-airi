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

Three symptoms recur.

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
6. Honest status: what is loaded, on which device path and which accelerator, and what is holding
   budget.
7. Degradation that is chosen, announced and stable, rather than discovered per request.

**Non-goals**

- No new inference backends and no model catalogue policy. What ships, and at what precision, stays out.
- No change to remote providers. Network-bound work is not scheduled by this contract.
- No storage medium, cache layout, keying or eviction policy for a given engine's artifacts.
- No wire format, transport, or message shape between windows.
- No UI design. The status surface is required to exist and to be truthful; where it is drawn is not
  decided here.
- No hard memory guarantee. The budget is an estimate (§7).
- No autotuning, batching policy, or throughput optimisation.
- No load balancing across devices, and no support for more than one accelerator.
- No selection of a particular accelerator. The platform decides which one this application receives;
  the contract covers only what is reported about it (§13).
- No cancellation of acquisition. A download that has started runs to completion or fails.
- No priority between engines beyond the classes in §6. Two engines of equal class are equal.

## 3. The rules

**Ask before you compute.** The device is shared, finite and contended. No engine begins heavy work
without being admitted, and admission is the host's to give.

**Only the holder can release.** Memory is returned by whoever allocated it. Deleting a record releases
nothing.

| Concept        | Owner            | What it is                                                                  |
| :--- | :--- | :--- |
| Engine         | Local inference  | A family of models that runs on the user's own hardware.                    |
| Runtime        | Local inference  | The context in which one engine's weights and compute live.                 |
| Residency      | Local inference  | The fact that an engine's weights occupy device memory right now.           |
| Gate           | AIRI             | The single arbiter of on-device work.                                       |
| Ledger         | AIRI             | AIRI's record of what is resident and what holds budget.                     |
| Leader         | AIRI             | The window that hosts an engine on behalf of the whole application.         |
| Capability     | Platform         | A fact about the machine: acceleration support, memory class, fallbacks.     |
| Accelerator    | Platform         | The device granted this application's GPU work; a class, never a device (§13). |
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

An engine may know how to free what it holds; it must not decide whether a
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

Three kinds of exchange.

- **Requests** carry a result and can fail: load, run, unload, and a question about residency. Every
  request settles exactly once, into success or one fault from §9.1.
- **Notices** are pushed without a reply: the device was lost, pressure became critical, residency
  changed, the leader changed.
- **Observations** are latest-wins: progress while acquiring or compiling, and the current status of an
  engine. An observation is not a result and never settles a request.

A request that crosses a window boundary is still one request. It settles once, in the window that made
it, even when the leader that served it disappeared mid-flight (§8.3).

### 4.3 Time

There are three clocks, each expiring into a different outcome.

- **The idle clock** starts when an engine last produced useful work and expires into retirement (§5.4).
- **The patience clock** runs during one request and expires into a wedged-engine fault (§9.5).
- **The recovery clock** runs between attempts and grows with each one (§9.3).

An engine that is slow is not idle, and an engine that is idle is not wedged.

## 5. Residency

### 5.1 Load transaction

Acquiring weights, compiling them and warming them up are phases of a single transaction with a single
outcome. While it runs, the engine is *loading* and its progress may be observed. When it ends it is
either *ready* — with every weight it needs resident — or it failed and left nothing behind.

An engine that is ready can serve every request in its capabilities; an engine that cannot must not
describe itself as ready.

### 5.2 Reclamation

An engine is unloaded only when it has returned the memory it held.

> After an engine is retired, the memory it reported holding is available to another engine, without
> restarting the application.

The host MUST NOT treat the disappearance of an engine from the ledger as evidence of reclamation. The
ledger follows the engine: AIRI records a retirement only after the engine
confirms it, and an engine that cannot confirm is treated as still resident (§5.3).

### 5.3 Ledger accuracy

At any moment, the set of engines the ledger calls resident and the set of engines actually resident
are the same set. Where they can disagree — a failed unload, a runtime that died without notice, a
window that vanished — the ledger resolves toward *resident* and the disagreement is surfaced as a
fault rather than smoothed away.

For this to hold, every retirement path reports its outcome: the idle deadline, critical pressure, deep
hibernation, window teardown, and an explicit user request.

### 5.4 Idle retirement

An engine that has been asked for nothing for the idle window is retired. The window is long enough that
ordinary pauses in conversation do not thrash it, short enough that an unattended machine is not pinned.
The user may disable retirement; the status surface says whether retirement is in force.

### 5.5 Hibernation

When the user has been absent for an extended period — a locked screen, a suspended machine — every
engine that is not serving live work is retired, and its memory returns.

Hibernation removes residency; it does not tear down the application or the runtime.

### 5.6 Rehydration

The user should not be able to tell that an engine was hibernated, beyond a short pause on the next
turn.

> Returning to use after a retirement loads the engine exactly once, from local state, without a network
> request.

### 5.7 Eviction safety

An engine serving a request is never retired, by a timer or by pressure. When activity is uncertain, the
answer is *live*: a false negative costs a delayed eviction, a false positive costs the user's request.

A retirement that cannot proceed re-arms rather than loses its turn, so a busy engine is reconsidered
after it goes quiet instead of starving behind a permanently busy neighbour.

### 5.8 Attribution

At any moment the host can name the engines holding budget, the engine holding the device, and the
reason each is resident.

## 6. Arbitration

### 6.1 The gate

All device work passes the gate: loads and inference alike, for every engine. No two engines run
concurrently.

### 6.2 Priority

Ordering follows what the user is waiting for, not what the pipeline suggests:

1. Output the user is listening to — speech synthesis — above everything else: interrupted audio is
   heard, while a delayed transcript is not.
2. On-device judgement that gates the turn: generated language, or classification that decides what
   happens next.
3. Listening — transcription of what the user said.
4. Loading anything.
5. Background analysis that no one is waiting for.

Equal class means equal standing. No engine may be skipped indefinitely because work of its own class
keeps arriving.

### 6.3 Preemption

Work that produces a sequence of units — audio segments, tokens, frames — yields the gate between
units. If higher-priority work is waiting, the yielding request pauses, the waiting request runs, and
the paused request resumes.

Resumption continues; it does not restart. A preempted request has already produced its first units, and
the user has already heard or read them.

### 6.4 Fairness

A request that keeps being outranked accrues standing until it outranks the work that is preempting it.
A request is guaranteed to run within a bounded wait.

### 6.5 Loads and inference

Preparing an engine and using an engine are equally expensive and equally exclusive. A load may be
preempted by a synthesis request; a load may never overlap one.

### 6.6 Cancellation

A request that is cancelled because the user stopped it, or because the turn moved on, settles as
cancelled — not as a fault — and the gate is released immediately. Work that has already started is not
interrupted mid-unit; it stops at the next yield point and its units are discarded.

### 6.7 Queue observability

The queue is observable: what holds the gate, what is waiting, in what order.

## 7. Budget

### 7.1 An advisory budget

The budget is an estimate of what the device can hold, reduced by a safety margin. It is not a promise
and it must not be presented as one. Its purpose is early warning: enough room to retire something
before the device refuses work outright.

### 7.2 Pressure levels

- **Warning**, when most of the budget is in use: telemetry, and a reason to prefer retirement when the
  engine is idle.
- **Critical**, when the budget is nearly exhausted: the least-recently-used engine that is not serving
  live work is retired, and its memory is released (§5.2).

One retirement per event: repeated allocation re-triggers pressure and retires progressively, instead of
a single event emptying the machine.

An engine with no way to be retired is skipped rather than counted as relief.

### 7.3 Unknown budget

If the platform cannot report a usable estimate, the budget is unenforced, and the status surface MUST
distinguish "no pressure" from "not measuring", because the two are indistinguishable to a user watching
memory climb. Every budget also states its provenance, and an inferred estimate is not a capacity
(§13.5).

### 7.4 Budget establishment

The budget is derived from platform facts that become available asynchronously. Two requirements follow.

- A request admitted before those facts exist MUST NOT lock the session into an unenforced budget
  forever. Either the budget is re-established when the facts arrive, or the request waits.
- A change to the facts after the budget exists — a user override, a re-detection — MUST reach the
  budget in force, or be refused loudly.

## 8. Ownership across windows

### 8.1 One copy per application

An engine is resident at most once per application.

### 8.2 Leader election

The first window that needs an engine either becomes its leader or finds the one that already is. An
engine never chooses, and never has to know.

### 8.3 Leader loss

A window closes, crashes, or is replaced. When the leader for an engine disappears:

- Requests already settled stay settled.
- Requests in flight settle once: they complete, or they fail with one fault from §9.1.
- A window that still needs the engine elects a new leader, which establishes residency again.

No request is left waiting on a window that no longer exists.

### 8.4 Shared state

Residency, state, device and progress are facts about the application, not about a window. A window
that did not load an engine still sees it as ready, and a window that is not the leader still sees
progress.

### 8.5 Followers

A window that cannot host — because another already does, or because it must not — refuses or forwards.
It does not quietly make a second copy. Where a request genuinely cannot be served, the fault names
that.

## 9. Failure

### 9.1 Fault vocabulary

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

### 9.2 Settlement

Every request ends in success or in exactly one fault. No request is left pending because a runtime
died, a leader vanished, or an acknowledgement went missing.

### 9.3 Recovery

A failed runtime is restarted with a growing delay, up to a cap. A success resets the count. The
retries, the delays and the decision to stop are visible in logs; the user sees at most a state change.

### 9.4 Out of memory

Running out of memory is not retried automatically. An automatic retry repeats the failure and takes the
surrounding work down with it.

An engine in this state stays failed until the user, or the host on the user's behalf, changes something
— a smaller model, a different device path, or an explicit retry. The state is reported, not hidden.

### 9.5 Wedge detection

A request has a patience budget: generous for the first unit, tighter between units once the engine has
proven it is working. Producing nothing for the whole budget is a wedged engine and is recoverable by
restart. Producing units slowly is not a fault and must not be restarted.

### 9.6 Device loss

An engine that can run on more than one device path begins on the accelerated one. After repeated losses
on that path, subsequent loads for that engine use the fallback for the rest of the session, and the
status surface reflects it.

The threshold is small and the choice is sticky: a path that has failed twice is not tried a third
time.

### 9.7 Gate release on failure

Whatever happens to a runtime — crash, silence, timeout, cancellation — the gate is released.

### 9.8 Containment

AIRI keeps working with the engines that remain. What fails, fails visibly: the user is told which
engine, what happened, and what they can do.

## 10. Acquisition

### 10.1 First use

An engine that is not cached is acquired on first use, which may mean a download. The cost is announced
before it starts, in size or in class.

### 10.2 Progress

While acquiring, progress is a fraction when the size is known and indeterminate when it is not. The
phases are named — acquiring, preparing, warming — so a user watching a stalled bar knows which kind of
stall it is.

### 10.3 Local cache visibility

Cached weights, their size, and the fact that they are cached are visible to the user, who can clear
them.

### 10.4 Cache scoping

Artifacts are scoped so that one engine's cache cannot collide with another's, and evicting one does not
silently invalidate another. Where an engine holds a single slot by design, replacing its occupant
destroys the previous occupant and says so.

### 10.5 Partial artifacts

A partially acquired, partially compiled or partially warmed engine is not ready and is not advertised
as such. If it cannot complete, it leaves nothing that a later session will mistake for a working
install.

### 10.6 Reuse

Loading the same configuration a second time makes no network request. The second load may be slow; it
does not download.

## 11. Status

### 11.1 State vocabulary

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

### 11.2 Device reporting

Status names the device path the engine actually ran on, after any fallback. Reporting the requested
path is how a user ends up believing they are on acceleration while they are not. The accelerator behind
that path is reported on the same terms — as granted, not as requested (§13).

### 11.3 Distribution

A change is observed by every window that cares, once, in order. Components are told about a change;
they do not poll for it.

### 11.4 Residency visibility

The user can see which engines are resident, what they are estimated to hold, and which one holds the
device.

### 11.5 Status and logs

Logging may be verbose. Status is a small, stable vocabulary with one current value per engine, and it
is the same value in every window.

## 12. Degradation and unavailability

### 12.1 Unavailability

An engine that this machine cannot run is *unavailable*, not failed. A failure invites a retry; an
unavailable engine fails every retry.

### 12.2 Requirement disclosure

The user is told what is missing — an acceleration capability, a memory class, a platform — and what
would make the engine available.

### 12.3 Silent quality loss

Where an engine has a slower or lower-fidelity path, choosing it is announced. Two things must be true:
the user knows which path is in force — the execution path, and the accelerator behind it (§13.6) — and
the switch happens once per session rather than per request.

## 13. The accelerator

The device path says which kind of execution an engine settled on — acceleration, WASM, or a remote
provider. It does not say which physical device is doing the work, how fast it is, or whether the
application was granted the device the user expected. This section states what must be reported about
that device, and what must not be claimed.

Two platform facts bound the requirements.

- **The platform chooses, not the application.** The accelerator interface offers a class preference
  (power saving versus performance) and a capability level. Both are hints: the WebGPU specification
  makes their effect optional, and lets an implementation ignore them entirely. There is no way to name,
  list, or pick a specific adapter. Measured on the machine this was written on: a discrete adapter was
  present, the process was granted the integrated one, and every combination of the available options
  returned the integrated adapter; only a process-level preference changed which one was granted.
- **The report is best-effort.** The platform may withhold any field. Measured on the same machine:
  vendor and architecture were populated, device and description were empty, and every capability limit
  this contract reads was identical on the integrated and the discrete adapter.

### 13.1 The report

- Every engine that runs on an accelerator MUST report the accelerator it actually used: vendor and
  architecture as the platform names them, whether the adapter is the software fallback, and the
  capability limits that matter here — buffer size, workgroup storage, texture dimension, and subgroup
  size where exposed.
- A withheld field is reported as unknown. It MUST NOT be filled in from a lookup table, a benchmark, or
  a previous session.
- The report describes the device, not the engine. The same accelerator may serve one engine well and
  another poorly, and neither becomes a claim about the other.
- Every engine in one application sees the same accelerator unless the platform granted different ones.
  A disagreement between engine reports is surfaced as an unknown fault (§9.1), not averaged and not
  silently reconciled. A second accelerator in another process is a disagreement to report, never a
  second device to schedule onto (§2).

### 13.2 Class

An accelerator is classified as one of four kinds.

| Class | Meaning |
| :--- | :--- |
| integrated | Shares the host's memory; on hybrid machines, generally what the platform grants by default. |
| discrete | Has dedicated memory. It is not automatically the better device for a given engine. |
| software | A fallback adapter: correct output, slower than any hardware path. |
| unknown | The platform withheld enough that no class is warranted. |

- A class MUST cite the evidence that produced it, and a class drawn from weak evidence is reported as
  low-confidence rather than as fact.
- A class MUST NOT be derived from capability limits. Limits are capability tiers, not capacities: the
  measured machine reported identical values for every limit this contract reads, on both adapters.
- `unknown` is a legal answer and MUST NOT be upgraded by guessing, including from a benchmark alone.
  A decision that depends on class MUST treat unknown as unproven, not as fast.

### 13.3 Measurement

Capability is measured, not assumed; measurement is separate from loading.

- Measuring MUST NOT delay a load and MUST NOT run inside a request's patience budget (§9.5).
- Its cost — a device, a compilation, and wall time — is announced before it begins and is bounded by
  what the user asked for.
- A measurement reports the workload it timed, the numeric type it used, and a distribution — samples
  and median. A single number on a shared-memory adapter is noise, not a measurement.
- A measurement is per session and per accelerator. It is refreshed when the platform reports a
  different accelerator or the user asks, and it is not repeated per request.

### 13.4 Observed throughput

Measurement predicts; running engines observe.

- The host records the unit rate each engine achieved on the accelerator, attributed to that accelerator.
- Measured and observed are distinct values with distinct provenance. A surface that shows either MUST
  say which one it is showing.
- One engine's observation MUST NOT be presented as the accelerator's capability, and MUST NOT be
  compared across engines that do different work.

### 13.5 The budget's source

The budget (§7) is a number with a provenance, and the provenance is part of the budget.

- Every budget states where it came from: reported by the platform, inferred by the host, set by the
  user, or unknown.
- An inferred number is a lower bound on what can be held, not a capacity. The status surface MUST NOT
  present it as the device's memory.
- A user override (§7.4) replaces the estimate and keeps its own provenance, so a later re-detection can
  tell the two apart.
- A limit the platform reports identically on two adapters carries no information about relative
  capacity and MUST NOT be used to compare devices.

### 13.6 Requested, granted, and honoured

- A caller may express a class preference and a capability level. Both are hints, and both are reported
  as requested — never as granted.
- The report MUST distinguish what was requested from what was granted, and MUST state whether the
  preference was verified. "The platform accepted the argument" is not verification.
- Where the platform is known not to act on the hint, the honest report is that it was not honoured, and
  the status surface says the application is running on the class the platform chose.
- The application MUST NOT claim to have chosen a specific accelerator. Where any choice exists at all,
  it is a process- or operating-system-level preference, outside this contract (§2, non-goals).
- A user who asks for performance and is given the integrated adapter is told so once, at load, in the
  same vocabulary as any other chosen degradation (§12.3).

### 13.7 Disclosure

- When the accelerator is integrated or software and a faster path exists for the engine, the status
  surface says which one is in force, once per session.
- Vendor and architecture names are platform-reported and may be empty, broad, or absent. The surface
  MUST remain truthful when they are, and MUST NOT invent a product name.
- What is shown is the class, not a marketing name: a user needs to know whether they are on the fast
  device, not which SKU it is.

## 14. Open questions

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
7. Whether an observed unit rate may outrank identity when classifying an accelerator for budget and
   preemption decisions, or whether only a measurement may.
8. Whether the accelerator class should be user-overridable the way the memory estimate is, and what an
   override means on a platform that will not honour it.
9. Whether a disagreement between engine reports should restart the affected runtime or only be
   surfaced, given that the platform can grant different accelerators to different processes.

## Appendix A: Event order for one spoken turn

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
