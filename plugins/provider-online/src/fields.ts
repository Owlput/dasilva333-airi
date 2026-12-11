import type { ProviderFieldSpec } from '@proj-airi/inference-sdk/provider-form'

/**
 * Field specs shared by the provider definitions in this package.
 *
 * The shared API-key/base-URL specs and their i18n keys are declared once here; a
 * provider's own `fields` map still lists every variable (`ProviderFormFields<TConfig>`).
 */

const commonFields = 'settings.pages.providers.catalog.edit.config.common.fields.field'

/** The i18n key prefix for the fields one provider declares for itself. */
export function providerFieldKey(providerId: string, field: string): string {
  return `settings.pages.providers.provider.${providerId}.fields.field.${field}`
}

/** The i18n key of a control shared by several providers. */
export function commonFieldKey(field: string): string {
  return `${commonFields}.${field}`
}

/** The shared speech-synthesis controls (pitch, speed, volume). */
export function speechFieldKey(field: string): string {
  return `settings.pages.providers.common.fields.field.${field}`
}

export const apiKeyField: ProviderFieldSpec = {
  control: 'password',
  labelKey: `${commonFields}.api-key.label`,
  descriptionKey: `${commonFields}.api-key.description`,
  placeholderKey: `${commonFields}.api-key.placeholder`,
}

/**
 * The endpoint a provider talks to. Stays in the basic section: for a local engine it
 * is the only thing that changes, and for a cloud provider it is what a user behind a
 * gateway edits.
 */
export function baseUrlField(defaultBaseUrl?: string): ProviderFieldSpec {
  return {
    control: 'text',
    labelKey: `${commonFields}.base-url.label`,
    descriptionKey: `${commonFields}.base-url.description`,
    placeholderKey: `${commonFields}.base-url.placeholder`,
    default: defaultBaseUrl,
  }
}

/** A plain text variable, labelled by the provider's own i18n keys. */
export function providerTextField(
  providerId: string,
  field: string,
  options: { default?: unknown, section?: 'advanced' } = {},
): ProviderFieldSpec {
  return {
    control: 'text',
    labelKey: `${providerFieldKey(providerId, field)}.label`,
    descriptionKey: `${providerFieldKey(providerId, field)}.description`,
    placeholderKey: `${providerFieldKey(providerId, field)}.placeholder`,
    ...options,
  }
}

/** A password variable, labelled by the provider's own i18n keys. */
export function providerSecretField(
  providerId: string,
  field: string,
  options: { default?: unknown, section?: 'advanced' } = {},
): ProviderFieldSpec {
  return {
    control: 'password',
    labelKey: `${providerFieldKey(providerId, field)}.label`,
    descriptionKey: `${providerFieldKey(providerId, field)}.description`,
    placeholderKey: `${providerFieldKey(providerId, field)}.placeholder`,
    ...options,
  }
}

/** Custom HTTP headers, as the key/value editor draws them. */
export const headersField: ProviderFieldSpec = {
  control: 'key-values',
  labelKey: `${commonFields}.headers.label`,
  descriptionKey: `${commonFields}.headers.description`,
  section: 'advanced',
}

/**
 * A fixed set of choices, labelled by the provider's own i18n keys.
 *
 * `option` names the value's label key segment under
 * `...provider.<id>.fields.field.<field>.options.<option>`.
 */
export function providerSelectField(
  providerId: string,
  field: string,
  options: Array<{ option: string, value: string | number }>,
  spec: { default?: unknown, section?: 'advanced' } = {},
): ProviderFieldSpec {
  return {
    control: 'select',
    labelKey: `${providerFieldKey(providerId, field)}.label`,
    descriptionKey: `${providerFieldKey(providerId, field)}.description`,
    options: options.map(option => ({
      labelKey: `${providerFieldKey(providerId, field)}.options.${option.option}`,
      value: option.value,
    })),
    ...spec,
  }
}
