import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Duplex } from 'node:stream'

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export const OP_CONT = 0x0
export const OP_TEXT = 0x1
export const OP_BINARY = 0x2
export const OP_CLOSE = 0x8
export const OP_PING = 0x9
export const OP_PONG = 0xa

export const WS_CONNECTING = 0
export const WS_OPEN = 1
export const WS_CLOSING = 2
export const WS_CLOSED = 3

export const DEFAULT_MAX_PAYLOAD = 1024 * 1024

const MAX_SAFE_PAYLOAD = BigInt(Number.MAX_SAFE_INTEGER)
const EMPTY_BUFFER = Buffer.alloc(0)
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

const VALID_CLOSE_CODES = new Set([
  1000,
  1001,
  1002,
  1003,
  1007,
  1008,
  1009,
  1010,
  1011
])

export interface WebSocketOptions {
  /**
   * Maximum accepted message size in bytes (fragmented messages count as a whole).
   * Messages exceeding the limit fail the connection with 1009.
   * Default: 1048576 (1 MiB)
   */
  maxPayload?: number
}

export function acceptWebSocketKey(key: string): string {
  return createHash('sha1').update(key + WEBSOCKET_GUID).digest('base64')
}

export function encodeFrame(
  opcode: number,
  payload: Buffer = EMPTY_BUFFER,
  fin = true
): Buffer {
  const length = payload.length
  let headerSize = 2

  if (length >= 65536) headerSize += 8
  else if (length >= 126) headerSize += 2

  const frame = Buffer.allocUnsafe(headerSize + length)
  frame[0] = (fin ? 0x80 : 0) | opcode

  if (length < 126) {
    frame[1] = length
  } else if (length < 65536) {
    frame[1] = 126
    frame.writeUInt16BE(length, 2)
  } else {
    frame[1] = 127
    frame.writeBigUInt64BE(BigInt(length), 2)
  }

  payload.copy(frame, headerSize)
  return frame
}

export class WebSocket extends EventEmitter {
  static CONNECTING = WS_CONNECTING
  static OPEN = WS_OPEN
  static CLOSING = WS_CLOSING
  static CLOSED = WS_CLOSED

  #socket: Duplex
  #id: string = randomUUID()
  #buffer: Buffer = EMPTY_BUFFER
  #fragments: Buffer[] | null = null
  #fragmentOpcode = -1
  #maxPayload: number
  #readyState: number = WS_OPEN
  #pendingCloseCode = 1005
  #pendingCloseReason = ''
  #closeTimer: NodeJS.Timeout | undefined
  #finalized = false

  constructor(socket: Duplex, head?: Buffer, options?: WebSocketOptions) {
    super()
    this.#socket = socket
    this.#maxPayload = options?.maxPayload ?? DEFAULT_MAX_PAYLOAD

    socket.on('data', this.#onData)
    socket.on('error', this.#onSocketError)
    socket.on('close', this.#onSocketClose)

    if (head?.length) {
      queueMicrotask(() => {
        this.#processChunk(head)
      })
    }
  }

  /** Unique connection id, stable for the lifetime of this socket. */
  get id(): string {
    return this.#id
  }

  /** Connection is open and ready to communicate. */
  get readyState(): number {
    return this.#readyState
  }

  /** Configured maximum inbound message size in bytes. */
  get maxPayload(): number {
    return this.#maxPayload
  }

  send(data: string | Uint8Array): void {
    this.#assertOpen()

    const isBinary = typeof data !== 'string'
    const payload = typeof data === 'string'
      ? Buffer.from(data, 'utf8')
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data)

    this.#socket.write(encodeFrame(isBinary ? OP_BINARY : OP_TEXT, payload))
  }

  ping(data?: Uint8Array): void {
    this.#assertOpen()
    this.#socket.write(
      encodeFrame(OP_PING, data ? Buffer.from(data) : EMPTY_BUFFER)
    )
  }

  pong(data?: Uint8Array): void {
    this.#assertOpen()
    this.#socket.write(
      encodeFrame(OP_PONG, data ? Buffer.from(data) : EMPTY_BUFFER)
    )
  }

  /**
   * Starts the closing handshake with an optional status code and reason,
   * then half-closes the underlying socket.
   */
  close(code = 1000, reason = ''): void {
    if (this.#readyState >= WS_CLOSING) return

    const closingFrame = encodeFrame(
      OP_CLOSE,
      encodeClosePayload(code, reason)
    )

    this.#readyState = WS_CLOSING
    this.#pendingCloseCode = code
    this.#pendingCloseReason = reason
    this.#socket.write(closingFrame)
    this.#socket.end()

    this.#closeTimer = setTimeout(() => {
      this.#socket.destroy()
    }, 30_000)
    this.#closeTimer.unref?.()
  }

  /** Destroys the underlying socket immediately without a closing handshake. */
  terminate(): void {
    this.#clearCloseTimer()
    this.#socket.destroy()
  }

  #assertOpen(): void {
    if (this.#readyState !== WS_OPEN) {
      throw new Error(
        `WebSocket is not open: readyState ${this.#readyState}`
      )
    }
  }

  #clearCloseTimer(): void {
    if (this.#closeTimer) {
      clearTimeout(this.#closeTimer)
      this.#closeTimer = undefined
    }
  }

  #onData = (chunk: Buffer): void => {
    this.#processChunk(chunk)
  }

  #onSocketError = (error: Error): void => {
    this.#pendingCloseCode = 1006
    this.#pendingCloseReason = ''

    if (this.listenerCount('error') > 0) {
      this.emit('error', error)
    }
  }

  #onSocketClose = (): void => {
    this.#finalize()
  }

  #finalize(): void {
    // istanbul ignore next -- defensive: sockets only ever emit a single close
    if (this.#finalized) return
    this.#finalized = true
    this.#readyState = WS_CLOSED
    this.#clearCloseTimer()
    this.#socket.removeListener('data', this.#onData)
    this.#socket.removeListener('error', this.#onSocketError)
    this.#socket.removeListener('close', this.#onSocketClose)
    this.emit('close', this.#pendingCloseCode, this.#pendingCloseReason)
  }

  #failConnection(code: number, message: string): void {
    this.#pendingCloseCode = code
    this.#pendingCloseReason = ''

    if (this.#readyState === WS_OPEN) {
      this.#readyState = WS_CLOSING
      this.#socket.write(encodeFrame(OP_CLOSE, encodeClosePayload(code, '')))
    }

    if (this.listenerCount('error') > 0) {
      this.emit('error', new Error(message))
    }

    this.#socket.destroy()
  }

  #processChunk(chunk: Buffer): void {
    this.#buffer
      = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk])

    while (true) {
      const buffer = this.#buffer

      if (buffer.length < 2) return

      const first = buffer[0]!
      const second = buffer[1]!
      const fin = (first & 0x80) !== 0
      const rsv = first & 0x70
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2

      if (length === 126) {
        if (buffer.length < offset + 2) return
        length = buffer.readUInt16BE(offset)
        offset += 2
      } else if (length === 127) {
        if (buffer.length < offset + 8) return
        const extended = buffer.readBigUInt64BE(offset)
        offset += 8

        if (extended > MAX_SAFE_PAYLOAD) {
          this.#failConnection(1009, 'Message payload too large')
          return
        }

        length = Number(extended)
      }

      if (rsv !== 0) {
        this.#failConnection(1002, 'Reserved bits must be zero')
        return
      }

      const isControlFrame = opcode >= 0x8

      if (isControlFrame && (!fin || length > 125)) {
        this.#failConnection(1002, 'Invalid control frame')
        return
      }

      if (!masked) {
        this.#failConnection(1002, 'Client frames must be masked')
        return
      }

      const maskStart = offset
      const dataStart = offset + 4

      if (buffer.length < dataStart + length) return

      if (length > this.#maxPayload) {
        this.#failConnection(1009, 'Message payload too large')
        return
      }

      const payload = Buffer.allocUnsafe(length)
      buffer.copy(payload, 0, dataStart, dataStart + length)

      const mask = buffer.subarray(maskStart, dataStart)
      for (let i = 0; i < length; i++) {
        payload[i] = payload[i]! ^ mask[i & 3]!
      }

      this.#buffer
        = buffer.length === dataStart + length
          ? EMPTY_BUFFER
          : buffer.subarray(dataStart + length)

      if (isControlFrame) {
        if (!this.#handleControlFrame(opcode, payload)) return
        continue
      }

      if (
        opcode !== OP_TEXT
        && opcode !== OP_BINARY
        && opcode !== OP_CONT
      ) {
        this.#failConnection(1002, `Unknown data opcode ${opcode}`)
        return
      }

      if (opcode === OP_CONT) {
        if (this.#fragmentOpcode === -1) {
          this.#failConnection(1002, 'Unexpected continuation frame')
          return
        }

        this.#fragments!.push(payload)

        if (!fin) continue

        const assembled = Buffer.concat(this.#fragments!)
        const messageOpcode = this.#fragmentOpcode
        this.#fragments = null
        this.#fragmentOpcode = -1

        if (assembled.length > this.#maxPayload) {
          this.#failConnection(1009, 'Message payload too large')
          return
        }

        if (!this.#deliverMessage(messageOpcode, assembled)) return
        continue
      }

      if (this.#fragmentOpcode !== -1) {
        this.#failConnection(1002, 'New data frame during fragmented message')
        return
      }

      if (fin) {
        if (!this.#deliverMessage(opcode, payload)) return
        continue
      }

      this.#fragmentOpcode = opcode
      this.#fragments = [payload]
    }
  }

  #handleControlFrame(opcode: number, payload: Buffer): boolean {
    switch (opcode) {
      case OP_PING: {
        this.emit('ping', payload)
        if (this.#readyState === WS_OPEN) {
          this.#socket.write(encodeFrame(OP_PONG, payload))
        }
        return true
      }

      case OP_PONG: {
        this.emit('pong', payload)
        return true
      }

      case OP_CLOSE: {
        let code = 1005
        let reason = ''

        if (payload.length >= 2) {
          code = payload.readUInt16BE(0)

          if (!isValidReceivedCloseCode(code)) {
            this.#failConnection(1002, 'Invalid close code')
            return false
          }

          try {
            reason = payload.length > 2
              ? utf8Decoder.decode(payload.subarray(2))
              : ''
          } catch {
            this.#failConnection(1007, 'Invalid UTF-8 in close reason')
            return false
          }
        } else if (payload.length === 1) {
          this.#failConnection(1002, 'Close frame with 1-byte payload')
          return false
        }

        if (this.#readyState === WS_OPEN) {
          this.#readyState = WS_CLOSING
          this.#pendingCloseCode = code
          this.#pendingCloseReason = reason
          this.#socket.write(encodeFrame(OP_CLOSE, encodeClosePayload(code === 1005 ? 1000 : code, '')))
          this.#socket.end()
        }

        return true
      }

      default: {
        this.#failConnection(1002, `Unknown opcode ${opcode}`)
        return false
      }
    }
  }

  #deliverMessage(opcode: number, payload: Buffer): boolean {
    if (opcode === OP_TEXT) {
      try {
        utf8Decoder.decode(payload)
      } catch {
        this.#failConnection(1007, 'Invalid UTF-8 in text message')
        return false
      }
    }

    this.emit('message', payload, opcode === OP_BINARY)
    return true
  }
}

function isValidReceivedCloseCode(code: number): boolean {
  if (code >= 3000 && code <= 4999) return true
  return VALID_CLOSE_CODES.has(code)
}

function encodeClosePayload(code: number, reason: string): Buffer {
  const reasonBytes = Buffer.from(reason, 'utf8')

  if (reasonBytes.length > 123) {
    throw new RangeError('Close reason must be at most 123 bytes')
  }

  if (!Number.isInteger(code) || !isValidSentCloseCode(code)) {
    throw new RangeError(`Invalid close code: ${code}`)
  }

  const payload = Buffer.allocUnsafe(2 + reasonBytes.length)
  payload.writeUInt16BE(code, 0)
  reasonBytes.copy(payload, 2)
  return payload
}

function isValidSentCloseCode(code: number): boolean {
  if (code >= 3000 && code <= 4999) return true
  return VALID_CLOSE_CODES.has(code)
}
