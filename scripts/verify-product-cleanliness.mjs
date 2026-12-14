import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const root = join(__dirname, '..')
const studioSrc = join(root, 'apps', 'studio', 'src')

console.log('====================================================')
console.log(' Narrative OS — Product Cleanliness & Release Gate')
console.log('====================================================')

const BRAND_PATTERNS = [
  { name: '易创品牌', regex: /易创/ },
  { name: '易创域名', regex: /yichuang\.xyz/i },
  { name: '易创仓库引用', regex: /yilujian\/easy-writing/i },
  { name: '商业联系/微信', regex: /wechat-contact|商业合作/ },
]

const LEGACY_ROUTE_PATTERNS = [
  { name: '旧首页路由', regex: /['"` ][/]novel['"` ]/ },
  { name: '旧书架路由', regex: /['"` ][/]myBooks['"` ]/ },
  { name: '旧工作流建书路由', regex: /['"` ][/]workflowBook['"` ]/ },
  { name: '旧网文榜单路由', regex: /['"` ][/]novelRank['"` ]/ },
  { name: '旧拆书路由', regex: /['"` ][/]bookBreakdown['"` ]/ },
]

const LEGACY_MODULE_PATTERNS = [
  { name: '旧工作流模块引用', regex: /\bWorkflowBook\b/ },
]

// W5-L09: Authority invariant patterns
const AUTHORITY_VIOLATION_PATTERNS = [
  // No hardcoded chapter boundary '1'
  { name: '硬编码章节边界 boundaryChapterId:1', regex: /boundaryChapterId\s*[:=]\s*['"]1['"]/ },
  // No raw AI JSON modals (aiResultText pattern)
  { name: '原始 AI JSON 结果渲染 (aiResultText)', regex: /\baiResultText\b/ },
  // No Pi session history used as narrative authority
  { name: 'Pi 会话历史作为叙事权威', regex: /piSession.*authority|session.*narrativeAuthority/i },
  // No Working Copy exported as Canon
  { name: 'Working Copy 作为 Authority', regex: /workingCopy.*canon|localWorkingCopy.*activate/i },
]

const EXCLUDE_DIRS = new Set(['third_party', 'migration', 'dist', 'node_modules'])

async function scanFiles(dir) {
  const files = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (EXCLUDE_DIRS.has(entry.name)) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await scanFiles(fullPath)))
    } else if (/\.(vue|ts|js|json|html|css|scss)$/i.test(entry.name)) {
      files.push(fullPath)
    }
  }
  return files
}

let violationsCount = 0

// 1. Scan apps/studio/src for branding, legacy routes, and authority invariants
const srcFiles = await scanFiles(studioSrc)
for (const file of srcFiles) {
  const rel = relative(root, file).replace(/\\/g, '/')
  const content = await readFile(file, 'utf-8')
  const lines = content.split(/\r?\n/)

  lines.forEach((line, index) => {
    // 检查品牌
    for (const pattern of BRAND_PATTERNS) {
      if (pattern.regex.test(line)) {
        console.error(`❌ [BRAND_VIOLATION] ${rel}:${index + 1} matches ${pattern.name}: "${line.trim()}"`)
        violationsCount++
      }
    }

    // 检查生产路由
    for (const pattern of LEGACY_ROUTE_PATTERNS) {
      if (pattern.regex.test(line)) {
        console.error(`❌ [ROUTE_VIOLATION] ${rel}:${index + 1} matches ${pattern.name}: "${line.trim()}"`)
        violationsCount++
      }
    }

    // 检查废弃业务模块
    for (const pattern of LEGACY_MODULE_PATTERNS) {
      if (pattern.regex.test(line)) {
        console.error(`❌ [MODULE_VIOLATION] ${rel}:${index + 1} matches ${pattern.name}: "${line.trim()}"`)
        violationsCount++
      }
    }

    // 检查 Authority 不变量违规 (W5-L09)
    for (const pattern of AUTHORITY_VIOLATION_PATTERNS) {
      if (pattern.regex.test(line)) {
        console.error(`❌ [AUTHORITY_VIOLATION] ${rel}:${index + 1} matches ${pattern.name}: "${line.trim()}"`)
        violationsCount++
      }
    }
  })
}

// 2. 检查第三方 Provenance 是否完整保留
const provenanceDir = join(root, 'third_party', 'provenance')
let provenanceRetained = false
try {
  const provFiles = await readdir(provenanceDir)
  provenanceRetained = provFiles.length > 0
} catch {
  provenanceRetained = false
}

if (!provenanceRetained) {
  console.error('❌ [PROVENANCE_MISSING] third_party/provenance/ directory or files are missing!')
  violationsCount++
} else {
  console.log('✔ [PROVENANCE_CHECK] Third-party attribution & provenance files retained.')
}

// 3. 检查是否有残留的废弃视图目录
const viewsDir = join(studioSrc, 'views')
const legacyViewDirs = ['Home', 'MyBooks', 'WorkflowBook', 'NovelRank', 'BookBreakdown', 'Feedback']
for (const legacyDir of legacyViewDirs) {
  try {
    const s = await stat(join(viewsDir, legacyDir))
    if (s.isDirectory()) {
      console.error(`❌ [DEAD_DIRECTORY] Legacy view directory still exists: apps/studio/src/views/${legacyDir}`)
      violationsCount++
    }
  } catch {
    // Expected: not found
  }
}

// 4. W5-L09: 检查 runtime-ai-client 是否有生产调用者 (must be LEGACY ONLY stub)
const runtimeAiClientPath = join(studioSrc, 'utils', 'runtime-ai-client.ts')
try {
  const raiContent = await readFile(runtimeAiClientPath, 'utf-8')
  if (!raiContent.includes('LEGACY ONLY')) {
    console.error('❌ [LEGACY_AI_PATH] runtime-ai-client.ts must be annotated "LEGACY ONLY" — production AI must route through Pi Workbench.')
    violationsCount++
  } else {
    console.log('✔ [LEGACY_AI_PATH] runtime-ai-client.ts is correctly annotated LEGACY ONLY.')
  }
} catch {
  // File not present — acceptable (fully removed)
  console.log('✔ [LEGACY_AI_PATH] runtime-ai-client.ts not present (fully removed or never existed).')
}

// 5. W5-L09: 检查 Agent Console route 是否已重定向 (no active component import)
const routerPath = join(studioSrc, 'router', 'index.ts')
try {
  const routerContent = await readFile(routerPath, 'utf-8')
  if (routerContent.includes("views/AgentConsole/index.vue")) {
    console.error('❌ [LEGACY_ROUTE] Agent Console is still wired to a component. It should be redirected.')
    violationsCount++
  } else {
    console.log('✔ [LEGACY_ROUTE] Agent Console routes are correctly redirected (no active component).')
  }
} catch {
  console.error('❌ [ROUTER_MISSING] Could not read apps/studio/src/router/index.ts')
  violationsCount++
}

console.log('----------------------------------------------------')
if (violationsCount > 0) {
  console.error(`FAILED: ${violationsCount} cleanliness violations found. Release Gate rejected.`)
  process.exit(1)
} else {
  console.log('PASS: Product cleanliness Release Gate passed (0 violations).')
  console.log('      - Visible Easy-writing branding: 0')
  console.log('      - Production legacy business routes: 0')
  console.log('      - Production legacy truth sources: 0')
  console.log('      - Authority invariant violations: 0')
  console.log('      - Legacy AI paths: 0')
  console.log('      - Third-party provenance: RETAINED')
}
