/**
 * What a provider may be configured with, and how a caller checks it.
 *
 * Provider-specific knobs are configuration of one instance, not request data:
 * `ChatRequest` stays the portable subset and the provider merges the values into
 * every body it builds. The provider package exports the declaration because a host
 * must draw the form before an instance exists.
 *
 * This declaration is the schema a profile (`./profile`) is an instance of: the
 * provider validates against it when a profile is saved, so a stored profile is
 * always one the schema accepted.
 *
 * The field list is what a form needs; the rules it cannot express are the
 * provider's `validate`; `readConfigValues` is where a stored value gets its declared
 * type, once.
 */

/** One value a provider accepts from its host, and how to draw it. */
export interface ProviderConfigField {
  /** Stable id; the key the value is stored under and the name it is merged by. */
  id: string
  /** Human label; an i18n key the host resolves before falling back to the raw value. */
  label: string
  /** Optional explanation; same i18n convention as `label`. */
  description?: string
  kind: 'string' | 'number' | 'boolean' | 'select'
  /**
   * The value must not be echoed back once stored: a credential, a token, a
   * private endpoint's key.
   *
   * A marker, not a policy: the form masks it, a listing never returns it, and a
   * store that has somewhere safer than the settings blob sends it there. This
   * package neither stores nor redacts anything — it only says which fields a
   * caller must not show twice.
   */
  secret?: boolean
  /** Absent is legal and means optional. */
  required?: boolean
  /** What an absent field takes; validated like a supplied value. */
  default?: string | number | boolean
  /** `number`: bounds and granularity. `step` is a form hint, not a rule. */
  min?: number
  max?: number
  step?: number
  integer?: boolean
  /** `string`: a pattern the whole value must match, and a length bound. */
  pattern?: string
  maxLength?: number
  /** `select`: the legal values and their labels (i18n keys, like `label`). */
  options?: ReadonlyArray<{ value: string, label: string }>
}

/** One reason a configuration is not usable. */
export interface ProviderConfigIssue {
  /** The field it belongs to; absent is an issue with the form as a whole. */
  field?: string
  /** Free-form cause, the same rule as a failure's `code`: data, not an enum. */
  code: string
  /** Human reason; the host may translate by `code` and use this as the fallback. */
  message: string
}

/** What a provider package exports so a host can configure one instance. */
export interface ProviderSettingsDeclaration {
  fields: ReadonlyArray<ProviderConfigField>
  /**
   * The rules the fields cannot express, run after the declarative checks pass and
   * before a profile is stored. May be async — a rule that has to ask the service
   * whether a key works belongs here.
   */
  validate?: (values: Readonly<Record<string, unknown>>) => ProviderConfigIssue[] | Promise<ProviderConfigIssue[]>
}

/**
 * Read stored values as their fields say they are typed, answering what is wrong.
 *
 * Form strings are coerced by kind, defaults fill absent fields first, and keys no
 * field declares are dropped. A provider runs the declarative checks here and its
 * own `validate` after them, showing one list of issues — which is what makes the
 * values it then stores an instance of the declaration rather than a bag of strings
 * a form happened to send.
 */
export function readConfigValues(
  declaration: ProviderSettingsDeclaration,
  stored: Readonly<Record<string, unknown>>,
): { values: Record<string, unknown>, issues: ProviderConfigIssue[] } {
  const values: Record<string, unknown> = {}
  const issues: ProviderConfigIssue[] = []

  for (const field of declaration.fields) {
    const raw = stored[field.id] ?? field.default

    if (raw === undefined || raw === null || raw === '') {
      if (field.required)
        issues.push({ field: field.id, code: 'REQUIRED', message: 'required' })
      continue
    }

    const value = coerce(field, raw)
    if (value === undefined) {
      issues.push({
        field: field.id,
        code: 'INVALID_KIND',
        message: field.kind === 'boolean'
          ? 'must be true or false'
          : `must be a ${field.kind}`,
      })
      continue
    }

    issues.push(...check(field, value))
    values[field.id] = value
  }

  return { values, issues }
}

/** The one place a stored value becomes the type its field declares. */
function coerce(field: ProviderConfigField, raw: unknown): unknown {
  switch (field.kind) {
    case 'string':
    case 'select':
      return typeof raw === 'string'
        ? raw
        : undefined

    case 'number': {
      const value = typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim() !== ''
          ? Number(raw.trim())
          : Number.NaN
      return Number.isFinite(value)
        ? value
        : undefined
    }

    case 'boolean': {
      if (typeof raw === 'boolean')
        return raw
      if (typeof raw === 'string') {
        const it = raw.trim().toLowerCase()
        if (it === 'true' || it === '1' || it === 'on')
          return true
        if (it === 'false' || it === '0' || it === 'off')
          return false
      }
      return undefined
    }
  }
}

/** The declarative rules: everything a field can say about its own value. */
function check(field: ProviderConfigField, value: unknown): ProviderConfigIssue[] {
  const issues: ProviderConfigIssue[] = []
  const at = (code: string, message: string) => issues.push({ field: field.id, code, message })

  if (field.kind === 'number') {
    const number = value as number
    if (field.integer && !Number.isInteger(number))
      at('INVALID_INTEGER', 'must be a whole number')
    if (field.min !== undefined && number < field.min)
      at('BELOW_MIN', `must be at least ${field.min}`)
    if (field.max !== undefined && number > field.max)
      at('ABOVE_MAX', `must be at most ${field.max}`)
  }

  if (field.kind === 'string') {
    const text = value as string
    if (field.maxLength !== undefined && text.length > field.maxLength)
      at('TOO_LONG', `must be at most ${field.maxLength} characters`)
    if (field.pattern !== undefined && !matches(field.pattern, text))
      at('INVALID_PATTERN', 'does not match the required format')
  }

  if (field.kind === 'select' && field.options && !field.options.some(option => option.value === value))
    at('INVALID_OPTION', 'is not one of the allowed values')

  return issues
}

// NOTICE: a malformed pattern is the provider's bug, but this runs while a host is
// drawing a form and must not throw there. The provider's suite is where it fails.
function matches(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern).test(text)
  }
  catch {
    return true
  }
}
