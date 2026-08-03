import { isIP } from 'node:net'
import type { MaybePromise } from '#/types'

/**
 * Context passed to a custom `trust proxy` resolver.
 *
 * `remoteAddress` is the immediate peer connected to the app.
 */
export type TrustProxyContext = {
  remoteAddress?: string
}

/**
 * Custom `trust proxy` resolver.
 *
 * Return `true` to trust the immediate peer and consume `X-Forwarded-*`.
 * Return `false` to ignore forwarded headers for the current request.
 */
export type TrustProxyFunction = (
  context: TrustProxyContext
) => boolean | Promise<boolean>

/**
 * Supported `trust proxy` configuration formats.
 *
 * - `true`: trust every proxy hop
 * - `number`: trust the closest N hops
 * - `string[]`: trust exact IPs or CIDR ranges
 * - `function`: decide per request from the immediate peer address
 */
export type TrustProxySetting
  = | boolean
    | number
    | readonly string[]
    | TrustProxyFunction

type ParsedIp = { version: 4 | 6, bytes: Uint8Array }

type TrustedEntry
  = | { type: 'exact', address: string }
    | { type: 'cidr', version: 4 | 6, bytes: Uint8Array, prefix: number }

export type CompiledTrustProxy = {
  setting: TrustProxySetting
  shouldTrustForwardedHeaders(
    remoteAddress: string | undefined
  ): MaybePromise<boolean>
  resolveTrustedClientIp(
    remoteAddress: string | undefined,
    forwardedFor: string | string[] | undefined,
    trustedImmediatePeer?: boolean
  ): MaybePromise<string>
}

export function normalizeIp(address: string | undefined): string | undefined {
  if (!address) return undefined

  const trimmed = address.trim()
  const zoneIndex = trimmed.indexOf('%')
  const withoutZone = zoneIndex === -1 ? trimmed : trimmed.slice(0, zoneIndex)

  if (withoutZone.startsWith('::ffff:')) {
    const mapped = withoutZone.slice(7)
    if (isIP(mapped) === 4) return mapped
  }

  return withoutZone
}

function parseIpv4(address: string): Uint8Array | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null

  const bytes = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    if (!/^\d+$/.test(parts[i]!)) return null
    const value = Number(parts[i])
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    bytes[i] = value
  }

  return bytes
}

function expandIpv6Token(token: string): number[] | null {
  if (token.includes('.')) {
    const ipv4 = parseIpv4(token)
    if (!ipv4) return null
    return [(ipv4[0]! << 8) | ipv4[1]!, (ipv4[2]! << 8) | ipv4[3]!]
  }

  if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
  return [parseInt(token, 16)]
}

function parseIpv6(address: string): Uint8Array | null {
  const [headSource, tailSource] = address.split('::')
  if (address.split('::').length > 2) return null

  const headTokens = headSource ? headSource.split(':').filter(Boolean) : []
  const tailTokens = tailSource ? tailSource.split(':').filter(Boolean) : []

  const headGroups: number[] = []
  for (const token of headTokens) {
    const groups = expandIpv6Token(token)
    if (!groups) return null
    headGroups.push(...groups)
  }

  const tailGroups: number[] = []
  for (const token of tailTokens) {
    const groups = expandIpv6Token(token)
    if (!groups) return null
    tailGroups.push(...groups)
  }

  const hasCompression = address.includes('::')
  const totalGroups = headGroups.length + tailGroups.length
  if ((!hasCompression && totalGroups !== 8) || totalGroups > 8) return null

  const fillCount = hasCompression ? 8 - totalGroups : 0
  const groups = [...headGroups, ...new Array(fillCount).fill(0), ...tailGroups]
  if (groups.length !== 8) return null

  const bytes = new Uint8Array(16)
  for (let i = 0; i < groups.length; i++) {
    bytes[i * 2] = groups[i]! >> 8
    bytes[i * 2 + 1] = groups[i]! & 0xff
  }

  return bytes
}

function parseIpBytes(address: string): ParsedIp | null {
  const normalized = normalizeIp(address)
  if (!normalized) return null

  const version = isIP(normalized)
  if (version === 4) {
    const bytes = parseIpv4(normalized)
    return bytes ? { version: 4, bytes } : null
  }

  if (version === 6) {
    const bytes = parseIpv6(normalized)
    return bytes ? { version: 6, bytes } : null
  }

  return null
}

function matchesParsedCidr(
  candidate: ParsedIp,
  network: ParsedIp,
  prefix: number
): boolean {
  if (candidate.version !== network.version) return false

  const maxBits = candidate.version === 4 ? 32 : 128
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) return false

  const fullBytes = Math.floor(prefix / 8)
  const partialBits = prefix % 8

  for (let i = 0; i < fullBytes; i++) {
    if (candidate.bytes[i] !== network.bytes[i]) return false
  }

  if (partialBits === 0) return true

  const mask = 0xff << (8 - partialBits)
  return (
    (candidate.bytes[fullBytes]! & mask) === (network.bytes[fullBytes]! & mask)
  )
}

function compileTrustedEntry(entry: string): TrustedEntry | null {
  const normalizedEntry = normalizeIp(entry)
  if (!normalizedEntry) return null

  const slashIndex = normalizedEntry.indexOf('/')
  if (slashIndex === -1) return { type: 'exact', address: normalizedEntry }

  const base = normalizedEntry.slice(0, slashIndex)
  const prefix = Number.parseInt(normalizedEntry.slice(slashIndex + 1), 10)
  const network = parseIpBytes(base)
  if (!network) return null

  const maxBits = network.version === 4 ? 32 : 128
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) return null

  return {
    type: 'cidr',
    version: network.version,
    bytes: network.bytes,
    prefix
  }
}

function matchesCompiledEntry(
  normalizedAddress: string,
  parsedAddress: ParsedIp | null,
  entry: TrustedEntry
): boolean {
  if (entry.type === 'exact') return normalizedAddress === entry.address
  if (!parsedAddress) return false

  return matchesParsedCidr(
    parsedAddress,
    { version: entry.version, bytes: entry.bytes },
    entry.prefix
  )
}

export function createTrustProxyResolver(
  trustProxy: TrustProxySetting
): CompiledTrustProxy {
  if (trustProxy === true) {
    return {
      setting: trustProxy,
      shouldTrustForwardedHeaders: () => true,
      resolveTrustedClientIp: (remoteAddress, forwardedFor) => {
        const normalizedRemote = normalizeIp(remoteAddress)
        if (!normalizedRemote) return ''

        const forwardedChain = parseForwardedHeader(forwardedFor)
        return forwardedChain[0] ?? normalizedRemote
      }
    }
  }

  if (trustProxy === false) {
    return {
      setting: trustProxy,
      shouldTrustForwardedHeaders: () => false,
      resolveTrustedClientIp: (remoteAddress) =>
        normalizeIp(remoteAddress) ?? ''
    }
  }

  if (typeof trustProxy === 'number') {
    const trustedHops = trustProxy
    const isTrustedHop = (
      address: string | undefined,
      hop: number
    ): boolean => {
      return (
        Boolean(normalizeIp(address)) && trustedHops > 0 && hop < trustedHops
      )
    }

    return {
      setting: trustProxy,
      shouldTrustForwardedHeaders: (remoteAddress) =>
        isTrustedHop(remoteAddress, 0),
      resolveTrustedClientIp: (remoteAddress, forwardedFor) => {
        const normalizedRemote = normalizeIp(remoteAddress)
        if (!normalizedRemote) return ''

        const forwardedChain = parseForwardedHeader(forwardedFor)
        if (forwardedChain.length === 0) return normalizedRemote

        if (!isTrustedHop(normalizedRemote, 0)) return normalizedRemote

        for (let i = forwardedChain.length - 1; i >= 0; i--) {
          const hop = forwardedChain.length - i
          if (!isTrustedHop(forwardedChain[i], hop)) return forwardedChain[i]!
        }

        return forwardedChain[0]!
      }
    }
  }

  if (Array.isArray(trustProxy)) {
    const entries = trustProxy
      .map(compileTrustedEntry)
      .filter((entry): entry is TrustedEntry => entry !== null)
    const isTrustedHop = (address: string | undefined): boolean => {
      const normalizedAddress = normalizeIp(address)
      if (!normalizedAddress) return false

      const parsedAddress = parseIpBytes(normalizedAddress)
      for (let i = 0; i < entries.length; i++) {
        if (
          matchesCompiledEntry(normalizedAddress, parsedAddress, entries[i]!)
        ) {
          return true
        }
      }

      return false
    }

    return {
      setting: trustProxy,
      shouldTrustForwardedHeaders: (remoteAddress) =>
        isTrustedHop(remoteAddress),
      resolveTrustedClientIp: (remoteAddress, forwardedFor) => {
        const normalizedRemote = normalizeIp(remoteAddress)
        if (!normalizedRemote) return ''

        const forwardedChain = parseForwardedHeader(forwardedFor)
        if (forwardedChain.length === 0) return normalizedRemote
        if (!isTrustedHop(normalizedRemote)) return normalizedRemote

        for (let i = forwardedChain.length - 1; i >= 0; i--) {
          if (!isTrustedHop(forwardedChain[i])) return forwardedChain[i]!
        }

        return forwardedChain[0]!
      }
    }
  }

  const trustProxyFunction = trustProxy as TrustProxyFunction
  const isTrustedHop = (address: string | undefined): MaybePromise<boolean> => {
    const normalizedAddress = normalizeIp(address)
    if (!normalizedAddress) return false

    return trustProxyFunction({ remoteAddress: normalizedAddress })
  }

  return {
    setting: trustProxy,
    shouldTrustForwardedHeaders: (remoteAddress) => isTrustedHop(remoteAddress),
    resolveTrustedClientIp: async (
      remoteAddress,
      forwardedFor,
      trustedImmediatePeer
    ) => {
      const normalizedRemote = normalizeIp(remoteAddress)
      if (!normalizedRemote) return ''

      const forwardedChain = parseForwardedHeader(forwardedFor)
      if (forwardedChain.length === 0) return normalizedRemote

      const trusted
        = trustedImmediatePeer ?? (await isTrustedHop(normalizedRemote))
      return trusted ? forwardedChain[0]! : normalizedRemote
    }
  }
}

export function parseForwardedHeader(
  value: string | string[] | undefined
): string[] {
  if (!value) return []

  const result: string[] = []
  const parseSource = (source: string): void => {
    let start = 0

    while (start < source.length) {
      let end = source.indexOf(',', start)
      if (end === -1) end = source.length

      const part = normalizeIp(source.slice(start, end))
      if (part) result.push(part)

      start = end + 1
    }
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) parseSource(value[i]!)
  } else {
    parseSource(value)
  }

  return result
}

export async function shouldTrustForwardedHeaders(
  remoteAddress: string | undefined,
  trustProxy: TrustProxySetting | undefined
): Promise<boolean> {
  if (trustProxy === undefined || trustProxy === false) return false
  return await createTrustProxyResolver(trustProxy).shouldTrustForwardedHeaders(
    remoteAddress
  )
}

export async function resolveTrustedClientIp(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustProxy: TrustProxySetting | undefined,
  trustedImmediatePeer?: boolean
): Promise<string> {
  const normalizedRemote = normalizeIp(remoteAddress)
  if (!normalizedRemote || trustProxy === undefined || trustProxy === false) {
    return normalizedRemote ?? ''
  }

  return await createTrustProxyResolver(trustProxy).resolveTrustedClientIp(
    normalizedRemote,
    forwardedFor,
    trustedImmediatePeer
  )
}
