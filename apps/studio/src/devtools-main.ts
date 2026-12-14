import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { ElLoading } from 'element-plus'
import 'element-plus/es/components/message/style/index'
import 'element-plus/es/components/message-box/style/index'
import 'element-plus/es/components/loading/style/index'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '@/styles/common.scss'
import '@/styles/ink.scss'
import InkLoading from '@/directives/inkLoading'
import DevtoolsRoot from './views/DevTesting/DevtoolsRoot.vue'
import router from './devtools-router'
import { useThemeStore } from '@/stores/theme'

const app = createApp(DevtoolsRoot)
const pinia = createPinia()
app.use(pinia)
app.use(router)
app.use(InkLoading)
app.use(ElLoading)
useThemeStore().initTheme()
app.mount('#devtools-app')
