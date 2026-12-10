/**
 * One configured instance of a provider.
 *
 * A provider is an implementation (`./manifest` says what it does); a profile is the
 * particular endpoint, credential and set of knobs one call runs against. The split
 * exists because two things that differ per account are not properties of the code:
 * two OpenAI keys, a local endpoint and a hosted one, a strict mode and a loose one,
 * are the same provider configured twice.
 *
 * The provider declares the shape (`ProviderSettingsDeclaration` in `./settings`) and
 * keeps the values; this package names only the identity — an opaque string the
 * provider is handed back on every call. Nothing here parses it, stores it, or knows
 * what a value means.
 *
 * NOTICE: the id is required on every invoke and every activation, including a
 * provider with no configuration. A provider whose schema is empty still has exactly
 * one profile, and a call that omits the id would be the one place the rule does not
 * hold — so it holds everywhere and `DEFAULT_PROVIDER_PROFILE_ID` is what a
 * no-configuration provider's caller passes.
 */

/**
 * Which configured instance a call runs against.
 *
 * Opaque by design: provider-native, stable across sessions, safe to persist, and
 * never interpreted here. The application mints it (the same minter that issues
 * model and profile ids elsewhere) and the provider treats it as a key.
 */
export type ProviderProfileId = string

/**
 * The profile a provider with nothing to configure has.
 *
 * A local converter takes its input in the payload and its model in `activate`; an
 * empty settings declaration means exactly one legal configuration, so it has one
 * fixed id rather than a minted one. A provider that later grows a field treats this
 * as its default profile.
 */
export const DEFAULT_PROVIDER_PROFILE_ID: ProviderProfileId = 'default'

/**
 * What a provider stores for one profile.
 *
 * Values are validated by the provider against its own declaration before they are
 * written, so a descriptor is an instance of a schema that already accepted it. This
 * package never sees them: `saveProfile` in `./lifecycle` is where a caller hands
 * them over.
 */
export type ProviderProfileValues = Readonly<Record<string, unknown>>

/**
 * What a caller may list or name without reading a profile's values.
 *
 * A settings surface draws the form from the provider's declaration and the list from
 * this: an id to select and a label to show. Secrets are never here — a value marked
 * `secret` in the declaration is stored and rewritten by the provider, never echoed
 * back through a descriptor.
 */
export interface ProviderProfileDescriptor {
  readonly id: ProviderProfileId
  /** Suggested human label; the UI owns the stored value and its translation. */
  readonly displayName?: string
}
