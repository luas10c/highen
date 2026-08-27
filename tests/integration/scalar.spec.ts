import { describe, expect, it } from '@jest/globals'
import request from 'supertest'

import hyperin from '#/instance'
import { openapi } from '#/openapi/index'
import { scalar } from '#/scalar/index'

describe('Scalar integration', () => {
  it('exposes the scalar UI on a custom route', async () => {
    const app = hyperin()

    openapi(app, {
      documentation: {
        info: {
          title: 'Framework API',
          description: 'Framework HTTP API reference',
          version: '1.0.0'
        }
      }
    })

    scalar(app, {
      path: '/docs',
      url: '/openapi.json',
      configuration: {
        theme: 'purple',
        proxyUrl: 'https://proxy.scalar.test',
        layout: 'modern'
      }
    })

    const response = await request(app).get('/docs')

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toContain('text/html')
    expect(response.text).toContain(
      'https://cdn.jsdelivr.net/npm/@scalar/api-reference'
    )
    expect(response.text).toContain('Scalar.createApiReference(\'#app\', {')
    expect(response.text).toContain('fetch("/openapi.json")')
    expect(response.text).toContain('<meta name="description" content="" />')
    expect(response.text).toContain('<title>API Reference</title>')
    expect(response.text).toContain('"url":"/openapi.json"')
    expect(response.text).toContain('"slug":"openapi"')
    expect(response.text).toContain('"theme":"purple"')
    expect(response.text).toContain('"proxyUrl":"https://proxy.scalar.test"')
    expect(response.text).toContain('"layout":"modern"')
    expect(response.text).toContain('document.title = title')
    expect(response.text).toContain(
      `descriptionElement.setAttribute('content', description)`
    )
  })

  it('passes multiple sources without injecting a default url', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/reference',
      sources: [
        {
          title: 'Public API',
          slug: 'public',
          url: '/openapi.json'
        },
        {
          title: 'Admin API',
          slug: 'admin',
          url: '/admin/openapi.json'
        }
      ],
      configuration: {
        theme: 'purple'
      }
    })

    const response = await request(app).get('/reference')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"sources":[{"title":"Public API"')
    expect(response.text).toContain('"slug":"admin"')
    expect(response.text).toContain('"url":"/admin/openapi.json"')
    expect(response.text).not.toContain(
      '"url":"/openapi.json","slug":"openapi"'
    )
    expect(response.text).not.toContain('fetch("/openapi.json")')
    expect(response.text).toContain('"theme":"purple"')
  })

  it('passes inline content to Scalar without fetching a spec url', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/inline-docs',
      content: {
        openapi: '3.1.1',
        info: {
          title: 'Inline API',
          description: 'Inline API description',
          version: '1.0.0'
        },
        paths: {}
      }
    })

    const response = await request(app).get('/inline-docs')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"content":{"openapi":"3.1.1"')
    expect(response.text).toContain('"slug":"openapi"')
    expect(response.text).toContain('<title>Inline API</title>')
    expect(response.text).toContain(
      '<meta name="description" content="Inline API description" />'
    )
    expect(response.text).toContain('Promise.resolve({"openapi":"3.1.1"')
    expect(response.text).not.toContain('fetch("/openapi.json")')
  })

  it('normalizes configuration sources with default title and slug', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/multi-docs',
      configuration: {
        sources: [
          {
            url: '/public/openapi.json'
          },
          {
            content: {
              openapi: '3.1.1',
              info: {
                title: 'Admin API',
                version: '1.0.0'
              },
              paths: {}
            }
          }
        ]
      }
    })

    const response = await request(app).get('/multi-docs')

    expect(response.status).toBe(200)
    expect(response.text).toContain(
      '"sources":[{"url":"/public/openapi.json","slug":"openapi","title":"openapi","default":true}'
    )
    expect(response.text).toContain('"slug":"admin-api"')
    expect(response.text).toContain('"title":"Admin API"')
    expect(response.text).not.toContain('fetch("/openapi.json")')
  })

  it('passes authentication configuration to Scalar', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/docs',
      authentication: {
        preferredSecurityScheme: 'bearerAuth',
        securitySchemes: {
          bearerAuth: {
            token: 'test-token'
          },
          apiKeyAuth: {
            value: 'test-api-key'
          }
        },
        createAnySecurityScheme: true
      }
    })

    const response = await request(app).get('/docs')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"authentication":{')
    expect(response.text).toContain('"preferredSecurityScheme":"bearerAuth"')
    expect(response.text).toContain('"token":"test-token"')
    expect(response.text).toContain('"value":"test-api-key"')
    expect(response.text).toContain('"createAnySecurityScheme":true')
  })

  it('uses fallback slug when source has no slug, url, title, or content title', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/no-slug',
      configuration: {
        sources: [
          {
            content: {
              openapi: '3.1.1',
              info: {
                version: '1.0.0'
              },
              paths: {}
            }
          }
        ]
      }
    })

    const response = await request(app).get('/no-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"source-1"')
  })

  it('uses fallback slug when source has empty content', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/empty-content',
      configuration: {
        sources: [
          {
            content: {}
          }
        ]
      }
    })

    const response = await request(app).get('/empty-content')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"source-1"')
  })

  it('uses slug from source.url', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/url-slug',
      configuration: {
        sources: [
          {
            url: '/api/petstore.json'
          }
        ]
      }
    })

    const response = await request(app).get('/url-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"petstore"')
  })

  it('uses slug from source.spec.url', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/spec-slug',
      configuration: {
        sources: [
          {
            spec: {
              url: '/api/stores.json'
            }
          }
        ]
      }
    })

    const response = await request(app).get('/spec-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"stores"')
  })

  it('uses slug from source.title', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/title-slug',
      configuration: {
        sources: [
          {
            title: 'My Custom API'
          }
        ]
      }
    })

    const response = await request(app).get('/title-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"my-custom-api"')
  })

  it('uses explicit slug from source.slug', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/explicit-slug',
      configuration: {
        sources: [
          {
            slug: 'custom-slug',
            url: '/api/test.json'
          }
        ]
      }
    })

    const response = await request(app).get('/explicit-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"custom-slug"')
  })

  it('applies title option to Scalar configuration', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/titled',
      title: 'My API Docs'
    })

    const response = await request(app).get('/titled')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"title":"My API Docs"')
  })

  it('applies darkMode option to Scalar configuration', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/dark',
      configuration: {
        darkMode: true
      }
    })

    const response = await request(app).get('/dark')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"darkMode":true')
  })

  it('applies hideDarkModeToggle option to Scalar configuration', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/no-dark-toggle',
      configuration: {
        hideDarkModeToggle: true
      }
    })

    const response = await request(app).get('/no-dark-toggle')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"hideDarkModeToggle":true')
  })

  it('handles URL with query string and hash for slug', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/complex-url',
      configuration: {
        sources: [
          {
            url: '/api/v2/swagger.json?token=abc#section'
          }
        ]
      }
    })

    const response = await request(app).get('/complex-url')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"swagger"')
  })

  it('handles URL with multiple path segments for slug', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/multi-path',
      configuration: {
        sources: [
          {
            url: '/api/v2/docs/openapi.json'
          }
        ]
      }
    })

    const response = await request(app).get('/multi-path')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"openapi"')
  })

  it('handles empty slug from createSlug', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/empty-slug',
      configuration: {
        sources: [
          {
            title: '---'
          }
        ]
      }
    })

    const response = await request(app).get('/empty-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"openapi"')
  })

  it('getSourceSlug falls back to source-N when no slug/url/title', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/fallback-slug',
      configuration: {
        sources: [
          {
            spec: {
              openapi: '3.1.1',
              info: { title: '', version: '' }
            }
          }
        ]
      }
    })

    const response = await request(app).get('/fallback-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"source-1"')
  })

  it('does not set default on first source when hasDefault is true', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/has-default',
      configuration: {
        sources: [
          {
            url: '/api/v1.json',
            default: false
          },
          {
            url: '/api/v2.json',
            default: true
          }
        ]
      }
    })

    const response = await request(app).get('/has-default')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"default":true')
    expect(response.text).not.toContain(
      '"url":"/api/v1.json","slug":"v1","title":"v1","default":true'
    )
  })

  it('uses content info title as slug fallback when no slug/url/title', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/content-title-slug',
      configuration: {
        sources: [
          {
            content: {
              openapi: '3.1.1',
              info: {
                title: 'My Content API',
                version: '1.0.0'
              },
              paths: {}
            }
          }
        ]
      }
    })

    const response = await request(app).get('/content-title-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"my-content-api"')
  })

  it('uses source-N fallback when content has no title', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/no-title-slug',
      configuration: {
        sources: [
          {
            content: {
              openapi: '3.1.1',
              info: {
                version: '1.0.0'
              },
              paths: {}
            }
          },
          {
            content: {
              openapi: '3.1.1',
              info: {
                version: '2.0.0'
              },
              paths: {}
            }
          }
        ]
      }
    })

    const response = await request(app).get('/no-title-slug')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"source-1"')
    expect(response.text).toContain('"slug":"source-2"')
  })

  it('uses explicit slug even when url and title are present', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/explicit-overrides',
      configuration: {
        sources: [
          {
            slug: 'my-explicit-slug',
            url: '/api/other.json',
            title: 'Other Title'
          }
        ]
      }
    })

    const response = await request(app).get('/explicit-overrides')

    expect(response.status).toBe(200)
    expect(response.text).toContain('"slug":"my-explicit-slug"')
    expect(response.text).toContain('"title":"Other Title"')
  })

  it('normalizes sources without hasDefault by setting first source as default', async () => {
    const app = hyperin()

    scalar(app, {
      path: '/no-default-set',
      configuration: {
        sources: [
          {
            url: '/api/first.json'
          },
          {
            url: '/api/second.json'
          }
        ]
      }
    })

    const response = await request(app).get('/no-default-set')

    expect(response.status).toBe(200)
    expect(response.text).toContain(
      '"url":"/api/first.json","slug":"first","title":"first","default":true'
    )
    expect(response.text).toContain('"url":"/api/second.json"')
  })

  it('generates scalar HTML with dark mode and hide toggle options', async () => {
    const app = hyperin()
    openapi(app)
    scalar(app, {
      path: '/docs',
      url: '/openapi.json',
      darkMode: true,
      hideDarkModeToggle: true
    })
    const res = await request(app.handler).get('/docs')
    expect(res.status).toBe(200)
    expect(res.text).toContain('scalar')
  })

  it('generates scalar HTML with source slug', async () => {
    const app = hyperin()
    openapi(app)
    scalar(app, {
      path: '/docs',
      content: { openapi: '3.1.0', info: { title: 'Test', version: '1' }, paths: {} },
      slug: 'my-api'
    })
    const res = await request(app.handler).get('/docs')
    expect(res.status).toBe(200)
    expect(res.text).toContain('my-api')
  })
})
