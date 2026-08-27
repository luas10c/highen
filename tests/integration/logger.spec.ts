import { describe, expect, jest, it } from '@jest/globals'

import { createLogger, logger, type LoggerEvent, type LoggerTransport } from '#/logger'

describe('logger', () => {
  it('emits application logs through configured transports', () => {
    const events: LoggerEvent[] = []
    const logger = createLogger({
      kind: 'audit',
      level: 'info',
      transports: [
        ({ event }) => {
          events.push(event)
        }
      ]
    })

    logger.trace('trace hidden')
    logger.info('user created', { userId: '123' })
    logger.warn('cache warmed')
    logger.debug('debug hidden')
    logger.error('payment failed', { orderId: 'ord-1' })
    logger.fatal('worker crashed', { workerId: 'wk-1' })

    expect(events).toEqual([
      expect.objectContaining({
        kind: 'audit',
        level: 'info',
        message: 'user created',
        attributes: { userId: '123' }
      }),
      expect.objectContaining({
        kind: 'audit',
        level: 'warn',
        message: 'cache warmed',
        attributes: {}
      }),
      expect.objectContaining({
        kind: 'audit',
        level: 'error',
        message: 'payment failed',
        attributes: { orderId: 'ord-1' }
      }),
      expect.objectContaining({
        kind: 'audit',
        level: 'fatal',
        message: 'worker crashed',
        attributes: { workerId: 'wk-1' }
      })
    ])
  })

  it('does not emit application logs when disabled', () => {
    const transport = jest.fn<LoggerTransport>()
    const logger = createLogger({
      enabled: false,
      level: 'info',
      transports: [transport]
    })

    logger.trace('trace hidden')
    logger.info('user created', { userId: '123' })
    logger.warn('cache warmed')
    logger.error('payment failed', { orderId: 'ord-1' })
    logger.fatal('worker crashed', { workerId: 'wk-1' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('uses stdout transport by default when no transports are provided', () => {
    const writeSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true)
    try {
      const logger = createLogger({ kind: 'audit', level: 'info' })
      logger.info('default transport')

      expect(writeSpy).toHaveBeenCalledTimes(1)
      expect(String(writeSpy.mock.calls[0]?.[0])).toContain('default transport')
    } finally {
      writeSpy.mockRestore()
    }
  })

  it('calls onError when a transport throws', async () => {
    const onError = jest.fn()
    const logger = createLogger({
      level: 'info',
      onError,
      transports: [
        async () => {
          throw new Error('transport failed')
        }
      ]
    })

    logger.info('trigger error')

    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'transport failed' }),
      expect.objectContaining({ level: 'info', message: 'trigger error' })
    )
  })

  it('creates logger with default options when no arguments provided', () => {
    const writeSpy = jest.spyOn(process.stdout, 'write').mockReturnValue(true)
    try {
      const logger = createLogger()
      logger.info('default options')
      expect(writeSpy).toHaveBeenCalledTimes(1)
    } finally {
      writeSpy.mockRestore()
    }
  })
})

it('reexports createLogger as the shared logger handle', () => {
  expect(logger).toBe(createLogger)
})
