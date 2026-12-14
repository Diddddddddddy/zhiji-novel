import { createApp } from 'vue'
import { createPinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'
import { ElLoading } from 'element-plus'
// 组件与样式由 unplugin 按需注入；这三类是脚本里程序化调用的，样式手动带上
import 'element-plus/es/components/message/style/index'
import 'element-plus/es/components/message-box/style/index'
// ElNotification 在 App.vue 里是显式 import，不经 unplugin 按需注入，样式得手动引；
// 漏了它，更新提醒会渲染成页尾一个无定位的裸 div，用户根本看不见
import 'element-plus/es/components/notification/style/index'
import 'element-plus/es/components/loading/style/index'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '@/styles/common.scss'
import '@/styles/ink.scss'
import InkLoading from '@/directives/inkLoading'



import App from './App.vue'
import router from './router'
import { useThemeStore } from '@/stores/theme'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { configureNarrativeRuntime } from '@/services/narrative-os-client'
import { isTauriRuntime } from '@/storage'

// 清掉旧 SaaS 版本残留的账号持久化，防止陈旧登录态误触云端分支
localStorage.removeItem('ew-user')

// Vue Router 的初始重定向会同步重写 `/` 为 `/projects`。必须在注册 Router
// 之前取走一次性 capability，否则浏览器已经能访问 Runtime，却永远不会建立
// Studio session。capability 不落 storage，也不会保留在浏览历史里。
const takeInitialBootstrapCapability = (): string | null => {
  const url = new URL(window.location.href)
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''))
  const capability = url.searchParams.get('bootstrap') ?? hashParams.get('bootstrap')
  if (!capability) return null
  url.searchParams.delete('bootstrap')
  hashParams.delete('bootstrap')
  const remainingHash = hashParams.toString()
  history.replaceState(null, '', `${url.pathname}${url.search}${remainingHash ? `#${remainingHash}` : ''}`)
  return capability
}
let initialBootstrapCapability = takeInitialBootstrapCapability()

// Browser acceptance and the dev testing launcher can bind the tested Runtime to a
// dynamic loopback port. Consume the explicit endpoint before any bootstrap request.
const runtimeUrlFromQuery = (() => {
  const url = new URL(window.location.href)
  const runtimeUrl = url.searchParams.get('runtime')
  if (!runtimeUrl) return null
  url.searchParams.delete('runtime')
  history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  return runtimeUrl
})()
const RUNTIME_OVERRIDE_KEY = 'narrative_runtime_override'
const persistedRuntimeUrl = sessionStorage.getItem(RUNTIME_OVERRIDE_KEY)
if (runtimeUrlFromQuery) {
  sessionStorage.setItem(RUNTIME_OVERRIDE_KEY, runtimeUrlFromQuery)
  const RUNTIME_URL_KEY = 'narrative_runtime_base_url'
  if (localStorage.getItem(RUNTIME_URL_KEY) !== runtimeUrlFromQuery) {
    localStorage.removeItem('narrative_session_id')
    sessionStorage.removeItem('narrative_session_id')
    localStorage.setItem(RUNTIME_URL_KEY, runtimeUrlFromQuery)
  }
  configureNarrativeRuntime(runtimeUrlFromQuery)
} else if (persistedRuntimeUrl) {
  // Reloads keep the dynamically assigned loopback endpoint for this browser tab.
  configureNarrativeRuntime(persistedRuntimeUrl)
}

const initializeDesktopRuntime = async () => {
  if (!isTauriRuntime()) return
  const { invoke } = await import('@tauri-apps/api/core')
  const launch = await invoke<{ baseUrl: string; bootstrapCapability: string }>('runtime_launch_info')
  // Each desktop launch starts a new runtime sidecar on a different dynamic port.
  // If the base URL changed, the cached session ID is from a dead runtime — clear it
  // so the fresh bootstrap capability can create a new session without being blocked.
  const RUNTIME_URL_KEY = 'narrative_runtime_base_url'
  const previousBaseUrl = localStorage.getItem(RUNTIME_URL_KEY)
  if (previousBaseUrl !== launch.baseUrl) {
    localStorage.removeItem('narrative_session_id')
    sessionStorage.removeItem('narrative_session_id')
    localStorage.setItem(RUNTIME_URL_KEY, launch.baseUrl)
  }
  configureNarrativeRuntime(launch.baseUrl)
  initialBootstrapCapability = launch.bootstrapCapability
}

const app = createApp(App)
const pinia = createPinia()
pinia.use(piniaPluginPersistedstate)

app.use(pinia)
app.use(router)

app.use(InkLoading)
// element-plus 组件由 unplugin 按需注入（vite.config 的 Components/AutoImport），
// 全量注册已拆除；v-loading 指令按需登记，中文语言包在 App.vue 的 el-config-provider
app.use(ElLoading)

// 初始化主题系统
const themeStore = useThemeStore()
themeStore.initTheme()

// Runtime owns versioned prompt configuration; the Studio only reads/writes it through the authenticated API.
let runtimeBootstrapPromise: Promise<boolean> | null = null

const bootstrapRuntimeSession = () => {
  if (runtimeBootstrapPromise) return runtimeBootstrapPromise
  const capability = initialBootstrapCapability
  initialBootstrapCapability = null
  runtimeBootstrapPromise = (capability
    ? narrativeOsClient.bootstrapSession(capability)
    : narrativeOsClient.bootstrapSessionFromLocation()
  ).catch((error) => {
    // Do not silently collapse a bootstrap/CORS failure into an unexplained
    // stale session. The health UI remains the user-facing status surface.
    console.error('[Narrative OS] Runtime session bootstrap failed:', error)
    return false
  })
  return runtimeBootstrapPromise
}

// Normal launcher navigation supplies the fragment before the document starts.
// Listening for a later hash arrival also covers desktop/browser shell redirects
// that attach it after the Vue router has resolved the initial route.
window.addEventListener('hashchange', () => {
  void bootstrapRuntimeSession()
})
window.addEventListener('popstate', () => {
  void bootstrapRuntimeSession()
})

// Some desktop webviews finalize their launch URL after document creation.  Keep a
// short, bounded handoff window rather than silently starting an unauthenticated
// Studio when that happens.  The bootstrap method clears a recognized fragment
// before exchanging it, so a capability can still only be used once.
const bootstrapHandoffDeadline = Date.now() + 3_000
const locationHasBootstrapCapability = () => {
  const url = new URL(window.location.href)
  return url.searchParams.has('bootstrap') || new URLSearchParams(url.hash.replace(/^#/, '')).has('bootstrap')
}
const catchLateBootstrapFragment = () => {
  if (locationHasBootstrapCapability()) {
    void bootstrapRuntimeSession()
  }
  if (Date.now() < bootstrapHandoffDeadline) {
    window.setTimeout(catchLateBootstrapFragment, 100)
  }
}
window.setTimeout(catchLateBootstrapFragment, 0)

void initializeDesktopRuntime().catch(() => undefined).then(() => bootstrapRuntimeSession()).finally(() => {
  app.mount('#app')
})
