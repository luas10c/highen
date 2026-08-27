import { describe, expect, it } from '@jest/globals'

import { normalizePath } from '#/utils/guards'

describe('normalizePath', () => {
  it('prefixes relative paths with a slash', () => {
    expect(normalizePath('assets', '/docs')).toBe('/assets')
  })

  it('returns fallback for empty or undefined paths', () => {
    expect(normalizePath(undefined, '/fb')).toBe('/fb')
    expect(normalizePath('', '/fb')).toBe('/fb')
  })

  it('keeps paths that already start with a slash', () => {
    expect(normalizePath('/already', '/fb')).toBe('/already')
  })
})
