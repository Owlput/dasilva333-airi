/**
 * The things an online vendor definition needs from the application it runs in.
 *
 * A definition is data plus a client factory, and it belongs to a package that must
 * not import the app — yet some vendors genuinely need app state: Cloudflare's OAuth
 * access token expires mid-session, OpenCode Go stamps requests with the active chat
 * session, and Google's speech vendor runs on the same key its chat vendor already
 * holds. Those were dynamic imports into Pinia stores, which both inverted the
 * dependency and made the definition untestable outside a running app.
 *
 * So the app fills this once, at the same binding site that registers providers, and
 * a definition asks. Nothing here is required: an app that supplies none still runs
 * every vendor, with a fallback session id and no transparent refresh.
 */

import type { StorageHandle } from '@proj-airi/storage-sdk/types'

/** What the app supplies. Every member is optional; absent means "not available here". */
export interface ProviderOnlineRuntime {
  /**
   * A stable id for the current UI session.
   *
   * OpenCode Go sends it as a header so the service can bind a conversation to the
   * session the user is looking at. Absent answers a fixed id.
   */
  sessionId?: () => string | undefined
  /**
   * Try to renew a credential the service just rejected, answering the value to retry
   * with — or `undefined` when there is nothing to renew.
   *
   * The app owns the tokens and the stored config, so it is the app that persists the
   * new value; this hook only answers what the retry should carry. A definition that
   * gets `undefined` returns the 401 to its caller unchanged.
   */
  refreshCredential?: (providerId: string) => Promise<string | undefined>
  /**
   * A credential the app already holds for *another* provider, answering `undefined`
   * when that provider has none configured.
   *
   * Google AI Studio issues one key for both the chat and the speech API, so the speech
   * vendor accepts the chat vendor's key rather than asking the user to paste it twice.
   * Which providers share a key, and where the app keeps credentials, is app knowledge —
   * a definition may only ask, never reach into a storage of its own choosing.
   */
  sharedCredential?: (providerId: string) => Promise<string | undefined> | string | undefined
  /**
   * The secure handle granted by the storage SDK handoff. Undefined when the
   * host did not grant secure storage; definitions then have no secure state.
   */
  secureStorage?: StorageHandle
}

let runtime: ProviderOnlineRuntime = {}

/** Install the app's half. Merges, so a later call can fill one member without erasing the other. */
export function configureProviderOnline(next: ProviderOnlineRuntime): void {
  runtime = {
    ...runtime,
    ...next,
  }
}

/** What a definition reads. Never cached by a caller: the app may configure it late. */
export function getProviderOnlineRuntime(): ProviderOnlineRuntime {
  return runtime
}
