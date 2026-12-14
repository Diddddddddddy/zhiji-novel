---
name: plot-continuity-audit
description: 跨章节剧情连续性审计，检查实体属性、因果依赖与空间/物品轨迹的一致性
scope: bundled
version: 1.0.0
---

# plot-continuity-audit 技能规范

## 适用情境
跨越多章节阅读或全卷通读审查时，检查长线伏笔、物品流转、伤势恢复、角色位置变动与因果链条是否连贯无冲突。

## 必需输入
1. 起止章节范围或指定检查的实体/物品/伏笔 ID。
2. 历史章节各版本已入 Canon 的事件线与图谱边。

## 不可改变项
1. **仅生成连续性审查 Findings，不写 Canon**：指出破绽，绝不自作主张抹平剧情。
2. **因果与物理规律尊重**：尊重小说内部设定的移动速度、传讯机制与伤势愈合周期。

## 执行步骤
1. **实体生命周期追踪**：提取关键实体在各章的属性变化轨迹（位置、状态、所属权）。
2. **因果链完整性遍历**：检查 REQUIRES 依赖边的前置事件是否确实已发生。
3. **空间与时间断层识别**：识别瞬移、死而复生、损坏道具完好无损等连续性 bug。
4. **生成审查清单**：按严重等级输出连续性缺陷列表。

## 输出 Contract
```typescript
interface ContinuityAuditResult {
  scopeRange: { startChapter: string; endChapter: string };
  findings: Array<{
    id: string;
    entityName: string;
    issueType: "LOCATION_JUMP" | "ITEM_DUPLICATION" | "INJURY_AMNESIA" | "BROKEN_DEPENDENCY";
    priorState: { chapterId: string; description: string };
    currentState: { chapterId: string; description: string };
    explanation: string;
  }>;
}
```

## 失败条件
- 缺少前序章节的 Canon 历史无法形成轨迹线。

## 正例与反例
### 正例
- 检查发现：第5章白虹剑已赠予柳师妹，但在第8章密林血战中，林砚再次拔出白虹剑杀敌，提示 ITEM_DUPLICATION 连续性错误。
### 反例
- 角色在两章之间经过了“三年后”的时间跳跃，伤势痊愈是合理的，不可判定为 INJURY_AMNESIA。
