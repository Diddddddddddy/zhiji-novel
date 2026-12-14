import type {
  ApiError,
  CaseDetailResponse,
  CatalogResponse,
  DevTestWorkspace,
  RegisteredSource,
  RunComparison,
  RunEvent,
  TestPlan,
  TestRun
} from '@narrative-os/contracts/dev-testing'

export class DevTestingApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details: unknown
  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message)
    this.name = 'DevTestingApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const TOKEN_KEY = 'dev-testing-token'

function readToken(): string {
  const url = new URL(window.location.href)
  const fromQuery = url.searchParams.get('token')
  if (fromQuery) {
    sessionStorage.setItem(TOKEN_KEY, fromQuery)
    url.searchParams.delete('token')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    return fromQuery
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? ''
}

class DevTestingClient {
  readonly token: string
  readonly baseUrl: string

  constructor() {
    this.token = readToken()
    this.baseUrl = ''
  }

  private headers(extra?: HeadersInit): Headers {
    const headers = new Headers(extra)
    if (this.token) headers.set('Authorization', 'Bearer ' + this.token)
    if (!headers.has('Content-Type') && extra && !(extra instanceof FormData)) headers.set('Content-Type', 'application/json')
    return headers
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(this.baseUrl + '/api/dev-tests' + path, {
      ...init,
      headers: this.headers(init.headers)
    })
    if (!response.ok) {
      let payload: ApiError | null = null
      try { payload = (await response.json()) as ApiError } catch { /* non-JSON error */ }
      throw new DevTestingApiError(
        response.status,
        payload?.error?.code ?? 'HTTP_' + String(response.status),
        payload?.error?.message ?? 'Dev Test Host request failed',
        payload?.error?.details ?? null
      )
    }
    return (await response.json()) as T
  }

  health(): Promise<{ status: string; hostId: string; version: string; activeRuns: number; root: string }> {
    return fetch(this.baseUrl + '/health').then(async (response) => {
      if (!response.ok) throw new Error('Dev Test Host health check failed')
      return (await response.json()) as { status: string; hostId: string; version: string; activeRuns: number; root: string }
    })
  }

  catalog(): Promise<CatalogResponse> { return this.request<CatalogResponse>('/catalog') }
  capabilities(): Promise<{
    desktop: { available: boolean; platform: string; reasons: string[]; fixedBookSources: string[] };
    traceViewer: boolean;
    modelProfiles: { sourceId: string; activeProfileId: string | null; profiles: string[] }[];
  }> { return this.request('/capabilities') }
  sources(): Promise<{ sources: RegisteredSource[] }> { return this.request('/sources') }
  importAll(): Promise<unknown> { return this.request('/imports', { method: 'POST', body: JSON.stringify({ all: true }) }) }
  importSource(sourceId: string): Promise<unknown> { return this.request('/imports', { method: 'POST', body: JSON.stringify({ sourceId }) }) }
  createPlan(body: unknown): Promise<{ plan: TestPlan }> { return this.request('/plans', { method: 'POST', body: JSON.stringify(body) }) }
  startRun(planId: string, requestId: string): Promise<{ runId: string; idempotent: boolean }> {
    return this.request('/runs', { method: 'POST', body: JSON.stringify({ planId, requestId }) })
  }
  runs(query: Record<string, string | number | undefined>): Promise<{ items: TestRun[]; nextCursor: string | null; total: number; suiteIdsByRun: Record<string, string[]> }> {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value))
    return this.request('/runs?' + params.toString())
  }
  run(runId: string, caseOffset = 0, caseLimit = 100): Promise<{ run: TestRun; plan: TestPlan | null; cases: unknown[]; caseTotal: number }> {
    return this.request('/runs/' + encodeURIComponent(runId) + '?caseOffset=' + String(caseOffset) + '&caseLimit=' + String(caseLimit))
  }
  cancel(runId: string): Promise<{ cancelled: boolean; run: TestRun }> {
    return this.request('/runs/' + encodeURIComponent(runId) + '/cancel', { method: 'POST', body: '{}' })
  }
  derivation(runId: string, requestId: string, datasetId: string): Promise<{ runId: string; idempotent: boolean }> {
    return this.request('/runs/' + encodeURIComponent(runId) + '/derivations', { method: 'POST', body: JSON.stringify({ requestId, datasetId }) })
  }
  rerun(runId: string, requestId: string, caseIds?: string[]): Promise<{ runId: string }> {
    return this.request('/runs/' + encodeURIComponent(runId) + '/reruns', { method: 'POST', body: JSON.stringify({ requestId, caseIds }) })
  }
  case(runId: string, caseId: string): Promise<CaseDetailResponse> {
    return this.request('/runs/' + encodeURIComponent(runId) + '/cases/' + encodeURIComponent(caseId))
  }
  pi(runId: string, caseId: string, sessionId?: string, leaf?: string): Promise<unknown> {
    const params = new URLSearchParams()
    if (sessionId) params.set('sessionId', sessionId)
    if (leaf) params.set('leaf', leaf)
    return this.request('/runs/' + encodeURIComponent(runId) + '/cases/' + encodeURIComponent(caseId) + '/pi?' + params.toString())
  }
  compare(baseRunId: string, targetRunId: string): Promise<RunComparison> {
    return this.request('/comparisons', { method: 'POST', body: JSON.stringify({ baseRunId, targetRunId }) })
  }
  workspaces(): Promise<{ workspaces: DevTestWorkspace[] }> { return this.request('/workspaces') }
  createWorkspace(runId: string, caseId: string, steps: unknown[] = []): Promise<{ workspace: DevTestWorkspace }> {
    return this.request('/workspaces', { method: 'POST', body: JSON.stringify({ runId, caseId, steps }) })
  }
  startWorkspace(workspaceId: string): Promise<{ workspace: DevTestWorkspace }> {
    return this.request('/workspaces/' + encodeURIComponent(workspaceId) + '/start', { method: 'POST', body: '{}' })
  }
  finishWorkspace(workspaceId: string, steps: unknown[]): Promise<{ workspace: DevTestWorkspace }> {
    return this.request('/workspaces/' + encodeURIComponent(workspaceId) + '/finish', { method: 'POST', body: JSON.stringify({ steps }) })
  }
  disconnectWorkspace(workspaceId: string): Promise<{ workspace: DevTestWorkspace }> {
    return this.request('/workspaces/' + encodeURIComponent(workspaceId) + '/disconnect', { method: 'POST', body: '{}' })
  }
  disconnectBeaconUrl(workspaceId: string): string {
    return this.baseUrl + '/api/dev-tests/workspaces/' + encodeURIComponent(workspaceId) + '/disconnect?token=' + encodeURIComponent(this.token)
  }
  artifactUrl(artifactId: string, download = false): string {
    return this.baseUrl + '/api/dev-tests/artifacts/' + encodeURIComponent(artifactId) + '?token=' + encodeURIComponent(this.token) + (download ? '&download=1' : '')
  }
  artifactJson<T>(artifactId: string, offset = 0, limit = 50): Promise<T> {
    return this.request('/artifacts/' + encodeURIComponent(artifactId) + '?json=1&offset=' + String(offset) + '&limit=' + String(limit))
  }
  artifactSummary<T>(artifactId: string): Promise<T> {
    return this.request('/artifacts/' + encodeURIComponent(artifactId) + '?summary=1')
  }
  openTraceViewer(artifactId: string): Promise<{ url: string; command: string }> {
    return this.request('/artifacts/' + encodeURIComponent(artifactId) + '/trace-viewer', { method: 'POST', body: '{}' })
  }

  async streamEvents(runId: string, lastEventId: number, onEvent: (event: RunEvent) => void, signal: AbortSignal): Promise<void> {
    const response = await fetch(
      this.baseUrl + '/api/dev-tests/runs/' + encodeURIComponent(runId) + '/events?lastEventId=' + String(lastEventId),
      { headers: this.headers(), signal }
    )
    if (!response.ok || !response.body) throw new Error('SSE connection failed with ' + String(response.status))
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index = buffer.indexOf('\n\n')
      while (index >= 0) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const data = block.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n')
        if (data) {
          try { onEvent(JSON.parse(data) as RunEvent) } catch { /* ignore malformed event */ }
        }
        index = buffer.indexOf('\n\n')
      }
    }
  }
}

export const devTestingClient = new DevTestingClient()
