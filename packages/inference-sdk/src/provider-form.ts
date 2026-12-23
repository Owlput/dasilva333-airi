/**
 * What a provider accepts, declared once. For every variable of `TConfig`: the
 * control and the i18n keys that label it. `ProviderFormFields<TConfig>` maps over
 * `keyof TConfig`, so a variable without a description fails to compile.
 *
 * - Iterated by the settings renderer at run time, checked against `TConfig` at build time.
 * - Validation is the provider's `validateProviderConfig`, not this module.
 */

/** The controls the settings renderer can draw. */
export type ProviderFieldControl
  = | 'text'
    | 'password'
    | 'number'
    | 'range'
    | 'select'
    | 'checkbox'
    | 'key-values'
    | 'textarea'

/** One option of a `select` field. */
export interface ProviderFieldOption {
  /** i18n key for the option's label. */
  labelKey: string
  value: string | number
}

/** How one config variable is shown and edited. */
export interface ProviderFieldSpec {
  control: ProviderFieldControl
  /** i18n key for the field's label. */
  labelKey: string
  /** i18n key for the one-line explanation under the label. */
  descriptionKey?: string
  /** i18n key for the empty input's hint. */
  placeholderKey?: string
  /** For `select` / `range`: what the user may pick. */
  options?: ReadonlyArray<ProviderFieldOption>
  /** For `number` / `range`. */
  min?: number
  max?: number
  step?: number
  /** Drawn in the advanced section rather than the basic one. */
  section?: 'advanced'
  /** The value written when the provider has none yet. */
  default?: unknown
  /** The provider reads it but a person never sets it: not drawn. */
  hidden?: boolean
}

/**
 * Every variable of `TConfig`, described. `keyof TConfig & string` makes an omitted
 * key a type error.
 */
export type ProviderFormFields<TConfig> = {
  readonly [K in keyof TConfig & string]: ProviderFieldSpec
}

/** The defaults a field map declares, in config order. */
export function defaultsFromFields<TConfig>(fields: ProviderFormFields<TConfig>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {}
  for (const key of Object.keys(fields) as Array<keyof TConfig & string>) {
    const spec = fields[key]
    if (spec.default !== undefined)
      defaults[key] = spec.default
  }
  return defaults
}
