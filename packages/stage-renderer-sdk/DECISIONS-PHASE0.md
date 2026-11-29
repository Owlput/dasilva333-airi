# Phase 0 decisions — contract `0.1`

The contract choices made while closing C1–C23, and the choices made about how the phase was executed. Companion to
[`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) §2–§3; the normative text is
[`docs/rfcs/0002-model-driver-contract.md`](../../docs/rfcs/0002-model-driver-contract.md), and every entry below is
visible as a comment at the shape it produced. Ids are citation keys, never renumbered.

| # | Decision |
| :--- | :--- |
| P0-D1 | The baseline commit is waived |
| P0-D2 | New modules rather than growing the old ones |
| P0-D3 | The declaration names only the manager, and `null` is an answer |
| P0-D4 | `registerMount` is the only way to create a mount |
| P0-D5 | The envelope has no `mountId`; the ack does |
| P0-D6 | Acceptance is a receipt, not an ack |
| P0-D7 | One withdrawal request type, two bounds |
| P0-D8 | The readiness table is data |
| P0-D9 | A prompt is a pair with four states |
| P0-D10 | `migrate` and `restoreLegacy` share one capability |
| P0-D11 | `confirmImport` settles per entry and carries the input |
| P0-D12 | The reference gate is the host's |
| P0-D13 | The binding-to-reason precedence is fixed |
| P0-D14 | `invalid-entrypoint` is a failure code |
| P0-D15 | `effect` replaced `vfx`, except in ACT tokens |
| P0-D16 | "Beyond load" is a type |
| P0-D17 | The target is required and names one driver |
| P0-D18 | Validators are hand-written |

Withdrawn, both process records with no rule in them: P0-D19 (a catalog note) and P0-D20 (the RFC amendment's layout).

## P0-D1 — the baseline commit is waived

- P0.0's separate `0.0.3` baseline commit was never made; the RFC amendment shares Phase 0's commit.
- Reconstructing the baseline would rewrite a commit that already exists, for no diagnostic gain.
- What is lost is the diff from the tree the plan was approved against; the C-table and this file are that record.

## P0-D2 — new modules rather than growing the old ones

- `registry.ts`, `migration.ts`, `validate.ts` and `compatibility.ts` are separate modules.
- `lifecycle.ts` and `components.ts` keep their jobs and did not grow.
- `RegistryHandle` is not a runtime member, so a manager cannot call one directly.

## P0-D3 — the declaration names only the manager, and `null` is an answer

- `ModelDriverEntryPoints` is `{ manager }`.
- `resolveEntrypoint` answers `{ specifier } | null` per kind.
- `validateManifest` refuses a declaration that names renderer modules.
- `null` means "this driver ships no such entry"; an absent field would invite a host default.

## P0-D4 — `registerMount` is the only way to create a mount

- `HostRegistryClient.registerMount` answers the registry-issued `mountId`.
- `ModelDriverMountRegistry` keeps `update`, `unregister`, `list`, `findBy` and `onChanged`, and no `register`.
- A renderer cannot construct a mount id.

## P0-D5 — the envelope has no `mountId`; the ack does

- `CueEnvelope.target` is required and names one driver, plus optional surface and purpose.
- `CueAck.mountId` is the only remaining mount identity, and it is not an address.
- A cue cannot be addressed to one specific mount.

## P0-D6 — acceptance is a receipt, not an ack

- `send` resolves to `{ nonce, settled: Promise<ContractResult<CueAck>> }`.
- The nonce is the only correlation value; `requestId` is gone.

## P0-D7 — one withdrawal request type, two bounds

- `CueWithdrawalRequest` names either `nonces` or `address`, exactly one, plus one driver.
- `pop` and `pop-all` must use `address`.
- `CUE_WITHDRAWAL_LIMITS` is 64 nonces per request and 256 report entries, in the contract.

## P0-D8 — the readiness table is data

- `READINESS_TRANSITIONS` is a frozen record of legal successors.
- `isReady` is true for `ready-for-model` and `model-loaded` only.
- A self transition is legal, because a re-emit says nothing new.
- `model-loaded → loading-model` is legal, so a swap does not flash an empty stage; `mount-error → model-error` is not.

## P0-D9 — a prompt is a pair with four states

- A publication is one value — `text`, `tokens`, `version`, `publishedAt` — keyed by driver, model and profile.
- A snapshot is the same value without the driver id, and is what a card stores.
- The four states are `none`, `published` (including empty), `missing` (a fault) and `stale`.
- Only `version` decides newer; `publishedAt` is never compared.
- Equal versions with different content are a conflict, not a newer publication.

## P0-D10 — `migrate` and `restoreLegacy` share one capability

- Both are runtime members, covered by `capabilities.migration`.
- A driver advertised as migratable must serve a revert; one flag cannot be half-true.

## P0-D11 — `confirmImport` settles per entry and carries the input

- `confirmImport` takes optional `input` and answers one `{ selection, result }` per selection, in order.
- A commit with no bytes is legitimate for a retry, a restore or a by-reference migration.
- No migration path sets `overwrite`.

## P0-D12 — the reference gate is the host's

- `model-referenced` and `profile-referenced` are failure codes carrying `references: HostReferenceEvidence[]`.
- The gate runs before `remove`, `removeProfile` and `purge`.
- A driver never learns about cards, so it never invents a policy about them.

## P0-D13 — the binding-to-reason precedence is fixed

- `classifyBindingAvailability` orders driver, reported failure, model record, then profile record.
- The outer explanation wins because it is the more actionable one.
- `profile-missing` is the one error; a lost model is normal.
- An unasked record fact is `undefined`, never `false` (P3-D34).

## P0-D14 — `invalid-entrypoint` is a failure code

- An unknown specifier is `invalid-entrypoint` with a readable reason.
- An adapter never substitutes a default entry.

## P0-D15 — `effect` replaced `vfx`, except in ACT tokens

- `ModelCapabilityKind.EFFECT`, `CueKind.EFFECT`, `EffectCue` and `ResetScope.EFFECT`.
- `ActTokenKind.VFX` keeps its spelling, because tokens live inside character cards.

## P0-D16 — "beyond load" is a type

- `OptionalCueKind` excludes `LOAD`, and `capabilities.cues` is `OptionalCueKind[]`.
- `assertCapabilityCompleteness` rejects `load` as a second check.

## P0-D17 — the target is required and names one driver

- `target` is required; `modelDriverId` is required; `surface` and `purpose` are optional AND-filters.
- There is no broadcast transaction; fan-out happens inside one driver, in the manager.

## P0-D18 — validators are hand-written

- `validate.ts` uses local guards, not a schema library.
- The package's only dependencies are `vue` (types) and `vitest`.
- A library would be inherited by every consumer, including a third-party driver's toolchain.
- The exhaustive-enum suites force a test update when a member is added.
