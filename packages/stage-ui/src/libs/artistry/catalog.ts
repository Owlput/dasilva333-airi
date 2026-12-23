/**
 * The artistry drivers this build ships, pulled from the provider plugin packages.
 *
 * A driver's id is its module name, so nothing here — and nothing downstream — lists
 * vendors. The renderer uses this map for the settings UI and the browser execution path;
 * the Electron main globs the same files and runs the same declarations.
 *
 * The glob is lazy: boot carries no driver code. The first surface that lists drivers
 * (settings, onboarding) or the first job that runs one pulls the modules, and the
 * reactive map fills in while the page is open — the same catalogue-by-pulling shape as
 * the provider plugins in `libs/inference/catalogue.ts`.
 */

import type { ArtistryDriverDeclaration, ArtistryDriverModule, ArtistryJobSettings } from '@proj-airi/stage-shared'

import { artistryDrivers } from '@proj-airi/stage-shared'
import { shallowReactive, shallowRef } from 'vue'

// NOTICE: the relative path leaves this package for the plugin packages, the way the
// renderer entry pulls provider plugins (`apps/stage-web/src/main.ts`). Drivers are
// source TypeScript bundled with the app, not published packages. Without `eager`,
// registering this glob evaluates nothing: each path is an `import()` waiting to be asked.
const loaders = import.meta.glob('../../../../../plugins/provider-*/src/artistry/*.ts') as Record<string, () => Promise<ArtistryDriverModule>>

// A reactive Map so the sync readers below stay sync and surfaces still update: every
// `listArtistryDrivers()` computed tracks it, and the pull writes into it when it lands.
const drivers = shallowReactive(new Map<string, ArtistryDriverDeclaration>())

const loaded = shallowRef(false)
const failedPaths = shallowRef<string[]>([])
let inFlight: Promise<void> | undefined

/** Every driver, in a stable order for the settings page. Empty until the pull lands. */
export function listArtistryDrivers(): ListedArtistryDriver[] {
  return [
    ...drivers.entries(),
  ]
    .map(([id, declaration]) => ({ id, ...declaration }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

/** One driver, or `undefined` when the user picked something this build does not ship. */
export function getArtistryDriver(id: string): ArtistryDriverDeclaration | undefined {
  if (!id)
    return undefined
  return drivers.get(id)
}

/** One driver with the id it is addressed by. */
export type ListedArtistryDriver = { id: string } & ArtistryDriverDeclaration

/** True once the pull has finished, whatever the modules answered. */
export function isArtistryDriverCatalogueLoaded(): boolean {
  return loaded.value
}

/** Module paths that failed to load in the last pull; empty before a pull. */
export function failedArtistryDriverModules(): string[] {
  return failedPaths.value
}

/**
 * Pull the driver modules and fill the map. The first call does the work; every later
 * call waits on the same promise. One module failing to load does not empty the list —
 * the survivors are adopted and the path is reported.
 */
export function ensureArtistryDriversLoaded(): Promise<void> {
  if (loaded.value)
    return Promise.resolve()
  if (inFlight)
    return inFlight

  const entries = Object.entries(loaders).sort(([left], [right]) => left.localeCompare(right))

  inFlight = (async () => {
    const results = await Promise.allSettled(entries.map(([, load]) => load()))

    const modules: Record<string, ArtistryDriverModule> = {}
    const failed: string[] = []
    results.forEach((result, index) => {
      const [path] = entries[index]
      if (result.status === 'fulfilled' && result.value)
        modules[path] = result.value
      else
        failed.push(path)
    })

    if (failed.length > 0) {
      console.warn(
        `[artistry-catalogue] ${failed.length} driver module(s) failed to load:`,
        failed.join(', '),
      )
    }

    const next = artistryDrivers(modules)
    drivers.clear()
    for (const [id, declaration] of next)
      drivers.set(id, declaration)

    failedPaths.value = failed
    loaded.value = true
    inFlight = undefined
  })()

  return inFlight
}

/** Pull the drivers if this build ships any. Nothing to await for a bare test bundle. */
export function pullArtistryDriversIfRegistered(): Promise<void> {
  if (Object.keys(loaders).length === 0)
    return Promise.resolve()
  return ensureArtistryDriversLoaded()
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
