/**
 * Contract compatibility (RFC §6.2, C14):
 *   - a patch difference is compatible, in either direction;
 *   - below 1.0 the minor must match exactly;
 *   - from 1.0 the major must match, and an older (or equal) minor is accepted;
 *   - a pre-1.0 revision and a 1.0+ one never pair.
 *
 * Refusals carry a readable reason because they are shown to the user.
 */
import type { ContractFailure, ContractResult, ModelDriverContractVersion } from './contract/shared'

import { ContractFailureCode, MODEL_DRIVER_CONTRACT_VERSION } from './contract/shared'

/** `major.minor.patch`, for messages a person reads. */
export function formatContractVersion(version: ModelDriverContractVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`
}

/**
 * Whether the host can speak to a driver that declares `declared`, answered with the declared revision.
 * `host` exists so the predicate is testable; production leaves it out.
 */
export function isContractCompatible(
  declared: ModelDriverContractVersion,
  host: ModelDriverContractVersion = MODEL_DRIVER_CONTRACT_VERSION,
): ContractResult<ModelDriverContractVersion> {
  const declaredText = formatContractVersion(declared)
  const hostText = formatContractVersion(host)

  // Patch never decides: neither branch below reads it.

  if (declared.major < 1 && host.major < 1) {
    if (declared.minor === host.minor)
      return { ok: true, value: declared }

    return {
      ok: false,
      error: contractMismatch(
        `Contract ${declaredText} is not compatible with this build (${hostText}): below 1.0 the minor version must match exactly. `
        + 'A 0.x driver was built against a draft of the contract and must be rebuilt against the published shape.',
      ),
    }
  }

  if (declared.major >= 1 && host.major >= 1) {
    if (declared.major === host.major && declared.minor <= host.minor)
      return { ok: true, value: declared }

    if (declared.major === host.major) {
      return {
        ok: false,
        error: contractMismatch(
          `Contract ${declaredText} is newer than this build (${hostText}) and uses a minor revision this build does not know. `
          + 'Update AIRI, or install a driver built against a minor revision this build ships.',
        ),
      }
    }

    return {
      ok: false,
      error: contractMismatch(
        `Contract ${declaredText} is not compatible with this build (${hostText}): from 1.0 the major version must match.`,
      ),
    }
  }

  // One side is pre-1.0 and the other is not: there is no crossing rule, and inventing one would
  // mean guessing whether a draft field survived into the published shape.
  return {
    ok: false,
    error: contractMismatch(
      `Contract ${declaredText} is not compatible with this build (${hostText}): a pre-1.0 revision cannot be paired with a 1.0-or-later one.`,
    ),
  }
}

function contractMismatch(message: string): ContractFailure {
  return { code: ContractFailureCode.CONTRACT_VERSION_MISMATCH, message }
}
