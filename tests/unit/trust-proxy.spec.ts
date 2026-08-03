import { describe, expect, it } from '@jest/globals'

import {
  createTrustProxyResolver,
  normalizeIp,
  parseForwardedHeader,
  resolveTrustedClientIp,
  shouldTrustForwardedHeaders
} from '#/utils/trust-proxy'

describe('trust proxy utilities', () => {
  it('normalizes IPv4-mapped IPv6 addresses', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1')
    expect(normalizeIp('fe80::1%lo0')).toBe('fe80::1')
  })

  it('parses forwarded header chains', () => {
    expect(parseForwardedHeader('198.51.100.1, 203.0.113.8')).toEqual([
      '198.51.100.1',
      '203.0.113.8'
    ])
  })

  it('resolves client ip for trusted hop counts', async () => {
    await expect(
      resolveTrustedClientIp('10.0.0.1', '198.51.100.1, 203.0.113.8', 1)
    ).resolves.toBe('203.0.113.8')

    await expect(
      resolveTrustedClientIp('10.0.0.1', '198.51.100.1, 203.0.113.8', 2)
    ).resolves.toBe('198.51.100.1')
  })

  it('resolves client ip for trusted CIDR allowlists', async () => {
    await expect(
      resolveTrustedClientIp('10.1.2.3', '198.51.100.1', ['10.0.0.0/8'])
    ).resolves.toBe('198.51.100.1')

    await expect(
      resolveTrustedClientIp('10.1.2.3', '198.51.100.1', ['192.168.0.0/16'])
    ).resolves.toBe('10.1.2.3')
  })

  it('supports async custom trust proxy functions', async () => {
    const trustProxy = async ({
      remoteAddress
    }: {
      remoteAddress?: string
    }) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      return remoteAddress === '127.0.0.1'
    }

    await expect(
      resolveTrustedClientIp('127.0.0.1', '198.51.100.1', trustProxy)
    ).resolves.toBe('198.51.100.1')

    await expect(
      shouldTrustForwardedHeaders('127.0.0.1', trustProxy)
    ).resolves.toBe(true)
  })

  it('ignores forwarded headers when custom trust proxy returns false', async () => {
    const trustProxy = ({ remoteAddress }: { remoteAddress?: string }) => {
      return remoteAddress === '10.0.0.1'
    }

    await expect(
      resolveTrustedClientIp('127.0.0.1', '198.51.100.1', trustProxy)
    ).resolves.toBe('127.0.0.1')

    await expect(
      shouldTrustForwardedHeaders('127.0.0.1', trustProxy)
    ).resolves.toBe(false)
  })

  it('ignores forwarded headers when async trust proxy returns false', async () => {
    const trustProxy = async () => false

    await expect(
      resolveTrustedClientIp('127.0.0.1', '198.51.100.1', trustProxy)
    ).resolves.toBe('127.0.0.1')

    await expect(
      shouldTrustForwardedHeaders('127.0.0.1', trustProxy)
    ).resolves.toBe(false)
  })

  it('does not trust invalid or zero hop counts', async () => {
    await expect(
      resolveTrustedClientIp('10.0.0.1', '198.51.100.1', 0)
    ).resolves.toBe('10.0.0.1')

    await expect(shouldTrustForwardedHeaders('10.0.0.1', 0)).resolves.toBe(
      false
    )
  })

  it('handles array input with malformed entries in parseForwardedHeader', () => {
    expect(parseForwardedHeader(['', '192.168.1.1', 'not-an-ip', '10.0.0.1']))
      .toEqual(['192.168.1.1', 'not-an-ip', '10.0.0.1'])
  })

  it('handles undefined and empty input in parseForwardedHeader', () => {
    expect(parseForwardedHeader(undefined)).toEqual([])
    expect(parseForwardedHeader('')).toEqual([])
    expect(parseForwardedHeader([])).toEqual([])
  })

  it('handles trailing comma in forwarded header', () => {
    expect(parseForwardedHeader('192.168.1.1,')).toEqual(['192.168.1.1'])
  })

  it('handles IPv6 addresses in forwarded header', () => {
    expect(parseForwardedHeader('2001:db8::1, ::1')).toEqual([
      '2001:db8::1',
      '::1'
    ])
  })

  it('normalizeIp returns undefined for empty and whitespace strings', () => {
    expect(normalizeIp(undefined)).toBeUndefined()
    expect(normalizeIp('')).toBeUndefined()
    expect(normalizeIp('  ')).toBe('')
  })

  it('createTrustProxyResolver(true) returns empty for undefined remoteAddress', () => {
    const resolver = createTrustProxyResolver(true)
    expect(resolver.resolveTrustedClientIp(undefined, '1.2.3.4')).toBe('')
  })

  it('createTrustProxyResolver(false) always denies', () => {
    const resolver = createTrustProxyResolver(false)
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(false)
    expect(resolver.resolveTrustedClientIp('10.0.0.1', '1.2.3.4')).toBe(
      '10.0.0.1'
    )
  })

  it('createTrustProxyResolver(number) returns remote when forwarded chain is empty', () => {
    const resolver = createTrustProxyResolver(2)
    expect(resolver.resolveTrustedClientIp('10.0.0.1', undefined)).toBe(
      '10.0.0.1'
    )
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
  })

  it('createTrustProxyResolver(number) uses forwarded chain correctly', () => {
    const resolver = createTrustProxyResolver(1)
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
    expect(resolver.resolveTrustedClientIp('10.0.0.1', '1.2.3.4')).toBe(
      '1.2.3.4'
    )
  })

  it('createTrustProxyResolver(array) matches exact IPs', () => {
    const resolver = createTrustProxyResolver([
      '10.0.0.0/8',
      '192.168.1.1'
    ])
    expect(resolver.shouldTrustForwardedHeaders('192.168.1.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('172.16.0.1')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles invalid entries gracefully', () => {
    const resolver = createTrustProxyResolver(['not-an-ip', '10.0.0.0/8'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
  })

  it('createTrustProxyResolver(array) returns remote when forwarded chain empty', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    expect(resolver.resolveTrustedClientIp('10.0.0.1', undefined)).toBe(
      '10.0.0.1'
    )
  })

  it('createTrustProxyResolver(array) returns remote when remote is untrusted', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    expect(
      resolver.resolveTrustedClientIp('172.16.0.1', '198.51.100.1')
    ).toBe('172.16.0.1')
  })

  it('createTrustProxyResolver(function) uses trustedImmediatePeer override', async () => {
    const resolver = createTrustProxyResolver(() => true)
    const result = await resolver.resolveTrustedClientIp(
      '10.0.0.1',
      '1.2.3.4',
      false
    )
    expect(result).toBe('10.0.0.1')
  })

  it('createTrustProxyResolver(function) returns empty for undefined remote', async () => {
    const resolver = createTrustProxyResolver(() => true)
    await expect(
      resolver.resolveTrustedClientIp(undefined, '1.2.3.4')
    ).resolves.toBe('')
  })

  it('shouldTrustForwardedHeaders returns false for undefined/false trustProxy', async () => {
    await expect(
      shouldTrustForwardedHeaders('10.0.0.1', undefined)
    ).resolves.toBe(false)
    await expect(
      shouldTrustForwardedHeaders('10.0.0.1', false)
    ).resolves.toBe(false)
  })

  it('resolveTrustedClientIp returns remoteAddress when trustProxy is undefined/false', async () => {
    await expect(
      resolveTrustedClientIp('10.0.0.1', '1.2.3.4', undefined)
    ).resolves.toBe('10.0.0.1')
    await expect(
      resolveTrustedClientIp('10.0.0.1', '1.2.3.4', false)
    ).resolves.toBe('10.0.0.1')
  })

  it('parseForwardedHeader handles multi-element arrays', () => {
    expect(parseForwardedHeader(['1.2.3.4', '5.6.7.8'])).toEqual([
      '1.2.3.4',
      '5.6.7.8'
    ])
  })

  it('createTrustProxyResolver(array) trusts IPv6 CIDR range', () => {
    const resolver = createTrustProxyResolver(['2001:db8::/32'])
    expect(resolver.shouldTrustForwardedHeaders('2001:db8::1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('2001:db9::1')).toBe(false)
  })

  it('createTrustProxyResolver(array) trusts exact IPv6 address', () => {
    const resolver = createTrustProxyResolver(['fe80::1'])
    expect(resolver.shouldTrustForwardedHeaders('fe80::1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('fe80::2')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles non-byte-aligned CIDR prefix /9', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/9'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('10.127.0.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('10.128.0.1')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles non-byte-aligned CIDR prefix /25', () => {
    const resolver = createTrustProxyResolver(['192.168.1.0/25'])
    expect(resolver.shouldTrustForwardedHeaders('192.168.1.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('192.168.1.127')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('192.168.1.128')).toBe(false)
  })

  it('createTrustProxyResolver(number) returns first hop when all hops are trusted', () => {
    const resolver = createTrustProxyResolver(3)
    expect(
      resolver.resolveTrustedClientIp('10.0.0.1', '198.51.100.1, 203.0.113.8')
    ).toBe('198.51.100.1')
  })

  it('createTrustProxyResolver(array) returns first hop when all hops are trusted', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8', '198.51.100.0/24'])
    expect(
      resolver.resolveTrustedClientIp('10.0.0.1', '198.51.100.1')
    ).toBe('198.51.100.1')
  })

  it('createTrustProxyResolver(number) trusts any valid IP within hop count', () => {
    const resolver = createTrustProxyResolver(2)
    expect(resolver.shouldTrustForwardedHeaders('172.16.0.1')).toBe(true)
  })

  it('createTrustProxyResolver(array) returns remote when forwarded chain has untrusted hop', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    expect(
      resolver.resolveTrustedClientIp('10.0.0.1', '198.51.100.1, 172.16.0.1')
    ).toBe('172.16.0.1')
  })

  it('resolveTrustedClientIp with IPv6 remote and forwarded chain', async () => {
    await expect(
      resolveTrustedClientIp('fe80::1', '2001:db8::2', ['fe80::/64'])
    ).resolves.toBe('2001:db8::2')
  })

  it('createTrustProxyResolver(function) returns forwarded chain when trusted', async () => {
    const resolver = createTrustProxyResolver(() => true)
    const result = await resolver.resolveTrustedClientIp(
      '10.0.0.1',
      '198.51.100.1'
    )
    expect(result).toBe('198.51.100.1')
  })

  it('createTrustProxyResolver(function) returns remote when untrusted', async () => {
    const resolver = createTrustProxyResolver(() => false)
    const result = await resolver.resolveTrustedClientIp(
      '10.0.0.1',
      '198.51.100.1'
    )
    expect(result).toBe('10.0.0.1')
  })

  it('normalizeIp handles IPv6 with embedded IPv4', () => {
    const result = normalizeIp('::ffff:192.168.1.1')
    expect(result).toBe('192.168.1.1')
  })
})
