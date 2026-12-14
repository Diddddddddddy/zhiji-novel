import type { PiIntentPreview, NormalizedSkillResource, NarrativeTaskMode, LogicalRole } from "@narrative-os/contracts";

type Route = { mode: NarrativeTaskMode; role: LogicalRole; skill: string; summary: string };

function mentionsSkillStyle(input: string, skill: NormalizedSkillResource): boolean {
  if (/\p{Script=Han}/u.test(skill.name)) return input.includes(skill.name);
  const escaped = skill.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, "i").test(input);
}

/** Advisory only: never reads attachments or grants tools/Authority. Ambiguity remains discussion. */
export function previewPiIntent(text: string, skills: readonly NormalizedSkillResource[]): PiIntentPreview {
  const input = text.trim();
  if (!input || input.startsWith("/") || input.length > 8000) {
    return { intent: "DISCUSSION", summary: "作为普通讨论发送", requiresConfirmation: false };
  }
  const researchRequest = /(查找|查一下|检索|搜集|找).{0,20}(资料|参考|来源|背景)|(?:资料|参考|背景).{0,12}(查找|查一下|检索|搜集)/u.test(input);
  // A constraint such as "don't change the facts" does not negate a requested rewrite.
  if (/(?:聊聊|谈谈|随便聊|随便说|不急着改(?:正文|稿)?|暂不改(?:正文|稿)?|先别改(?:正文|稿)?|不用改(?:正文|稿)(?!事实)|不需要改(?:正文|稿)|仅供参考|只给我看|先只给我看|别放进正文|别改动正文|不要改正文)/u.test(input) &&
      !/(?:把|将).{0,16}(?:刚才讨论的|讨论过的).{0,16}(?:整理|归纳|提取|梳理)/u.test(input) && !researchRequest) {
    return { intent: "DISCUSSION", summary: "作为普通讨论发送（不修改正文与设定）", requiresConfirmation: false };
  }
  const routes: Route[] = [];
  if (researchRequest) {
    routes.push({ mode: "RESEARCH_TO_WORKSPACE", role: "RESEARCHER", skill: "", summary: "检索外部资料供作者核对，不修改正文或 Authority" });
  }
  if (/(整理|归纳|提取|梳理).{0,16}(设定|世界观|世界规则|人物关系)/u.test(input)) {
    routes.push({ mode: "WORLD_BUILDING_STRUCTURING", role: "ARCHITECT", skill: "narrative-worldbuilding", summary: "整理设定为带来源的候选" });
  }
  if (/(生成|规划|排|列|制定).{0,18}(大纲|章纲|\d+章|二十章)|(?:大纲|章纲).{0,12}(生成|规划|排|列)/u.test(input)) {
    routes.push({ mode: "OUTLINE_GENERATION", role: "PLANNER", skill: "narrative-outline-planning", summary: "生成多章大纲提案" });
  }
  if (/(润色|改写|修改|调整|写得|改得).{0,28}(正文|开篇|开头|这一段|这段|这一句|这句|自然|节奏|克制)|(?:正文|开篇|开头|这一段|这段|这一句|这句).{0,20}(润色|改写|调整|自然|克制)/u.test(input)) {
    const matchingSkills = skills.filter(
      (s) => s.scope === "project" && s.enabled && s.loadState === "loaded" &&
        mentionsSkillStyle(input, s)
    );
    if (matchingSkills.length > 1) {
      return { intent: "DISCUSSION", summary: "匹配了多个项目 Skill，请指定本次使用的完整名称", requiresConfirmation: false };
    }
    const chosenSkill = matchingSkills[0]?.name ?? "zhiji-line-edit";
    routes.push({ mode: "MANUSCRIPT_REWRITE", role: "WRITER", skill: chosenSkill, summary: "生成可审阅的正文修改候选" });
  }
  if (/(审计|检查|核查|看看).{0,20}(章节|这一章|这章|矛盾|连续性|知道|不该知道)|(?:章节|这一章|这章).{0,20}(审计|检查|矛盾|连续性)/u.test(input)) {
    routes.push({ mode: "CHAPTER_AUDIT", role: "EXTRACTOR", skill: "chapter-audit", summary: "审计章节并展示证据与待确认项" });
  }
  if (routes.length !== 1) {
    return { intent: "DISCUSSION", summary: routes.length > 1 ? "目标包含多种操作，请先明确本次要做哪一项" : "作为普通讨论发送", requiresConfirmation: false };
  }
  const route = routes[0]!;
  const skill = skills.find((item) => item.name === route.skill && item.enabled && item.loadState === "loaded");
  return {
    intent: "BOUND_TASK", taskMode: route.mode, role: route.role,
    ...(skill ? { skillName: skill.name, skillVersion: skill.version } : {}),
    summary: route.summary, requiresConfirmation: true
  };
}
