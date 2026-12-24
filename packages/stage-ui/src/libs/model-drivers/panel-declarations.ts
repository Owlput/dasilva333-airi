import type {
  ContractResult,
  EntrypointRequest,
  ModelDriverId,
  ModelDriverPanelDeclaration,
} from '@proj-airi/stage-renderer-sdk'
import type { DriverPanelsModule } from '@proj-airi/stage-renderer-sdk/host'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode, ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

export type DriverEntryLoader = (request: EntrypointRequest) => Promise<ContractResult<unknown | null>>

function invalidEntrypoint(message: string): { ok: false, error: { code: ContractFailureCode, message: string } } {
  return { ok: false, error: { code: ContractFailureCode.INVALID_ENTRYPOINT, message } }
}

/**
 * Read the panel declarations from the module the manager named for the `panels` entry.
 *
 * The adapter only resolves and imports the entry module; the panel host owns the module's
 * declaration shape. A constant list or a lazy function is valid, while neither is a declaration bug.
 */
export async function loadPanelDeclarations(
  loadEntryModule: DriverEntryLoader,
  driverId: ModelDriverId,
): Promise<ContractResult<ModelDriverPanelDeclaration[]>> {
  const loaded = await loadEntryModule({ driverId, kind: ModelDriverEntryKind.PANELS })
  if (!loaded.ok)
    return loaded
  if (loaded.value === null)
    return { ok: true, value: [] }

  const module = loaded.value as DriverPanelsModule
  try {
    const declarations = 'declarations' in module
      ? await module.declarations()
      : module.default
    if (!Array.isArray(declarations))
      return invalidEntrypoint('The panels module did not resolve a declaration list')
    return { ok: true, value: declarations }
  }
  catch (error) {
    return invalidEntrypoint(`The panels module failed to resolve its declarations: ${errorMessageFrom(error) ?? (String(error))}`)
  }
}
