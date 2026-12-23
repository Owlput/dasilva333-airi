/**
 * Per-driver artistry settings.
 *
 * One record, keyed by driver id, holding whatever a driver's own `fields` describe. The
 * app never learns a vendor's setting names: `getArtistryDriver(id).fields` is both the
 * form and the schema, and a driver reads the values back from this record.
 */

import type { ArtistryJobSettings } from '@proj-airi/stage-shared'

import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { defineStore } from 'pinia'

import { getArtistryDriver } from '../../libs/artistry/catalog'

export const useArtistryProviderSettingsStore = defineStore('artistry-provider-settings', () => {
  const all = useLocalStorageManualReset<Record<string, ArtistryJobSettings>>('artistry-provider-settings', {})

  /** Saved values for one driver, with its declared defaults filled in. */
  function get(driverId: string): ArtistryJobSettings {
    const driver = getArtistryDriver(driverId)
    const declared: ArtistryJobSettings = {}
    for (const field of driver?.fields ?? []) {
      if (field.default !== undefined)
        declared[field.key] = field.default
    }
    return {
      ...declared,
      ...(all.value[driverId] ?? {}),
    }
  }

  /** Store the values a form collected. Blank values are kept: they are a real answer. */
  function patch(driverId: string, values: ArtistryJobSettings): void {
    if (!driverId)
      return
    all.value = {
      ...all.value,
      [driverId]: {
        ...(all.value[driverId] ?? {}),
        ...values,
      },
    }
  }

  /** Forget one driver's values, falling back to what the driver declares. */
  function reset(driverId: string): void {
    const { [driverId]: _removed, ...rest } = all.value
    all.value = rest
  }

  function resetAll(): void {
    all.reset()
  }

  return { all, get, patch, reset, resetAll }
})
