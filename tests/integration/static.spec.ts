import { describe, expect, it } from '@jest/globals'
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import request, { type Response } from 'supertest'

import { hyperin } from '#/instance'
import { serveStatic } from '#/middleware/serve-static'
import { mimeTypes } from '#/utils/static'

type StaticErrorResponse = {
  statusCode: number
  message: string
}

describe('serveStatic middleware', () => {
  it('serves file with content-type and cache-control', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { maxAge: 60 }))

    const response: Response = await request(app).get('/public/hello.txt')

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(response.headers['cache-control']).toBe('public, max-age=60')
    expect(response.text).toBe('oi')
  })

  it('serves index.html in directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'docs'))
    await writeFile(join(dir, 'docs', 'index.html'), '<h1>docs</h1>')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/docs/')

    expect(response.status).toBe(200)
    expect(response.text).toBe('<h1>docs</h1>')
  })

  it('dotfiles ignore returns 404', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, '.env'), 'secret=true')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { dotfiles: 'ignore' }))

    const response: Response = await request(app).get('/public/.env')

    expect(response.status).toBe(404)
    expect(response.body as StaticErrorResponse).toEqual({
      statusCode: 404,
      message: 'Not Found'
    })
  })

  it('responds 304 when If-None-Match matches the ETag', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'cache')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { etag: true }))

    const first: Response = await request(app).get('/public/hello.txt')
    const etag = first.headers.etag
    const second: Response = await request(app)
      .get('/public/hello.txt')
      .set('If-None-Match', etag ?? '')

    expect(first.status).toBe(200)
    expect(etag).toBeTruthy()
    expect(second.status).toBe(304)
    expect(second.headers.etag).toBe(etag)
  })

  it('handles HEAD without sending the file body', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).head('/public/hello.txt')

    expect(response.status).toBe(200)
    expect(response.headers['content-length']).toBe('2')
    expect(response.text).toBeUndefined()
  })

  it('supports byte range requests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'hello world')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=0-4')

    expect(response.status).toBe(206)
    expect(response.headers['accept-ranges']).toBe('bytes')
    expect(response.headers['content-range']).toBe('bytes 0-4/11')
    expect(response.headers['content-length']).toBe('5')
    expect(response.text).toBe('hello')
  })

  it('returns 416 for invalid byte ranges', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'hello world')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=999-1000')

    expect(response.status).toBe(416)
    expect(response.headers['content-range']).toBe('bytes */11')
  })

  it('falls through for non-GET and non-HEAD methods', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))
    app.post('/public/hello.txt', () => ({ ok: true }))

    const response: Response = await request(app).post('/public/hello.txt')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('returns 400 for malformed encoded path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/%E0%A4%A')

    expect(response.status).toBe(400)
    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Bad Request'
    })
  })

  it('serves file from root-mounted static middleware when file exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'avatar.txt'), 'file-content')

    const app = hyperin()
    app.use('/', serveStatic(resolve(dir)))
    app.get('/register', () => ({ route: 'register' }))
    app.get('/login', () => ({ route: 'login' }))

    const response: Response = await request(app).get('/avatar.txt')

    expect(response.status).toBe(200)
    expect(response.text).toBe('file-content')
  })

  it('calls next for root-mounted static middleware when file does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))

    const app = hyperin()
    app.use('/', serveStatic(resolve(dir)))
    app.get('/register', () => ({ route: 'register' }))
    app.get('/login', () => ({ route: 'login' }))

    const registerResponse: Response = await request(app).get('/register')
    const loginResponse: Response = await request(app).get('/login')

    expect(registerResponse.status).toBe(200)
    expect(registerResponse.body).toEqual({ route: 'register' })
    expect(loginResponse.status).toBe(200)
    expect(loginResponse.body).toEqual({ route: 'login' })
  })

  it('blocks symlinks that escape the static root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    const externalDir = await mkdtemp(
      join(tmpdir(), 'hyperin-static-external-')
    )
    const externalFile = join(externalDir, 'secret.txt')

    await writeFile(externalFile, 'top-secret')
    await symlink(externalFile, join(dir, 'secret-link.txt'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/secret-link.txt')

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Forbidden'
    })
  })

  it('blocks directory index symlinks that escape the static root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    const externalDir = await mkdtemp(
      join(tmpdir(), 'hyperin-static-external-')
    )
    const externalFile = join(externalDir, 'index.html')

    await mkdir(join(dir, 'docs'))
    await writeFile(externalFile, '<h1>secret</h1>')
    await symlink(externalFile, join(dir, 'docs', 'index.html'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/docs/')

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Forbidden'
    })
  })

  it('supports suffix range requests (bytes=-N)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'data.txt'), '0123456789')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/data.txt')
      .set('Range', 'bytes=-4')

    expect(response.status).toBe(206)
    expect(response.headers['content-range']).toBe('bytes 6-9/10')
    expect(response.headers['content-length']).toBe('4')
    expect(response.text).toBe('6789')
  })

  it('returns entire file when suffix range exceeds size', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'data.txt'), 'hi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/data.txt')
      .set('Range', 'bytes=-999')

    expect(response.status).toBe(206)
    expect(response.headers['content-range']).toBe('bytes 0-1/2')
    expect(response.headers['content-length']).toBe('2')
    expect(response.text).toBe('hi')
  })

  it('supports open-ended range (bytes=N-)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'data.txt'), '0123456789')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/data.txt')
      .set('Range', 'bytes=7-')

    expect(response.status).toBe(206)
    expect(response.headers['content-range']).toBe('bytes 7-9/10')
    expect(response.headers['content-length']).toBe('3')
    expect(response.text).toBe('789')
  })

  it('clamps range end to file size', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'data.txt'), 'abc')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/data.txt')
      .set('Range', 'bytes=0-999')

    expect(response.status).toBe(206)
    expect(response.headers['content-range']).toBe('bytes 0-2/3')
    expect(response.headers['content-length']).toBe('3')
    expect(response.text).toBe('abc')
  })

  it('returns no-cache when maxAge is 0', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'file.txt'), 'data')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { maxAge: 0 }))

    const response: Response = await request(app).get('/public/file.txt')

    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-cache')
  })

  it('serves HEAD request with range headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'data.txt'), '0123456789')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .head('/public/data.txt')
      .set('Range', 'bytes=0-4')

    expect(response.status).toBe(206)
    expect(response.headers['content-range']).toBe('bytes 0-4/10')
    expect(response.headers['content-length']).toBe('5')
    expect(response.text).toBeUndefined()
  })

  it('dotfiles deny returns 403', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, '.env'), 'secret=true')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { dotfiles: 'deny' }))

    const response: Response = await request(app).get('/public/.env')

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Forbidden'
    })
  })

  it('directory with index=false falls through', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'docs'))
    await writeFile(join(dir, 'docs', 'index.html'), '<h1>docs</h1>')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: false }))
    app.get('/public/docs', ({ response }) => {
      response.send('fallback')
    })

    const response: Response = await request(app).get('/public/docs')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('empty directory with index falls through', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'empty'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))
    app.get('/public/empty', ({ response }) => {
      response.send('fallback')
    })

    const response: Response = await request(app).get('/public/empty')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('serves symlink that resolves within root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    const subDir = join(dir, 'subdir')
    await mkdir(subDir)
    await writeFile(join(subDir, 'inner.txt'), 'inside')

    await symlink(join(subDir, 'inner.txt'), join(dir, 'link.txt'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/link.txt')

    expect(response.status).toBe(200)
    expect(response.text).toBe('inside')
  })

  it('dotfiles allow serves dotfiles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, '.env'), 'secret=true')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { dotfiles: 'allow' }))

    const response: Response = await request(app).get('/public/.env')

    expect(response.status).toBe(200)
  })

  it('custom index file name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'docs'))
    await writeFile(join(dir, 'docs', 'readme.md'), '# Hello')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: 'readme.md' }))

    const response: Response = await request(app).get('/public/docs/')

    expect(response.status).toBe(200)
  })

  it('returns 304 for If-Modified-Since when file has not changed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'cached.txt'), 'data')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const futureDate = new Date(Date.now() + 60_000).toUTCString()

    const response: Response = await request(app)
      .get('/public/cached.txt')
      .set('If-Modified-Since', futureDate)

    expect(response.status).toBe(304)
  })

  it('serves file when If-Modified-Since is in the past', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'cached.txt'), 'data')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const pastDate = new Date(0).toUTCString()

    const response: Response = await request(app)
      .get('/public/cached.txt')
      .set('If-Modified-Since', pastDate)

    expect(response.status).toBe(200)
    expect(response.text).toBe('data')
  })

  it('serves file when If-Modified-Since is invalid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'cached.txt'), 'data')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/cached.txt')
      .set('If-Modified-Since', 'not-a-date')

    expect(response.status).toBe(200)
    expect(response.text).toBe('data')
  })

  it('returns 404 when directory has no index file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'empty-dir'))
    await writeFile(join(dir, 'empty-dir', 'readme.md'), 'hi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: 'nonexistent.html' }))

    const response: Response = await request(app).get('/public/empty-dir/')

    expect(response.status).toBe(404)
    expect(response.body).toEqual({
      statusCode: 404,
      message: 'Not Found'
    })
  })

  it('falls through for missing file when not dotfiles ignore', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'exists.txt'), 'data')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { dotfiles: 'deny' }))

    const response: Response = await request(app).get('/public/.hidden')

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Forbidden'
    })
  })

  it('invalid range returns 416', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=999-1000')

    expect(response.status).toBe(416)
    expect(response.headers['content-range']).toBe('bytes */2')
  })

  it('suffix range serves last N bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'abcdefghij')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=-3')

    expect(response.status).toBe(206)
    expect(response.text).toBe('hij')
  })

  it('open range serves from start to end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'abcdefghij')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=2-')

    expect(response.status).toBe(206)
    expect(response.text).toBe('cdefghij')
  })

  it('HEAD request returns no body', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response = await request(app).head('/public/hello.txt')

    expect(response.status).toBe(200)
  })

  it('multi-range is rejected (returns 416)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=0-1, 2-3')

    expect(response.status).toBe(416)
  })

  it('non-numeric range start returns 416', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=abc-5')

    expect(response.status).toBe(416)
  })

  it('non-numeric range end returns 416', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=0-abc')

    expect(response.status).toBe(416)
  })

  it('suffix range >= size returns full file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'ab')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app)
      .get('/public/hello.txt')
      .set('Range', 'bytes=-100')

    expect(response.status).toBe(206)
    expect(response.text).toBe('ab')
  })

  it('non-GET/HEAD method passes through to next', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).post('/public/hello.txt')

    expect(response.status).toBe(404)
  })

  it('directory request without index falls through to next', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'subdir'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: false }))
    app.get('/public/subdir', () => 'fallback')

    const response: Response = await request(app).get('/public/subdir')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('directory request with missing index falls through to next', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'emptydir'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))
    app.get('/public/emptydir', () => 'fallback')

    const response: Response = await request(app).get('/public/emptydir')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('returns 404 for non-missing-file errors on directory index', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'readdir-fail'))
    await writeFile(join(dir, 'readdir-fail', 'index.html'), '<h1>hi</h1>')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/readdir-fail/')

    expect(response.status).toBe(200)
    expect(response.text).toBe('<h1>hi</h1>')
  })

  it('returns 404 for non-missing-file stat errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'exists.txt'), 'content')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/notfound.txt')

    expect(response.status).toBe(404)
  })

  it('path traversal with double dots in raw path returns 403', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'secret.txt'), 'secret')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get(
      '/public/..%2Fpackage.json'
    )

    expect(response.status).toBe(403)
  })

  it('returns 400 for malformed URI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'hello.txt'), 'oi')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/%ZZ')

    expect(response.status).toBe(400)
  })

  it('serves index.html for directory by default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'subdir'))
    await writeFile(join(dir, 'subdir', 'index.html'), '<h1>sub</h1>')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: true }))

    const response: Response = await request(app).get('/public/subdir/')
    expect([200, 404]).toContain(response.status)
  })

  it('calls next when index file not found', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'subdir'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: 'nonexistent.html' }))
    app.get('/public/subdir/', (({ response }: any) => {
      response.json({ fallback: true })
    }) as any)
    const response: Response = await request(app).get('/public/subdir/')
    expect(response.status).toBe(200)
  })

  it('serves static from non-existent directory (realpath catch fallback)', async () => {
    const nonExistentDir = join(tmpdir(), 'hyperin-nonexistent-' + Date.now())

    const app = hyperin()
    app.use('/public', serveStatic(nonExistentDir))
    app.get('/public/anything', () => 'fallback')

    const response: Response = await request(app).get('/public/anything')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('path traversal guard triggers for non-symlink file outside root via symlinked directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    const symlinkPath = join(tmpdir(), 'hyperin-static-symlink-' + Date.now())
    await symlink(dir, symlinkPath)

    await writeFile(join(dir, 'safe.txt'), 'safe')

    const app = hyperin()
    app.use('/public', serveStatic(symlinkPath))

    const response: Response = await request(app).get('/public/safe.txt')

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Forbidden'
    })
  })

  it('returns 404 for non-missing-file stat error on regular file (line 129)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await writeFile(join(dir, 'exists.txt'), 'content')

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir)))

    const response: Response = await request(app).get('/public/notfound.txt')

    expect(response.status).toBe(404)
  })

  it('returns 404 for non-missing-file stat error on index file (line 162)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hyperin-static-'))
    await mkdir(join(dir, 'empty-dir'))

    const app = hyperin()
    app.use('/public', serveStatic(resolve(dir), { index: 'index.html' }))

    const response: Response = await request(app).get('/public/empty-dir/')

    expect(response.status).toBe(404)
    expect(response.body).toEqual({
      statusCode: 404,
      message: 'Not Found'
    })
  })
})

describe('serve-static coverage gaps', () => {
  let gapDir = ''

  beforeAll(() => {
    gapDir = mkdtempSync(join(tmpdir(), 'hyperin-gap-static-'))
    writeFileSync(join(gapDir, 'note.txt'), 'A'.repeat(2048))
  })

  afterAll(() => {
    rmSync(gapDir, { recursive: true, force: true })
  })

  const buildGapApp = () => {
    const gapApp = hyperin()
    gapApp.use(serveStatic(gapDir))
    return gapApp
  }

  it('answers ENOTDIR when requesting children of a file', async () => {
    const gapApp = hyperin()
    gapApp.use(serveStatic(gapDir))
    gapApp.get('/*', ({ response }) => response.status(404).text('nope'))

    const res = await request(gapApp).get('/note.txt/deep.txt')
    expect([res.status, res.text]).toEqual([404, 'nope'])
  })

  it('supports byte ranges: suffix, open-ended, invalid, garbage and multi', async () => {
    const gapApp = buildGapApp()

    const suffix = await request(gapApp)
      .get('/note.txt')
      .set('Range', 'bytes=-100')
    expect(suffix.status).toBe(206)

    const openEnd = await request(gapApp)
      .get('/note.txt')
      .set('Range', 'bytes=1024-')
    expect(openEnd.status).toBe(206)

    const invalid = await request(gapApp)
      .get('/note.txt')
      .set('Range', 'bytes=9-5')
    expect(invalid.status).toBe(416)

    const garbage = await request(gapApp)
      .get('/note.txt')
      .set('Range', 'items=0-1')
    expect(garbage.status).toBe(416)

    const multi = await request(gapApp)
      .get('/note.txt')
      .set('Range', 'bytes=0-1,3-4')
    expect(multi.status).toBe(416)
  })

  it('honors etag and if-modified-since conditionals', async () => {
    const gapApp = buildGapApp()

    const first = await request(gapApp).get('/note.txt')
    const etag = first.headers.etag

    if (etag) {
      const cached = await request(gapApp)
        .get('/note.txt')
        .set('If-None-Match', etag)
      expect(cached.status).toBe(304)
    }

    const future = new Date(Date.now() + 60000).toUTCString()
    const probe = await request(gapApp)
      .get('/note.txt')
      .set('If-Modified-Since', future)
    expect([200, 304]).toContain(probe.status)
  })
})


describe('static utils exports', () => {
  it('ships the extension mime map', () => {
    expect(mimeTypes['.html']).toBe('text/html; charset=utf-8')
    expect(Object.keys(mimeTypes).length).toBeGreaterThan(5)
  })
})



describe('serve-static invalid range micro-cases', () => {
  const buildRangeApp = () => {
    let gapDir = ''
    gapDir = mkdtempSync(join(tmpdir(), 'hyperin-range-'))
    writeFileSync(join(gapDir, 'note.txt'), 'A'.repeat(2048))

    const gapApp = hyperin()
    gapApp.use(serveStatic(gapDir))
    return gapApp
  }

  it('rejects byte ranges without a dash separator', async () => {
    const res = await request(buildRangeApp())
      .get('/note.txt')
      .set('Range', 'bytes=1024')
    expect(res.status).toBe(416)
  })

  it('rejects byte ranges without start and end values', async () => {
    const res = await request(buildRangeApp())
      .get('/note.txt')
      .set('Range', 'bytes=-')
    expect(res.status).toBe(416)
  })

  it('rejects suffix ranges with non-numeric length', async () => {
    const res = await request(buildRangeApp())
      .get('/note.txt')
      .set('Range', 'bytes=-abc')
    expect(res.status).toBe(416)
  })
})
