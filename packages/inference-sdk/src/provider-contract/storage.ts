/**
 * The storage one provider gets from its host.
 *
 * A provider keeps its own state — profiles today — and the host hands it somewhere
 * to put that state, already scoped: the keys are the provider's, the namespace is
 * not. Two providers therefore cannot read, list or delete each other's values, and
 * neither can name another's key, because the prefix is applied outside this
 * interface. Isolation is a property of the *port*, not of a naming convention a
 * provider is asked to respect.
 *
 * This is the whole of what a host owes a provider for its configuration: identity
 * (which provider is asking), content (the values), schema and validation stay with
 * the provider, which is why `./lifecycle` puts `listProfiles` / `saveProfile` /
 * `readProfile` / `removeProfile` on the provider and nothing here parses a value.
 *
 * Async because a host may keep it in IndexedDB rather than memory; a provider must
 * not assume the value it wrote is visible synchronously to another call.
 *
 * NOTICE: no `watch`. A settings page re-reads after the action it took, and a
 * provider that needs more never needed it for a profile — the alternative is a
 * reactive primitive the host would then have to implement twice (memory and disk).
 */
export interface ProviderStorage {
  /** One value, or `undefined` when this provider has not written that key. */
  get: <T>(key: string) => Promise<T | undefined>
  /** Write one value; resolves once the host has it. */
  set: <T>(key: string, value: T) => Promise<void>
  /** Delete one key; deleting an absent key is not an error. */
  remove: (key: string) => Promise<void>
  /** Every key this provider wrote, without this provider's namespace prefix. */
  keys: () => Promise<string[]>
}
