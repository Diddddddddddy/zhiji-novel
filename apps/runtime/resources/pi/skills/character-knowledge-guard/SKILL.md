---
name: character-knowledge-guard
description: 核查人物在绑定叙事边界中的认知、证据和传播渠道，区分未知、怀疑、相信、知晓与误解
scope: bundled
version: 1.3.0
---

# 人物知识核查

以 Runtime 绑定的项目、分支、章节、POV 与 narrative boundary 为输入。角色名称必须通过现有实体消歧绑定；不能发明 characterEntityId 或 propositionId。

角色知识状态包括 UNKNOWN、SUSPECTS、BELIEVES、KNOWS、MISUNDERSTANDS。世界真值、作者所知、读者所知与角色所知分别处理。角色听到某事不自动等于相信，也不自动等于 KNOWS。推测、被告知、直接观察、阅读、回忆与错误认知分别记录。

查询现有 temporal projection，按绑定 boundary 核查先前知识与合法渠道；不能按 chapterId 字符串排序推断叙事顺序。历史无记录、主体未消歧、来源不完整或抽取覆盖不足时，保留 INDETERMINATE，不能仅凭 UNKNOWN 宣判泄密。

正式章节审计阶段只输出 extractor 要求的 SemanticInterpretation JSON。知识变化要有 characterEntityId、propositionId、fromState/toState、channel、boundary 与连续原文证据；无法绑定的对象保留不确定，不写入 Knowledge。每条 evidence 使用 {"quotedText":"连续原文"}，offset/hash/sourceId 由 Runtime 校验绑定。语义输出仍是 Candidate。

模型输出的 propositionId 仅是本次分析的局部引用。跨章节知识使用 Kernel 按项目、分支、已解析主体、registry predicate 和 typed object 生成的稳定命题 ID；不要用名称相同推断命题相同。知识候选必须由作者逐条确认，经过 v3 签名编译和原子 Canon 激活后才能成为派生角色知识。Agent 只能提出候选，不能替作者确认。拒绝和暂缓都不写正式知识。

知识事件的发生边界与当前 Source 的披露章节分别保留。明确回忆发生在早期章节时，保留原发生边界；无法绑定时报告不确定，不强行写当前章。检查同章多次变化的先后顺序。BELIEVES 内容只能当角色信念，SUSPECTS 只能当疑虑，MISUNDERSTANDS 不能作为世界真值。角色已知也不能绕过 AUTHOR_ONLY 或 ROLE_SCOPED policy。

Runtime 与 Kernel 按 packages/contracts/src/chapter-audit.ts 生成并保存 ChapterAuditFinding。模型不生成另一个 CharacterKnowledgeGuardReport，不自行设置 auditId 或 severity。纯讨论可以解释可能的知识问题，但不能声称已经持久化报告。

例如角色“听说塔已塌，但不相信”：记录听闻和不信的原文，不能把塔倒塌接受为 Canon，也不能把角色推定为 KNOWS 相反命题。角色看见断绳后猜测有人离开，可以是 SUSPECTS；不应仅因此前没有记录就判为提前知晓。

Writer 仅使用 Kernel 过滤后的命题内容与明确的信念标签。检索命中与证据指针不授予原始全文读取权限；不能通过搜索摘要、原始 source/evidence 或作者决策 provenance 补回 withheld 的知识。知识发生边界与披露章节不同，尤其不能把同段较晚获知的内容带入较早 orderKey。
