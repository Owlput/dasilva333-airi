export function flatten<T extends Record<string, unknown>, U extends keyof T>(items: T[], key: U): T[] {
  const flattened: T[] = []

  for (const item of items) {
    flattened.push(item)

    const children = item[key]
    if (Array.isArray(children))
      flattened.push(...flatten(children, key))
  }

  return flattened
}
