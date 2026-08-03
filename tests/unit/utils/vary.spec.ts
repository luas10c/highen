import { appendVary } from '#/utils/vary'

describe('appendVary', () => {
  it('returns value when current is undefined', () => {
    expect(appendVary(undefined, 'Accept-Encoding')).toBe('Accept-Encoding')
  })

  it('appends to a string current value', () => {
    expect(appendVary('Origin', 'Accept-Encoding')).toBe('Origin, Accept-Encoding')
  })

  it('appends to an array current value', () => {
    expect(appendVary(['Origin'], 'Accept-Encoding')).toBe('Origin, Accept-Encoding')
  })

  it('appends to a readonly array current value', () => {
    const current: readonly string[] = ['Origin']
    expect(appendVary(current, 'Accept-Encoding')).toBe('Origin, Accept-Encoding')
  })

  it('does not duplicate an existing value (string)', () => {
    expect(appendVary('Accept-Encoding', 'accept-encoding')).toBe('Accept-Encoding')
  })

  it('does not duplicate an existing value (array)', () => {
    expect(appendVary(['Origin', 'Accept-Encoding'], 'Accept-Encoding')).toBe('Origin, Accept-Encoding')
  })

  it('handles numeric current value', () => {
    expect(appendVary(200 as unknown as string, 'Accept-Encoding')).toBe('200, Accept-Encoding')
  })
})
