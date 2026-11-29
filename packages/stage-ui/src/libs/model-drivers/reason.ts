/**
 * The two directions of AIRI's unavailable-reason vocabulary.
 *
 * `UnavailableModelReason` is AIRI's own and more than one view renders it (`AiriModelPicker`'s banner,
 * `UnavailableModelView`'s copy), so the translation key is built in one place: a new reason on the contract then
 * fails the `reason.test.ts` case that walks the enum, instead of silently rendering an enum value into the user's
 * language.
 *
 * The other direction classifies what a mount reported. Since P3-D34 the driver's own `LOAD` is the authority on
 * whether it holds the model and the profile, so this mapping is where a refusal becomes a §5.6 verdict. It is
 * deliberately narrow: only a *refusal* — the driver saying "I do not have this id" — becomes the verdict. A
 * transport error (a deadline, a closed window) leaves the mount on screen with its own failure banner, because
 * unmounting on every hiccup would abort a load that may still be arriving.
 */
import type { ContractFailure, UnavailableModelReason } from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode, UnavailableModelReason as Reason } from '@proj-airi/stage-renderer-sdk'

/** Every reason label lives under the model-driver settings surface, next to the views that show them. */
const PREFIX = 'settings.pages.models.model-drivers.reason'

export function unavailableReasonKey(reason: UnavailableModelReason): string {
  return `${PREFIX}.${reason}`
}

/**
 * The §5.6 reason a mount's failure reports, or `undefined` when it reports none.
 *
 * `ASSET_MISSING` is the driver answering "no such model", which is row 5 and is not an error; `PROFILE_MISSING`
 * is the same answer for a profile the model does not have, which is row 7 and is. Everything else is the mount
 * breaking, not a binding that has come apart, so it stays a runtime failure on the mount itself.
 */
export function unavailableReasonForFailure(failure: ContractFailure): UnavailableModelReason | undefined {
  switch (failure.code) {
    case ContractFailureCode.ASSET_MISSING:
      return Reason.MODEL_MISSING
    case ContractFailureCode.PROFILE_MISSING:
      return Reason.PROFILE_MISSING
    default:
      return undefined
  }
}
