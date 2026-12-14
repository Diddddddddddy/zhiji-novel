# Narrative OS 文档放置指南

## 现行目录

```text
docs/
├── README.md
├── QUICKSTART.md
├── DOCUMENT_PLACEMENT_GUIDE.md
├── specs/                 # 权威规格树：global / modules / leaves / implementation / meta / prompts / reviews / archive
├── agent-guides/          # AI_WORKFLOW / DEV_TESTING / PI_UPGRADE_WORKFLOW
├── reviews/               # 仍有证据价值的当前运行证据（knowledge-closure / semantic-quality / pi-compatibility）
├── vibe-log/YYYY-MM-DD/   # 工作记录、失败证据、交接
└── archive/YYYY-MM-DD/    # 旧 architecture / codex / reviews / development 记录
```

## 放置规则

1. **权威规格**只放 `docs/specs/`。Frozen 文件不改写；新版本用新文件与 `FREEZE_MANIFEST` 记录。
2. **DRAFT / READY_FOR_FREEZE** 不得与当前 Frozen Leaf 并排放在 active leaves 目录；被取代后移到 `docs/specs/archive/` 或 `docs/archive/`。
3. **运行证据**放 `docs/reviews/`；`knowledge-closure`、`semantic-quality`、`pi-compatibility` 同时是开发测试台历史导入源，移动前必须更新来源登记。
4. **工作计划与失败记录**放 `docs/vibe-log/YYYY-MM-DD/`；不删除失败原记录，修复结果追加。
5. **架构图/visual-check 资产**是生成物；过期版本移入 `docs/archive/YYYY-MM-DD/architecture/`，不在 active docs 中与当前 Spec 混放。
6. **旧 Codex prompts** 已由 `AGENTS.md`、skills 和 agent guides 取代；保留在 archive，不再作为入口。
7. **归档不是删除**：Frozen、历史证据和 vibe log 永久保留；仅旧 DRAFT、过期生成物和失效提示词移出 active docs。

## 当前归档

`docs/archive/2026-10-18/`：

- `architecture/`：2026-09-11/12 生成的架构、调用流、数据流 HTML/JSON/PNG 与 visual-check。
- `codex/`：旧 Codex prompt 01/02。
- `reviews/`：旧 ZHIJI 与 NARRATIVE_OS 报告 18 份。
- `development/`：旧 W1-L01 SpecDev gate/integration/session 记录。
