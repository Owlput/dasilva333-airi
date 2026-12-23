export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message)
    return error.message
  if (isRecord(error) && typeof error.message === 'string' && error.message)
    return error.message
  if (typeof error === 'string' && error)
    return error
  return fallback
}
