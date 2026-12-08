/**
 * What an engine's own configuration is: the fields a host draws, and the rules
 * those fields cannot express.
 *
 * Provider-specific knobs — a reasoning effort, Ollama's `num_ctx`, a service's
 * beta header — are configuration of one instance, not request data: `ChatRequest`
 * stays the portable subset, and the engine merges these values into every request
 * it builds. The engine *package* exports the declaration, not the registry: a host
 * has to draw the form and validate it before an instance exists, and a registration
 * only exists after the instance is configured.
 *
 * A field list is what a form needs. The checks it cannot express — a pair that has
 * to agree, a value only legal when another is set — are the engine's own
 * `validate`, so the form and the engine never disagree about which fields exist or
 * which values are legal.
 *
 * No schema library: a typed value and a reason are all a form shows, and
 * `readConfigValues` is where the typing happens once.
 */

/** One value an engine accepts from its host, and how to draw it. */
export interface EngineConfigField {
  /** Stable id; the key the value is stored under and the name it is merged by. */
  id: string
  /** Human label; an i18n key the host resolves before falling back to the raw value. */
  label: string
  /** Optional explanation; same i18n convention as `label`. */
  description?: string
  kind: 'string' | 'number' | 'boolean' | 'select'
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
export interface EngineConfigIssue {
  /** The field it belongs to; absent is an issue with the form as a whole. */
  field?: string
  /** Free-form cause, the same rule as a failure's `code`: data, not an enum. */
  code: string
  /** Human reason; the host may translate by `code` and use this as the fallback. */
  message: string
}

/** What an engine package exports so a host can configure one instance. */
export interface EngineSettingsDeclaration {
  fields: ReadonlyArray<EngineConfigField>
  /**
   * The rules the fields cannot express.
   *
   * Runs after the declarative checks pass, on save and before the host registers
   * the instance. May be async: a rule worth a round trip (a model id the service
   * must recognise) is legal, and a host that cannot wait for one may still use the
   * synchronous part.
   */
  validate?: (values: Readonly<Record<string, unknown>>) => EngineConfigIssue[] | Promise<EngineConfigIssue[]>
}

/**
 * Read stored values as their fields say they are typed, answering what is wrong.
 *
 * A form produces strings for text and number inputs, so coercion is kind-directed
 * here and nowhere else. Unknown keys are dropped: the declaration is the surface,
 * and a stored value no field declares is not one the engine can have been given.
 * Defaults fill absent fields before validation, so a host never special-cases
 * "unset" — and a bad default is reported like a bad supplied value, at the same
 * moment.
 *
 * This is the part every host would otherwise rewrite. The engine's `validate` is
 * the part only it can write; a host runs both and shows the issues together.
 */
export function readConfigValues(
  declaration: EngineSettingsDeclaration,
  stored: Readonly<Record<string, unknown>>,
): { values: Record<string, unknown>, issues: EngineConfigIssue[] } {
  const values: Record<string, unknown> = {}
  const issues: EngineConfigIssue[] = []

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
        message: field.kind === 'boolean' ? 'must be true or false' : `must be a ${field.kind}`,
      })
      continue
    }

    issues.push(...check(field, value))
    values[field.id] = value
  }

  return { values, issues }
}

/** The one place a stored value becomes the type its field declares. */
function coerce(field: EngineConfigField, raw: unknown): unknown {
  switch (field.kind) {
    case 'string':
    case 'select':
      return typeof raw === 'string' ? raw : undefined

    case 'number': {
      const value = typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim() !== ''
          ? Number(raw.trim())
          : Number.NaN
      return Number.isFinite(value) ? value : undefined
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
function check(field: EngineConfigField, value: unknown): EngineConfigIssue[] {
  const issues: EngineConfigIssue[] = []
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

// NOTICE: a pattern comes from the engine's own declaration, and a invalid one is
// that engine's bug — but this runs while a host is drawing a form, so it must not
// throw there. No pattern is the permissive reading; the engine's suite is where a
// malformed declaration should fail.
function matches(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern).test(text)
  }
  catch {
    return true
  }
}
