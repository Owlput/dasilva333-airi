/**
 * The artistry drivers this build ships, discovered from the provider plugin packages.
 *
 * A driver's id is its module name, so nothing here — and nothing downstream — lists
 * vendors. The renderer uses this map for the settings UI and the browser execution path;
 * the Electron main process globs the same files and runs the same declarations.
 */

import type { ArtistryDriverDeclaration, ArtistryDriverModule } from '@proj-airi/stage-shared'

import { artistryDrivers } from '@proj-airi/stage-shared'

// NOTICE: the relative path leaves this package for the plugin packages, the way the
// renderer entry installs provider plugins (`apps/stage-web/src/main.ts`). Drivers are
// source TypeScript bundled with the app, not published packages.
const drivers = artistryDrivers(
  import.meta.glob('../../../../../plugins/provider-*/src/artistry/*.ts', { eager: true }) as Record<string, ArtistryDriverModule>,
)

/** One driver with the id it is addressed by. */
export type ListedArtistryDriver = { id: string } & ArtistryDriverDeclaration

/** Every driver, in a stable order for the settings page. */
export function listArtistryDrivers(): ListedArtistryDriver[] {
  return [...drivers.entries()]
    .map(([id, declaration]) => ({ id, ...declaration }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

/** One driver, or `undefined` when the user picked something this build does not ship. */
export function getArtistryDriver(id: string): ArtistryDriverDeclaration | undefined {
  if (!id)
    return undefined
  return drivers.get(id)
}
