---
name: narrative-worldbuilding
description: 将设定随笔、讨论纪要与背景资料整理为带来源和残差的 Design Proposal 候选
scope: bundled
version: 1.0.0
---

# narrative-worldbuilding 技能规范

## 适用情境
当作者输入世界观设定随笔、宗门/地理/体系笔记、或在 Pi 讨论中形成了新的设定雏形，需要将其结构化沉淀进项目设定时使用。

## 必需输入
1. 设定文本内容（直接输入或附件 Markdown 文件）。
2. 项目范围（projectId 与 branchId）。

## 不可改变项
1. **绝不直接写入 Canon / Graph**：所有产出必须为候选（Candidate/Proposal），由作者在审查面板确认。
2. **保留否定与条件事实**：对于“不产灵石”、“非皇族不可入”等否定事实或前提条件，严格作为限定词事实保留，不可漏掉否定标记。
3. **保留未结构化残差 (Residual)**：无法直接归入标准实体/谓词的文学描写与修辞，必须保留在残差字段中，不得直接丢弃。

## 执行步骤
1. **层次切分**：按 Markdown 标题或段落划分语义块，保留出处 offset。
2. **双遍实体与谓词提取**：
   - 第一遍：识别专有名词、角色、势力、地点、概念候选。
   - 第二遍：结合限定词提取实体间关系与属性。
3. **规范化与对齐**：使用标准谓词词典对齐（如 IS_LOCATED_IN、RULES、BELONGS_TO 等）。
4. **生成 Candidate**：组织为带有原始证据引用的 DesignCandidateBundle。

## 输出 Contract
```typescript
interface WorldbuildingResult {
  proposalTitle: string;
  entities: Array<{ name: string; type: string; summary: string }>;
  propositions: Array<{ subject: string; predicate: string; object: string; polarity: boolean; qualifiers?: Record<string, string> }>;
  residuals: string[];
}
```

## 失败条件
- 输入文本为空或全部为不可解析的无意义符号。
- 试图要求该技能直接执行底层持久化写入。

## 正例与反例
### 正例
- 输入：“北境不产灵石，仅产黑曜岩。凡入境者，皆需持有青云令。”
- 输出：实体【北境】【灵石】【黑曜岩】【青云令】；事实：NOT_PRODUCES(北境, 灵石)，PRODUCES(北境, 黑曜岩)，REQUIRES_PERMISSION(入境者, 青云令)。
### 反例
- 看到作者随笔“也许后面可以让主角去一趟南蛮”，就直接生成确定性实体【南蛮】并断言主角已前往南蛮。
