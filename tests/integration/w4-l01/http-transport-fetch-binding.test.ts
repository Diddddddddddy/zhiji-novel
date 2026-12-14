import { describe, expect, it } from 'vitest'
import { HttpStudioTransport } from '@narrative-os/studio'

describe('W4-L01 HTTP Studio transport', () => {
  it('binds the browser fetch receiver before calling health/session endpoints', async () => {
    const originalFetch = globalThis.fetch
    const owner = globalThis
    globalThis.fetch = function (this: unknown) {
      if (this !== owner) throw new TypeError('Illegal invocation')
      return Promise.resolve(new Response(JSON.stringify({ status: 'DEGRADED' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    } as typeof fetch
    try {
      const transport = new HttpStudioTransport({ baseUrl: 'http://localhost:8787' })
      await expect(transport.isAvailable()).resolves.toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
