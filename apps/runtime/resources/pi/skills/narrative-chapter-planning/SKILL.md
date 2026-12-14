---
name: narrative-chapter-planning
description: 细化当前章节的场景、节拍与行动规划，输出受卷级目标约束的 Plan 候选
scope: bundled
version: 1.0.0
---

# narrative-chapter-planning 技能规范

## 适用情境
开写某一章节前，作者需要规划本章内部由浅入深的若干场景、登场角色行动、情绪张弛起伏及冲突高潮。

## 必需输入
1. 当前目标章节 ID（如 `chapter-03`）及章节标题。
2. 上级大纲对本章规定的目标（outcomes）与禁忌（forbiddenOutcomes）。
3. 当前章节前生效的已确认事实与人物状态。

## 不可改变项
1. **受卷级目标严格约束**：场景节拍必须为实现上级大纲规定的 outcome 服务，不得脱缰。
2. **遵守角色认知边界**：本章计划中角色的行动必须基于该角色当前已知信息，不得设计全知视角行动。

## 执行步骤
1. **核对章节边界**：检查前章留存悬念与本章必达成的阶段结果。
2. **场景节拍拆分**：将本章拆解为 3-5 个具体场景（开端引入、冲突激化、转折爆发、收尾钩子）。
3. **角色与线索分配**：明确出场人物、道具流动及情绪基调。
4. **生成候选**：输出章节微观 Plan 候选。

## 输出 Contract
输出须对齐 `ChapterContract.scenes`（可直接传入 `plan_propose_change`）：
```typescript
interface ChapterPlanningResult {
  chapterNumber: number;
  chapterGoal: string;
  stoppingPoint: string;
  scenes: Array<{
    sceneNumber: number;
    title: string;
    beatSummary: string;
    conflict: string;
    change: string;
    characterKnowledge: string;
  }>;
  requiredRevisions: { canonRevisionId?: string; planRevisionId?: string };
}
```

## 失败条件
- 计划内容违反了上级大纲中明确标示的 forbiddenOutcomes。
- 安排了已在当前时间线死亡或不可达的角色正常出场。

## 正例与反例
### 正例
- 规划第3章场景：1. 百草园破庙借宿；2. 深夜发现古井微光；3. 遭守园妖狐袭击险象环生；4. 意外以鲜血激活古玉脱困，留下悬念。
### 反例
- 在杂役弟子日常章节中无铺垫地降临灭世雷劫，使既定修仙宗门大纲逻辑崩塌。
