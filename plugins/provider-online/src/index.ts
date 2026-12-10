/**
 * Online provider definitions, one directory per vendor.
 *
 * A definition is data, not a client in the app: an id, its tasks, the zod schema its
 * config form is drawn from, a factory that builds the vendor's provider from that
 * config, and the validators that ask the service whether the config works. They live
 * here rather than in the application so a settings page, an automation loop or a test
 * reads the same table, and so the app is left holding state and screens instead of
 * forty vendor clients.
 *
 * The things a definition cannot know on its own — the active UI session, how to renew
 * a rejected credential, and which credential the app already holds for another vendor —
 * are injected by the app (`./runtime`).
 */

// Side-effect imports: each vendor registers itself with `defineProvider`, so the
// catalogue is complete once this module has been evaluated.
export * from './providers'
export * from './runtime'
export * from './tool-schema'
export * from './types'

export * from './validators'
