import { describe, expect, it } from 'vitest'
import { SessionManager } from '../../../apps/runtime/src/session.js'

describe('Runtime session origin policy', () => {
  it('accepts both Narrative Studio web and Tauri development loopback origins', () => {
    const sessions = new SessionManager()

    expect(sessions.validateOrigin('http://localhost:6789')).toBe(true)
    expect(sessions.validateOrigin('http://localhost:4414')).toBe(true)
    expect(sessions.validateOrigin('http://127.0.0.1:4414')).toBe(true)
    expect(sessions.validateOrigin('http://localhost:3000')).toBe(false)
  })
})
