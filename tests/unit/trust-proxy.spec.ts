import { describe, expect, it } from '@jest/globals'

import {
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
})
