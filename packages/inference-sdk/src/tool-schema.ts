import type { Tool } from '@xsai/shared-chat'

/** Subset of JSON Schema keywords this normalizer reads or rewrites. */
interface JsonSchemaObject {
  [key: string]: unknown
  $schema?: unknown
  additionalProperties?: unknown
  anyOf?: JsonSchemaObject[]
  oneOf?: JsonSchemaObject[]
  description?: string
  type?: string | string[]
  properties?: Record<string, JsonSchemaObject>
  required?: string[]
  items?: JsonSchemaObject | JsonSchemaObject[]
}

function isJsonSchemaObject(value: unknown): value is JsonSchemaObject {
  return !!value && typeof value === 'object'
}

/**
 * Normalizes JSON schemas to comply with strict provider validators (Grok/xAI, OpenAI, Azure).
 * Collapses nullable anyOf/oneOf constructs, removes nullable keys from required lists,
 * and ensures object types always possess a defined properties record.
 */
export function cleanJsonSchema(obj: unknown): void {
  if (!obj || typeof obj !== 'object')
    return

  const schema = obj as JsonSchemaObject

  delete schema.$schema
  delete schema.additionalProperties

  // Handle anyOf at the current node level (handles items or nested objects)
  if (schema.anyOf && Array.isArray(schema.anyOf)) {
    const nonNullSchemas = schema.anyOf.filter(s => isJsonSchemaObject(s) && s.type !== 'null')
    if (nonNullSchemas.length >= 1) {
      const desc = schema.description
      const chosen = nonNullSchemas[0]
      delete schema.anyOf
      Object.assign(schema, chosen)
      if (desc && !schema.description)
        schema.description = desc
    }
  }

  // Handle oneOf at the current node level
  if (schema.oneOf && Array.isArray(schema.oneOf)) {
    const nonNullSchemas = schema.oneOf.filter(s => isJsonSchemaObject(s) && s.type !== 'null')
    if (nonNullSchemas.length >= 1) {
      const desc = schema.description
      const chosen = nonNullSchemas[0]
      delete schema.oneOf
      Object.assign(schema, chosen)
      if (desc && !schema.description)
        schema.description = desc
    }
  }

  // Handle type as array (e.g. ["string", "null"])
  if (Array.isArray(schema.type)) {
    const nonNullTypes = schema.type.filter(t => t !== 'null')
    schema.type = nonNullTypes[0] || 'string'
  }

  // Handle explicit null type
  if (schema.type === 'null') {
    schema.type = 'string'
  }

  // Ensure any node with type: 'object' has a properties object for strict validators (Grok/xAI, OpenAI, Azure)
  if (schema.type === 'object') {
    if (!schema.properties || typeof schema.properties !== 'object') {
      schema.properties = {}
    }
  }

  if (schema.properties && typeof schema.properties === 'object') {
    const requiredSet = new Set(Array.isArray(schema.required)
      ? schema.required
      : [])

    for (const [key, prop] of Object.entries(schema.properties)) {
      if (!isJsonSchemaObject(prop))
        continue

      const p = prop
      let isNullable = false

      // Detect nullability before cleaning so we can remove it from requiredSet
      if (p.anyOf && Array.isArray(p.anyOf) && (p.anyOf.some(s => isJsonSchemaObject(s) && s.type === 'null') || p.anyOf.length > 1)) {
        isNullable = true
      }
      if (p.oneOf && Array.isArray(p.oneOf) && (p.oneOf.some(s => isJsonSchemaObject(s) && s.type === 'null') || p.oneOf.length > 1)) {
        isNullable = true
      }
      if (Array.isArray(p.type) && p.type.includes('null')) {
        isNullable = true
      }
      if (p.type === 'null') {
        isNullable = true
      }

      if (isNullable) {
        requiredSet.delete(key)
      }

      // Recurse into nested properties/items
      cleanJsonSchema(p)
    }

    if (requiredSet.size > 0) {
      schema.required = Array.from(requiredSet)
    }
    else {
      delete schema.required
    }
  }

  if (schema.items) {
    if (Array.isArray(schema.items)) {
      schema.items.forEach(item => cleanJsonSchema(item))
    }
    else if (typeof schema.items === 'object') {
      cleanJsonSchema(schema.items)
    }
  }
}

/**
 * Deep-clones tools and applies cleanJsonSchema to each function parameter schema,
 * preserving execution handlers.
 */
export function sanitizeTools(tools?: Tool[]): Tool[] | undefined {
  if (!tools)
    return undefined

  // Deep clone to avoid mutating the original tool objects
  const cloned = JSON.parse(JSON.stringify(tools)) as Tool[]

  cloned.forEach((t) => {
    if (t.function?.parameters) {
      cleanJsonSchema(t.function.parameters)
      if (t.function.parameters.type !== 'object') {
        t.function.parameters.type = 'object'
      }
      if (!t.function.parameters.properties) {
        t.function.parameters.properties = {}
      }
    }
  })

  // Restore the execute function which was stripped by JSON stringify/parse
  cloned.forEach((clonedTool, idx) => {
    clonedTool.execute = tools[idx].execute
  })

  return cloned
}
