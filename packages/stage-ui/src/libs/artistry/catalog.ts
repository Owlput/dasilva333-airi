/**
 * The artistry drivers this build ships, discovered from the provider plugin packages.
 *
 * A driver's id is its module name, so nothing here — and nothing downstream — lists
 * vendors. The renderer uses this map for the settings UI and the browser execution path;
 * the Electron main process globs the same files and runs the same declarations.
 */

import type { ArtistryDriverDeclaration, ArtistryDriverModule, ArtistryJobSettings } from '@proj-airi/stage-shared'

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

/**
 * The required fields a driver still needs before it can render, as their labels.
 *
 * "Is it configured?" has exactly one answer, and it belongs to the declaration: a provider
 * that needs nothing declares no required field and is ready the moment it is chosen. Every
 * surface — the faculty matrix, the wizard, the hack panels — asks here instead of knowing
 * which vendor wants an API key and which wants a server address.
 */
export function missingArtistryFields(
  driver: ArtistryDriverDeclaration | undefined,
  settings: ArtistryJobSettings = {},
): string[] {
  return (driver?.fields ?? [])
    .filter(field => field.required)
    .filter(field => !String(settings[field.key] ?? '').trim())
    .map(field => field.label)
}

/** Whether the driver with this id has everything its declaration asks for. */
export function isArtistryDriverConfigured(id: string, settings: ArtistryJobSettings = {}): boolean {
  const driver = getArtistryDriver(id)
  return Boolean(driver) && missingArtistryFields(driver, settings).length === 0
}
