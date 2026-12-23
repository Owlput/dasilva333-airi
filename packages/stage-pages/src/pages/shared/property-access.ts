export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? Reflect.get(value, key) : undefined
}

export function getStringProperty(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key)
  return typeof property === 'string' ? property : undefined
}

export function getNumberProperty(value: unknown, key: string): number | undefined {
  const property = getProperty(value, key)
  return typeof property === 'number' ? property : undefined
}

export function getRecordProperty(value: unknown, key: string): Record<string, unknown> | undefined {
  const property = getProperty(value, key)
  return isRecord(property) ? property : undefined
}
