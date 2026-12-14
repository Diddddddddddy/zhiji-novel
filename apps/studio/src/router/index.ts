import { createRouter, createWebHistory, RouteRecordRaw } from 'vue-router'
import MainLayout from '@/layouts/MainLayout.vue'
import NProgress from 'nprogress'
import 'nprogress/nprogress.css'

NProgress.configure({
  showSpinner: false, // 禁止显示默认的旋转圆圈
  easing: 'ease',
  speed: 500,
  minimum: 0.1
})

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: MainLayout,
    redirect: '/projects',
    children: [
      {
        path: '/prompts',
        redirect: '/settings/prompts'
      },
      {
        path: '/writeStatistics',
        name: 'WriteStatistics',
        component: () => import('@/views/WriteStatistics/index.vue'),
        meta: { title: '码字统计' }
      },
      {
        path: '/inspiration',
        redirect: '/projects'
      },
      {
        path: '/aiModels',
        redirect: '/settings/models'
      },
      {
        path: '/projects',
        name: 'NarrativeProjects',
        component: () => import('@/views/NarrativeProjects/index.vue'),
        meta: { title: '作品' }
      },
      {
        path: '/project/:projectId/:branchId',
        name: 'NarrativeWorkspace',
        component: () => import('@/views/NarrativeWorkspace/index.vue'),
        meta: { title: '创作工作区' }
      },
      { path: '/project/:projectId/:branchId/design', name: 'NarrativeDesign', component: () => import('@/views/NarrativeWorkspace/index.vue'), meta: { title: '世界观设定', workspaceStage: 'DESIGN' } },
      { path: '/project/:projectId/:branchId/plan', name: 'NarrativePlan', component: () => import('@/views/NarrativeWorkspace/index.vue'), meta: { title: '大纲规划', workspaceStage: 'PLAN' } },
      { path: '/project/:projectId/:branchId/write/:chapterId?', name: 'NarrativeWrite', component: () => import('@/views/NarrativeWorkspace/index.vue'), meta: { title: '写作', workspaceStage: 'WRITING' } },
      { path: '/project/:projectId/:branchId/wiki', name: 'BookWikiOverview', component: () => import('@/views/BookWikiOverview/index.vue'), meta: { title: '百科总览' } },
      { path: '/project/:projectId/:branchId/explore', name: 'NarrativeExplore', component: () => import('@/views/NarrativeExplorer/index.vue'), meta: { title: '探索' } },
      { path: '/project/:projectId/:branchId/review', name: 'NarrativeReview', component: () => import('@/views/ReviewInbox/index.vue'), meta: { title: '待审内容' } },
      { path: '/project/:projectId/:branchId/agents', redirect: to => `/project/${to.params.projectId}/${to.params.branchId}/write` },
      { path: '/agents', redirect: '/projects' },
      { path: '/settings/models', name: 'NarrativeModels', component: () => import('@/views/AiModelManage/index.vue'), meta: { title: '模型' } },
      { path: '/settings/prompts', name: 'NarrativePrompts', component: () => import('@/views/PromptStudio/index.vue'), meta: { title: '提示词' } },
      { path: '/settings', redirect: '/settings/general' },
      { path: '/settings/general', name: 'NarrativeSettings', component: () => import('@/views/SettingsCenter/index.vue'), meta: { title: '通用设置' } },
      { path: '/diagnostics', name: 'NarrativeDiagnostics', component: () => import('@/views/Diagnostics/index.vue'), meta: { title: 'Diagnostics' } },
      {
        path: '/narrative',
        redirect: '/projects'
      },
      {
        path: '/narrative/:projectId/:branchId',
        redirect: to => ({ name: 'NarrativeWorkspace', params: to.params })
      },
    ]
  },
  // 未知路径兜底：旧书签或失效链接（如已下线的模板库页）回首页，避免白屏
  {
    path: '/:pathMatch(.*)*',
    redirect: '/projects'
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

router.beforeEach((to) => {
  NProgress.start()
  // The router module is evaluated before main.ts can consume the one-time
  // bootstrap capability.  Strip it from the router's captured initial route
  // as well, otherwise the redirect from `/` to `/projects` preserves the
  // capability and the late-fragment watcher can exchange it a second time.
  if (typeof to.query.bootstrap === 'string' || typeof to.query.runtime === 'string') {
    const { bootstrap: _bootstrap, runtime: _runtime, ...query } = to.query
    return { path: to.path, query, hash: to.hash, replace: true }
  }
})

router.afterEach(() => {
  NProgress.done()
})

export default router


