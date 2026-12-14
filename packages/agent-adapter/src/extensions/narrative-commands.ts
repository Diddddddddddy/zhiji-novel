export interface NarrativeCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly usage?: string | undefined;
  readonly category: "explore" | "authoring" | "planning" | "review" | "system";
}

export const OFFICIAL_NARRATIVE_COMMANDS: readonly NarrativeCommandDefinition[] = [
  {
    name: "explore",
    description: "检索小说设定、事实与图谱上下文",
    usage: "/explore <query>",
    category: "explore"
  },
  {
    name: "design",
    description: "查看或分析世界观、人物、规则设定",
    usage: "/design [name]",
    category: "authoring"
  },
  {
    name: "plan",
    description: "分析大纲、卷章、情节节拍与前置约束",
    usage: "/plan [volume/arc]",
    category: "planning"
  },
  {
    name: "evidence",
    description: "追溯事实正典的原文证据锚点",
    usage: "/evidence <assertion>",
    category: "review"
  },
  {
    name: "impact",
    description: "预览设定或事实修改对全书的影响图谱",
    usage: "/impact <target>",
    category: "review"
  },
  {
    name: "knowledge",
    description: "检查特定角色在当前章节的时间线认知状态",
    usage: "/knowledge <character>",
    category: "review"
  },
  {
    name: "status",
    description: "查看当前会话绑定的正典版本、规划版本及模型配置",
    usage: "/status",
    category: "system"
  },
  {
    name: "fork",
    description: "从当前会话分支派生新会话",
    usage: "/fork [new title]",
    category: "system"
  },
  {
    name: "compact",
    description: "压缩当前会话历史上下文",
    usage: "/compact",
    category: "system"
  },
  {
    name: "help",
    description: "列出当前可用的全部叙事命令与快捷指令",
    usage: "/help",
    category: "system"
  }
];

export function listOfficialCommands(): readonly NarrativeCommandDefinition[] {
  return OFFICIAL_NARRATIVE_COMMANDS;
}
