import { afterEach, describe, expect, it, vi } from 'vitest'
import { PiWorkbenchClient } from './pi-workbench-client'

describe('Pi writer identity', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('retains the same client ID across document reloads in one tab', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value) }
      }
    })
    const first = new PiWorkbenchClient()
    const afterReload = new PiWorkbenchClient()
    expect(afterReload.clientId).toBe(first.clientId)
  })
})
