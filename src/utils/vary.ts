export function appendVary(
  current: number | string | string[] | readonly string[] | undefined,
  value: string
): string {
  if (current === undefined) return value

  const source = Array.isArray(current) ? current.join(', ') : String(current)
  const normalizedValue = value.toLowerCase()

  for (const part of source.split(',')) {
    if (part.trim().toLowerCase() === normalizedValue) return source
  }

  return `${source}, ${value}`
}
