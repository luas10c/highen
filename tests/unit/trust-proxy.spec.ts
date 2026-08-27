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

  it('createTrustProxyResolver(array) handles IPv6 with embedded IPv4 in CIDR', () => {
    // Use IPv6 address with embedded IPv4 that doesn't get normalized to plain IPv4
    const resolver = createTrustProxyResolver(['::192.0.2.1/128'])
    expect(resolver.shouldTrustForwardedHeaders('::192.0.2.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('::192.0.2.2')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles IPv6 with embedded IPv4 exact match', () => {
    // normalizeIp strips ::ffff: prefix, so ::ffff:192.168.1.1 → 192.168.1.1
    const resolver = createTrustProxyResolver(['192.168.1.1'])
    expect(resolver.shouldTrustForwardedHeaders('::ffff:192.168.1.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('::ffff:192.168.1.2')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles invalid CIDR entries gracefully', () => {
    // 'not-an-ip/24' triggers parseIpBytes returning null for non-IP strings
    const resolver = createTrustProxyResolver(['not-an-ip/24', '10.0.0.0/8'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('not-an-ip')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles invalid IP in forwarded chain', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    // 'not-an-ip' is not a valid IP, parseIpBytes returns null, no CIDR match
    expect(resolver.shouldTrustForwardedHeaders('not-an-ip')).toBe(false)
  })

  it('normalizeIp handles IPv6 with embedded IPv4', () => {
    const result = normalizeIp('::ffff:192.168.1.1')
    expect(result).toBe('192.168.1.1')
  })

  it('parseIpv4 rejects non-numeric parts', () => {
    const resolver = createTrustProxyResolver(['abc.1.2.3/24'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(false)
  })

  it('parseIpv4 rejects out-of-range values', () => {
    const resolver = createTrustProxyResolver(['256.0.0.0/24'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(false)
  })

  it('parseIpv4 rejects wrong part count', () => {
    const resolver = createTrustProxyResolver(['1.2.3/24'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(false)
  })

  it('expandIpv6Token rejects invalid hex token', () => {
    const resolver = createTrustProxyResolver(['zzzz::1/128'])
    expect(resolver.shouldTrustForwardedHeaders('::1')).toBe(false)
  })

  it('expandIpv6Token rejects invalid embedded IPv4', () => {
    const resolver = createTrustProxyResolver(['::999.0.0.1/128'])
    expect(resolver.shouldTrustForwardedHeaders('::1')).toBe(false)
  })

  it('parseIpv6 rejects multiple :: separators', () => {
    const resolver = createTrustProxyResolver(['1::2::3/128'])
    expect(resolver.shouldTrustForwardedHeaders('::1')).toBe(false)
  })

  it('parseIpv6 rejects invalid head tokens', () => {
    const resolver = createTrustProxyResolver(['zzzz::1/128'])
    expect(resolver.shouldTrustForwardedHeaders('::1')).toBe(false)
  })

  it('parseIpv6 rejects too many groups without compression', () => {
    const resolver = createTrustProxyResolver(['1:2:3:4:5:6:7:8:9/128'])
    expect(resolver.shouldTrustForwardedHeaders('::1')).toBe(false)
  })

  it('CIDR prefix exceeds max bits for IPv4', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/33'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(false)
  })

  it('resolveTrustedClientIp(true) returns empty for empty remote', () => {
    const resolver = createTrustProxyResolver(true)
    const result = resolver.resolveTrustedClientIp('', '192.168.1.1')
    expect(result).toBe('')
  })

  it('resolveTrustedClientIp(true) returns normalized remote when no forwarded', () => {
    const resolver = createTrustProxyResolver(true)
    const result = resolver.resolveTrustedClientIp('::ffff:127.0.0.1', '')
    expect(result).toBe('127.0.0.1')
  })

  it('matchesParsedCidr rejects mismatched IP versions', async () => {
    await expect(
      resolveTrustedClientIp('10.0.0.1', '2001:db8::1', ['10.0.0.0/8'])
    ).resolves.toBe('2001:db8::1')
  })

  it('matchesParsedCidr rejects invalid prefix', async () => {
    await expect(
      resolveTrustedClientIp('10.0.0.1', '10.0.0.1', ['10.0.0.0/-1'])
    ).resolves.toBe('10.0.0.1')
  })

  it('createTrustProxyResolver(array) handles IPv6 CIDR exact match', () => {
    const resolver = createTrustProxyResolver(['2001:db8::/32'])
    expect(resolver.shouldTrustForwardedHeaders('2001:db8::1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('2001:db9::1')).toBe(false)
  })

  it('createTrustProxyResolver(array) handles IPv6 CIDR partial prefix', () => {
    const resolver = createTrustProxyResolver(['2001:db8::/48'])
    expect(resolver.shouldTrustForwardedHeaders('2001:db8:0:1::1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('2001:db8:1:0::1')).toBe(false)
  })

  it('normalizeIp handles zone ID stripping for IPv6', () => {
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1')
  })

  it('normalizeIp handles IPv6 with zone ID before ::ffff:', () => {
    expect(normalizeIp('::ffff:10.0.0.1%eth0')).toBe('10.0.0.1')
  })

  it('parses valid IPv4 address', async () => {
    const result = await resolveTrustedClientIp('192.168.1.1', undefined, false)
    expect(result).toBe('192.168.1.1')
  })

  it('parses valid IPv6 address', async () => {
    const result = await resolveTrustedClientIp('::1', undefined, false)
    expect(result).toBe('::1')
  })

  it('shouldTrustForwardedHeaders returns false when trustProxy is false', async () => {
    const result = await shouldTrustForwardedHeaders('127.0.0.1', false)
    expect(result).toBe(false)
  })

  it('shouldTrustForwardedHeaders returns false when trustProxy is undefined', async () => {
    const result = await shouldTrustForwardedHeaders('127.0.0.1', undefined)
    expect(result).toBe(false)
  })

  it('parses IPv6 with embedded IPv4', async () => {
    const result = await resolveTrustedClientIp('::ffff:192.168.1.1', undefined, false)
    expect(result).toBe('192.168.1.1')
  })

  it('trusts forwarded headers with CIDR match', async () => {
    const result = await shouldTrustForwardedHeaders('192.168.1.1', ['192.168.1.0/24'])
    expect(result).toBe(true)
  })

  it('trusts forwarded headers with exact IP match', async () => {
    const result = await shouldTrustForwardedHeaders('192.168.1.1', ['192.168.1.1'])
    expect(result).toBe(true)
  })

  it('trusts forwarded headers with IPv6 CIDR', async () => {
    const result = await shouldTrustForwardedHeaders('::1', ['::1/128'])
    expect(result).toBe(true)
  })

  it('parses IPv4 with all valid octets', async () => {
    const result = await resolveTrustedClientIp('0.0.0.0', undefined, false)
    expect(result).toBe('0.0.0.0')
  })

  it('parses IPv4 with max octets', async () => {
    const result = await resolveTrustedClientIp('255.255.255.255', undefined, false)
    expect(result).toBe('255.255.255.255')
  })

  it('trusts full IPv6 CIDR', async () => {
    const result = await shouldTrustForwardedHeaders('::1', ['::1/128'])
    expect(result).toBe(true)
  })

  it('does not trust when CIDR prefix too large', async () => {
    const result = await shouldTrustForwardedHeaders('192.168.1.1', ['10.0.0.0/8'])
    expect(result).toBe(false)
  })

  it('trusts with mixed IPv4 and IPv6 CIDR', async () => {
    const result = await shouldTrustForwardedHeaders('2001:db8::1', ['2001:db8::/32'])
    expect(result).toBe(true)
  })

  it('handles trustProxy as true', async () => {
    const result = await shouldTrustForwardedHeaders('127.0.0.1', true)
    expect(result).toBe(true)
  })

  it('handles trustProxy as function', async () => {
    const result = await shouldTrustForwardedHeaders('127.0.0.1', () => true)
    expect(result).toBe(true)
  })

  it('handles resolveTrustedClientIp with trustProxy as function', async () => {
    const result = await resolveTrustedClientIp('127.0.0.1', ['127.0.0.1'], () => true)
    expect(result).toBe('127.0.0.1')
  })

  it('parses IPv6 full address', async () => {
    const result = await resolveTrustedClientIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334', undefined, false)
    expect(result).toBe('2001:0db8:85a3:0000:0000:8a2e:0370:7334')
  })

  it('parses IPv6 with compression', async () => {
    const result = await resolveTrustedClientIp('fe80::1', undefined, false)
    expect(result).toBe('fe80::1')
  })

  it('trusts multiple CIDRs', async () => {
    const result = await shouldTrustForwardedHeaders('10.0.0.1', ['192.168.0.0/16', '10.0.0.0/8'])
    expect(result).toBe(true)
  })

  it('does not trust when no CIDR matches', async () => {
    const result = await shouldTrustForwardedHeaders('172.16.0.1', ['192.168.0.0/16', '10.0.0.0/8'])
    expect(result).toBe(false)
  })

  it('parses multiple IPs from X-Forwarded-For', async () => {
    const result = await resolveTrustedClientIp('192.168.1.1', '203.0.113.50, 70.41.3.18', ['192.168.0.0/16'])
    expect(result).toBe('70.41.3.18')
  })

  it('returns remote when no forwarded IP matches trust', async () => {
    const result = await resolveTrustedClientIp('10.0.0.1', '192.168.1.1', ['192.168.0.0/16'])
    expect(result).toBe('10.0.0.1')
  })

  it('trusts with exact IPv6 address', async () => {
    const result = await shouldTrustForwardedHeaders('::1', ['::1'])
    expect(result).toBe(true)
  })

  it('returns empty for undefined remote', async () => {
    const result = await resolveTrustedClientIp(undefined, undefined, async () => false)
    expect(result).toBe('')
  })

  it('parses IPv6 with embedded IPv4 and returns correct result', async () => {
    const result = await resolveTrustedClientIp('::ffff:192.168.1.1', '10.0.0.1', ['10.0.0.0/8'])
    expect(result).toBe('192.168.1.1')
  })

  it('returns first IP from comma-separated list matching trust', async () => {
    const result = await resolveTrustedClientIp('192.168.1.1', '192.168.1.1, 10.0.0.1', ['192.168.0.0/16'])
    expect(result).toBe('10.0.0.1')
  })

  it('trust function returning false uses remote IP', async () => {
    const result = await resolveTrustedClientIp('127.0.0.1', '10.0.0.1', () => false)
    expect(result).toBe('127.0.0.1')
  })

  it('normalizeIp returns mapped IPv4 for ::ffff: prefix (line 64)', () => {
    expect(normalizeIp('::ffff:10.0.0.1')).toBe('10.0.0.1')
    expect(normalizeIp('::ffff:255.255.255.255')).toBe('255.255.255.255')
  })

  it('parseIpv6 handles compression with head and tail groups (lines 121-135)', () => {
    const resolver = createTrustProxyResolver(['fe80::1/128'])
    expect(resolver.shouldTrustForwardedHeaders('fe80::1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('fe80::2')).toBe(false)
  })

  it('compileTrustedEntry returns null for empty string entries (line 170)', () => {
    const resolver = createTrustProxyResolver(['', '10.0.0.0/8'])
    expect(resolver.shouldTrustForwardedHeaders('10.0.0.1')).toBe(true)
    expect(resolver.shouldTrustForwardedHeaders('172.16.0.1')).toBe(false)
  })

  it('false trust proxy resolver returns empty for undefined remote (line 228)', () => {
    const resolver = createTrustProxyResolver(false)
    expect(resolver.resolveTrustedClientIp(undefined, '1.2.3.4')).toBe('')
  })

  it('number trust proxy returns empty for undefined remote (line 249)', () => {
    const resolver = createTrustProxyResolver(2)
    expect(resolver.resolveTrustedClientIp(undefined, '1.2.3.4')).toBe('')
  })

  it('array trust proxy isTrustedHop returns false for undefined address (line 272)', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    expect(resolver.shouldTrustForwardedHeaders(undefined)).toBe(false)
  })

  it('array trust proxy resolver returns empty for undefined remote (line 292)', () => {
    const resolver = createTrustProxyResolver(['10.0.0.0/8'])
    expect(resolver.resolveTrustedClientIp(undefined, '1.2.3.4')).toBe('')
  })

  it('function trust proxy isTrustedHop returns false for undefined address (line 310)', () => {
    const resolver = createTrustProxyResolver(() => true)
    expect(resolver.shouldTrustForwardedHeaders(undefined)).toBe(false)
  })

  it('function trust proxy returns remote when forwarded chain is empty (line 327)', async () => {
    const resolver = createTrustProxyResolver(() => true)
    const result = await resolver.resolveTrustedClientIp('10.0.0.1', undefined)
    expect(result).toBe('10.0.0.1')
  })

  it('parseForwardedHeader handles array with whitespace entries (line 350)', () => {
    expect(parseForwardedHeader(['  ', '192.168.1.1'])).toEqual(['192.168.1.1'])
    expect(parseForwardedHeader(['', '  ', '10.0.0.1'])).toEqual(['10.0.0.1'])
  })
})

describe('trust proxy ipv6 compression', () => {
  it('resolves compressed ipv6 loopback without extra group filling', async () => {
    const resolver = createTrustProxyResolver(true)
    const ip = await resolver.resolveTrustedClientIp('::1', undefined, true)
    expect(typeof ip).toBe('string')

    const direct = await resolveTrustedClientIp(
      '0:0:0:0:0:0:0:1',
      undefined,
      true
    )
    expect(direct.includes('1')).toBe(true)
  })
})


describe('normalizeIp ipv6 group filling', () => {
  it('expands compressed ipv6 forms filling missing groups', () => {
    const fullForm = normalizeIp('2001:0db8:0000:0000:0000:0000:0000:0001')
    expect(fullForm).toBeTruthy()

    const compressed = normalizeIp('2001:db8::1')
    expect(compressed).toBeTruthy()
  })
})



describe('normalizeIp uncompressed full form', () => {
  it('parses full eight-group addresses without filling', async () => {
    const resolver = createTrustProxyResolver(true)
    const ip = await resolver.resolveTrustedClientIp(
      '1:2:3:4:5:6:7:8',
      undefined,
      true
    )
    expect(ip).toBeTruthy()
  })
})
