---
name: narrative-outline-planning
description: 直接生成多章大纲结构与情节点，输出完整 PlanProposal，禁止 Markdown 往返损坏结构
scope: bundled
version: 1.0.0
---

# narrative-outline-planning 技能规范

## 适用情境
当作者需要统筹规划全书、某卷或多章连续情节，制定故事主线发展、核心矛盾升级与阶段性高潮时使用。

## 必需输入
1. 故事核心前提、主线目标与起止章节范围。
2. 既有 Canon 与已确认大纲的基线（防止破坏既定事实）。

## 不可改变项
1. **禁止 Markdown 纯文本往返**：生成结果必须直接组装为强类型的 PlanProposal 结构，不能依赖模糊的纯 Markdown 字符串拼接解析。
2. **时序与章节次序单调递增**：规划的章节必须具有严格的序号递增与逻辑递进。
3. **已定事实不漂移**：不得推翻已通过 Canon 审查的前序章节事实。

## 执行步骤
1. **卷与章节分解**：确定规划跨度的起止章节及各章核心情节点。
2. **条件与效果约束**：
   - 明确各章的前置条件（conditions：必须发生什么才能进入本章）。
   - 明确各章的目标成果（outcomes：本章结束必须达成的状态）。
   - 标注禁止事项（forbiddenOutcomes：本章绝对不能提前揭晓的秘密或死亡的角色）。
3. **构建 PlanProposal**：生成供 Plan 审查面板局部应用的提案对象。

## 输出 Contract
```typescript
interface OutlinePlanningResult {
  title: string;
  scope: { projectId: string; branchId: string };
  chapters: Array<{
    chapterIndex: number;
    title: string;
    summary: string;
    conditions: string[];
    outcomes: string[];
    forbiddenOutcomes?: string[];
  }>;
}
```

## 失败条件
- 章节序列颠倒或缺失关键章序号。
- 引入与已存在 Canon 相冲突的前置断言。

## 正例与反例
### 正例
- 输入：“规划第1卷1至3章大纲：林砚初入太虚宗。”
- 输出：第1章（山门考验，达成：通过测试）；第2章（分配杂役，达成：进入百草园，禁止：不可过早引气入体）；第3章（发现古玉，达成：获得金手指秘宝）。
### 反例
- 在第2章大纲中直接安排第10章才应出关的宗门老祖当场收徒，颠覆后续成长节奏。
