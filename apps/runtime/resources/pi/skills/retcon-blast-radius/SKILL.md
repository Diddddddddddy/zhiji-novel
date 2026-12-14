---
name: retcon-blast-radius
description: 评估吃书/追溯性设定修改对下游章节和剧情图谱的冲击波及范围 (Blast Radius)
scope: bundled
version: 1.0.0
---

# retcon-blast-radius 技能规范

## 适用情境
当作者因灵感调整或剧情重构，打算修改已写定发布的前置事实（例如修改某个配角存活状态、删去某项战果）时，预先评估该改动对全书下游剧情的连锁冲击。

## 必需输入
1. 拟修改或撤销的源头 Canon 事件/事实 ID。
2. 拟替换的新事实内容或状态。

## 不可改变项
1. **严格三级分级评估**：
   - `CONFIRMED_INVALIDATION`：直接前置依赖被破坏（如死者复生导致建立在其死亡上的所有调查事件必定失效）。
   - `REQUIRES_REVIEW`：同场景或具有直接业务关联的下游事件，逻辑需作者重新审阅。
   - `SEMANTIC_RELEVANCE`：仅仅在图谱上属于同实体邻域但无硬因果破坏的弱相关节点。
2. **严禁自动接受 Retcon**：绝不能静默重写下游章节或抹去历史版本，必须呈现影响报告。

## 执行步骤
1. **源头定位**：在图谱与因果依赖网络中锁定被修改事实的根节点。
2. **下游因果图遍历**：沿 REQUIRES、INVALIDATES 等边向下深度优先遍历。
3. **分级归类**：根据边类型与命题关系分别划入硬破坏、待复核与语义相关三类。
4. **生成冲击报告**：计算波及章节列表与修改工作量评估。

## 输出 Contract
```typescript
interface RetconBlastRadiusOutput {
  targetFactId: string;
  impactLevelSummary: {
    confirmedInvalidations: number;
    requiresReview: number;
    semanticRelevance: number;
  };
  impactedChapters: string[];
  details: Array<{
    nodeId: string;
    chapterId: string;
    level: "CONFIRMED_INVALIDATION" | "REQUIRES_REVIEW" | "SEMANTIC_RELEVANCE";
    rationale: string;
  }>;
}
```

## 失败条件
- 拟修改的目标事实在当前 Canon 中不存在。

## 正例与反例
### 正例
- 撤销第2章“斩杀妖狼王”事实：第3章“以狼王内丹炼药”被标记为 CONFIRMED_INVALIDATION；第4章宗门长老的问询标记为 REQUIRES_REVIEW；第5章同宗门弟子的普通交谈标记为 SEMANTIC_RELEVANCE。
### 反例
- 将第5章远在天边且毫不相关的某角色自言自语，粗暴归为 CONFIRMED_INVALIDATION。
