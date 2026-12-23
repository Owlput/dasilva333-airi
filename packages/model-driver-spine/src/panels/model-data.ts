/**
 * What every Spine panel needs: the model record and the profile it is editing, read from driver storage.
 *
 * A panel reads the driver's own storage directly (§11: "a panel never writes AIRI state; it edits the
 * driver's own storage") and never goes through the provider entry's helpers, so a panel costs no session and
 * no runtime import. The body is live-first: a panel that opens while another window is mid-drag starts from
 * what is on screen, not from the last commit (P3-D28).
 */
import type { HostServices, ModelId, ModelProfileId } from '@proj-airi/stage-renderer-sdk'

import type { SpineProfileBody } from '../profile'
import type { StoredSpine, StoredSpineProfile } from '../storage'

import { normalizeProfileBody } from '../profile'
import { profileBodyLiveKey, readModelRecord, readProfile } from '../storage'

export interface SpinePanelData {
  record?: StoredSpine
  profile?: StoredSpineProfile
  body: SpineProfileBody
}

export async function loadPanelData(
  services: HostServices,
  modelId: ModelId,
  profileId?: ModelProfileId,
): Promise<SpinePanelData> {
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
