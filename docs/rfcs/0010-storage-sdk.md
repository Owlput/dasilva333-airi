# RFC 0010 — Storage SDK

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Scope      | Normative behaviour for namespaced storage: authority, atomic changes, protection, snapshots and committed-change observation |
| Companions | [RFC 0002](./0002-model-driver-contract.md) (ownership and contract vocabulary), [RFC 0008](./0008-cognition-ports.md) (a swapped implementation named by role) |

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are normative.

## 1. Summary

The storage SDK gives a caller durable namespaced data without naming the medium that holds it. A host issues a handle for a namespace and states the uses the handle permits. A caller reads, enumerates and takes snapshots of records, and changes them only through an atomic change set. Every committed change set has one position in the namespace's total order and one immutable change record.

A backend retains records and their committed-change history with durable, ordered, atomic commit. The SDK supplies isolation, authority, revisions, protection and observation above it. A secure namespace protects its names and values before a backend, history or diagnostic receives them. Observers read the change history from durable cursors, take consistent snapshots and resume after interruption.

## 2. Scope

**In scope**

- Host-issued handles for a namespace and for the uses: read, change and observe.
- The behaviour every backend provides: durable atomic commit, one order, committed-change history and declared limits.
- Records, revisions, conditional change sets, atomic commits, clearing, enumeration and snapshots.
- Namespace existence, isolation, backend moves, backend replacement and destruction.
- Secure namespaces: protected names and values, key availability, key change, promotion and movement.
- Cursors, committed-change records, notifications, retention limits and resumption after interruption.
**Out of scope**

- User identity, unlock interfaces, permission prompts and key-custody policy.
- Value schemas, serialization formats, content migration, indexes, queries, search and caches.
- Filesystem paths, database tables, object identifiers or other medium-specific objects.
- Long-lived transactions, locks and caller code that runs during a commit.
- Atomicity or order across namespaces.
- Protection against code with host authority or a secure handle, plaintext already returned to a caller, memory inspection or a compromised execution environment.
- Notification count and timing, and the size, access count or timing of protected data.
- Protection of copies a caller makes after receiving plaintext.
- History of replaced values, undo, version control and undelete.
- Exactly-once notification and confirmation that a receiver has processed a record.
- A particular backend technology, protection mechanism, key provider, numeric retention bound or execution placement.

## 3. Terms and ownership

| Term | Meaning |
| :--- | :--- |
| **Storage SDK** | The contract below and the implementation that enforces it. It issues handles, routes operations, preserves ordering and protection, and records changes. It is not a backend. |
| **Backend** | An implementation that retains opaque records and their committed-change history and gives atomic, durable commit within declared limits. |
| **Namespace** | A stable logical partition with its own keys, values, revisions, commit sequence and change history. It is independent of the backend that currently holds it. |
| **Use** | One of three permissions a handle may grant: read, change or observe. |
| **Handle** | Host-issued authority to use one namespace for its granted uses. |
| **Record** | One key's value at one revision. A deleted key has no value and retains its deletion revision. |
| **Revision** | An opaque identity for one committed state of one key. It is compared for equality, not order or time. |
| **Change set** | A set of conditional puts and deletes that commits atomically. It is the only way to change records. |
| **Sequence** | The position of a committed change set in one namespace's total commit order. |
| **Cursor** | An opaque position in one namespace's committed-change history, valid for one epoch. |
| **Epoch** | The identity of one backend binding and its history. A successful move to another backend starts a new epoch. |
| **Snapshot** | The complete visible state of a namespace at one sequence together with a cursor at that sequence. |
| **Secure namespace** | A namespace whose key names and values are protected before any backend, history or diagnostic receives them. |
| **Change record** | The immutable record of one committed change set, at the same sequence as the change. |
| **Observer** | A holder of an observation use that reads the change history from a cursor and may be notified that history may contain work. |

| Responsibility | Owner |
| :--- | :--- |
| Which namespaces exist; which backend holds each; grants; secure status; history retention; when a namespace moves or is destroyed | Host |
| Namespace isolation, handle enforcement, revisions, atomic change sets, protected storage, cursors, snapshots and history | Storage SDK |
| Persistence, atomic commit, concurrency, capacity and recovery | Backend |
| Keys within a namespace, value formats, schema and content migration | Namespace owner |

## 4. Rules

- A caller reaches storage through a namespace handle, never by naming a backend.
- Authority comes from the handle and its granted uses. A namespace name, key or key prefix grants nothing.
- One change set, its revisions and its change record become visible together, or none does. No operation observes a partial change set.
- Observation is not part of a commit. A change set MUST NOT wait for, consult or depend on an observer or notification. An observer MUST NOT refuse, alter or hide a committed change.
- A namespace may move to another backend without changing its identity and current records. A successful move starts a new epoch; a cursor from the previous epoch is stale.
- Protection is part of a secure namespace before any storage-owned representation exists. When its key is unavailable, every secure operation fails closed without plaintext.
- Missing, denied, unavailable, deleted and empty are different results. A failed read, list or snapshot MUST NOT be reported as an empty result.
- A backend limit MUST be visible before it causes an incomplete result. A value or change set over a limit MUST fail; it MUST NOT be truncated, split or partially committed.
- No commit is atomic with a commit in another namespace, and no relative order is promised across namespaces.

## 5. Backends

### 5.1 Required behaviour

A host chooses a backend for a namespace and may move the namespace to another. A caller MUST NOT name, import, enumerate or configure a backend. One backend MAY hold many namespaces; one namespace has exactly one backend binding at a time.

Every backend MUST provide the following behaviour for each namespace.

1. **Durability.** A successful commit remains after a restart and is readable by every operation the host permits when the backend and any required secure access are available.
2. **One order.** All commits to a namespace form one total order. Every handle sees a committed state at a prefix of that order. No reader sees a half-applied change set or a commit before it is durable.
3. **Atomic change sets.** Every mutation in a set commits or none does. All conditions are checked at one point in the commit order.
4. **A matching change record.** The effect of a commit and its change record become durable together. No committed change lacks a record, and no record describes a failed change.
5. **Positions and retained history.** A committed position describes both the visible state and the place in the history. History after a valid cursor is readable without gaps until its retention bound is reached.
6. **Opaque values.** The backend returns exactly the value committed for a record. It MUST NOT parse, merge, normalise, compress or reinterpret a value. Protection for a secure namespace is applied above the backend; the backend sees only its protected form.

### 5.2 Limits

A backend declares limits that affect a caller: maximum record size, maximum change-set size, total capacity and availability. The host and SDK MUST make a limit that can affect a caller's chosen data visible before it causes an incomplete result.

A backend MUST reject an over-limit value or change set with an explicit outcome. It MUST NOT truncate it, split it across records or commit the part that fits. Limits may change with quota and backend availability. The explicit capacity outcome is the current truth. If a caller requires a capability to make its data usable, the host checks that requirement when choosing the binding.

### 5.3 Moving and replacing a backend

Moving a namespace to another backend is a host operation. The namespace keeps its identity, its current records and its secure status. A successful move changes its binding and starts a new epoch. A failed move leaves the old binding and its records authoritative with the same epoch.

While a move is in progress, the namespace accepts no new operation. An operation already in progress MUST settle or be abandoned before the copy is taken. Exactly one binding is authoritative or none is. The target MUST be able to hold the whole namespace before cutover. On success, the target becomes authoritative and the old copy MUST NOT remain reachable through any handle. On failure, the old binding remains authoritative.

A cursor from the old binding MUST NOT continue as a position in the new history after a move. An observer requiring a continuing history takes a new snapshot. Replacing a backend without moving the data destroys the old namespace and creates a fresh one. It MUST NOT be presented as a move or as an unexpectedly empty namespace.

A move of a secure namespace preserves its secure status. The target receives only the protected representation and MUST refuse the move when it cannot retain that protection.

## 6. Namespaces and authority

### 6.1 Uses and grants

The host creates a namespace and issues handles for it. A handle states the uses it grants.

- **Read** permits reading and enumerating records and taking a snapshot.
- **Change** permits committing a change set, including clearing.
- **Observe** permits reading committed-change history and receiving notification that history may contain work.

Read, change and observe are distinct uses. Observation reveals key names and change timing; it is a separate use. A handle that lacks a use MUST receive a denial for that use.

A caller receives a handle at its composition point. It MUST NOT turn a name into a handle, enumerate the host's namespaces or ask for a current namespace. A display name in a log or settings interface grants nothing. A host MAY revoke a handle; revocation applies to subsequent operations, while changes already committed remain.

Keys are opaque identifiers within one namespace. A separator in a key is part of the caller's chosen key and has no routing or nesting meaning. The SDK MUST NOT interpret a key prefix as permission to reach another namespace.

A host MAY issue several handles for one namespace to different callers. They share one ordered state and one revision space. A holder sees the records its granted uses allow. Distinct namespaces share no state; a handle reveals nothing about the existence, contents, size or change history of another.

Isolation is a boundary between cooperative callers. A holder of host authority, a backend implementation or direct access within the same trusted execution environment can bypass a handle.

### 6.2 Existence, clearing and destruction

A namespace exists before it holds its first record. A valid handle to an existing empty namespace observes an empty result. A namespace without a usable backend binding, a namespace whose backend is unavailable and a denied handle all produce distinct failures. None is an empty namespace.

Clearing is an ordinary atomic change set permitted by a change use. It removes every current record in the namespace, advances the deletion revision of each removed key and, when at least one record was removed, produces one change record. Clearing an already empty namespace succeeds without a change record. Clearing does not remove the namespace's identity or history. A failed clear removes no record.

Destroying a namespace is a host operation. It invalidates every handle and cursor for that namespace and removes its records and SDK-owned history. Destruction does not erase copies already held by a backup, an export, an observer or another backend. Those copies remain under their owner's retention rules.

### 6.3 Enumeration

Enumeration is bounded by one namespace and one committed position. It returns one entry for every visible key at that position. Later commits become visible only in a later enumeration and MUST NOT make an already returned enumeration skip, repeat or move an entry.

The enumeration order MAY support continuation between reads but carries no meaning about creation, use or time. An enumeration that cannot finish reports failure. A partial page MUST NOT be presented as the complete contents. A caller that needs the complete state at one position takes a snapshot.

## 7. Records and commits

### 7.1 Values and absence

A value is opaque to storage. Its encoding, version and meaning belong to its namespace owner. A caller receives the value it committed; storage MUST NOT interpret or coerce it. Mutating a returned value MUST NOT change a stored record. There is no live view or shared mutable value.

One key has at most one current value. Replacing a record replaces the whole value. A never-written or deleted key has no current value. The result for absence MUST distinguish never written from deletion, and is a successful read only when the read itself succeeded. Unavailability, denial or corruption is not absence.

A key that has ever been written has a current state revision, including after deletion. The revision of a deletion records the tombstone and prevents a later write from being confused with the state before deletion. Tombstones MUST NOT appear in ordinary enumeration or a snapshot. Deleting a key that is already absent is a successful no-op: it creates no revision and no change record. A change set whose only mutations are no-op deletes returns no change and consumes no commit sequence. In a change set that also contains effective mutations, a no-op delete contributes no revision and is not recorded as a deletion.

### 7.2 Revisions and conditions

Every successful put produces a new revision for its key. Deleting a key that has a current value produces a new revision. Revisions MUST NOT be reused during the namespace's lifetime, including across restart, history compaction or a backend move. Revisions are compared for equality only. A revision is not a clock; sequence is the order of changes.

A change set MAY state a condition for a key: the key is absent, or its current state revision equals the revision the caller observed. Conditions and mutations are evaluated at one commit point. If any condition fails, no mutation in the set becomes visible and the caller receives a condition failure. Conditions MUST NOT cross a namespace boundary.

A caller that needs to update from an observed state reads the key and its revision, then commits only if that revision is still current. A commit without a condition replaces the current state when it succeeds. Storage MUST NOT choose a winner by wall-clock time, merge values or use revision order as time.

### 7.3 Atomic change sets

A change set is the only mutation operation. It names at most one put or delete for each key and may carry conditions for its keys. It reads no record and runs no caller code. A caller computes from current state before committing and uses conditions for that state.

All mutations in one change set MUST belong to one namespace and become visible at one sequence, or none does. If the backend cannot determine whether a commit took effect, the outcome is unknown. An unknown outcome is neither success nor a known failure. A caller MUST resolve it by reading the resulting state or by a condition in a later attempt. Repeating a write without such a check is not assumed harmless.

### 7.4 Outcomes

| Outcome | Meaning |
| :--- | :--- |
| Committed | Every mutation is durable and visible. The result carries the commit sequence and the resulting revisions. |
| No change | The change set contained no effective mutation. The request succeeded without creating a revision, consuming a commit sequence or producing a change record. |
| Condition failed | At least one condition did not hold at the commit point. No mutation became visible. |
| Not found | A successful read found no current value. Its result distinguishes a never-written key from a deleted state and revision. |
| Too large or capacity exceeded | The record or change set does not fit. No mutation became visible and nothing was truncated. |
| Unavailable | The namespace has no usable backend binding, its secure key is unavailable, or the host has suspended use. No commit was accepted. |
| Denied | The handle lacks the use or the namespace is no longer valid. No operation was performed. |
| Corrupt | Stored data or the protected form of a secure record is invalid. No partial value was returned. |
| Unknown | The backend could not determine whether the commit took effect. The caller resolves it by reading or by a conditional later attempt. |
| History unavailable | The requested history is no longer retained, or the cursor belongs to another namespace or an ended epoch. No records were returned. |

Not every operation can produce every outcome. An operation MUST report the outcome that actually applies and MUST NOT turn one outcome into another. A failed read, list or snapshot is never an empty container.

## 8. Secure storage

### 8.1 Protection

A namespace is marked secure by the host when it is created. Its secure status is not a backend and not a per-operation option. A secure namespace has no unprotected mode and no call-level opt-out.

Before a value or key name enters a backend, change history, log, diagnostic or storage-owned metric, the SDK MUST replace it with a protected form. The protected form MUST reveal alteration, truncation or a wrong key and MUST NOT return plaintext when any such check fails. A failed check reports corruption and returns no partial value.

Protection covers every storage-owned representation: stored records, change history, backups or exports the SDK creates, and storage diagnostics. It does not cover code with host authority or a secure handle, plaintext already returned to a caller, memory inspection, a compromised execution environment, or the fact that a record exists, its approximate size, access count and timing. A backend that withholds a record, deletes it or replaces it with an older validly protected record is not detected by protection itself. Freshness and availability are backend properties. A caller that obtains plaintext MUST protect any copy it makes outside the SDK.

### 8.2 Access, locking and failure

A secure operation needs a valid secure handle and access to the namespace key. The caller MUST NOT supply the long-lived key, choose the protection mechanism or receive a way to bypass protection. The host owns key custody, unlock lifetime and re-authentication policy. The SDK applies protection to every storage-owned representation.

When the key is locked, revoked, missing or otherwise unavailable, every secure operation fails closed. Existing protected data remains intact and MUST NOT be reported as missing, empty or deleted. A secure namespace MUST NOT fall back to unprotected storage or plaintext to complete an operation. A change set whose protection cannot be applied before commit MUST NOT commit.

A lock or key revocation governs operations from that point onward. A commit completed before it remains. Plaintext already returned to a caller is outside the SDK's control. Making the same key available again restores access to the same records and revisions.

### 8.3 Key change, promotion, movement and observation

Changing how the namespace key is held MUST preserve every value and revision. It is a protection change, not a data change: it produces no change record. It MUST NOT leave a committed value lost or partial after an interruption. Losing the key is loss of access, not deletion of stored data; recovery belongs to the host.

A namespace cannot become secure merely by changing its status. Promotion creates a secure namespace, writes the values under protection and destroys the old namespace only after the copied state is committed and verified. Copies of the old unprotected records and history are not erased from places the host does not control.

A change record for a secure namespace is protected as part of that namespace. Reading it requires an observation use with secure access. An ordinary observation handle MUST NOT learn key names or change timing from it. A change record never carries a value. A secure handle that reads after a commit receives plaintext; a caller that holds it MUST protect any copy it makes outside the SDK. A caller without a secure observation grant cannot use storage as a protected-data export.

Moving a secure namespace preserves its secure status. The destination receives only the protected representation. A destination that cannot retain that protection MUST refuse the move.

## 9. Committed changes and observation

### 9.1 The committed-change record

Each committed change set produces exactly one immutable change record in that namespace's history, at the same sequence as the change. The record names the affected keys, whether each was written or deleted, the resulting state revision, or that the whole namespace was cleared. It carries no value and no prior value. A deletion is observable without reading a missing record.

A committed put whose value equals the previous value is still a change: it has a new revision and a change record. A no-op delete, a failed change set and a change set stopped before commit produce no record.

Sequence is the order of commits and records. A reported wall-clock time, if any, is information only. It creates no conflict rule and no order between namespaces.

### 9.2 Cursors, retention and notification

An observer reads records after a cursor. A cursor is opaque, bound to one namespace and one epoch, and may be advanced only to a position the observer has actually seen. Each observer has an independent cursor. One observer's cursor MUST NOT hide records from another.

While history covers an observer's cursor, reading MUST return every record after it in sequence order with no gaps. A repeat after interruption MAY return records already seen. Exactly-once delivery is not promised. The SDK does not know or record whether an observer has processed a record. An observer records a cursor as its own progress only after the work represented by those records is durable where the observer trusts it.

A notification only says that the history may contain work to read. It MAY be repeated, late, combined or dropped. None of these changes the history or the committed state. A slow, absent or failing observer MUST NOT delay, roll back or fail a commit. An observer MAY poll or resume without any live notification.

History is retained for a host-decided bound. A cursor older than retained history produces history unavailable; it MUST NOT produce an empty result or skip to the newest record. An observer then takes a new snapshot and reconciles from it. A cursor from another namespace or an ended epoch is stale in the same way and MUST NOT be reused.

Observation is scoped to the one namespace for which the handle grants it. It MUST NOT be wildcarded across namespaces. A secure namespace requires the observation use to include secure access.

### 9.3 Snapshots and revisions

A snapshot is the complete visible state of a namespace at one sequence together with a cursor at that sequence. Taking a snapshot MUST NOT block commits, and commits made while it is read MUST NOT enter it. Its state and cursor MUST describe the same position. An observer that takes that snapshot and then reads after its cursor sees every later commit in order, subject only to history retention.

A change record identifies the state a commit made current; it does not carry the value. An observer reading after a later commit can find that the current revision differs from the revision named in the record it is about to apply. A different revision means a later record exists in the history. The observer MUST NOT write that newer value for the older record and MUST NOT apply an older deletion to it. It advances to the later record.

History is not an archive of every value. If a key is written several times before an observer reads, the history retains each change record in order, while only the latest value remains current. An observer that needs every intermediate value MUST retain its own versioned copy and commit it with the corresponding change.

## 10. States and outcomes

Each namespace has its own lifecycle. Separate namespaces share no state or ordering. A change set is one request, not a long-lived object; its result is one of the outcomes in section 7.4. An unknown result does not settle by itself. Only a later read or a conditional later attempt establishes whether the change is current.

### 10.1 Namespace binding

| State | What is true | Next |
| :--- | :--- | :--- |
| Active | One backend binding is authoritative and operations are accepted according to the handle. A request can still return unavailable, denied, corrupt or an exceeded limit without changing this state. | Moving, Destroyed. |
| Moving | The host is copying the namespace to another backend. No new operation is accepted. An operation already in progress settles or is abandoned before the copy. One binding is authoritative or none is. | Active on the old binding when the move fails, with the same epoch; Active on the new binding when cutover succeeds, with a new epoch. |
| Destroyed | The namespace is gone. Every handle and cursor for it is invalid. Its records and SDK-owned history are removed. Copies outside the SDK remain under their owner's rules. | None. |

An unbound namespace accepts no operation and reports unavailable; it is not in the Active state. Once a backend binding is authoritative, temporary backend or key unavailability is an operation outcome and does not change the binding state. A host MUST finish or abandon a move before destroying its namespace. A successful move, a failed move and a destruction produce their stated outcomes without leaving the namespace in an intermediate state.

### 10.2 Secure access

| State | What is true | Next |
| :--- | :--- | :--- |
| Available | The caller holds a secure handle and the namespace key is usable. Secure operations can proceed within the granted uses. | Unavailable. |
| Unavailable | The key is locked, revoked, missing or held unavailable by the host. Every secure operation fails closed. Protected data and revisions remain unchanged. | Available when the same key becomes usable for the caller; a revoked grant requires the host to issue access again. |

A commit completed before becoming Unavailable remains committed. Becoming Unavailable does not delete, empty or alter a record. Key change is not a transition to a new data state and produces no change record. Moving a secure namespace keeps it secure.

### 10.3 Observer cursor

| State | What is true | Next |
| :--- | :--- | :--- |
| Current | The cursor belongs to the active epoch and lies within retained history. The observer can read after it and advance it to a position it has seen. | Stale. |
| Stale | The cursor is older than retained history or belongs to another namespace or an ended epoch. Reading after it returns history unavailable. | None for that cursor. A new snapshot supplies a new Current cursor. |

A notification, its absence or a repeated notification does not change whether a cursor is Current or Stale. A moved or destroyed namespace invalidates its old cursors. Taking a snapshot does not move another observer's cursor.

### 10.4 Commit outcomes

A commit that commits is final for that change set. A condition failure or any rejection leaves the prior state visible. An unknown outcome leaves the caller's knowledge unresolved until a read or a conditional later attempt. Successfully committed records remain committed through later failures, lock, move and observer delay. Clearing removes current records but does not end the namespace. Destruction is the only outcome that ends it.
