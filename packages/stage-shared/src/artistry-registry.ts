/**
 * The artistry driver registry, built the same way on both sides of the IPC boundary.
 *
 * A driver is a module whose default export declares how its vendor is asked for a
 * picture (`artistry-runtime.ts`). The module's *name* is the driver id, so no list of
 * vendors exists anywhere in app code.
 *
 * Both pull the same files lazily and hand the loaded modules to `artistryDrivers`, so the
 * set of vendors cannot differ between the path the settings page shows and the path the
 * main process executes:
 *
 * - renderer: `import.meta.glob('../../../plugins/provider-*\/src/artistry/*.ts')` in
 *   `packages/stage-ui/src/libs/artistry/catalog.ts`, pulled when a surface lists drivers
 *   or a job runs one
 * - Electron main: the same glob, relative to its own file, pulled on the first generation
 */

import type { ArtistryDriverDeclaration } from './artistry-runtime'

/** A driver module's namespace, as Vite's glob hands it over eager or after an `import()`. */
export interface ArtistryDriverModule {
  default?: ArtistryDriverDeclaration
}

/** The id a driver module answers to: its file name, without the extension. */
export function artistryDriverId(modulePath: string): string {
  const name = modulePath.slice(modulePath.lastIndexOf('/') + 1)
  return name.replace(/\.(?:ts|mts|js|mjs)$/, '')
}

/**
 * Build the driver map. Modules without a declaration are skipped, so a shared helper
 * living beside the drivers needs no exclusion list. First registration wins, matching how
 * provider plugins install, so a duplicated vendor name cannot silently swap behaviour.
 */
export function artistryDrivers(
  modules: Record<string, ArtistryDriverModule>,
): Map<string, ArtistryDriverDeclaration> {
  const drivers = new Map<string, ArtistryDriverDeclaration>()

  for (const [path, module] of Object.entries(modules)) {
    const declaration = module.default
    if (!declaration || typeof declaration.job !== 'object' || declaration.job === null)
      continue

    const id = artistryDriverId(path)
    if (drivers.has(id))
      continue
    drivers.set(id, declaration)
  }

  return drivers
}
