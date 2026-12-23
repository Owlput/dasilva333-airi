export function flatten<T extends Record<string, unknown>, U extends keyof T>(items: T[], key: U): T[] {
  return items.reduce((acc: unknown[], item: T) => {
    acc.push(item)
    if (item[key])
      acc.push(...flatten(item[key], key as unknown))
    return acc
  }, [])
}
