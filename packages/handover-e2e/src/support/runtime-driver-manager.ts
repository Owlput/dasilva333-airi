import type { ModelDriverManager } from '@proj-airi/stage-renderer-sdk'

import { ModelDriverEntryKind } from '@proj-airi/stage-renderer-sdk'

/**
 * Name the renderer half of a runtime driver by URL, relative to this manager
 * module. The desktop main process resolves it through the airi-plugin relay;
 * the host remains free to answer kinds it knows specially.
 */
export function wrapRuntimeDriverManager(
  manager: ModelDriverManager,
  paths: { bundle: string, picker: string },
): ModelDriverManager {
  return {
    ...manager,
    async resolveEntrypoint(request) {
      if (request.kind === ModelDriverEntryKind.PICKER)
        return { ok: true, value: { specifier: paths.picker } }

      if (
        request.kind === ModelDriverEntryKind.PROVIDER
        || request.kind === ModelDriverEntryKind.MOUNT
        || request.kind === ModelDriverEntryKind.PANELS
        || request.kind === ModelDriverEntryKind.IMPORT
      ) {
        return { ok: true, value: { specifier: paths.bundle } }
      }

      return await manager.resolveEntrypoint(request)
    },
  }
}
