# Narrative OS 文档索引

本文件是 `docs/` 的唯一入口。权威顺序仍以仓库根 `AGENTS.md` 和 `docs/specs/README.md` 为准。

## 当前结构

```text
docs/
├── README.md                         # 本索引
├── QUICKSTART.md                     # 当前启动入口
├── DOCUMENT_PLACEMENT_GUIDE.md       # 文档放置与归档规则
├── specs/                            # 权威规格树（Frozen/当前/DRAFT/archive）
│   ├── README.md
│   ├── global/ modules/ leaves/ implementation/ meta/ prompts/
│   ├── reviews/                      # 规格一致性审查记录，不是产品真理
│   └── archive/                      # 已冻结规格的历史副本
├── agent-guides/                     # 编码/验证方法
│   ├── AI_WORKFLOW.md
│   ├── DEV_TESTING.md
│   └── PI_UPGRADE_WORKFLOW.md
├── reviews/                          # 当前证据子目录 + Frozen 引用指针
│   ├── knowledge-closure/
│   ├── semantic-quality/
│   ├── pi-compatibility/
│   └── NARRATIVE_OS_知识闭环修复补充方案_2026-10-13.md  # 指向 archive 的兼容指针
├── vibe-log/YYYY-MM-DD/              # 工作记录、失败证据与交接
└── archive/2026-10-18/               # 已移出 active docs 的旧材料
    ├── architecture/                 # 2026-09 生成的架构图与 visual-check 资产
    ├── codex/                        # 旧 Codex prompts
    ├── reviews/                      # 旧 ZHIJI/NARRATIVE_OS 报告
    └── development/                  # 旧 SpecDev gate/integration/session 记录
```

## 快速启动

- 测试台：`pnpm dev:testing`
- 网页 Studio：`pnpm dev`
- 桌面开发：`pnpm build`，然后 `pnpm dev:desktop`
- 完整说明：[`docs/QUICKSTART.md`](QUICKSTART.md)

## 必读文档

- 快速启动：[`docs/QUICKSTART.md`](QUICKSTART.md)
- 产品与工程权威：[`docs/specs/README.md`](specs/README.md)
- 开发方法：[`docs/agent-guides/AI_WORKFLOW.md`](agent-guides/AI_WORKFLOW.md)
- 开发测试台：[`docs/agent-guides/DEV_TESTING.md`](agent-guides/DEV_TESTING.md)
- Pi 升级：[`docs/agent-guides/PI_UPGRADE_WORKFLOW.md`](agent-guides/PI_UPGRADE_WORKFLOW.md)
- 文本放置规则：[`docs/DOCUMENT_PLACEMENT_GUIDE.md`](DOCUMENT_PLACEMENT_GUIDE.md)

## 当前计划与报告

- 数据库单库合并计划：[`docs/reviews/DB_CONSOLIDATION_PLAN_v0.1_DRAFT_2026-10-18.md`](reviews/DB_CONSOLIDATION_PLAN_v0.1_DRAFT_2026-10-18.md)
- 数据库合并执行报告：[`docs/reviews/DB_CONSOLIDATION_REPORT_v1.0_2026-10-18.md`](reviews/DB_CONSOLIDATION_REPORT_v1.0_2026-10-18.md)
- Pi × 左侧工作区上下文协作方案：[`PI_LEFT_WORKSPACE_CONTEXT_PLAN_2026-10-18.md`](reviews/PI_LEFT_WORKSPACE_CONTEXT_PLAN_2026-10-18.md)
- Murea-InWorld 研究与 Narrative Mind 方案：[`MUREA_INWORLD_NARRATIVE_MIND_2026-10-18.md`](reviews/MUREA_INWORLD_NARRATIVE_MIND_2026-10-18.md)
- 规划/写作分层完整审查：[`PLAN_WRITING_SEPARATION_AUDIT_2026-10-18.md`](reviews/PLAN_WRITING_SEPARATION_AUDIT_2026-10-18.md)

## 当前试读稿

- 《万物词条》第一卷 30 章 v3（Plan v4 / Design v5）：[`docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_v3_2026-10-18.md`](reviews/FIXED_BOOK_VOLUME1_DRAFT_v3_2026-10-18.md)
- 第一卷 30 章细纲 v4：[`docs/reviews/VOLUME1_OUTLINE_V4_2026-10-18.md`](reviews/VOLUME1_OUTLINE_V4_2026-10-18.md)
- 三版对比报告：[`docs/reviews/VOLUME1_THREE_VERSION_COMPARISON_2026-10-18.md`](reviews/VOLUME1_THREE_VERSION_COMPARISON_2026-10-18.md)
- v2 重写版（历史）：[`docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_v2_2026-10-18.md`](reviews/FIXED_BOOK_VOLUME1_DRAFT_v2_2026-10-18.md)
- 第一版试读（历史）：[`docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_2026-10-18.md`](reviews/FIXED_BOOK_VOLUME1_DRAFT_2026-10-18.md)

## 当前证据

- 知识闭环 / K01：[`docs/reviews/knowledge-closure/2026-10-13`](reviews/knowledge-closure/2026-10-13)
- 语义质量：[`docs/reviews/semantic-quality`](reviews/semantic-quality)
- Pi 兼容性：[`docs/reviews/pi-compatibility`](reviews/pi-compatibility)
- 本次开发测试台日志：[`docs/vibe-log/2026-10-18`](vibe-log/2026-10-18)
- 固定书 30 章创作日志：[`180510-fixed-book-volume1-authoring.md`](vibe-log/2026-10-18/180510-fixed-book-volume1-authoring.md)
- 固定书 30 章流程审查：[`AUTHORING_WORKFLOW_AUDIT_2026-10-18.md`](reviews/AUTHORING_WORKFLOW_AUDIT_2026-10-18.md)
- 固定书 30 章人类式重写日志：[`201215-fixed-book-rewrite-v2.md`](vibe-log/2026-10-18/201215-fixed-book-rewrite-v2.md)

## 归档规则

1. Frozen 与当前 Spec 只放在 `docs/specs/`，不把旧 DRAFT 放在 active authority 旁边。
2. 旧材料移入 `docs/archive/YYYY-MM-DD/`，保留只读可追溯性；不硬删除 Frozen、历史证据或 vibe log。
3. `docs/reviews` 下的证据子目录是开发测试台历史导入源；移动目录必须同步更新 `tests/dev-testing/catalog.json`、`DEV_TESTING.md` 和来源登记。
4. 新文档必须带日期/状态；DRAFT 不得冒充 Frozen。
