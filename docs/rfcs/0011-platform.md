# RFC 0011 — Platform

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Scope      | Normative behaviour for the platform layer: SDK ownership and lifecycle, host authority, distributed platform instances, limited coordination and cross-scope calls |
| Companions | [RFC 0009](./0009-multimodal-media-input.md) (execution placement and capability boundaries), [RFC 0010](./0010-storage-sdk.md) (host-issued storage authority) |

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are normative.

## 1. Summary

The platform is the composition layer above SDKs. A platform owns the SDKs available in its runtime, the host resources they may use and the policy that governs those resources. It starts, stops and reports SDKs. It owns SDK instances and their capabilities, not their domains.

An SDK owns one capability domain: its contract, the capabilities it exposes, its own validation and its domain state. The platform supplies what an SDK needs to start and operate. It does not decide an SDK's domain questions.

A platform may have one or more platform instances. A platform instance runs in one runtime scope with its own memory. Instances that do not share memory are distributed. Distribution is independent of the delivery guarantee of the channel between instances and of how their lifetimes are managed. A platform may have a master instance; the master's failure is an accepted single point of failure and may lose platform state. Whether a master exists and how it is selected is implementation-specific; an election is not required.

The platform routes communication between instances and between SDKs. It offers only limited coordination: membership views, enumeration, master designation and similar synchronization primitives. All participants cooperate. Crashes, hangs, unreachability, lost messages and lost memory are expected. The platform guarantees no replication, failover, availability, exactly-once delivery or durable state, and it does not control or guarantee SDK implementations.

## 2. Scope

**In scope**

- The platform as owner of SDK instances, their lifecycle and their capabilities.
- Platform instances in different runtime scopes and the boundary between them.
- Host-resource supply, policy, authority and withdrawal.
- Distributed platforms: instance membership, reachability, enumeration and best-effort master designation.
- Communication between platform instances and between SDKs, and limited synchronization primitives.
- Cross-scope calls: targeting, caller scope, results, cancellation and release.
- The lifecycle of a platform, a platform instance and an SDK instance, including loss of state and failure.

**Out of scope**

- The contracts of particular capability domains.
- Discovery, module acquisition, loading, caching and reload mechanics.
- Particular transport, serialization, membership, failure-detector or consensus algorithms, programming language and package layout.
- Particular channel delivery guarantees beyond the outcomes this contract requires.
- How a master is selected, including whether an election is used, and that mechanism's own guarantees.
- Replication, failover, strong consistency, atomic commits across instances and guaranteed availability or durability.
- User authentication, permission prompts, key creation, key recovery, particular cryptographic algorithms or key-provider choices.
- Proof of identity, protection from hostile participants or guarantees about an SDK implementation.
- The internal state, storage or service arrangement of an SDK.
- Any single application-global platform instance.

## 3. Terms

| Term | Meaning |
| :--- | :--- |
| **Platform** | The logical composition owner. It consists of one or more platform instances and owns the SDKs, host resources and policy available to them. |
| **Platform identity** | The stable name of a platform. It is not a caller identity. |
| **Platform instance** | One running composition in one runtime scope, with its own memory, SDK instances, host resources and lifecycle. |
| **Runtime scope** | An execution boundary within which values, live objects and authority are directly reachable. Crossing the boundary requires an explicit transfer. |
| **Host** | An execution environment on which a platform instance runs. One host may run more than one platform instance in separate runtime scopes. |
| **Placement** | The runtime scope and host environment in which a platform instance and its SDK instances execute. |
| **Distribution** | A platform with two or more platform instances that do not share memory. It is distinct from channel delivery guarantees and from instance lifetime management. |
| **Member** | A platform instance in a platform's membership view. |
| **Master** | A platform instance that claims coordination of platform-level membership, enumeration or roles. Its designation is not durable and is not guaranteed to be unique after failure. |
| **SDK** | A named capability domain that owns its contract, its capabilities, its inputs and its domain state. |
| **SDK identity** | The stable contract name of a capability domain. It is not a caller identity. |
| **SDK instance** | One running binding of an SDK identity on a platform instance, with the capabilities that platform instance supplies. |
| **Caller** | A party that invokes a capability or uses a supplied capability, in the same or another runtime scope. |
| **Host resource** | A resource or authority owned by a platform instance, such as durable storage, authentication, a key, a device, a network path or a window. |
| **Capability** | An operation, value or authority that a platform or SDK exposes to a caller. A capability may be available, unavailable or denied. |
| **Supplied capability** | A constrained grant by which a platform instance makes a host resource or another capability available to an SDK. |
| **Cross-scope call** | An operation invoked across a runtime scope boundary by a transferred message or value. |
| **Withdrawal** | Ending the availability of a supplied capability or a caller capability for further use. |
| **Membership view** | The set of platform instances a master currently accepts as members of a platform. It is not guaranteed to be complete, current or shared by every instance. |
| **Membership revision** | An identifier a master attaches to one membership view. It is meaningful only in that master's current state and may be lost with it. |
| **Enumeration** | A best-effort report of a platform's membership, its members' reachability and the capabilities and roles known to the reporting instance. |
| **Synchronization primitive** | A limited platform facility for coordinating instances or SDKs, such as a routed call, notification, enumeration, master designation or time-limited claim. It declares only the scope and guarantees it can uphold. |
| **Failure** | A crash, hang, restart, unreachability, partition, lost, delayed or duplicated message, lost memory or clock error. It is an expected condition. |

## 4. Cooperation and failure

All participants are assumed to cooperate: they follow this contract while they are able to, and they do not act maliciously. Compliance is not enforced. A participant that hangs, stops following the contract or loses state is a failure, not a violation for the platform to repair.

Failure is expected. Every guarantee in this contract applies only while the participating instances are responsive and the communication they depend on works. A failure MAY end any capability, leave an operation in an unknown outcome, lose a membership view, lose a master designation or make an instance unavailable. A participant MUST report such a condition as unavailable or unknown and MUST NOT report it as a successful empty result.

A platform instance that fails or crashes loses all its in-memory state, including its SDK instances, membership views, enumerations, master claim, supplied capabilities and pending operations. A new platform instance starts with no state from the failed one. Only data that a host resource explicitly persists can survive; the platform guarantees no recovery of its own state.

A master is a single point of failure. Its failure MAY leave the platform without platform-level coordination, membership or enumeration. No replica, automatic replacement or failover is guaranteed. A new master does not inherit the previous master's in-memory state.

The platform controls where communication crosses an instance boundary and what capabilities it supplies. It does not control an SDK's implementation. An SDK that ignores its contract, retains authority, fails to withdraw or crashes is outside the platform's guarantee; the platform MUST NOT claim that SDK compliance is verified.

## 5. Rules

- The platform layer MUST manage SDKs only. It MUST NOT inspect, validate or decide an SDK's domain behaviour, inputs, outputs or state.
- Only a platform instance creates, starts, stops or replaces SDK instances. An SDK MUST NOT create another SDK instance or acquire a host resource outside the capabilities its platform instance supplies.
- A platform instance MUST contain at most one active instance of each SDK identity. An SDK identity does not promise a capability; the capabilities of an SDK instance are those its platform instance supplies and that SDK instance exposes.
- A platform instance MUST own the host resources and policy it supplies while it remains responsive. Supplying a capability MUST NOT transfer ownership of the resource. An SDK MUST NOT widen or rediscover a capability beyond the supplied scope.
- An SDK MUST own domain admission, validation and state. The platform instance MUST NOT decide whether the SDK's inputs satisfy its contract. It MUST NOT substitute one SDK for another.
- An SDK MUST NOT read or use another SDK's internal state or authority directly. Where an SDK needs a capability owned by another SDK, the platform instance MUST supply an explicit capability or call boundary for it.
- A platform consists of one or more platform instances. A platform instance MUST occupy exactly one runtime scope, and a runtime scope MUST contain at most one active platform instance.
- Different platform instances MUST NOT share live objects, functions, memory or authority. A platform with two or more platform instances is distributed.
- Crossing a scope boundary MUST use transferred values. A live host object, function, secret, key or connection MUST NOT cross it. Authority returned across the boundary MUST be a new capability scoped to the caller.
- The receiving boundary MUST establish the caller's scope. A request identity, SDK identity or comparable caller-supplied label MUST NOT be accepted as proof of authority.
- Availability, refusal, unavailability, failure and an unknown outcome MUST remain distinct. A denied, unavailable or abandoned operation MUST NOT be reported as an empty successful result.
- Withdrawal MUST apply to all later use. Work already accepted may settle as its own contract states; a committed result remains committed.
- An SDK instance MUST release the supplied capabilities it holds when it stops normally. State that must survive an instance MUST be held through a host resource with its own durability contract.
- The same SDK contract MUST impose equivalent admission, ownership, refusal and release behaviour in every supported placement. Placement may change transport, reach and the capabilities supplied; it MUST NOT change their meaning.
- Distribution MUST NOT be defined by a channel's delivery guarantee or lifetime management. Instances that do not share memory form a distributed platform whether their channel is ordered, unordered, reliable or unreliable.
- Membership, enumeration and master designation MUST NOT create caller authority, transfer a host resource or change what an SDK is permitted to expose.
- A membership view or master claim MUST NOT be presented as a guarantee that every instance shares it or that no conflicting claim exists after failure.
- An implementation MUST NOT describe master selection as an election unless it performs one, or claim a guarantee of one master, continuous authority, availability or recovered state that it cannot establish. A participant that cannot confirm its claim MUST stop relying on it.
- An enumeration MUST state the membership revision it knows and whether it is complete. An unreachable member MUST NOT be reported as absent, and listing an item MUST NOT constitute authority.
- A failure MUST NOT be hidden as success. An instance MAY continue capabilities that do not depend on the failed state; it MUST NOT promise that they will remain available.

## 6. Platform instances and runtime boundaries

A platform consists of one or more platform instances. Each platform instance MUST occupy one runtime scope, and a runtime scope MUST contain at most one active platform instance. A platform instance owns its own SDK instances, host resources and local lifecycle. A platform with two or more platform instances is distributed.

A platform MAY have several instances on the same host or on different hosts. An application MAY have several platforms at once. Each platform owns its own set of platform instances; a platform MUST NOT share its instances with another platform. A platform instance MUST NOT expose an in-memory SDK instance of another scope, or make a capability of another scope appear local. A caller that needs a capability in another scope MUST use a cross-scope call or a capability explicitly supplied across that boundary.

A platform with one platform instance is not distributed. It is the one-member case of the same contract, and its instance is its own master when platform-level coordination is needed.

Two platform instances MAY supply different sets of SDK identities and different capabilities of the same SDK identity. No caller or SDK MAY assume that another instance has the same SDK set, the same supplied capabilities or the same available lifetime. An absent SDK or capability is a normal observation and MUST be distinguishable from a failed or unreachable one.

While responsive, each platform instance MUST make observable which SDK identities are present in its scope, whether each SDK instance is starting, active, stopping or stopped, and which capabilities that SDK instance currently offers. It MUST NOT advertise an SDK as active before that instance has completed startup or after withdrawal has begun. If the instance is not responsive, other participants can only observe that they cannot reach it; they MUST NOT infer its state.

Placement of a platform instance MUST NOT change the behaviour a caller observes in an SDK contract. It MAY change latency, whether a capability is reachable from the caller at all, and which capabilities the platform supplies in that scope. A capability that is unavailable in a placement MUST be reported as unavailable; it MUST NOT be silently emulated by another scope.

## 7. Distributed membership and enumeration

A platform with more than one instance MAY designate a master to keep its membership view and enumeration. If no responsive master exists, the platform MAY have no shared membership or enumeration; a platform instance MAY continue serving capabilities that do not depend on them.

The master MUST keep each membership view as a snapshot with a membership revision. The revision is local to the master's current state; a later master MAY reuse a value after the earlier state is lost. A membership view is best effort. The master MUST report members that it cannot reach as unreachable or unknown, and MUST mark a view complete only when it has reached every member in that view and has a membership view it can establish.

A member that knows it is not in the current membership view MUST NOT act for the platform. A member that cannot reach the master MAY continue capabilities that do not require platform-level coordination. A member's failure to learn of a membership change is an accepted failure and MAY result in stale action.

Membership views and enumerations MAY be stale, partial or different between instances. An enumeration MUST state the membership revision and the reporting instance. It MUST list known members, each member's reachability as reachable, unreachable or unknown, and the SDK identities, capabilities and roles known for that member. An enumeration that could not establish every member MUST be marked incomplete. An item withheld by the reporting instance's policy MUST NOT be presented as unavailable or absent.

If a platform offers change notifications, they MAY be repeated or dropped. Receipt of a notification MUST be treated only as a reason to enumerate again; it MUST NOT create, end or transfer authority. Listing a member, capability or master MUST NOT authorize its use. Authorization remains with the receiving platform instance, SDK and supplied capability.

A platform MUST NOT silently move a call to another member. A caller that retries an interrupted call on another member MUST do so under the target contract's rules for duplication and partial results. Stopping one member MUST NOT withdraw capabilities supplied by another member; their loss is independent.

## 8. Master and coordination role

A platform MAY have a master instance. Whether it has one and how one is chosen is implementation-specific: a host or deployment may configure it, select it, use an election or use another mechanism. This contract does not require an election and does not define one.

An implementation MUST NOT describe its master selection as an election unless it actually performs one. It MUST NOT claim that a master is unique, continuously available or automatically replaced when it cannot establish that guarantee. When a platform cannot establish a master, callers MUST be told that platform-level coordination is unavailable.

A master claim is valid only in the coordination state that issued it. A new master starts with no membership view, enumeration, role or capability from its predecessor unless an explicit host resource provides that data. A failed master may leave its old claim in use by instances that do not yet know of its failure. Masters, members and callers MUST stop relying on a claim when they learn that it is no longer valid or cannot confirm it.

Conflicting claims, no master and a stale claim are failure outcomes. A participant MUST report them as unavailable or unknown and MUST NOT treat one claimant as successful. The platform MAY offer time-limited claims or other limited safeguards; those MAY expire early, late or not at all, and MUST NOT be described as guaranteeing exclusive ownership across failure.

Master selection selects a coordinator; it MUST NOT grant a caller authority, transfer a host resource or widen an SDK capability. A target MUST still check the caller's scope and the supplied capability when a call arrives. A caller MUST NOT use a master claim or an enumeration entry as evidence that it may perform an operation.

## 9. Communication and limited synchronization

The platform MUST route capability calls and notifications between platform instances and between SDKs when the target capability has been supplied to the calling side. Communication between SDKs in one runtime scope MAY use a supplied local capability. Communication across runtime scopes is a cross-scope call. Routing MUST carry only transferred messages or values; it MUST NOT share a host object, a live capability or an SDK's internal state.

The platform offers only limited synchronization primitives. These MAY include a request and its result, a notification, an enumeration, a master designation and a time-limited claim. For each primitive the platform MUST state its scope, what completion means, what happens when its coordinator or holder fails, and whether delivery, order, duplication or validity is guaranteed. It MUST NOT present any primitive as a consensus result, an atomic transaction across instances, exactly-once delivery or durable state.

A notification is a hint, not authority. A claim is held only while the coordinator state and validity condition that issued it persist. If a coordinator is lost, holders MAY disagree, keep a stale claim, or lose it entirely. A caller MUST confirm the operation with the target capability; it MUST NOT rely on a claim alone for exclusion.

Call delivery, completion and failure are distinct. A call whose caller loses contact MAY have been accepted, completed or abandoned. It MAY be retried only under the target SDK's contract for duplication and idempotence. The platform does not promise that a retry is safe.

## 10. SDK ownership and availability

An SDK owns one capability domain. It MUST declare what capabilities it exposes, what version it implements, what host resources it requires and how it reports start and operation outcomes. It MUST validate its inputs against that declaration before acting on them.

An SDK MUST NOT require the platform to understand its domain. The platform instance supplies the SDK's host capabilities and records whether the SDK instance is active or stopped. It MUST NOT inspect or select what an SDK serves, or decide its domain validity. The platform has no guarantee over the SDK's implementation or over whether the SDK follows this contract.

An SDK instance MAY expose fewer capabilities than another instance of the same SDK identity. A missing capability MUST be reported by that instance. Presence of an SDK's contract or code MUST NOT be treated as proof that a capability is supplied.

An SDK that requires host resources or another capability MUST refuse its own start or withdraw the affected capability when those are not supplied. It MUST NOT substitute a different resource, fabricate a successful result or reach the resource around the platform instance.

When a platform instance stops an SDK instance normally, the SDK MUST withdraw the capabilities it exposes and release the live state and supplied capabilities it holds. A new instance is a new binding; it MUST NOT inherit authority from a stopped or lost instance. If an SDK crashes or stops cooperating, the platform cannot guarantee that these duties are performed.

## 11. Host resources, authority and withdrawal

A platform instance MUST supply host resources only within the scope and lifetime its policy permits while it remains responsive. A supplied capability MUST be limited to a single resource or operation scope; it MUST NOT expose the platform's whole collection of resources, another SDK's authority or an operation outside that scope.

A platform instance MAY withhold, narrow or withdraw a supplied capability. Refusal MUST be reported as a refusal or unavailability, not as an empty value. When a platform instance withdraws a capability, the SDK MUST stop using it for later operations and MUST release any derivative authority obtained through it; work already accepted settles under that SDK's contract.

Loss of the caller's scope MUST end every capability issued to that caller when the platform instance can observe it. A transferred capability or identifier MUST NOT give its holder wider authority than the caller had. If the platform instance or its state is lost, it cannot guarantee that old authority is promptly revoked; a target MUST reject calls it cannot authorize.

The platform instance MUST establish the caller's scope from the receiving boundary. It MUST NOT treat a declared caller identity, SDK identity or label as authentication. When several callers share one runtime scope, the platform MUST treat them as one authority and MUST NOT claim to distinguish them. If distinct authority is required, it MUST be established by a boundary or credential that can distinguish them before the capability is issued.

A supplied capability MUST be withdrawable independently of unrelated capabilities when the instance remains responsive. Stopping one SDK MUST NOT withdraw another SDK's host resources. Stopping a platform instance MUST withdraw the capabilities it supplies without withdrawing another member's capabilities.

## 12. Cross-scope calls

A cross-scope call MUST identify a capability exposed by the target platform instance or SDK. It MUST NOT be a request to execute arbitrary code, access arbitrary platform state or obtain another SDK's authority. The target MUST validate the request and refuse anything outside the named capability's scope.

The target MUST derive the caller's scope from the boundary that carries the call. A caller-supplied identity or claim MUST NOT be accepted as proof. When the boundary cannot distinguish callers, they share the authority of that boundary.

A call MUST report its outcome as success, refusal, unavailability or failure when it can report at all. Accepting a call for execution MUST be distinct from its completion. An interrupted or cancelled operation MUST NOT be reported as a successful empty result.

The caller MUST be able to observe completion, refusal or cancellation of a call when the target or boundary reports it, and loss of the target capability. Cancellation follows the target SDK's contract. Loss of the caller's scope MUST prevent new calls and end capabilities bound to that caller when the boundary observes it.

A cross-scope capability MUST be issued for the receiving caller's scope, be withdrawable and remain subject to the target's policies. Forwarding its value or a copy MUST NOT widen its authority. A caller MUST NOT gain a second scope by presenting a capability issued to another caller.

A capability may define a stream. Its target MUST declare ordering, termination and loss behaviour for that stream. A stream end MUST NOT by itself mean that the operation succeeded. Bounded capacity and overflow behaviour MUST be declared; a waiting consumer MUST NOT cause an unbounded queue.

## 13. Start, stop, failure and state loss

A platform instance MUST start an SDK instance only after the resources and supplied capabilities on which that SDK instance's declared start depends are available. An instance MUST begin in Starting and MUST become Active only after its start has completed.

Failure to start or operate one SDK MAY affect other SDKs and the platform instance. The platform instance MUST report the SDK's state as failed or lost where it can observe it, and MUST NOT report the failed SDK's operation as successful. It MUST NOT promise that other SDK instances remain available after a failure.

When an SDK is stopped, requested to stop or fails in a way the platform observes, the platform instance MUST stop advertising its capabilities before or while withdrawal begins. No new call may be accepted by that SDK instance after withdrawal starts. Calls already accepted settle under that SDK's contract or remain unknown if the instance fails.

Stopping MUST be harmless when repeated. The platform instance MUST report an SDK instance as stopped only after its supplied capabilities have been withdrawn. A restart creates a new SDK instance; no previous handle, cursor or capability becomes valid through restart.

A platform instance failure or crash discards its in-memory state, including its SDK instances, membership views, enumerations, master claim, handles and pending calls. No orderly stop or cleanup is guaranteed, and a new platform instance does not recover that state. The platform MUST NOT report an unknown outcome as success.

Durable records and history survive only through the contracts of the host resources that hold them. The platform does not replicate, back up or guarantee the availability of those resources.

## 14. States and outcomes

The states below describe what a cooperating observer can report. Failure can make an instance unreachable, skip states, or destroy the state that would have reported them. No state is a promise of continued availability.

The platform-level states apply when a platform has a master. A platform with no master has no platform-level state; only its platform-instance states are available, and platform-level coordination is reported as unavailable.

### 14.1 Platform

| State | What is true | Next |
| :--- | :--- | :--- |
| Forming | No membership view is established. Platform-scope capabilities are not advertised. | Serving, or Disbanded. |
| Serving | A master holds and can report a membership view. The platform can serve its capabilities while that state remains. | Unavailable, or Disbanded. |
| Unavailable | Membership or coordination is missing, lost or cannot be confirmed. Platform-scope capabilities are unavailable; local functionality may continue. | Serving, or Disbanded. |
| Disbanded | The platform no longer exists. Its platform-scope capabilities are withdrawn. | None. |

Forming is the initial state. A membership view the platform can establish moves Forming to Serving. Loss of the view, of its master or of the ability to confirm it moves Serving to Unavailable; a new, unexplained view may return it to Serving. Disbanding moves any non-terminal state to Disbanded. Disbanded is final; a new platform is a new identity. Serving does not imply a master is reachable by every participant.

### 14.2 Platform instance

| State | What is true | Next |
| :--- | :--- | :--- |
| Starting | The instance is preparing its host resources and SDK instances. No capability is advertised as active yet. | Active, Stopping, or Lost. |
| Active | The instance's startup is complete. It may have zero active SDK instances; capabilities of active instances may be called while the instance remains responsive. | Stopping, or Lost. |
| Stopping | No new capability is advertised. SDK instances are stopping and their supplied capabilities are being withdrawn. | Stopped, or Lost. |
| Stopped | All observed SDK instances have stopped and the instance has released the resources it could release. The outcome is stopped or failed. | None. |
| Lost | The instance crashed, became unreachable or lost its state without an orderly stop. Its in-memory state is gone and no cleanup is guaranteed. | None. |

Starting is the initial state. A failure of a resource the instance requires moves Starting or Active to Stopping when it can still act, or to Lost otherwise. A crash or loss of contact is Lost without an emitted transition; other participants can only observe unreachability. Failure of one SDK MAY lead to Lost if the instance loses its state. A normal stop request enters Stopping and ends as stopped or failed. Stopped and Lost are final; starting again creates a new platform instance. A platform instance's local state is independent of its platform's membership state; losing membership does not by itself stop its SDK instances.

### 14.3 SDK instance

| State | What is true | Next |
| :--- | :--- | :--- |
| Starting | The platform instance is supplying dependencies and the SDK is completing its own start. No capability of the instance is active yet. | Active, Stopping, or Lost. |
| Active | The SDK's start is complete; it can accept calls within its supplied capabilities. | Stopping, or Lost. |
| Stopping | The SDK no longer accepts new calls. Its supplied capabilities are being withdrawn and its resources released. | Stopped, or Lost. |
| Stopped | The instance has stopped, its capabilities are gone and its outcome is stopped or failed. | None. |
| Lost | The SDK instance or its platform instance failed, crashed or lost state before an orderly stop. No cleanup or state recovery is guaranteed. | None. |

Starting is the initial state. A missing required capability or a failed start ends Starting as failed through Stopping when the instance can still report. A runtime failure, a platform-instance request or the platform instance's own stopping moves Active to Stopping when observed; an unobserved failure is Lost. The outcome is failed when cleanup follows an observed failure and stopped when it follows a requested stop. A stopped or lost SDK is a new instance on restart; it never becomes active again by reactivation.
