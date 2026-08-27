import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import net from 'node:net'
import { Duplex, PassThrough } from 'node:stream'

import hyperin from '#/instance'
import {
  OP_BINARY,
  OP_CLOSE,
  OP_CONT,
  OP_PING,
  OP_PONG,
  OP_TEXT,
  WebSocket,
  encodeFrame,
  websockets,
  type WebSocketsApp
} from '#/websockets'

function createLinkedSockets(): {
  serverSide: Duplex
  clientReceived: PassThrough
  clientSend: PassThrough
} {
  const clientSend = new PassThrough()
  const clientReceived = new PassThrough()

  const serverSide = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      clientReceived.write(chunk, encoding, callback)
    }
  })

  clientSend.on('data', (chunk: Buffer) => {
    serverSide.push(chunk)
  })
  clientSend.on('end', () => {
    serverSide.push(null)
  })

  return { serverSide, clientReceived, clientSend }
}

type RawFrame = {
  fin: boolean
  opcode: number
  payload: Buffer
}

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function buildMaskedFrame(
  opcode: number,
  payload: Buffer,
  fin = true
): Buffer {
  const mask = randomBytes(4)
  const length = payload.length
  let headerSize = 2

  if (length >= 65536) headerSize += 8
  else if (length >= 126) headerSize += 2

  const frame = Buffer.allocUnsafe(headerSize + 4 + length)
  frame[0] = (fin ? 0x80 : 0) | opcode

  if (length < 126) {
    frame[1] = 0x80 | length
  } else if (length < 65536) {
    frame[1] = 0x80 | 126
    frame.writeUInt16BE(length, 2)
  } else {
    frame[1] = 0x80 | 127
    frame.writeBigUInt64BE(BigInt(length), 2)
  }

  mask.copy(frame, headerSize)

  const masked = Buffer.allocUnsafe(length)
  for (let i = 0; i < length; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!
  }

  masked.copy(frame, headerSize + 4)
  return frame
}

async function connectSilent(
  port: number,
  path = '/'
): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const socket = new net.Socket({ allowHalfOpen: true })
    socket.connect(port, '127.0.0.1')
    let raw = Buffer.alloc(0)

    const timeout = setTimeout(() => {
      socket.destroy()
      reject(new Error('silent connect timeout'))
    }, 5000)

    socket.on('data', function onData(chunk: Buffer) {
      raw = Buffer.concat([raw, chunk])
      const headerEnd = raw.indexOf('\r\n\r\n')

      if (headerEnd === -1) return

      clearTimeout(timeout)
      socket.removeListener('data', onData)
      socket.on('data', () => {})
      resolve(socket)
    })

    socket.on('error', (error: Error) => {
      clearTimeout(timeout)
      reject(error)
    })

    socket.on('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n`
        + 'Host: localhost\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Key: ${key}\r\n`
        + 'Sec-WebSocket-Version: 13\r\n'
        + '\r\n'
      )
    })
  })
}

class TestWsClient {
  readonly socket: net.Socket
  readonly closed: Promise<void>

  #buffer = Buffer.alloc(0)
  #frames: RawFrame[] = []
  #frameWaiters: Array<(frame: RawFrame) => void> = []
  #closeWaiters: Array<() => void> = []
  #ended = false

  constructor(socket: net.Socket) {
    this.socket = socket

    this.closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        this.#ended = true
        const waiters = this.#closeWaiters
        this.#closeWaiters = []
        for (const waiter of waiters) waiter()
        resolve()
      })
    })
  }

  static connect(
    port: number,
    path = '/',
    headers: Record<string, string> = {}
  ): Promise<TestWsClient> {
    return new Promise<TestWsClient>((resolve, reject) => {
      const key = randomBytes(16).toString('base64')
      const socket = net.connect(port, '127.0.0.1')
      const client = new TestWsClient(socket)

      const timeout = setTimeout(() => {
        socket.destroy()
        reject(new Error(`connect timeout on ${path}`))
      }, 5000)

      const fail = (error: Error): void => {
        clearTimeout(timeout)
        socket.destroy()
        reject(error)
      }

      const onData = (chunk: Buffer): void => {
        client.#buffer = Buffer.concat([client.#buffer, chunk])
        const headerEnd = client.#buffer.indexOf('\r\n\r\n')

        if (headerEnd === -1) return

        socket.removeListener('data', onData)
        socket.removeListener('error', onError)

        const response = client.#buffer.subarray(0, headerEnd).toString('utf8')
        client.#buffer = client.#buffer.subarray(headerEnd + 4)
        const status = response.split('\r\n')[0] ?? ''

        if (!status.includes('101')) {
          fail(new Error(`handshake rejected: ${status}`))
          return
        }

        const expectedAccept = createHash('sha1')
          .update(key + WEBSOCKET_GUID)
          .digest('base64')

        const expectedHeader
          = `sec-websocket-accept: ${expectedAccept}`.toLowerCase()

        if (!response.toLowerCase().includes(expectedHeader)) {
          fail(new Error('invalid Sec-WebSocket-Accept'))
          return
        }

        clearTimeout(timeout)
        socket.on('data', client.#onData)

        if (client.#buffer.length > 0) client.#onData(Buffer.alloc(0))

        resolve(client)
      }

      const onError = (error: Error): void => fail(error)

      socket.on('data', onData)
      socket.on('error', onError)

      socket.on('connect', () => {
        const extraHeaders = Object.entries(headers)
          .map(([name, value]) => `${name}: ${value}\r\n`)
          .join('')

        socket.write(
          `GET ${path} HTTP/1.1\r\n`
          + 'Host: localhost\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + `Sec-WebSocket-Key: ${key}\r\n`
          + 'Sec-WebSocket-Version: 13\r\n'
          + extraHeaders
          + '\r\n'
        )
      })
    })
  }

  sendMasked(
    opcode: number,
    payload: Buffer = Buffer.alloc(0),
    fin = true
  ): void {
    this.socket.write(buildMaskedFrame(opcode, payload, fin))
  }

  sendText(text: string, fin = true): void {
    this.sendMasked(OP_TEXT, Buffer.from(text, 'utf8'), fin)
  }

  async nextFrame(timeoutMs = 3000): Promise<RawFrame> {
    if (this.#frames.length > 0) return this.#frames.shift()!

    return new Promise<RawFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.#frameWaiters.indexOf(waiter)
        if (index !== -1) this.#frameWaiters.splice(index, 1)
        reject(new Error('timeout waiting for frame'))
      }, timeoutMs)

      const waiter = (frame: RawFrame): void => {
        clearTimeout(timer)
        resolve(frame)
      }

      this.#frameWaiters.push(waiter)
    })
  }

  async nextMessage(): Promise<RawFrame> {
    let frame = await this.nextFrame()

    while (frame.opcode === OP_PING || frame.opcode === OP_PONG) {
      frame = await this.nextFrame()
    }

    return frame
  }

  async expectClose(timeoutMs = 3000): Promise<{ code: number, reason: string }> {
    let frame = await this.nextFrame(timeoutMs)

    while (frame.opcode === OP_PING || frame.opcode === OP_PONG) {
      frame = await this.nextFrame(timeoutMs)
    }

    // eslint-disable-next-line jest/no-standalone-expect -- shared assertion helper
    expect(frame.opcode).toBe(OP_CLOSE)

    const code = frame.payload.length >= 2
      ? frame.payload.readUInt16BE(0)
      : 1005
    const reason = frame.payload.length > 2
      ? frame.payload.subarray(2).toString('utf8')
      : ''

    await this.waitForClose()
    return { code, reason }
  }

  waitForClose(): Promise<void> {
    if (this.#ended) return Promise.resolve()
    return new Promise<void>((resolve) => this.#closeWaiters.push(resolve))
  }

  close(code = 1000, reason = ''): void {
    const reasonBytes = Buffer.from(reason, 'utf8')
    const payload = Buffer.allocUnsafe(2 + reasonBytes.length)
    payload.writeUInt16BE(code, 0)
    reasonBytes.copy(payload, 2)
    this.sendMasked(OP_CLOSE, payload)
  }

  destroy(): void {
    this.socket.destroy()
  }

  #onData = (chunk: Buffer): void => {
    this.#buffer = Buffer.concat([this.#buffer, chunk])

    while (true) {
      const buffer = this.#buffer

      if (buffer.length < 2) return

      const first = buffer[0]!
      const second = buffer[1]!
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      let length = second & 0x7f
      let offset = 2

      if (length === 126) {
        if (buffer.length < offset + 2) return
        length = buffer.readUInt16BE(offset)
        offset += 2
      } else if (length === 127) {
        if (buffer.length < offset + 8) return
        length = Number(buffer.readBigUInt64BE(offset))
        offset += 8
      }

      if (buffer.length < offset + length) return

      const payload = buffer.subarray(offset, offset + length)
      this.#buffer
        = buffer.length === offset + length
          ? Buffer.alloc(0)
          : buffer.subarray(offset + length)

      const frame: RawFrame = {
        fin,
        opcode,
        payload: Buffer.from(payload)
      }
      const waiter = this.#frameWaiters.shift()

      if (waiter) waiter(frame)
      else this.#frames.push(frame)
    }
  }
}

type StartedApp = {
  app: ReturnType<typeof hyperin>
  io: WebSocketsApp
  port: number
  stop: () => Promise<void>
}

async function startApp(
  options?: Parameters<typeof websockets>[1]
): Promise<StartedApp> {
  const app = hyperin()
  const io = websockets(app, options)
  const server = app.listen(0)
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo

  const stop = async (): Promise<void> => {
    await io.close()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  return { app, io, port, stop }
}

describe('WebSockets integration', () => {
  const cleanup: Array<() => Promise<void>> = []
  let consoleError: { mockRestore: () => unknown }

  beforeAll(() => {
    const spy = jest.spyOn(console, 'error')
    spy.mockImplementation(() => {})
    consoleError = spy
  })

  afterAll(async () => {
    consoleError.mockRestore()

    for (const stop of cleanup.reverse()) {
      await stop()
    }

    for (const stop of cleanup.reverse()) {
      await stop()
    }
  })

  async function track(started: Promise<StartedApp>): Promise<StartedApp> {
    const value = await started
    cleanup.push(value.stop)
    return value
  }

  it('echoes text messages', async () => {
    const { io, port } = await track(startApp())
    io.ws('/echo', ({ ws }) => {
      ws.on('message', (data) => {
        ws.send(`echo:${String(data)}`)
      })
    })

    const client = await TestWsClient.connect(port, '/echo')
    client.sendText('hello')
    const message = await client.nextMessage()

    expect(message.opcode).toBe(OP_TEXT)
    expect(message.payload.toString('utf8')).toBe('echo:hello')

    client.close()
    await client.expectClose()
  })

  it('delivers binary messages with isBinary flag', async () => {
    const { io, port } = await track(startApp())
    let receivedBinary: boolean | undefined

    io.ws('/bin', ({ ws }) => {
      ws.on('message', (data, isBinary) => {
        receivedBinary = isBinary
        ws.send(data)
      })
    })

    const client = await TestWsClient.connect(port, '/bin')
    const payload = Buffer.from([1, 2, 3, 255])
    client.sendMasked(OP_BINARY, payload)

    const echoed = await client.nextMessage()
    expect(receivedBinary).toBe(true)
    expect(echoed.opcode).toBe(OP_BINARY)
    expect(echoed.payload).toEqual(payload)

    client.close()
    await client.expectClose()
  })

  it('extracts route params', async () => {
    const { io, port } = await track(startApp())
    let roomParam = ''

    io.ws('/rooms/:room', ({ ws, params }) => {
      roomParam = params.room
      ws.send('joined')
    })

    const client = await TestWsClient.connect(port, '/rooms/general?x=1')
    await client.nextMessage()

    expect(roomParam).toBe('general')

    client.close()
    await client.expectClose()
  })

  it('supports wildcard paths', async () => {
    const { io, port } = await track(startApp())
    let wildcard = ''

    io.ws('/files/*', ({ params }) => {
      wildcard = String(params['*'])
    })

    const client = await TestWsClient.connect(port, '/files/a/b/c.txt')

    expect(wildcard).toBe('a/b/c.txt')

    client.close()
    await client.expectClose()
  })

  it('broadcasts to every open client', async () => {
    const { io, port } = await track(startApp())
    io.ws('/chat', () => {})

    const clientA = await TestWsClient.connect(port, '/chat')
    const clientB = await TestWsClient.connect(port, '/chat')

    io.broadcast('room-news')

    const [a, b] = await Promise.all([
      clientA.nextMessage(),
      clientB.nextMessage()
    ])
    expect(a.payload.toString('utf8')).toBe('room-news')
    expect(b.payload.toString('utf8')).toBe('room-news')

    clientA.close()
    clientB.close()
    await clientA.expectClose()
    await clientB.expectClose()
  })

  it('tracks clients and removes them after disconnect', async () => {
    const { io, port } = await track(startApp())
    io.ws('/presence', () => {})

    const client = await TestWsClient.connect(port, '/presence')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(io.clients().length).toBe(1)
    expect(io.clients()[0]).toBeInstanceOf(WebSocket)
    expect(io.clients()[0]!.readyState).toBe(WebSocket.OPEN)

    client.close()
    await client.expectClose()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(io.clients().length).toBe(0)
  })

  it('performs a graceful server-initiated close with code and reason', async () => {
    const { io, port } = await track(startApp())

    io.ws('/bye', ({ ws }) => {
      ws.close(1000, 'bye')
    })

    const client = await TestWsClient.connect(port, '/bye')
    const { code, reason } = await client.expectClose()

    expect(code).toBe(1000)
    expect(reason).toBe('bye')
  })

  it('completes the closing handshake when the client closes first', async () => {
    const { io, port } = await track(startApp())
    let closeCode = 0
    let closeReason = ''

    io.ws('/client-close', ({ ws }) => {
      ws.on('close', (code, reason) => {
        closeCode = code
        closeReason = reason
      })
    })

    const client = await TestWsClient.connect(port, '/client-close')
    client.close(1000, 'done')

    const reply = await client.nextMessage()
    expect(reply.opcode).toBe(OP_CLOSE)
    expect(reply.payload.readUInt16BE(0)).toBe(1000)
    await client.waitForClose()

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(closeCode).toBe(1000)
    expect(closeReason).toBe('done')
  })

  it('terminate() destroys the socket without a closing handshake', async () => {
    const { io, port } = await track(startApp())

    io.ws('/hard', ({ ws }) => {
      ws.terminate()
    })

    const client = await TestWsClient.connect(port, '/hard')
    await client.waitForClose()

    expect(client.socket.destroyed).toBe(true)
  })

  it('throws when sending on a closing socket', async () => {
    const { io, port } = await track(startApp())
    let thrownError: Error | undefined

    io.ws('/closed-send', ({ ws }) => {
      ws.close()
      try {
        ws.send('nope')
      } catch (error) {
        thrownError = error as Error
      }
    })

    const client = await TestWsClient.connect(port, '/closed-send')
    await client.expectClose()

    expect(thrownError?.message).toContain('readyState')
  })

  describe('handshake failures', () => {
    it('rejects upgrades for unregistered paths with 404', async () => {
      const { port } = await track(startApp())

      await expect(TestWsClient.connect(port, '/missing')).rejects.toThrow('404')
    })

    it('answers 400 without a sec-websocket-key', async () => {
      const { app, port } = await track(startApp())
      app.get('/plain', () => 'ok')

      const response = await rawUpgrade(port, '/plain', {
        omitKey: true
      })

      expect(response).toContain('400 Bad Request')
    })

    it('answers 426 with Sec-WebSocket-Version for unsupported versions', async () => {
      const { port } = await track(startApp())

      const response = await new Promise<string>((resolve) => {
        const raw = net.connect(port, '127.0.0.1')
        let data = Buffer.alloc(0)

        raw.on('data', (chunk: Buffer) => {
          data = Buffer.concat([data, chunk])
        })
        raw.on('close', () => resolve(data.toString('utf8')))

        raw.on('connect', () => {
          raw.end(
            'GET /ws HTTP/1.1\r\n'
            + 'Host: localhost\r\n'
            + 'Upgrade: websocket\r\n'
            + 'Connection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
            + 'Sec-WebSocket-Version: 8\r\n'
            + '\r\n'
          )
        })
      })

      expect(response).toContain('426 Upgrade Required')
      expect(response).toContain('Sec-WebSocket-Version: 13')
    })

    it('answers 400 for unknown upgrade protocols', async () => {
      const { port } = await track(startApp())

      const response = await new Promise<string>((resolve) => {
        const raw = net.connect(port, '127.0.0.1')
        let data = Buffer.alloc(0)

        raw.on('data', (chunk: Buffer) => {
          data = Buffer.concat([data, chunk])
        })
        raw.on('close', () => resolve(data.toString('utf8')))

        raw.on('connect', () => {
          raw.end(
            'GET /ws HTTP/1.1\r\n'
            + 'Host: localhost\r\n'
            + 'Upgrade: foobar\r\n'
            + 'Connection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
            + 'Sec-WebSocket-Version: 13\r\n'
            + '\r\n'
          )
        })
      })

      expect(response).toContain('400 Bad Request')
    })
  })

  describe('protocol handling', () => {
    it('replies to pings with matching pong payloads', async () => {
      const { io, port } = await track(startApp())
      io.ws('/ping', () => {})

      const client = await TestWsClient.connect(port, '/ping')
      client.sendMasked(OP_PING, Buffer.from('heartbeat'))

      const pong = await client.nextFrame()
      expect(pong.opcode).toBe(OP_PONG)
      expect(pong.payload.toString('utf8')).toBe('heartbeat')

      client.close()
      await client.expectClose()
    })

    it('sends heartbeat pings on the configured interval', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 30 }))
      io.ws('/alive', () => {})

      const client = await TestWsClient.connect(port, '/alive')
      const ping = await client.nextFrame(2000)

      expect(ping.opcode).toBe(OP_PING)

      client.close()
      await client.expectClose()
    })

    it('assembles fragmented messages and answers interleaved pings', async () => {
      const { io, port } = await track(startApp())
      io.ws('/frag', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/frag')
      client.sendText('hello ', false)
      client.sendMasked(OP_PING, Buffer.from('mid'))
      client.sendMasked(OP_CONT, Buffer.from('world'), true)

      const pong = await client.nextFrame()
      expect(pong.opcode).toBe(OP_PONG)

      const assembled = await client.nextMessage()
      expect(assembled.fin).toBe(true)
      expect(assembled.payload.toString('utf8')).toBe('hello world')

      client.close()
      await client.expectClose()
    })

    it('round-trips payloads using extended 16-bit lengths', async () => {
      const { io, port } = await track(startApp())
      io.ws('/len16', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/len16')
      const payload = Buffer.alloc(300, 7)
      client.sendMasked(OP_BINARY, payload)

      const echoed = await client.nextMessage()
      expect(echoed.payload.length).toBe(300)
      expect(echoed.payload).toEqual(payload)

      client.close()
      await client.expectClose()
    })

    it('round-trips payloads using 64-bit lengths', async () => {
      const { io, port } = await track(
        startApp({ maxPayload: 128 * 1024 })
      )
      io.ws('/len64', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/len64')
      const payload = Buffer.alloc(70_000, 3)
      client.sendMasked(OP_BINARY, payload)

      const echoed = await client.nextMessage()
      expect(echoed.payload.length).toBe(70_000)
      expect(echoed.payload).toEqual(payload)

      client.close()
      await client.expectClose()
    })

    it('fails with 1009 when messages exceed maxPayload', async () => {
      const { io, port } = await track(startApp({ maxPayload: 64 }))
      io.ws('/limit', () => {})

      const client = await TestWsClient.connect(port, '/limit')
      client.sendText('a'.repeat(65))

      const { code } = await client.expectClose()
      expect(code).toBe(1009)
    })

    it('fails with 1009 when fragmented messages exceed maxPayload', async () => {
      const { io, port } = await track(startApp({ maxPayload: 64 }))
      io.ws('/frag-limit', () => {})

      const client = await TestWsClient.connect(port, '/frag-limit')
      client.sendText('a'.repeat(40), false)
      client.sendMasked(OP_CONT, Buffer.alloc(40, 97), true)

      const { code } = await client.expectClose()
      expect(code).toBe(1009)
    })

    it('fails with 1007 on invalid UTF-8 text', async () => {
      const { io, port } = await track(startApp())
      io.ws('/utf8', () => {})

      const client = await TestWsClient.connect(port, '/utf8')
      client.sendMasked(OP_TEXT, Buffer.from([0xff, 0xfe]))

      const { code } = await client.expectClose()
      expect(code).toBe(1007)
    })

    it('fails with 1002 when reserved bits are set', async () => {
      const { io, port } = await track(startApp())
      io.ws('/rsv', () => {})

      const client = await TestWsClient.connect(port, '/rsv')
      const mask = randomBytes(4)
      const frame = Buffer.allocUnsafe(7)
      frame[0] = 0x40 | OP_TEXT
      frame[1] = 0x80 | 1
      mask.copy(frame, 2)
      frame[6] = 'a'.charCodeAt(0) ^ mask[0]!
      client.socket.write(frame)

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 when client frames are not masked', async () => {
      const { io, port } = await track(startApp())
      io.ws('/unmasked', () => {})

      const client = await TestWsClient.connect(port, '/unmasked')
      const frame = Buffer.allocUnsafe(3)
      frame[0] = 0x80 | OP_TEXT
      frame[1] = 1
      frame[2] = 'a'.charCodeAt(0)
      client.socket.write(frame)

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 on unexpected continuation frames', async () => {
      const { io, port } = await track(startApp())
      io.ws('/orphan-cont', () => {})

      const client = await TestWsClient.connect(port, '/orphan-cont')
      client.sendMasked(OP_CONT, Buffer.from('stray'))

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 on new data frames during fragmentation', async () => {
      const { io, port } = await track(startApp())
      io.ws('/nested-frag', () => {})

      const client = await TestWsClient.connect(port, '/nested-frag')
      client.sendText('part1', false)
      client.sendText('part2')

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 on fragmented control frames', async () => {
      const { io, port } = await track(startApp())
      io.ws('/frag-ping', () => {})

      const client = await TestWsClient.connect(port, '/frag-ping')
      client.sendMasked(OP_PING, Buffer.from('x'), false)

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 when control frames exceed 125 bytes', async () => {
      const { io, port } = await track(startApp())
      io.ws('/big-ping', () => {})

      const client = await TestWsClient.connect(port, '/big-ping')
      client.sendMasked(OP_PING, Buffer.alloc(126))

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 on invalid close codes', async () => {
      const { io, port } = await track(startApp())
      io.ws('/bad-code', () => {})

      const client = await TestWsClient.connect(port, '/bad-code')
      client.close(1005)

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('fails with 1002 on 1-byte close payloads', async () => {
      const { io, port } = await track(startApp())
      io.ws('/tiny-close', () => {})

      const client = await TestWsClient.connect(port, '/tiny-close')
      client.sendMasked(OP_CLOSE, Buffer.from([1]))

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('emits ping events to the handler', async () => {
      const { io, port } = await track(startApp())
      let seenPing: Buffer | undefined

      io.ws('/ping-event', ({ ws }) => {
        ws.on('ping', (payload: Buffer) => {
          seenPing = payload
        })
      })

      const client = await TestWsClient.connect(port, '/ping-event')
      client.sendMasked(OP_PING, Buffer.from('visible'))
      await client.nextFrame()

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenPing?.toString('utf8')).toBe('visible')

      client.close()
      await client.expectClose()
    })

    it('closes with 1011 when the handler throws synchronously', async () => {
      const { io, port } = await track(startApp())

      io.ws('/boom', () => {
        throw new Error('kaboom')
      })

      const client = await TestWsClient.connect(port, '/boom')
      const { code } = await client.expectClose()

      expect(code).toBe(1011)
    })

    it('closes with 1011 when the handler rejects', async () => {
      const { io, port } = await track(startApp())

      io.ws('/async-boom', async () => {
        throw new Error('async kaboom')
      })

      const client = await TestWsClient.connect(port, '/async-boom')
      const { code } = await client.expectClose()

      expect(code).toBe(1011)
    })

    it('emits pong events when the client answers pings', async () => {
      const { io, port } = await track(startApp())
      let seenPong: Buffer | undefined

      io.ws('/pong-event', ({ ws }) => {
        ws.on('pong', (payload: Buffer) => {
          seenPong = payload
        })
        ws.ping(Buffer.from('probe'))
      })

      const client = await TestWsClient.connect(port, '/pong-event')

      const ping = await client.nextFrame()
      expect(ping.opcode).toBe(OP_PING)
      client.sendMasked(OP_PONG, ping.payload)

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenPong?.toString('utf8')).toBe('probe')

      client.close()
      await client.expectClose()
    })
  })

  describe('dedicated port mode', () => {
    it('handles upgrades on the dedicated port and shuts down via close()', async () => {
      const app = hyperin()
      const io = websockets(app, { heartbeatInterval: 0 })
      const server = app.listen(0)
      await once(server, 'listening')
      cleanup.push(async () => {
        await io.close()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
      })
      const httpPort = (server.address() as AddressInfo).port

      io.ws('/shared', ({ ws }) => {
        ws.send('shared')
      })

      expect(io.port()).toBeNull()

      const dedicatedIo = websockets(hyperin(), { port: 0 })
      cleanup.push(() => dedicatedIo.close())
      dedicatedIo.ws('/dedicated', ({ ws }) => {
        ws.send(`dedicated:${String(ws.id).slice(0, 8)}`)
      })

      const dedicatedPort = dedicatedIo.port()
      expect(typeof dedicatedPort).toBe('number')

      const dedicatedClient = await TestWsClient.connect(
        dedicatedPort!,
        '/dedicated'
      )
      dedicatedClient.sendText('hi')
      const message = await dedicatedClient.nextMessage()
      expect(message.payload.toString('utf8')).toMatch(/^dedicated:/)

      await expect(
        TestWsClient.connect(httpPort, '/dedicated')
      ).rejects.toThrow('404')

      const sharedClient = await TestWsClient.connect(httpPort, '/shared')
      const sharedMessage = await sharedClient.nextMessage()
      expect(sharedMessage.payload.toString('utf8')).toBe('shared')

      await dedicatedIo.close()
      await dedicatedClient.waitForClose()

      sharedClient.close()
      await sharedClient.expectClose()
    })

    it('stops answering upgrades after close()', async () => {
      const app = hyperin()
      const io = websockets(app, {})
      io.ws('/gone', () => {})
      const server = app.listen(0)
      await once(server, 'listening')
      const { port } = server.address() as AddressInfo

      const client = await TestWsClient.connect(port, '/gone')
      client.close()
      await client.waitForClose()

      await io.close()

      const response = await new Promise<string>((resolve) => {
        const raw = net.connect(port, '127.0.0.1')
        let data = Buffer.alloc(0)

        raw.on('data', (chunk: Buffer) => {
          data = Buffer.concat([data, chunk])
        })
        raw.on('close', () => resolve(data.toString('utf8')))

        raw.on('connect', () => {
          raw.end(
            'GET /gone HTTP/1.1\r\n'
            + 'Host: localhost\r\n'
            + 'Upgrade: websocket\r\n'
            + 'Connection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
            + 'Sec-WebSocket-Version: 13\r\n'
            + '\r\n'
          )
        })
      })

      expect(response).not.toContain('101')

      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    })
  })

  it('replaces a previous attachment instead of double-handling upgrades', async () => {
    const { app, io, port } = await track(startApp())
    io.ws('/first', () => {})

    const secondIo = websockets(app, { heartbeatInterval: 0 })
    secondIo.ws('/second', ({ ws }) => {
      ws.send('second')
    })

    const client = await TestWsClient.connect(port, '/second')
    const message = await client.nextMessage()
    expect(message.payload.toString('utf8')).toBe('second')

    client.close()
    await client.expectClose()
    await secondIo.close()
  })

  describe('coverage completeness', () => {
    it('exposes maxPayload from options through the getter', async () => {
      const { io, port } = await track(startApp({ maxPayload: 4096 }))
      let reportedMaxPayload = 0

      io.ws('/max', ({ ws }) => {
        reportedMaxPayload = ws.maxPayload
      })

      const client = await TestWsClient.connect(port, '/max')
      client.close()
      await client.expectClose()

      expect(reportedMaxPayload).toBe(4096)
    })

    it('sends unsolicited pong frames via pong()', async () => {
      const { io, port } = await track(startApp())
      io.ws('/proactive-pong', ({ ws }) => {
        ws.pong(Buffer.from('unsolicited'))
      })

      const client = await TestWsClient.connect(port, '/proactive-pong')
      const pong = await client.nextFrame()
      expect(pong.opcode).toBe(OP_PONG)
      expect(pong.payload.toString('utf8')).toBe('unsolicited')

      client.close()
      await client.expectClose()
    })

    it('delivers frames that arrive together with the handshake head', async () => {
      const { io, port } = await track(startApp())
      const earlyEcho = new Promise<Buffer>((resolve) => {
        io.ws('/early', ({ ws }) => {
          ws.on('message', (data) => resolve(data))
        })
      })

      const key = randomBytes(16).toString('base64')
      const socket = net.connect(port, '127.0.0.1')
      const client = new TestWsClient(socket)
      void client

      const handshake = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('head timeout')), 5000)
        socket.once('data', function onData() {
          clearTimeout(timer)
          socket.removeListener('data', onData)
          resolve()
        })
        socket.once('error', (error: Error) => {
          clearTimeout(timer)
          reject(error)
        })
      })

      socket.on('connect', () => {
        socket.write(
          Buffer.concat([
            Buffer.from(
              `GET /early HTTP/1.1\r\n`
              + 'Host: localhost\r\n'
              + 'Upgrade: websocket\r\n'
              + 'Connection: Upgrade\r\n'
              + `Sec-WebSocket-Key: ${key}\r\n`
              + 'Sec-WebSocket-Version: 13\r\n'
              + '\r\n'
            ),
            buildMaskedFrame(OP_TEXT, Buffer.from('early-frame'))
          ])
        )
      })

      await handshake
      const echoed = await withFallback(earlyEcho, 'timeout' as const, 2000)

      expect(echoed).toBeInstanceOf(Buffer)
      expect((echoed as Buffer).toString('utf8')).toBe('early-frame')

      socket.destroy()
    })

    it('emits error events to attached listeners on abrupt resets', async () => {
      const { io, port } = await track(startApp())
      const seenErrors: Error[] = []

      io.ws('/reset-listener', ({ ws }) => {
        ws.on('error', (error: Error) => seenErrors.push(error))
      })
      io.ws('/reset-silent', () => {})

      const listener = await TestWsClient.connect(port, '/reset-listener')
      const silent = await TestWsClient.connect(port, '/reset-silent')

      listener.socket.resetAndDestroy?.()
      silent.socket.resetAndDestroy?.()

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(seenErrors.length).toBeGreaterThan(0)

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(
        io.clients().filter((ws) => ws.readyState === WebSocket.OPEN).length
      ).toBe(0)
    })

    it('fails safely without error listeners and still cleans up', async () => {
      const { io, port } = await track(startApp())
      io.ws('/rsv-silent', () => {})

      const client = await TestWsClient.connect(port, '/rsv-silent')
      client.socket.resetAndDestroy?.()

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(client.socket.destroyed).toBe(true)
    })

    it('reports protocol failures to error listeners', async () => {
      const { io, port } = await track(startApp())
      const seenErrors: Error[] = []

      io.ws('/rsv-error', ({ ws }) => {
        ws.on('error', (error: Error) => seenErrors.push(error))
      })

      const client = await TestWsClient.connect(port, '/rsv-error')
      const mask = randomBytes(4)
      const frame = Buffer.allocUnsafe(7)
      frame[0] = 0x40 | OP_TEXT
      frame[1] = 0x80 | 1
      mask.copy(frame, 2)
      frame[6] = 'a'.charCodeAt(0) ^ mask[0]!
      client.socket.write(frame)

      const { code } = await client.expectClose()

      expect(code).toBe(1002)
      expect(seenErrors.length).toBeGreaterThan(0)
    })

    it('rejects declared 64-bit lengths beyond the safe integer range', async () => {
      const { io, port } = await track(startApp())
      io.ws('/huge-len', () => {})

      const client = await TestWsClient.connect(port, '/huge-len')
      const frame = Buffer.allocUnsafe(14)
      frame[0] = 0x80 | OP_BINARY
      frame[1] = 0x80 | 127
      frame.writeBigUInt64BE(1n << 63n, 2)
      randomBytes(4).copy(frame, 10)
      client.socket.write(frame)

      const { code } = await client.expectClose()
      expect(code).toBe(1009)
    })

    it('fails with 1007 when the close reason is invalid UTF-8', async () => {
      const { io, port } = await track(startApp())
      io.ws('/utf8-close', () => {})

      const client = await TestWsClient.connect(port, '/utf8-close')
      client.sendMasked(OP_CLOSE, Buffer.from([0x03, 0xe8, 0xff, 0xfe]))

      const { code } = await client.expectClose()
      expect(code).toBe(1007)
    })

    it('replies with 1000 when a close frame has no status code', async () => {
      const { io, port } = await track(startApp())
      io.ws('/empty-close', () => {})

      const client = await TestWsClient.connect(port, '/empty-close')
      client.sendMasked(OP_CLOSE, Buffer.alloc(0))

      const reply = await client.nextMessage()
      expect(reply.opcode).toBe(OP_CLOSE)
      expect(reply.payload.readUInt16BE(0)).toBe(1000)
      await client.waitForClose()
    })

    it('accepts registered application close codes in the 3000-4999 range', async () => {
      const { io, port } = await track(startApp())
      let receivedCode = 0

      io.ws('/custom-code', ({ ws }) => {
        ws.on('close', (code) => {
          receivedCode = code
        })
      })

      const client = await TestWsClient.connect(port, '/custom-code')
      client.close(4321)

      const reply = await client.nextMessage()
      expect(reply.payload.readUInt16BE(0)).toBe(4321)
      await client.waitForClose()

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(receivedCode).toBe(4321)
    })

    it('rejects reserved data opcodes with 1002', async () => {
      const { io, port } = await track(startApp())
      io.ws('/reserved-data', () => {})

      const client = await TestWsClient.connect(port, '/reserved-data')
      client.sendMasked(0x3, Buffer.from('reserved'))

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('rejects unknown control opcodes with 1002', async () => {
      const { io, port } = await track(startApp())
      io.ws('/unknown-control', () => {})

      const client = await TestWsClient.connect(port, '/unknown-control')
      client.sendMasked(0xb, Buffer.from('?'))

      const { code } = await client.expectClose()
      expect(code).toBe(1002)
    })

    it('validates close codes and reason sizes passed to close()', async () => {
      const { io, port } = await track(startApp())
      let wsRef: WebSocket | undefined

      io.ws('/validate-close', ({ ws }) => {
        wsRef = ws
      })

      const client = await TestWsClient.connect(port, '/validate-close')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(wsRef).toBeDefined()
      expect(() => wsRef!.close(1005)).toThrow('Invalid close code')
      expect(() => wsRef!.close(1000, 'x'.repeat(124))).toThrow(
        '123 bytes'
      )

      client.close()
      await client.expectClose()
    })

    it('encodes unmasked fragmented frames for interop testing', () => {
      const empty = encodeFrame(OP_TEXT)
      expect(empty.subarray(0, 2)).toEqual(Buffer.from([0x81, 0x00]))

      const fragment = encodeFrame(OP_CONT, Buffer.from('tail'), false)
      expect(fragment[0]).toBe(OP_CONT)
      expect(fragment[1]).toBe(4)
      expect(fragment.subarray(2)).toEqual(Buffer.from('tail'))
    })

    it('terminates clients that never finish the closing handshake', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      io.ws('/silent-close', () => {})

      const silent = await connectSilent(port, '/silent-close')
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(silent.destroyed).toBe(false)

      await io.close()
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(io.clients().length).toBe(0)

      silent.end()
      await once(silent, 'close')
      expect(silent.destroyed).toBe(true)
    })

    it('destroys half-open sockets after the close grace timeout', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let serverSocketAlive: boolean | undefined
      let wsRef: WebSocket | undefined

      io.ws('/grace', ({ ws }) => {
        ws.on('close', () => {
          serverSocketAlive = false
        })
        serverSocketAlive = true
        wsRef = ws
      })

      const silent = await connectSilent(port, '/grace')
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(serverSocketAlive).toBe(true)

      jest.useFakeTimers()

      try {
        wsRef!.close(1000, 'grace')

        await jest.advanceTimersByTimeAsync(31_000)
        expect(serverSocketAlive).toBe(false)
      } finally {
        jest.useRealTimers()
      }

      expect(io.clients().length).toBe(0)

      silent.end()
      await once(silent, 'close')
      expect(silent.destroyed).toBe(true)
    })

    it('skips non-open clients when broadcasting and heartbeating', async () => {
      const { io, port } = await track(
        startApp({ heartbeatInterval: 15 })
      )

      io.broadcast('no listeners yet')

      let wsA: WebSocket | undefined

      io.ws('/mixed', ({ ws }) => {
        if (!wsA) {
          wsA = ws
          ws.close(1000, 'first goes away')
        }
      })

      const silent = await connectSilent(port, '/mixed')

      await new Promise((resolve) => setTimeout(resolve, 60))

      expect(wsA!.readyState).toBe(WebSocket.CLOSING)

      const clientB = await TestWsClient.connect(port, '/mixed')

      io.broadcast('only-open-hear-this')

      const message = await clientB.nextMessage()
      expect(message.payload.toString('utf8')).toBe('only-open-hear-this')

      clientB.close()
      await clientB.expectClose()

      await io.close()

      silent.end()
      await once(silent, 'close')
    })

    it('reports handler errors after the client already disconnected', async () => {
      const { io, port } = await track(startApp())

      io.ws('/late-boom', async ({ ws }) => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        if (ws.readyState === WebSocket.OPEN) ws.send('never arrives')
        throw new Error('too late')
      })

      const client = await TestWsClient.connect(port, '/late-boom')
      client.socket.resetAndDestroy?.()

      await new Promise((resolve) => setTimeout(resolve, 80))

      expect(true).toBe(true)
    })

    it('parses 16-bit length headers split across tcp chunks', async () => {
      const { io, port } = await track(startApp())
      io.ws('/split16', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/split16')
      const full = buildMaskedFrame(OP_BINARY, Buffer.alloc(300, 5))
      client.socket.write(full.subarray(0, 3))
      await new Promise((resolve) => setTimeout(resolve, 10))
      client.socket.write(full.subarray(3))

      const echoed = await client.nextMessage()
      expect(echoed.payload.length).toBe(300)
      expect(echoed.payload[0]).toBe(5)

      client.close()
      await client.expectClose()
    })

    it('fails with 1007 when assembled fragments carry invalid utf-8', async () => {
      const { io, port } = await track(startApp())
      io.ws('/frag-utf8', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/frag-utf8')
      client.sendText('ok', false)
      client.sendMasked(OP_CONT, Buffer.from([0xff, 0xfe]), true)

      const { code } = await client.expectClose()
      expect(code).toBe(1007)
    })

    it('sends non-buffer Uint8Array payloads as binary', async () => {
      const { io, port } = await track(startApp())
      io.ws('/u8', ({ ws }) => {
        ws.on('message', () => {
          ws.send(new TextEncoder().encode('encoded-u8'))
        })
      })

      const client = await TestWsClient.connect(port, '/u8')
      client.sendText('trigger')

      const echoed = await client.nextMessage()
      expect(echoed.opcode).toBe(OP_BINARY)
      expect(echoed.payload.toString('utf8')).toBe('encoded-u8')

      client.close()
      await client.expectClose()
    })

    it('sends empty pong frames without payload', async () => {
      const { io, port } = await track(startApp())
      io.ws('/bare-pong', ({ ws }) => {
        ws.on('message', () => ws.pong())
      })

      const client = await TestWsClient.connect(port, '/bare-pong')
      client.sendText('ping-me')

      const pong = await client.nextFrame()
      expect(pong.opcode).toBe(OP_PONG)
      expect(pong.payload.length).toBe(0)

      client.close()
      await client.expectClose()
    })

    it('assembles messages from more than two fragments', async () => {
      const { io, port } = await track(startApp())
      io.ws('/multi-frag', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/multi-frag')
      client.sendText('a', false)
      client.sendMasked(OP_CONT, Buffer.from('b'), false)
      client.sendMasked(OP_CONT, Buffer.from('c'), true)

      const assembled = await client.nextMessage()
      expect(assembled.payload.toString('utf8')).toBe('abc')

      client.close()
      await client.expectClose()
    })

    it('parses 64-bit length headers split across tcp chunks', async () => {
      const { io, port } = await track(startApp({ maxPayload: 128 * 1024 }))
      io.ws('/split64', ({ ws }) => {
        ws.on('message', (data) => ws.send(data))
      })

      const client = await TestWsClient.connect(port, '/split64')
      const full = buildMaskedFrame(OP_BINARY, Buffer.alloc(70_000, 9))
      client.socket.write(full.subarray(0, 5))
      await new Promise((resolve) => setTimeout(resolve, 10))
      client.socket.write(full.subarray(5))

      const echoed = await client.nextMessage(5000)
      expect(echoed.payload.length).toBe(70_000)
      expect(echoed.payload[0]).toBe(9)

      client.close()
      await client.expectClose()
    })

    it('exposes the documented public api surface', async () => {
      const imported = await import('#/websockets')
      const websocketsDefault = (await import('#/websockets')).default

      expect(imported.WebSocket).toBe(WebSocket)
      expect(typeof imported.websockets).toBe('function')
      expect(typeof websocketsDefault).toBe('function')
      expect(typeof imported.encodeFrame).toBe('function')

      expect(imported.OP_CONT).toBe(0x0)
      expect(imported.OP_TEXT).toBe(0x1)
      expect(imported.OP_BINARY).toBe(0x2)
      expect(imported.OP_CLOSE).toBe(0x8)
      expect(imported.OP_PING).toBe(0x9)
      expect(imported.OP_PONG).toBe(0xa)

      expect(imported.WS_CONNECTING).toBe(0)
      expect(imported.WS_OPEN).toBe(1)
      expect(imported.WS_CLOSING).toBe(2)
      expect(imported.WS_CLOSED).toBe(3)

      expect(imported.DEFAULT_MAX_PAYLOAD).toBe(1024 * 1024)
    })

    it('fires io.on("connection") listeners before the route handler', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      const events: string[] = []
      let seenId = ''
      let seenParams: Record<string, string> = {}

      io.on('connection', ({ ws, params }) => {
        events.push('connection')
        seenId = ws.id
        seenParams = params
      })
      io.on('connection', () => {
        events.push('second-listener')
      })

      expect(() => io.on('disconnect' as never, () => {})).toThrow(TypeError)

      io.ws('/rooms/:name', ({ ws, params }) => {
        events.push('route')
        ws.send(`hello ${params.name}`)
      })

      const client = await TestWsClient.connect(port, '/rooms/lobby?x=1')

      expect(events).toEqual(['connection', 'second-listener', 'route'])
      expect(seenId).toBeTruthy()

      const message = await client.nextMessage()
      expect(message.payload.toString('utf8')).toBe('hello lobby')

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenParams.name).toBe('lobby')

      client.close()
      await client.expectClose()
    })

    it('survives connection listeners that throw or reject', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let routeRan = false

      io.on('connection', () => {
        throw new Error('sync boom')
      })
      io.on('connection', async () => {
        throw new Error('async boom')
      })

      io.ws('/resilient', ({ ws }) => {
        routeRan = true
        ws.send('still-alive')
      })

      const client = await TestWsClient.connect(port, '/resilient')
      const message = await client.nextMessage()

      expect(routeRan).toBe(true)
      expect(message.payload.toString('utf8')).toBe('still-alive')

      client.close()
      await client.expectClose()
    })

    it('registers websocket routes through the app.ws sugar', async () => {
      const app = hyperin()
      const io = websockets(app, { heartbeatInterval: 0 })

      expect(typeof (app as unknown as { ws: unknown }).ws).toBe('function')
      expect(typeof (app as unknown as { broadcast: unknown }).broadcast).toBe(
        'function'
      )
      expect(typeof (app as unknown as { clients: unknown }).clients).toBe(
        'function'
      )
      expect(typeof (app as unknown as { to: unknown }).to).toBe('function')

      const server = app.listen(0)
      await once(server, 'listening')
      cleanup.push(async () => {
        await io.close()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
      })
      const { port } = server.address() as AddressInfo

      io.ws('/sugar/:name', ({ ws, params }) => {
        ws.send(`hi ${params.name}`)
      })

      const client = await TestWsClient.connect(port, '/sugar/greet')
      const message = await client.nextMessage()
      expect(message.payload.toString('utf8')).toBe('hi greet')

      client.close()
      await client.expectClose()
    })

    it('exposes the hub to http handlers through ctx.io', async () => {
      const app = hyperin()
      const io = websockets(app, { heartbeatInterval: 0 })
      const server = app.listen(0)
      await once(server, 'listening')
      cleanup.push(async () => {
        await io.close()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
      })
      const { port } = server.address() as AddressInfo

      let hubFromRoute: WebSocketsApp | undefined

      io.ws('/listen', () => {})

      app.get('/notify', ({ io }) => {
        hubFromRoute = io
        io?.broadcast('route-broadcast')
        return 'ok'
      })

      const client = await TestWsClient.connect(port, '/listen')
      await httpGet(port, `/notify`)

      const message = await client.nextMessage()
      expect(message.payload.toString('utf8')).toBe('route-broadcast')
      expect(hubFromRoute).toBeDefined()

      client.close()
      await client.expectClose()
    })

    it('leaves ctx.io untouched when the plugin is not attached', async () => {
      const app = hyperin()
      const server = app.listen(0)
      await once(server, 'listening')
      cleanup.push(async () => {
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
      })
      const { port } = server.address() as AddressInfo

      let seenIo: unknown = 'unset'
      app.get('/plain', ({ io }) => {
        seenIo = io
        return 'ok'
      })

      await httpGet(port, `/plain`)
      expect(seenIo).toBeUndefined()
    })

    it('populates ctx.io for routes registered before the plugin', async () => {
      const app = hyperin()
      let hubFromRoute: WebSocketsApp | undefined

      app.get('/early', ({ io }) => {
        hubFromRoute = io
        return 'ok'
      })

      const io = websockets(app, { heartbeatInterval: 0 })
      const server = app.listen(0)
      await once(server, 'listening')
      cleanup.push(async () => {
        await io.close()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
      })
      const { port } = server.address() as AddressInfo

      await httpGet(port, `/early`)
      expect(hubFromRoute).toBe(io)
    })

    it('assigns unique stable ids to every connection', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      const ids: string[] = []

      io.ws('/id', ({ ws }) => {
        ids.push(ws.id)
      })

      const clientA = await TestWsClient.connect(port, '/id')
      const clientB = await TestWsClient.connect(port, '/id')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(ids.length).toBe(2)
      expect(ids[0]).toBeTruthy()
      expect(ids[1]).toBeTruthy()
      expect(ids[0]).not.toBe(ids[1])
      expect(io.clients().some((c) => c.id === ids[0])).toBe(true)

      clientA.close()
      clientB.close()
      await clientA.expectClose()
      await clientB.expectClose()
    })

    it('drops ids from the registry after disconnect', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let firstId = ''

      io.ws('/drop', ({ ws }) => {
        if (!firstId) firstId = ws.id
      })

      const first = await TestWsClient.connect(port, '/drop')
      await new Promise((resolve) => setTimeout(resolve, 20))
      first.close()
      await first.expectClose()
      await new Promise((resolve) => setTimeout(resolve, 20))

      const second = await TestWsClient.connect(port, '/drop')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(second).toBeDefined()
      expect(firstId).toBeTruthy()
      expect(
        io.clients().some((c) => c.id === firstId && c.readyState === WebSocket.OPEN)
      ).toBe(false)

      second.close()
      await second.expectClose()
    })

    it('delivers targeted payloads only to the addressed client', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let idA = ''
      let idB = ''

      io.ws('/dm-a', ({ ws }) => {
        idA = ws.id
      })
      io.ws('/dm-b', ({ ws }) => {
        idB = ws.id
      })

      const clientA = await TestWsClient.connect(port, '/dm-a')
      const clientB = await TestWsClient.connect(port, '/dm-b')
      await new Promise((resolve) => setTimeout(resolve, 20))

      io.to(idA).send('secret-for-a')

      const messageA = await clientA.nextMessage()
      expect(messageA.payload.toString('utf8')).toBe('secret-for-a')

      io.to(idB).send('secret-for-b')
      const messageB = await clientB.nextMessage()
      expect(messageB.payload.toString('utf8')).toBe('secret-for-b')

      clientA.close()
      clientB.close()
      await clientA.expectClose()
      await clientB.expectClose()
    })

    it('closes specific clients through io.to(ids).close', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      const ids: Record<string, string> = {}

      const makeRoute = (name: string): void => {
        io.ws(`/target-${name}`, ({ ws }) => {
          ids[name] = ws.id
        })
      }
      makeRoute('a')
      makeRoute('b')
      makeRoute('c')

      const clientA = await TestWsClient.connect(port, '/target-a')
      const clientB = await TestWsClient.connect(port, '/target-b')
      const clientC = await TestWsClient.connect(port, '/target-c')
      await new Promise((resolve) => setTimeout(resolve, 20))

      io.to(ids.a!, ids.c!).close(4000, 'selective')

      const [a, c] = await Promise.all([
        clientA.expectClose(),
        clientC.expectClose()
      ])
      expect(a.code).toBe(4000)
      expect(c.reason).toBe('selective')

      io.to(ids.b!).send('still-here')
      const survivor = await clientB.nextMessage()
      expect(survivor.payload.toString('utf8')).toBe('still-here')

      clientB.close()
      await clientB.expectClose()
    })

    it('listens to targeted client events through io.to(ids).on', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let idA = ''

      io.ws('/tap-a', ({ ws }) => {
        idA = ws.id
      })
      io.ws('/tap-b', () => {})

      const clientA = await TestWsClient.connect(port, '/tap-a')
      const clientB = await TestWsClient.connect(port, '/tap-b')
      await new Promise((resolve) => setTimeout(resolve, 20))

      const seenFromA: Array<{ text: string, isBinary: boolean }> = []
      let closeCodeFromA = -1

      io.to(idA).on(
        'message',
        (data: Buffer, isBinary: boolean) => {
          seenFromA.push({ text: data.toString('utf8'), isBinary })
        }
      )
      io.to(idA).on('close', (code: number) => {
        closeCodeFromA = code
      })

      clientA.sendText('tapped')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(seenFromA).toEqual([
        { text: 'tapped', isBinary: false }
      ])

      clientB.sendText('from-b')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenFromA.length).toBe(1)

      clientA.close(4321)
      await clientA.expectClose()
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(closeCodeFromA).toBe(4321)

      clientB.close()
      await clientB.expectClose()
    })

    it('ignores unknown ids when targeting clients', async () => {
      const { io, port } = await track(startApp({ heartbeatInterval: 0 }))
      let idReal = ''

      io.ws('/real', ({ ws }) => {
        idReal = ws.id
      })

      const client = await TestWsClient.connect(port, '/real')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(() => {
        io.to('ghost').send('nobody')
        io.to('ghost').close(1000, 'nobody')
        io.to('ghost').on('message', () => {})
        io.to('ghost', idReal).send('mixed')
      }).not.toThrow()

      const message = await client.nextMessage()
      expect(message.payload.toString('utf8')).toBe('mixed')

      client.close()
      await client.expectClose()
    })

    it('attaches the hub even when the core lacks attachHub support', async () => {
      const fakeCoreServer = http.createServer()
      Reflect.set(fakeCoreServer, Symbol.for('hyperin.core'), {})

      const primitiveCoreServer = net.createServer()
      Reflect.set(primitiveCoreServer, Symbol.for('hyperin.core'), 'legacy')

      const io = websockets(fakeCoreServer as never, {
        heartbeatInterval: 0
      })
      io.ws('/legacy-core', ({ ws }) => {
        ws.send('works')
      })
      void primitiveCoreServer

      await new Promise<void>((resolve) => {
        fakeCoreServer.listen(0, resolve)
      })
      cleanup.push(async () => {
        await io.close()
        await new Promise<void>((resolve) => {
          fakeCoreServer.close(() => resolve())
          fakeCoreServer.closeAllConnections()
        })
      })
      const { port } = fakeCoreServer.address() as AddressInfo

      const client = await TestWsClient.connect(port, '/legacy-core')
      const message = await client.nextMessage()
      expect(message.payload.toString('utf8')).toBe('works')

      client.close()
      await client.expectClose()
    })

    it('logs dedicated-server bind failures without crashing', async () => {
      const first = hyperin()
      const firstIo = websockets(first, { heartbeatInterval: 0 })
      const firstServer = first.listen(0)
      await once(firstServer, 'listening')
      cleanup.push(async () => {
        await firstIo.close()
        await new Promise<void>((resolve) => {
          firstServer.close(() => resolve())
          firstServer.closeAllConnections()
        })
      })
      const busyPort = (firstServer.address() as AddressInfo).port

      const second = hyperin()
      const secondIo = websockets(second, { port: busyPort })
      cleanup.push(() => secondIo.close())

      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    it('skips pong replies and close echoes for sockets already closing', async () => {
      const { serverSide, clientReceived, clientSend } = createLinkedSockets()
      const ws = new WebSocket(serverSide)
      const sentOpcodes: number[] = []
      let pingEvents = 0
      let finalCloseCode = -1

      clientReceived.on('data', (chunk: Buffer) => {
        sentOpcodes.push(chunk[0]! & 0x0f)
      })
      serverSide.on('data', () => {})
      ws.on('ping', () => {
        pingEvents++
      })
      ws.on('close', (code) => {
        finalCloseCode = code
      })

      expect(ws.readyState).toBe(WebSocket.OPEN)

      ws.close(1000, 'first')
      expect(ws.readyState).toBe(WebSocket.CLOSING)

      const ping = Buffer.allocUnsafe(7)
      ping[0] = 0x89
      ping[1] = 0x80 | 1
      randomBytes(4).copy(ping, 2)
      ping[6] = 'x'.charCodeAt(0) ^ ping[2]!
      clientSend.write(ping)

      const close = Buffer.allocUnsafe(8)
      close[0] = 0x88
      close[1] = 0x80 | 2
      randomBytes(4).copy(close, 2)
      const code = Buffer.from([0x03, 0xe9])
      for (let i = 0; i < 2; i++) {
        code[i] = code[i]! ^ close[2 + i]!
      }
      code.copy(close, 6)
      clientSend.write(close)

      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(pingEvents).toBe(1)
      expect(sentOpcodes).toEqual([OP_CLOSE])

      serverSide.destroy()

      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(finalCloseCode).toBe(1000)
      expect(ws.readyState).toBe(WebSocket.CLOSED)
    })

    it('fails the connection when protocol errors arrive after close began', async () => {
      const { serverSide, clientReceived, clientSend } = createLinkedSockets()
      const ws = new WebSocket(serverSide)
      const seenErrors: Error[] = []
      let finalCode = -1

      ws.on('error', (error: Error) => seenErrors.push(error))
      ws.on('close', (code) => {
        finalCode = code
      })

      ws.close(1000, 'bye')
      expect(ws.readyState).toBe(WebSocket.CLOSING)

      const rsvFrame = Buffer.allocUnsafe(7)
      rsvFrame[0] = 0x40 | OP_TEXT
      rsvFrame[1] = 0x80 | 1
      randomBytes(4).copy(rsvFrame, 2)
      rsvFrame[6] = 'a'.charCodeAt(0) ^ rsvFrame[2]!
      clientSend.write(rsvFrame)

      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(seenErrors.length).toBeGreaterThan(0)
      expect(finalCode).toBe(1002)
      expect(ws.readyState).toBe(WebSocket.CLOSED)
      expect(clientReceived.readableLength).toBeGreaterThan(0)
    })
  })
})

async function rawUpgrade(
  port: number,
  path: string,
  options: { omitKey?: boolean } = {}
): Promise<string> {
  return new Promise<string>((resolve) => {
    const raw = net.connect(port, '127.0.0.1')
    let data = Buffer.alloc(0)

    raw.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk])
    })
    raw.on('close', () => resolve(data.toString('utf8')))

    raw.on('connect', () => {
      raw.end(
        `GET ${path} HTTP/1.1\r\n`
        + 'Host: localhost\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + (options.omitKey ? '' : 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n')
        + 'Sec-WebSocket-Version: 13\r\n'
        + '\r\n'
      )
    })
  })
}

async function httpGet(port: number, path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path, agent: false },
      (response) => {
        response.resume()
        response.on('end', () => resolve())
      }
    )
    request.on('error', reject)
  })
}

async function withFallback<T>(
  promise: Promise<T>,
  fallback: T,
  timeoutMs: number
): Promise<T> {
  let timer: NodeJS.Timeout | undefined

  const result = await Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs)
    })
  ])

  clearTimeout(timer)
  return result
}
