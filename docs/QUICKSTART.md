# Narrative OS 快速启动

- 状态：当前有效
- 日期：2026-10-18
- 适用：本地 Windows 开发机，仓库根目录执行。
- 当前正式库：data/narrative.db（1 个固定书项目、30 章 Working Draft、220 条测试运行记录）。

## 先选入口

| 我想做什么 | 命令 | 打开哪里 |
|---|---|---|
| 看/运行测试，审查测试记录、Pi 关联、trace | pnpm dev:testing | 浏览器自动打开 http://localhost:6790/devtools.html?token=... |
| 正常写作、调网页 Studio | pnpm dev | 浏览器打开 http://localhost:6789/?bootstrap=... |
| 开发 Tauri 桌面壳 | 先 pnpm build，再 pnpm dev:desktop | Tauri 窗口；Vite 4414 只在内部使用 |
| 只调 Runtime API | pnpm start | 无 UI；默认 http://127.0.0.1:8787 |
| 构建正式桌面安装包 | pnpm --filter @narrative-os/studio-app tauri build | 生成安装包 |

## 1. 测试台（最快的审查入口）

~~~powershell
pnpm dev:testing
~~~

- Host 默认 8790；Studio devtools UI 默认 6790。
- 端口被占用时自动换端口，以终端输出的 URL 为准。
- 不启动业务 Runtime；测试台直接读取 data/narrative.db 的 dev_test_* 记录。
- 首次目录发现约 1–2 分钟（99 个套件、220 个运行、745 个 case）；之后有 5 分钟缓存。
- 页面入口：
  - 目录：#/testing/catalog
  - 运行列表：#/testing/runs
  - 案例详情：#/testing/runs/<runId>/cases/<caseId>
  - 交互现场：#/testing/workspaces

## 2. 正常网页开发

~~~powershell
pnpm dev
~~~

- Studio：http://localhost:6789
- Runtime：http://127.0.0.1:8787
- 数据：data/narrative.db
- 当前库只保留固定书项目；Runtime 启动明显快于合并时的 67 项目库，以终端 ready/URL 为准。
- 终端会打印带 bootstrap token 的 Studio URL；直接打开该 URL。

## 3. 桌面开发

首次或 Runtime 产物不存在时：

~~~powershell
pnpm build
~~~

然后：

~~~powershell
pnpm dev:desktop
~~~

等价于：

~~~powershell
pnpm --filter @narrative-os/studio-app dev:desktop
~~~

- Tauri 启动器会拉起 Vite 4414 和 Runtime sidecar。
- 数据目录默认 %APPDATA%/io.narrativeos.studio.dev，不是 data/narrative.db。
- 如果要让桌面端使用正式库：

~~~powershell
$env:NARRATIVE_DATA_DIR = (Resolve-Path data).Path
pnpm dev:desktop
~~~

## 4. 只启动 Runtime

~~~powershell
pnpm start
~~~

- 只启动 API，不提供网页 UI。
- 默认 8787；可用 --port / --data-dir 改变。
- 不要把它当成网页入口。

## 5. 正式桌面包

~~~powershell
pnpm --filter @narrative-os/studio-app tauri build
~~~

Tauri 的 beforeBuildCommand 会构建 Studio 并准备 runtime sidecar。首次需要 Rust/Tauri 工具链。

## 端口与停止

| 进程 | 默认端口 | 说明 |
|---|---:|---|
| 网页 Studio Vite | 6789 | pnpm dev |
| 网页 Runtime | 8787 | pnpm dev |
| 测试台 Host | 8790 | pnpm dev:testing |
| 测试台 UI | 6790 | pnpm dev:testing |
| 桌面 Vite | 4414 | Tauri 内部；不建议浏览器直接打开 |
| 测试运行 | 动态 | Host 为每次 BROWSER 运行分配 UI/Runtime 端口 |

- 停止：在启动终端按 Ctrl+C。
- 端口冲突：测试台自动换端口；pnpm dev 的端口参数可显式指定。
- 不要在同一个 data 目录同时启动两个 Runtime；Host 与 Runtime 可以同时读同一库，SQLite WAL 会串行化写入。

## 当前数据位置

~~~text
data/narrative.db       # 正式故事库 + dev_test_* 测试记录
data/observability.db   # 运维日志，保持独立
data/backups/           # pre-merge 回滚备份
test-results/archive/2026-10-18/db-consolidation/  # 31 个旧测试 DB
~~~

- 旧测试 DB 不再作为 active 库；不要从 archive 直接启动测试。
- 测试运行原始 evidence/trace 仍在 test-results/acceptance-evidence 下。
- 数据库合并细节见 docs/reviews/DB_CONSOLIDATION_REPORT_v1.0_2026-10-18.md。
- 当前固定书 30 章重写试读：[`FIXED_BOOK_VOLUME1_DRAFT_v2_2026-10-18.md`](reviews/FIXED_BOOK_VOLUME1_DRAFT_v3_2026-10-18.md)。

## 常见问题

1. 测试台打开后目录很慢？
   首次发现会跑 Vitest/Playwright 列表；等待完成，之后 5 分钟内复用缓存。

2. 测试台 URL 丢了 token？
   回启动终端复制带 token 的 URL；token 不写入数据库。

3. 网页里只剩“织机验收｜AI伪无限流设定圣经”？
   这是当前要求：其他项目已删除；历史测试运行仍保留在 dev_test_* 记录中。

4. 桌面端看不到正式库项目？
   桌面默认用 %APPDATA%/io.narrativeos.studio.dev；需要 NARRATIVE_DATA_DIR 指向仓库 data。

5. pnpm start 打开了空白页？
   pnpm start 只有 Runtime，没有 Studio 静态页；网页入口用 pnpm dev。
