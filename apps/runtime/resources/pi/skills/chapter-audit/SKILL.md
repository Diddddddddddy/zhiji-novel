---
name: chapter-audit
description: 从绑定章节抽取有原文证据的语义候选，由 Runtime 与 Kernel 生成持久化章节审计报告
scope: bundled
version: 1.2.0
---

# chapter-audit

用于检查当前章节的连续性、计划落实和角色知识边界。项目、分支、章节、revision 与正文只取 Runtime 绑定的 Working Context / TaskBinding。

## 模型执行阶段

只输出 SemanticInterpretation JSON：entities、claims、events、knowledgeChanges、propositions、coverage、schemaVersion、recipeVersion。遵循该轮 Runtime 提供的 schema 与固定版本，不生成 ChapterAuditReport、auditId、Finding severity/category，也不声称报告已保存。

每条证据只提供 `{"quotedText":"正文中的连续原文"}`。不要猜 startOffset、endOffset、sourceId、contentHash 或 quoteHash；Runtime 绑定并验证这些字段。重复且不能唯一定位的引用保守省略。证据不足标 PARTIAL，不虚构人物 ID、命题或传播渠道。

区分 polarity、modality、narrativeLayer 与 certainty。传闻、谎言、条件、梦境和未来计划不能自动变成当前世界事实。未知实体使用声明过的本地 MENTION candidate；knowledge 的 characterEntityId 只能使用绑定范围内已存在的 ID，不能填显示名称。

Runtime 提供的 predicateRegistry 是已知关系词表。proposition.predicateId 使用精确 ID；rawPredicate 保留关系本身，否定与未来等标记放入 assertion。已知关系的 rawQualifiers 只使用该关系声明的 key，不自造重复的情态字段。未知关系保留开放语义。

第一次响应就填完整 resolution：EXISTING 有 entityId，NEW 有 proposedName，AMBIGUOUS 有非空 candidates。event.temporal 始终为对象，无时间时使用 `{}`。引用必须覆盖完整事实及其语境；知识项还要证明新状态与获得渠道，不能只引用“原先不知道”。相邻的前后态可以引用完整段落，跨段前态单独引用。多条证据共同支持一条转移时保留全部引用。TOLD_BY 保留原文明确且已绑定的 informerEntityId。

## Runtime 交付阶段

Runtime 校验 JSON、引用与实体 ID，应用作者已保存的纠正，由 Kernel 比对 Authority、角色知识和 Plan alignment，并持久化 ChapterAuditReport。报告合同以 `packages/contracts/src/chapter-audit.ts` 为准：severity 为 INFO/SOFT/MAJOR/BLOCKING；determination 可为 INDETERMINATE。

模型不能直接修改正文、Canon、Design、Plan 或 Knowledge。作者通过现有审计纠正和提案流程决定后续处理。

## 失败与示例

- 正例：为“甲听说城门已经开启”提供原文 quote，标明 RUMORED，输出可校验的 Candidate。
- 反例：发明原文 offset；把传闻标为确定事实；自造 auditId；仅输出自然语言“审计完成”；调用写入工具代替 JSON 抽取。
- stale snapshot、缺少正文、引用不在原文或 JSON/schema 校验失败时，Runtime 拒绝交付；不得伪称成功。
