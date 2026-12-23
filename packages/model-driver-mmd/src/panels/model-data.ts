/**
 * What every MMD panel needs: the model record and the profile it is editing, read from driver storage.
 *
 * A panel reads the driver's own storage directly — that is the contract's arrangement (§11: "a panel never
 * writes AIRI state; it edits the driver's own storage") — and never goes through the provider entry's
 * module-level helpers, so a panel costs no session and no Three.
 *
 * The body is live-first: a panel that opens while another window is mid-drag starts from what is on screen,
 * not from the last commit (P3-D28). The record and the profile name come from storage, because they are not
 * what a slider moves.
 */
import type { HostServices, ModelId, ModelProfileId } from '@proj-airi/stage-renderer-sdk'

import type { MMDProfileBody } from '../profile'
import type { StoredMMD, StoredMMDMotionRecord, StoredMMDProfile } from '../storage'

import { normalizeProfileBody } from '../profile'
import { listMotionRecords, profileBodyLiveKey, readModelRecord, readProfile } from '../storage'

export interface MMDPanelData {
  record?: StoredMMD
  profile?: StoredMMDProfile
  /** The model's custom VMD records, for the motion and prompt panels. */
  custom: StoredMMDMotionRecord[]
  body: MMDProfileBody
}

export async function loadPanelData(
  services: HostServices,
  modelId: ModelId,
  profileId?: ModelProfileId,
): Promise<MMDPanelData> {
  const record = await readModelRecord(services.storage, modelId)
  const profile = profileId
    ? await readProfile(services.storage, modelId, profileId)
    : undefined
  const custom = await listMotionRecords(services.storage, modelId)
  const live = profileId
    ? services.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
    : undefined
  const body = live !== undefined
    ? normalizeProfileBody(live)
    : normalizeProfileBody(profile?.body)
  return { record, profile, custom, body }
}
