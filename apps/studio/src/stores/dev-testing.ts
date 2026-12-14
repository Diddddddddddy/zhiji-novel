import { defineStore } from 'pinia'
import type { CatalogResponse, RegisteredSource, TestRun } from '@narrative-os/contracts/dev-testing'
import { DevTestingApiError, devTestingClient } from '@/services/dev-testing-client'

interface HealthState {
  status: string
  hostId: string
  version: string
  activeRuns: number
  root: string
}

let catalogInFlight: Promise<void> | null = null

export const useDevTestingStore = defineStore('dev-testing', {
  state: () => ({
    health: null as HealthState | null,
    healthError: null as string | null,
    catalog: null as CatalogResponse | null,
    capabilities: null as {
      desktop: { available: boolean; platform: string; reasons: string[]; fixedBookSources: string[] };
      traceViewer: boolean;
      modelProfiles: { sourceId: string; activeProfileId: string | null; profiles: string[] }[];
    } | null,
    sources: [] as RegisteredSource[],
    runs: [] as TestRun[],
    runsTotal: 0,
    suiteIdsByRun: {} as Record<string, string[]>,
    loading: false,
    error: null as string | null
  }),
  getters: {
    online: (state) => state.health?.status === 'ok',
    modules: (state) => state.catalog?.modules ?? [],
    suites: (state) => state.catalog?.suites ?? []
  },
  actions: {
    async refreshHealth() {
      try {
        this.health = await devTestingClient.health()
        this.healthError = null
      } catch (error) {
        this.health = null
        this.healthError = error instanceof Error ? error.message : String(error)
      }
    },
    async loadCatalog(force = false) {
      if (this.catalog && !force) return
      if (catalogInFlight) return catalogInFlight
      this.loading = true
      catalogInFlight = (async () => {
        try {
          this.catalog = await devTestingClient.catalog()
          this.error = null
        } catch (error) {
          this.error = error instanceof Error ? error.message : String(error)
        } finally {
          this.loading = false
          catalogInFlight = null
        }
      })()
      return catalogInFlight
    },
    async loadCapabilities() {
      try { this.capabilities = await devTestingClient.capabilities() }
      catch (error) { this.error = error instanceof Error ? error.message : String(error) }
    },
    async loadSources() {
      try {
        this.sources = (await devTestingClient.sources()).sources
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error)
      }
    },
    async loadRuns(query: Record<string, string | number | undefined> = {}) {
      this.loading = true
      try {
        const page = await devTestingClient.runs({ limit: 100, ...query })
        this.runs = page.items
        this.runsTotal = page.total
        this.suiteIdsByRun = page.suiteIdsByRun ?? {}
        this.error = null
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error)
      } finally {
        this.loading = false
      }
    },
    async importAll() {
      this.loading = true
      try {
        await devTestingClient.importAll()
        await Promise.all([this.loadCatalog(true), this.loadRuns(), this.loadSources()])
        this.error = null
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error)
      } finally {
        this.loading = false
      }
    },
    errorCode(error: unknown): string {
      return error instanceof DevTestingApiError ? error.code : 'ERROR'
    }
  }
})
