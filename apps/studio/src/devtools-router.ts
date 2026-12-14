import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import DevtoolsApp from './views/DevTesting/DevtoolsApp.vue'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: DevtoolsApp,
    redirect: '/testing/catalog',
    children: [
      { path: 'testing/catalog', name: 'DevTestingCatalog', component: () => import('./views/DevTesting/Catalog.vue'), meta: { title: '测试目录' } },
      { path: 'testing/runs', name: 'DevTestingRuns', component: () => import('./views/DevTesting/Runs.vue'), meta: { title: '运行' } },
      { path: 'testing/runs/:runId', name: 'DevTestingRun', component: () => import('./views/DevTesting/RunDetail.vue'), meta: { title: '运行详情' } },
      { path: 'testing/runs/:runId/cases/:caseId', name: 'DevTestingCase', component: () => import('./views/DevTesting/CaseDetail.vue'), meta: { title: '案例详情' } },
      { path: 'testing/workspaces', name: 'DevTestingWorkspaces', component: () => import('./views/DevTesting/Workspaces.vue'), meta: { title: '交互现场' } }
    ]
  },
  { path: '/:pathMatch(.*)*', redirect: '/testing/catalog' }
]

export default createRouter({ history: createWebHashHistory(), routes })
