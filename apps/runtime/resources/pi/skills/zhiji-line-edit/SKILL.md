---
name: zhiji-line-edit
description: 按绑定正文与选区提供可审阅的润色候选，保持事实、角色声音与 POV 边界
scope: bundled
version: 1.1.0
---

# 正文润色

以 Runtime 的 TaskBinding 与 bound Working Context 为唯一修改目标。先用 narrative_current 读取正文、选区、版本和 hash，不凭讨论记忆选择章节或拼接目标。

- light：局部纠错、压缩和语病修正，保持事件和信息内容。
- medium：调整动词、句式与对白节奏，保持事实、人物声音与 POV 边界。
- deep：可以重组语言和意象；仍不得增删事件、偷换信息、伤势、物件或揭露未来秘密。

未明确强度时按 light。没有实测的保留比例不作为承诺。改动理由用响应文本说明，不加入工具 schema 不支持的 intensity、reason、characterVoiceConsistency 参数。

正式任务必须调用 manuscript_patch_propose 创建 WORKING_DRAFT_CANDIDATE。单独输出润色段落不算交付。使用工具当前 schema 的 targetDraftId、baseSnapshotId、baseWorkingVersion、edits；只能修改绑定目标。存在选区时只允许 REPLACE_RANGE，offset 与 expectedTextHash 必须等于 bound selection；没有选区时按实际工具约束提出范围或全文候选。

以下数字是示例，实际值来自 narrative_current：

```json
{
  "targetDraftId": "<bound draft ID>",
  "baseSnapshotId": "<bound snapshot ID>",
  "baseWorkingVersion": 7,
  "edits": [{
    "kind": "REPLACE_RANGE",
    "startOffset": 12,
    "endOffset": 26,
    "expectedTextHash": "<bound selection hash>",
    "replacement": "<proposed text>"
  }]
}
```

作者在 Studio 审阅并 Apply；模型不能自动应用或宣称已保存正文。若目标、版本或选区失效，返回明确问题，不换目标、不扩大选区。任务成功以实际候选产物成立为准。

例如把“他缓缓地慢慢走进房间”压缩为“他缓步走进房间”，保留事件。把“推门”改成“破门而入”、给未知情人物补出秘密对白，均违反事实与 POV 边界。
