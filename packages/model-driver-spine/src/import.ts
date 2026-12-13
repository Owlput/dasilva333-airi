/**
 * The Spine import entry (`ModelDriverEntryKind.IMPORT`, RFC 0002 §5.3).
 *
 * The driver's half of the host's model-import panel, addressed exactly like the mount, panels and picker.
 * Not a second import implementation: `probeSpineFile` owns the archive listing and the per-entry settlement;
 * this entry adds only the post-commit prompt publication, so a model imported from the host panel is spoken
 * about immediately whichever surface the user arrived from. `probe` writes nothing.
 */
import type {
  ContractResult,
  ModelImportEntry,
  ModelImportEntryOptions,
  ModelProbeInput,
  ModelProbeResult,
} from '@proj-airi/stage-renderer-sdk'

import { probeSpineFile } from './import-probe'
import { SPINE_DRIVER_ID } from './manifest'
import { publishPromptsForCommittedModels } from './prompt'
import { spineSession } from './session'

export function createImportEntry(options: ModelImportEntryOptions): ModelImportEntry {
  const services = options.services

  return {
    async probe(input: ModelProbeInput): Promise<ContractResult<ModelProbeResult>> {
      const probed = await probeSpineFile({
        input,
        storage: services.storage,
        driverId: SPINE_DRIVER_ID,
        notify: () => spineSession.notifyModelsChanged(),
      })
      if (!probed.ok)
        return probed

      const commit = probed.value.confirmImport
      return {
        ok: true,
        value: {
          ...probed.value,
          confirmImport: async (confirm) => {
            const committed = await commit(confirm)
            if (committed.ok) {
              await publishPromptsForCommittedModels(
                services,
                committed.value.entries.filter(entry => entry.result.ok).map(entry => entry.selection.modelId),
              )
            }
            return committed
          },
        },
      }
    },
  }
}
