# Narrative OS Studio

Narrative OS Studio 是 Narrative OS 的作者工作台。Studio 提供写作与交互体验；项目、设计、计划、正文版本、审核与 Canon Authority 由本地 Runtime 与 Narrative Kernel 管理。

## 产品链路

```text
Narrative Studio → Runtime → Pi Agent → Narrative Kernel → SQLite Authority / Derived Graph
```

Studio 不直接读写 Narrative Authority 数据库，也不直接向模型 Provider 发送叙事请求。Working Draft 可以在本地暂存；Accepted Source、Design、Plan 与 Canon 只通过 Runtime 的正式契约进入 Kernel。

## 开发

```bash
pnpm install
pnpm --filter @narrative-os/studio-app dev
pnpm --filter @narrative-os/studio-app typecheck
pnpm --filter @narrative-os/studio-app build
```

桌面开发需要 Rust：`pnpm --filter @narrative-os/studio-app dev:desktop`。正式桌面发行在 Runtime sidecar、生产 CSP 与发布签名完成后启用；当前构建不配置在线 updater。

## 数据与安全

- Runtime 仅暴露本地受会话保护的服务边界。
- 模型凭据由 Runtime 的安全存储管理，不能进入浏览器存储、叙事 SQLite、日志或前端持久化。
- Graph、FTS 与 Context Cache 是可重建的 Derived State，不是事实源。

## 来源与许可证

Studio 复用并适配了 Easy-writing 的编辑器和交互资产；具体来源记录见仓库的 `third_party/provenance/` 与 `references/easy-writing`。保留的第三方归属不代表该上游项目仍是本产品的运行时或发行入口。

本目录代码按 [AGPL-3.0](./LICENSE) 发布。
