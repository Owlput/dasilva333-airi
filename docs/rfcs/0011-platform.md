# RFC 0011 — Platform

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Scope      | Normative behaviour for the platform layer: SDK ownership and lifecycle, host authority, distributed platform instances, discovery, mediated communication and cross-scope calls |
| Companions | [RFC 0009](./0009-multimodal-media-input.md) (execution placement and capability boundaries), [RFC 0010](./0010-storage-sdk.md) (host-issued storage authority) |

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are normative.

## 1. Summary

The platform is the composition layer above SDKs. A platform owns the SDKs available in its runtime, the host resources they may use and the policy that governs those resources. It starts, stops and reports SDK instances. It owns the lifecycles of SDK instances, not their domains, capability vocabularies or call interfaces.

An SDK owns one capability domain: its contract, the capabilities it declares, its call interface, its own validation and its domain state. When an SDK makes its call interface available to an instance in another runtime scope, a call through that interface has the same meaning, outcomes and release behaviour as a call to a local SDK instance. The SDK defines the call shape and whether it calls an SDK instance in another runtime scope.

A platform may have one or more platform instances. A platform instance runs in one runtime scope with its own memory. Instances that do not share memory are distributed. Distribution is independent of the delivery guarantee of the channel between instances and of how their lifetimes are managed. A platform may have a master instance; the master's failure is an accepted single point of failure and may lose platform state. Whether a master exists and how it is selected is implementation-specific; an election is not required.

The platform lets SDK instances discover one another and mediates messages between them through caller-scoped communication grants. It does not inspect SDK declarations or message contents, and it does not turn an SDK declaration into a callable operation. It offers only limited coordination: membership views, enumeration, master designation and similar synchronization primitives. All participants cooperate. Crashes, hangs, unreachability, lost messages and lost memory are expected. The platform guarantees no replication, failover, availability, exactly-once delivery or durable state, and it does not control or guarantee SDK implementations.

## 2. Scope

**In scope**

- The platform as owner of SDK instances, their lifecycle and the host resources it supplies.
- Platform instances in different runtime scopes and the boundary between them.
- Host-resource supply, policy, authority and withdrawal.
- Distributed platforms: instance membership, reachability, enumeration and best-effort master designation.
- SDK discovery, communication grants, mediation of opaque SDK messages and limited synchronization primitives.
- Cross-scope SDK calls: caller scope, results, cancellation, release and equivalence with local calls.
- The lifecycle of a platform, a platform instance and an SDK instance, including loss of state and failure.

**Out of scope**

- The contracts, capability vocabularies, discovery semantics, call shapes, operations and domain outcomes of particular SDKs.
- An SDK's interpretation of declarations and selection of providers.
- Whether a particular SDK call uses remote communication at all; its message protocol; and its SDK-level retry and idempotence behaviour.
- Module acquisition, loading, caching and reload mechanics.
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
| **SDK instance** | One running binding of an SDK identity on a platform instance, with the host capabilities supplied to it and the call interface it exposes. |
| **Caller** | A party that invokes an SDK call or uses a supplied capability, in the same or another runtime scope. |
| **Host resource** | A resource or authority owned by a platform instance, such as durable storage, authentication, a key, a device, a network path or a window. |
| **Capability** | An operation, value or authority that a platform or SDK exposes to a caller. A capability may be available, unavailable or denied. |
| **Supplied capability** | A constrained grant by which a platform instance makes a host resource or another capability available to an SDK. |
| **SDK declaration** | An SDK-owned description of its interface, capabilities, version, resource requirements and outcomes. The platform carries and enumerates it without interpreting its vocabulary. |
| **Communication grant** | A caller-scoped, withdrawable platform grant to exchange SDK messages with one SDK instance. It does not name an SDK operation or declare an SDK capability. |
| **SDK call** | An operation invoked through an SDK's own interface. Its shape, validation, outcomes, cancellation and release are defined by the SDK. |
| **Cross-scope call** | An SDK call whose target SDK instance is in another runtime scope. |
| **Withdrawal** | Ending the availability of a supplied capability, a communication grant or a caller capability for further use. |
| **Membership view** | The set of platform instances a master currently accepts as members of a platform. It is not guaranteed to be complete, current or shared by every instance. |
| **Membership revision** | An identifier a master attaches to one membership view. It is meaningful only in that master's current state and may be lost with it. |
| **Enumeration** | A best-effort report of a platform's membership, its members' reachability and the SDK identities, SDK-owned declarations and roles known to the reporting instance. |
| **Synchronization primitive** | A limited platform facility for coordinating instances or SDKs, such as a message delivery, notification, enumeration, master designation or time-limited claim. It declares only the scope and guarantees it can uphold. |
| **Failure** | A crash, hang, restart, unreachability, partition, lost, delayed or duplicated message, lost memory or clock error. It is an expected condition. |

## 4. Cooperation and failure

All participants are assumed to cooperate: they follow this contract while they are able to, and they do not act maliciously. Compliance is not enforced. A participant that hangs, stops following the contract or loses state is a failure, not a violation for the platform to repair.

Failure is expected. Every guarantee in this contract applies only while the participating instances are responsive and the communication they depend on works. A failure MAY end any supplied capability or communication grant, leave an operation in an unknown outcome, lose a membership view, lose a master designation or make an instance unavailable. A participant MUST report such a condition as unavailable or unknown and MUST NOT report it as a successful empty result.

A platform instance that fails or crashes loses all its in-memory state, including its SDK instances, membership views, enumerations, master claim, supplied capabilities, communication grants and pending operations. A new platform instance starts with no state from the failed one. Only data that a host resource explicitly persists can survive; the platform guarantees no recovery of its own state.

A master is a single point of failure. Its failure MAY leave the platform without platform-level coordination, membership or enumeration. No replica, automatic replacement or failover is guaranteed. A new master does not inherit the previous master's in-memory state.

The platform controls where communication crosses a runtime scope boundary, which host capabilities it supplies and which communication grants it issues. It does not control an SDK's implementation, call shape or decision to communicate. An SDK that ignores its contract, retains authority, fails to withdraw or crashes is outside the platform's guarantee; the platform MUST NOT claim that SDK compliance is verified.

## 5. Rules

- The platform layer MUST manage SDKs and mediate their communication only. It MUST NOT inspect, validate or decide an SDK's domain behaviour, capability vocabulary, interface, inputs, outputs, message contents or state.
- Only a platform instance creates, starts, stops or replaces SDK instances. An SDK MUST NOT create another SDK instance or acquire a host resource outside the capabilities its platform instance supplies.
- A platform instance MUST contain at most one active instance of each SDK identity. An SDK identity does not promise a capability, an exposed operation or a successful remote call; an SDK instance exposes only the capabilities its contract admits within the host capabilities its platform instance supplies.
- A platform instance MUST own the host resources and policy it supplies while it remains responsive. Supplying a capability MUST NOT transfer ownership of the resource. An SDK MUST NOT widen or rediscover a capability beyond the supplied scope.
- An SDK MUST own domain admission, validation and state. The platform instance MUST NOT decide whether the SDK's inputs satisfy its contract. It MUST NOT substitute one SDK for another.
- An SDK MUST NOT read or use another SDK's internal state or authority directly. To call another SDK in another runtime scope, an SDK MUST use a platform-issued communication grant and messages carried through the platform. Within one runtime scope, it MAY use a supplied local capability.
- A platform consists of one or more platform instances. A platform instance MUST occupy exactly one runtime scope, and a runtime scope MUST contain at most one active platform instance.
- Different platform instances MUST NOT share live objects, functions, memory or authority. A platform with two or more platform instances is distributed.
- Crossing a scope boundary MUST use transferred values. A live host object, function, secret, key or connection MUST NOT cross it. Authority returned across the boundary MUST be a new capability scoped to the caller.
- The receiving boundary MUST establish the caller's scope. A request identity, SDK identity, SDK declaration, enumeration entry or comparable caller-supplied label MUST NOT be accepted as proof of authority.
- Availability, refusal, unavailability, failure and an unknown outcome MUST remain distinct. A denied, unavailable or abandoned operation MUST NOT be reported as an empty successful result.
- Withdrawal MUST apply to all later use, including use of a communication grant. Work already accepted may settle as its own contract states; a committed result remains committed.
- An SDK instance MUST release the supplied capabilities it holds when it stops normally. State that must survive an instance MUST be held through a host resource with its own durability contract.
- The same SDK contract MUST impose equivalent interface, admission, ownership, refusal, cancellation and release behaviour in every supported placement. Placement may change latency, reach and the host capabilities supplied; it MUST NOT change the call shape, the meaning of outcomes or which outcomes a caller can observe.
- Capability vocabulary, SDK declarations, operation names and message contents are SDK-owned. The platform MUST NOT require a shared or closed capability vocabulary, derive callable operations from an SDK declaration or present a declaration as a call interface.
- A platform MUST NOT initiate an SDK call on an SDK's behalf. Whether an SDK calls another SDK at all is determined by its contract. A call that crosses a runtime scope boundary MUST use platform-mediated communication.
- A communication grant MUST be issued for the receiving caller's scope and one target SDK instance. An SDK identity, SDK declaration or enumeration entry MUST NOT create communication authority.
- Distribution MUST NOT be defined by a channel's delivery guarantee or lifetime management. Instances that do not share memory form a distributed platform whether their channel is ordered, unordered, reliable or unreliable.
- Membership, enumeration and master designation MUST NOT create caller authority, transfer a host resource or change what an SDK is permitted to expose.
- A membership view or master claim MUST NOT be presented as a guarantee that every instance shares it or that no conflicting claim exists after failure.
- An implementation MUST NOT describe master selection as an election unless it performs one, or claim a guarantee of one master, continuous authority, availability or recovered state that it cannot establish. A participant that cannot confirm its claim MUST stop relying on it.
- An enumeration MUST state the membership revision it knows and whether it is complete. An unreachable member MUST NOT be reported as absent, and listing an item MUST NOT constitute authority.
- A failure MUST NOT be hidden as success. An instance MAY continue serving SDK calls that do not depend on the failed state; it MUST NOT promise that they will remain available.

## 6. Platform instances and runtime boundaries

A platform consists of one or more platform instances. Each platform instance MUST occupy one runtime scope, and a runtime scope MUST contain at most one active platform instance. A platform instance owns its own SDK instances, host resources and local lifecycle. A platform with two or more platform instances is distributed.

A platform MAY have several instances on the same host or on different hosts. An application MAY have several platforms at once. Each platform owns its own set of platform instances; a platform MUST NOT share its instances with another platform. A platform instance MUST NOT expose an in-memory SDK instance of another scope or make an SDK instance of another scope appear local. A caller that uses an SDK instance in another scope MUST use a cross-scope call through a communication grant.

A platform with one platform instance is not distributed. It is the one-member case of the same contract, and its instance is its own master when platform-level coordination is needed.

Two platform instances MAY present different sets of SDK identities and different SDK declarations for the same SDK identity. No caller or SDK MAY assume that another instance has the same SDK set, the same declarations or the same available lifetime. An absent SDK, SDK declaration or communication grant is a normal observation and MUST be distinguishable from a failed or unreachable one.

While responsive, each platform instance MUST make observable which SDK identities are present in its scope, whether each SDK instance is starting, active, stopping or stopped, and the SDK declaration that SDK instance currently offers. It MUST NOT advertise an SDK as active before that instance has completed startup or after withdrawal has begun. If the instance is not responsive, other participants can only observe that they cannot reach it; they MUST NOT infer its state.

Placement of a platform instance MUST NOT change the interface, admission, outcomes, cancellation or release behaviour a caller observes in an SDK contract. It MAY change latency, whether a target is reachable from the caller at all, and which host capabilities the platform supplies in that scope. A declared capability that is unavailable in a placement MUST be reported as unavailable; it MUST NOT be silently emulated by another scope.

## 7. Distributed membership and enumeration

A platform with more than one instance MAY designate a master to keep its membership view and enumeration. If no responsive master exists, the platform MAY have no shared membership or enumeration; a platform instance MAY continue serving SDK calls that do not depend on them.

The master MUST keep each membership view as a snapshot with a membership revision. The revision is local to the master's current state; a later master MAY reuse a value after the earlier state is lost. A membership view is best effort. The master MUST report members that it cannot reach as unreachable or unknown, and MUST mark a view complete only when it has reached every member in that view and has a membership view it can establish.

A member that knows it is not in the current membership view MUST NOT act for the platform. A member that cannot reach the master MAY continue SDK calls and communication that do not require platform-level coordination. A member's failure to learn of a membership change is an accepted failure and MAY result in stale action.

Membership views and enumerations MAY be stale, partial or different between instances. An enumeration MUST state the membership revision and the reporting instance. It MUST list known members, each member's reachability as reachable, unreachable or unknown, and the SDK identities, each SDK instance's state, the SDK declarations it exposes as opaque SDK-owned values, and the roles known for that member. An enumeration that could not establish every member MUST be marked incomplete. An item withheld by the reporting instance's policy MUST NOT be presented as unavailable or absent. The platform MUST NOT require a shared capability vocabulary or interpret an SDK declaration to enumerate it.

If a platform offers change notifications, they MAY be repeated or dropped. Receipt of a notification MUST be treated only as a reason to enumerate again; it MUST NOT create, end or transfer authority. Listing a member, SDK declaration or master MUST NOT authorize its use. Authorization remains with the receiving platform instance, the communication grant and the target SDK.

A platform MUST NOT silently move an SDK message or call to another SDK instance or member. A caller that retries an interrupted call on another member MUST do so under the target contract's rules for duplication and partial results. Stopping one member MUST NOT withdraw supplied capabilities or communication grants issued by another member; their loss is independent.

## 8. Master and coordination role

A platform MAY have a master instance. Whether it has one and how one is chosen is implementation-specific: a host or deployment may configure it, select it, use an election or use another mechanism. This contract does not require an election and does not define one.

An implementation MUST NOT describe its master selection as an election unless it actually performs one. It MUST NOT claim that a master is unique, continuously available or automatically replaced when it cannot establish that guarantee. When a platform cannot establish a master, callers MUST be told that platform-level coordination is unavailable.

A master claim is valid only in the coordination state that issued it. A new master starts with no membership view, enumeration, role, communication grant or supplied capability from its predecessor unless an explicit host resource provides that data. A failed master may leave its old claim in use by instances that do not yet know of its failure. Masters, members and callers MUST stop relying on a claim when they learn that it is no longer valid or cannot confirm it.

Conflicting claims, no master and a stale claim are failure outcomes. A participant MUST report them as unavailable or unknown and MUST NOT treat one claimant as successful. The platform MAY offer time-limited claims or other limited safeguards; those MAY expire early, late or not at all, and MUST NOT be described as guaranteeing exclusive ownership across failure.

Master selection selects a coordinator; it MUST NOT grant a caller authority, transfer a host resource, issue a communication grant or widen what an SDK exposes. A platform instance MUST still check the caller's scope and any communication grant when it mediates a message, and the target SDK MUST still validate the SDK call. A caller MUST NOT use a master claim or an enumeration entry as evidence that it may perform an operation.

## 9. Communication and limited synchronization

The platform MUST make SDK instances observable through enumeration and MUST mediate SDK messages between platform instances and between SDKs when the sending scope holds a valid communication grant for the target SDK instance. Discovery, an SDK identity or an SDK declaration MUST NOT authorize communication. Communication between SDKs in one runtime scope MAY use a supplied local capability. Communication across runtime scopes is a cross-scope call. Routing MUST carry only transferred messages or values; it MUST NOT share a host object, a live capability or an SDK's internal state.

Platform mediation MUST be independent of an SDK call's shape. The platform MUST carry message contents as opaque SDK-owned values. It MUST NOT inspect, translate or validate SDK operations, inputs, outputs or call outcomes beyond the communication condition it can observe. Whether an SDK initiates a call at all is determined by its contract. When a call crosses a runtime scope boundary, it MUST use platform-mediated communication. The platform MUST NOT initiate an SDK call on an SDK's behalf.

A communication grant MUST be withdrawable and remain subject to the target platform instance's policies. It MUST NOT name an SDK operation or turn an SDK declaration into an operation. The target SDK MUST validate each call against its own contract. A platform MUST reject a message whose caller scope or target lies outside a valid grant.

The platform offers only limited synchronization primitives. These MAY include message delivery and its acknowledgement, a notification, an enumeration, a master designation and a time-limited claim. For each primitive the platform MUST state its scope, what completion means, what happens when its coordinator or holder fails, and whether delivery, order, duplication or validity is guaranteed. It MUST NOT present any primitive as a consensus result, an atomic transaction across instances, exactly-once delivery or durable state. Acknowledgement that a message was carried is not acceptance or completion of an SDK call.

A notification is a hint, not authority. A claim is held only while the coordinator state and validity condition that issued it persist. If a coordinator is lost, holders MAY disagree, keep a stale claim, or lose it entirely. A caller MUST confirm the operation with the target SDK through a valid communication grant; it MUST NOT rely on a claim alone for exclusion.

Call delivery, completion and failure are distinct. Delivery is determined by the platform primitive's declared scope; the SDK call outcome is determined by the target SDK's contract. A call whose caller loses contact MAY have been accepted, completed or abandoned. It MAY be retried only under the target SDK's contract for duplication and idempotence. The platform does not promise that a retry is safe. Failure to deliver MUST be reported as unavailable or unknown and MUST NOT be reported as SDK call success.

## 10. SDK ownership and availability

An SDK owns one capability domain. It MUST declare its capabilities, version, call interface, host resource requirements and how it reports start and operation outcomes. It MUST validate its inputs against that declaration before acting on them.

An SDK MUST NOT require the platform to understand its domain. The platform instance supplies the SDK's host capabilities and records whether the SDK instance is active or stopped. It MUST NOT inspect or select what an SDK serves, interpret its declaration or decide its domain validity. The platform has no guarantee over the SDK's implementation or over whether the SDK follows this contract.

An SDK instance MAY expose fewer capabilities than another instance of the same SDK identity. A missing capability MUST be reported by that instance. Presence of an SDK's contract or code MUST NOT be treated as proof that a declared capability is available.

An SDK that requires host resources or another capability MUST refuse its own start or withdraw the affected capability when those are not supplied. It MUST NOT substitute a different resource, fabricate a successful result or reach the resource around the platform instance.

When a platform instance stops an SDK instance normally, the SDK MUST withdraw the capabilities it exposes and release the live state and supplied capabilities it holds. A new instance is a new binding; it MUST NOT inherit authority from a stopped or lost instance. If an SDK crashes or stops cooperating, the platform cannot guarantee that these duties are performed.

An SDK that uses platform enumeration to find another SDK MUST decide from the declarations whether that SDK satisfies its requirements. The platform MUST NOT perform semantic capability discovery. An enumeration entry, SDK declaration or communication grant MUST NOT promise that a target SDK accepts a call.

## 11. Host resources, authority and withdrawal

A platform instance MUST supply host resources only within the scope and lifetime its policy permits while it remains responsive. A supplied capability MUST be limited to a single resource or operation scope; it MUST NOT expose the platform's whole collection of resources, another SDK's authority or an operation outside that scope.

A platform instance MAY withhold, narrow or withdraw a supplied capability. Refusal MUST be reported as a refusal or unavailability, not as an empty value. When a platform instance withdraws a capability, the SDK MUST stop using it for later operations and MUST release any derivative authority obtained through it; work already accepted settles under that SDK's contract.

Loss of the caller's scope MUST end every supplied capability, caller capability and communication grant issued to that caller when the platform instance can observe it. A transferred capability, communication grant or identifier MUST NOT give its holder wider authority than the caller had. If the platform instance or its state is lost, it cannot guarantee that old authority is promptly revoked; a target MUST reject calls it cannot authorize.

The platform instance MUST establish the caller's scope from the receiving boundary. It MUST NOT treat a declared caller identity, SDK identity, SDK declaration or label as authentication. When several callers share one runtime scope, the platform MUST treat them as one authority and MUST NOT claim to distinguish them. If distinct authority is required, it MUST be established by a boundary or credential that can distinguish them before a capability or communication grant is issued.

The platform instance that owns the target SDK instance MUST issue a communication grant for the receiving caller's scope. The grant MUST identify that target SDK instance and remain subject to the owning platform instance's policy. A communication grant MUST NOT convey a host resource or an SDK's internal state.

A supplied capability MUST be withdrawable independently of unrelated capabilities when the instance remains responsive. A communication grant MUST be withdrawable independently of unrelated grants and supplied capabilities. The platform instance MUST withdraw a communication grant when the target SDK instance stops or when it observes that the caller's scope has ended. Stopping one SDK MUST NOT withdraw another SDK's host resources. Stopping a platform instance MUST withdraw the capabilities and communication grants it supplies without withdrawing another member's.

## 12. Cross-scope calls

An SDK call is defined by the target SDK's contract. The SDK defines the call shape, operation identity, admission, validation, outcomes, streaming, cancellation and release. The platform MUST NOT define, derive or validate that interface. An SDK declaration, enumeration entry or SDK identity MUST NOT make an operation callable.

An SDK MAY support calls to an SDK instance in another runtime scope. If it does, it MUST present the same call interface for local and remote SDK instances. A caller MUST observe the same admission, refusal, outcome, cancellation and release behaviour in both placements, with only latency, reach and supplied host capabilities changing. A remote call MUST NOT make a live object or host resource of the target available to the caller.

A cross-scope call MUST be carried as SDK messages through a communication grant for the target SDK instance. The platform validates only the caller's scope, the grant and the target instance; it MUST NOT validate the SDK operation or its inputs. The target SDK MUST validate the request and refuse anything outside its own contract. The platform MUST NOT route an SDK message without a valid grant.

The target MUST derive the caller's scope from the boundary that issued or carries the communication grant. A caller-supplied identity or claim MUST NOT be accepted as proof. When the boundary cannot distinguish callers, they share the authority of that boundary.

An SDK call MUST report its outcome as success, refusal, unavailability or failure when it can report at all. Accepting a call for execution MUST be distinct from its completion. An interrupted or cancelled operation MUST NOT be reported as a successful empty result. Platform message delivery is not an SDK call outcome; a platform MUST NOT report delivery, acceptance or a lost message as SDK call success.

The caller MUST be able to observe completion, refusal or cancellation of a call when the target or boundary reports it, and loss of the target SDK instance or its communication grant. Cancellation follows the target SDK's contract. Loss of the caller's scope MUST prevent new calls and end communication grants bound to that caller when the boundary observes it.

Forwarding a communication grant or its copy MUST NOT widen its authority. A caller MUST NOT gain a second scope by presenting a communication grant issued to another caller.

An SDK capability may define a stream. The SDK MUST declare ordering, termination and loss behaviour for that stream. A stream end MUST NOT by itself mean that the operation succeeded. Bounded capacity and overflow behaviour MUST be declared; a waiting consumer MUST NOT cause an unbounded queue.

## 13. Start, stop, failure and state loss

A platform instance MUST start an SDK instance only after the resources and supplied capabilities on which that SDK instance's declared start depends are available. An instance MUST begin in Starting and MUST become Active only after its start has completed.

Failure to start or operate one SDK MAY affect other SDKs and the platform instance. The platform instance MUST report the SDK's state as failed or lost where it can observe it, and MUST NOT report the failed SDK's operation as successful. It MUST NOT promise that other SDK instances remain available after a failure.

When an SDK is stopped, requested to stop or fails in a way the platform observes, the platform instance MUST stop advertising its declaration and withdraw communication grants for that SDK instance before or while withdrawal begins. No new call may be accepted by that SDK instance after withdrawal starts. Calls already accepted settle under that SDK's contract or remain unknown if the instance fails.

Stopping MUST be harmless when repeated. The platform instance MUST report an SDK instance as stopped only after its supplied capabilities and communication grants have been withdrawn. A restart creates a new SDK instance; no previous handle, cursor, capability or communication grant becomes valid through restart.

A platform instance failure or crash discards its in-memory state, including its SDK instances, membership views, enumerations, master claim, handles, communication grants and pending calls. No orderly stop or cleanup is guaranteed, and a new platform instance does not recover that state. The platform MUST NOT report an unknown outcome as success.

Durable records and history survive only through the contracts of the host resources that hold them. The platform does not replicate, back up or guarantee the availability of those resources.

## 14. States and outcomes

The states below describe what a cooperating observer can report. Failure can make an instance unreachable, skip states, or destroy the state that would have reported them. No state is a promise of continued availability.

The platform-level states apply when a platform has a master. A platform with no master has no platform-level state; only its platform-instance states are available, and platform-level coordination is reported as unavailable.

### 14.1 Platform

| State | What is true | Next |
| :--- | :--- | :--- |
| Forming | No membership view is established. Platform-level coordination is unavailable. | Serving, or Disbanded. |
| Serving | A master holds and can report a membership view. The platform can mediate SDK communication while that state remains. | Unavailable, or Disbanded. |
| Unavailable | Membership or coordination is missing, lost or cannot be confirmed. Platform-level coordination is unavailable; local functionality and communication that do not depend on it may continue. | Serving, or Disbanded. |
| Disbanded | The platform no longer exists. Platform-level coordination and any communication grants it issued are withdrawn. | None. |

Forming is the initial state. A membership view the platform can establish moves Forming to Serving. Loss of the view, of its master or of the ability to confirm it moves Serving to Unavailable; a new, unexplained view may return it to Serving. Disbanding moves any non-terminal state to Disbanded. Disbanded is final; a new platform is a new identity. Serving does not imply a master is reachable by every participant.

### 14.2 Platform instance

| State | What is true | Next |
| :--- | :--- | :--- |
| Starting | The instance is preparing its host resources and SDK instances. No SDK instance is advertised as active, and no communication grant is issued in its name yet. | Active, Stopping, or Lost. |
| Active | The instance's startup is complete. It may have zero active SDK instances; active instances may accept SDK calls and communication grants may be issued while the instance remains responsive. | Stopping, or Lost. |
| Stopping | No new SDK is advertised and no new communication grant is issued. SDK instances are stopping; their supplied capabilities and communication grants are being withdrawn. | Stopped, or Lost. |
| Stopped | All observed SDK instances have stopped, their communication grants are withdrawn and the instance has released the resources it could release. The outcome is stopped or failed. | None. |
| Lost | The instance crashed, became unreachable or lost its state without an orderly stop. Its in-memory state is gone and no cleanup is guaranteed. | None. |

Starting is the initial state. A failure of a resource the instance requires moves Starting or Active to Stopping when it can still act, or to Lost otherwise. A crash or loss of contact is Lost without an emitted transition; other participants can only observe unreachability. Failure of one SDK MAY lead to Lost if the instance loses its state. A normal stop request enters Stopping and ends as stopped or failed. Stopped and Lost are final; starting again creates a new platform instance. A platform instance's local state is independent of its platform's membership state; losing membership does not by itself stop its SDK instances.

### 14.3 SDK instance

| State | What is true | Next |
| :--- | :--- | :--- |
| Starting | The platform instance is supplying dependencies and the SDK is completing its own start. No SDK declaration is advertised as active and no communication grant targets the instance. | Active, Stopping, or Lost. |
| Active | The SDK's start is complete; it can accept calls under its contract within its supplied capabilities. | Stopping, or Lost. |
| Stopping | The SDK no longer accepts new calls. Its communication grants are being withdrawn and its platform-supplied capabilities are being released. | Stopped, or Lost. |
| Stopped | The instance has stopped, its communication grants are withdrawn, its platform-supplied capabilities are released and its outcome is stopped or failed. | None. |
| Lost | The SDK instance or its platform instance failed, crashed or lost state before an orderly stop. No cleanup or state recovery is guaranteed. | None. |

Starting is the initial state. A missing required host capability or a failed start ends Starting as failed through Stopping when the instance can still report. A runtime failure, a platform-instance request or the platform instance's own stopping moves Active to Stopping when observed; an unobserved failure is Lost. The outcome is failed when cleanup follows an observed failure and stopped when it follows a requested stop. A stopped or lost SDK is a new instance on restart; it never becomes active again by reactivation.
