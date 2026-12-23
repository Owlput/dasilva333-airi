/**
 * The test's handle on the host as data: built from the store, catalogue and translator
 * the app itself hands a page.
 */
import type { useProvidersStore } from '@proj-airi/stage-ui/stores/providers'
import type { ProviderDefinition } from '@proj-airi/stage-ui/stores/providers/definition'

import { errorMessageFrom } from '@moeru/std'
import { listModelStores } from '@proj-airi/inference-sdk/cache-registry'

/** One drawn field, as the declaration describes it. */
export interface HarnessField {
  key: string
  control: string
  labelKey: string
  section: 'basic' | 'advanced'
  hidden: boolean
  optionCount: number
}

/** One provider, as the catalogue describes it. */
export interface HarnessProvider {
  id: string
  /** The settings category the store files this provider under; also its route. */
  category: string
  tasks: string[]
  fields: HarnessField[]
}

export interface HarnessApi {
  ready: boolean
  /** Every provider id the composed catalogue ships. */
  providers: HarnessProvider[]
  /** i18n keys that resolved to nothing while the page rendered. */
  missingKeys: string[]
  /** Uncaught errors and unhandled rejections. */
  errors: string[]
  /** Console warnings, Vue's own included. */
  warnings: string[]
  /** The persisted options of one instance, read back out of the store. */
  optionsOf: (providerId: string, instanceId?: string) => Record<string, unknown>
  /** The model list the store holds for one provider. */
  modelsOf: (providerId: string) => { id: string, name?: string }[]
  /** What `isProviderConfigured` answers for an id, as the page reads it. */
  isConfigured: (providerId: string) => boolean
  /** Every model cache store this build registered, by id. */
  cacheStores: () => string[]
  /** The providers each store declares, as the panel reads them to draw its links. */
  cacheProviders: () => Record<string, string[]>
  /** The translator the page uses, so a test can name the text it expects. */
  translate: (key: string) => string
}

type ProvidersStore = ReturnType<typeof useProvidersStore>

/** Where the page's own complaints are collected. */
export interface HarnessLog {
  errors: string[]
  warnings: string[]
}

/**
 * Keep console output rather than only printing it: missing i18n keys, unresolved
 * components and failed requests surface here first.
 */
export function captureConsole(log: HarnessLog): void {
  for (const level of ['warn', 'error'] as const) {
    // Replace the console being captured.
    // eslint-disable-next-line no-console
    const original = console[level].bind(console)
    // eslint-disable-next-line no-console
    console[level] = (...args: unknown[]) => {
      const line = args.map(arg => typeof arg === 'string'
        ? arg
        : (errorMessageFrom(arg) ?? (String(arg)))).join(' ')
      ;(level === 'warn'
        ? log.warnings
        : log.errors).push(line)
      original(...args)
    }
  }

  window.addEventListener('error', event => log.errors.push(String(event.message)))
  window.addEventListener('unhandledrejection', event => log.errors.push(String(event.reason)))
}

function describe(store: ProvidersStore, definition: ProviderDefinition): HarnessProvider {
  const declared = Object.entries(definition.fields ?? {}) as [string, {
    control: string
    labelKey: string
    section?: 'basic' | 'advanced'
    hidden?: boolean
    options?: unknown[]
  }][]

  return {
    id: definition.id,
    category: store.getProviderMetadata(definition.id)?.category ?? 'chat',
    tasks: definition.tasks ?? [],
    fields: declared.map(([key, spec]) => ({
      key,
      control: spec.control,
      labelKey: spec.labelKey,
      section: spec.section ?? 'basic',
      hidden: !!spec.hidden,
      optionCount: spec.options?.length ?? 0,
    })),
  }
}

export function createHarness(options: {
  store: ProvidersStore
  definitions: ProviderDefinition[]
  log: HarnessLog
  translate: (key: string) => string
}): HarnessApi {
  const { store, definitions, log, translate } = options

  return {
    ready: false,
    providers: definitions.map(definition => describe(store, definition)),
    /**
     * Every key vue-i18n announced it could not find. Read from its warnings rather than
     * its `missing` hook, which misses keys under an existing parent.
     */
    get missingKeys() {
      return log.warnings
        .map(line => /Not found '([^']+)' key/.exec(line)?.[1])
        .filter((key): key is string => Boolean(key))
    },
    errors: log.errors,
    warnings: log.warnings,
    optionsOf: (id, instanceId) => JSON.parse(JSON.stringify(store.getProviderInstanceConfig(id, instanceId).options)),
    modelsOf: id => (store.getModelsForProvider(id) ?? []).map(model => ({ id: model.id, name: model.name })),
    isConfigured: id => store.isProviderConfigured(id),
    // Read from the same registry the panel draws from, so a store that stops being
    // registered fails the scenario instead of quietly disappearing from it.
    cacheStores: () => listModelStores().map(entry => entry.id),
    // Same inversion the panel does: a scope's owners are the providers naming it.
    cacheProviders: () => {
      const declared = new Map<string, string[]>()
      for (const definition of definitions) {
        const storeId = definition.cache?.store
        if (!storeId)
          continue
        declared.set(storeId, [
          ...(declared.get(storeId) ?? []),
          definition.id,
        ])
      }
      return Object.fromEntries(listModelStores().map(entry => [entry.id, declared.get(entry.id) ?? []]))
    },
    translate,
  }
}
