/**
 * What every Live2D panel needs: the model record and the profile it is editing, read from driver storage.
 *
 * A panel reads the driver's own storage directly — that is the contract's arrangement (§11: "a panel never writes
 * AIRI state; it edits the driver's own storage") — and never goes through the provider entry's module-level
 * helpers, so a panel costs no session and no Pixi.
 *
 * The body is live-first: a panel that opens while another window is mid-drag starts from what is on screen, not
 * from the last commit (P3-D28). The record and the profile name come from storage, because they are not what a
 * slider moves.
 */
import type { HostServices, ModelId, ModelProfileId } from '@proj-airi/stage-renderer-sdk'

import type { Live2DProfileBody } from '../profile'
import type { StoredLive2DModel, StoredLive2DProfile } from '../storage'

import { normalizeProfileBody } from '../profile'
import { profileBodyLiveKey, readModelRecord, readProfile } from '../storage'

export interface Live2DPanelData {
  record?: StoredLive2DModel
  profile?: StoredLive2DProfile
  body: Live2DProfileBody
}

export async function loadPanelData(
  services: HostServices,
  modelId: ModelId,
  profileId?: ModelProfileId,
): Promise<Live2DPanelData> {
  const record = await readModelRecord(services.storage, modelId)
  const profile = profileId
    ? await readProfile(services.storage, modelId, profileId)
    : undefined
  const live = profileId
    ? services.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
    : undefined
  const body = live !== undefined
    ? normalizeProfileBody(live)
    : normalizeProfileBody(profile?.body)
  return { record, profile, body }
}
