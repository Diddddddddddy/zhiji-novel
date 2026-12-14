import { readFileSync } from "node:fs";
const auth = JSON.parse(readFileSync(".tmp/authoring-session2.json", "utf8"));
const headers = { Authorization: "Bearer " + auth.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
const scope = { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156" };
async function query(payload) { const r = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) }); return await r.json(); }
async function command(payload, timeout = 180000) { const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeout); try { const r = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }), signal: ac.signal }); return await r.json(); } finally { clearTimeout(t); } }
const design = (await query({ query: "DESIGN_CURRENT_GET", scope })).data;
const plan = (await query({ query: "PLAN_CURRENT_GET", scope })).data;
const artifact = {
  id: "design-golden-three",
  domain: "CUSTOM",
  name: "黄金三章｜瓦恩·铜哨·防线崩（作者审）",
  naturalLanguageDesc: "重写版黄金三章：第1章顾临在荒路醒来，面包/锈剑词条制造生活助手反差；路上捡到受伤哨站信使瓦恩，词条误判他‘可自行行走’，三步就倒；未知犬科黑潮生物袭击，顾临靠地形与锈剑脱身，先想独自走，后因自利理由回去带瓦恩；章末瓦恩说‘往北来的不是兽潮’，地平线变黑。第2章到哨站，铜哨让门开；瓦恩说完那句话就昏迷，无法作证；词条信息过载，顾临答不出自己从哪来；哨站长鄂克因今年三次误报只给柴房；弥拉指出他像在念记录；夜里栅灯一盏盏安静熄灭，词条对那边完全空白。第3章小队只回来一个不能说话的人；年轻守卫泰斯被顾临派去南坎叫人，土坎坍塌死亡；防线崩溃，队伍被迫成形。瓦恩活到第2章末，之后昏迷，不用作第3章死亡空位。",
  structuredPayload: { status: "AUTHOR_ACCEPTED", chapters: [1, 2, 3], newCharacter: "瓦恩（WORKING_NAME）", chapter3Death: "泰斯", rule: "第1章词条第一次错，第2章哨站合理不信，第3章防线崩" },
  constraints: []
};
const dp = await command({ command: "DESIGN_PROPOSE", scope, changeSet: { baseRevisionId: design.id, added: [artifact], updated: [], removed: [] } });
if (!dp.success) throw new Error(JSON.stringify(dp.error));
const da = await command({ command: "DESIGN_ACCEPT", proposalId: dp.data.id, expectedCurrentRevisionId: design.id });
if (!da.success) throw new Error(JSON.stringify(da.error));
const chapter = (id) => plan.chapterContracts.find((c) => c.id === id);
const ch1 = { ...chapter("ch-01"), chapterGoal: "在词条与世界反差中活过黑潮第一击；遇到受伤信使瓦恩，第一次看到词条会错。", plotNodeIds: ["pn-01", "pn-21"], scenes: [
  { beat: 1, summary: "荒路醒来，面包/锈剑词条制造生活助手反差；捡到受伤哨站信使瓦恩，词条给出‘可自行行走’的乐观结论。", conflict: "饥饿/陌生 vs 词条无用", change: "读者先认识词条语气，并看见它对人有用的那一面", characterKnowledge: "主角：把词条当穿越福利，不惊讶" },
  { beat: 2, summary: "未知犬科黑潮生物袭击；瓦恩站起来三步就倒，证明词条的‘可自行行走’是错的；词条给出体重/前肢异常/体液危险，但不给怎么活。", conflict: "怪 vs 没有武器", change: "主角靠地形和锈剑脱身；第一次看到词条会错", characterKnowledge: "主角：开始怀疑那些信息不是自己的想法" },
  { beat: 3, summary: "他先想独自走，词条也说携带会降低生存率；但他以自利理由回去带瓦恩；章末瓦恩说‘不是兽潮’，地平线变黑。", conflict: "自利 vs 需要向导", change: "他做了第一次‘不采纳对自己不利的结论’的选择，但动机是活命", characterKnowledge: "主角：我不是好人，我要活" }
], stoppingPoint: "瓦恩说‘往北来的不是兽潮’，顾临抬头，地平线正在变黑。" };
const ch2 = { ...chapter("ch-02"), chapterGoal: "到哨站；铜哨让门开，但证人昏迷，哨站合理不信；夜里灯灭。", plotNodeIds: ["pn-21", "pn-02"], scenes: [
  { beat: 1, summary: "到哨站，铜哨证明瓦恩身份；瓦恩说完‘不是兽潮’就昏迷，无法作证；词条信息过载。", conflict: "要通报 vs 证人倒下", change: "主角从有凭证的人变成说不清来路的陌生人", characterKnowledge: "守卫：认得哨子，但无法证实警告" },
  { beat: 2, summary: "站长鄂克问从哪来、走哪条路、几天；顾临答不出；鄂克因今年三次误报，只给柴房；弥拉指出他描述伤口像念记录；词条对一个受伤守卫给出错误健康判断。", conflict: "合理的不信 vs 真实危险", change: "只争取到一晚；弥拉开始注意他的异常", characterKnowledge: "主角：第一次被人指出‘像在念记录’" },
  { beat: 3, summary: "夜里栅灯一盏盏安静熄灭；顾临等词条，词条对那边完全空白；小队提灯最后熄灭。", conflict: "未知 vs 无信息", change: "灾难规模压过词条；哨站仍未完全相信", characterKnowledge: "众人：第一次感到‘比兽潮更安静’" }
], stoppingPoint: "比任何兽潮都安静；那一点光也灭了。" };
const ch3 = { ...chapter("ch-03"), chapterGoal: "防线崩溃；小队只回来一个不能说话的人；泰斯死；队伍成形。", scenes: [
  { beat: 1, summary: "天未亮，出探小队只回来一个不能说话的人，喉咙有细印；鄂克终于下令撤，顾临指出东边沟渠。", conflict: "必须撤 vs 没有时间", change: "哨站开始按顾临的方向行动，但仍不信任他", characterKnowledge: "鄂克：开始用他，但不认他" },
  { beat: 2, summary: "北栅塌，黑潮入镇；顾临派泰斯去南坎叫回人；泰斯左腿有伤，土坎坍塌，泰斯死；顾临第一次判断害死人。", conflict: "救人 vs 时间窗", change: "泰斯死亡；顾临第一次背具体的人命", characterKnowledge: "顾临：知道自己看见了那条腿，仍派了他" },
  { beat: 3, summary: "队伍从东沟撤出，鄂克关栅门留下；幸存者围着火，第一次问‘谁该继续跟着走’。", conflict: "活下来 vs 谁负责", change: "队伍被迫成形，信任出现裂痕", characterKnowledge: "众人：开始把顾临当决策者，也开始记账" }
], stoppingPoint: "火光照不到的人群里，有人低声问：谁该继续跟着走。" };
const pn21 = { id: "pn-21", arcId: "arc-party", title: "受伤信使瓦恩", intent: "给主角一个去哨站的动机，并让词条第一次在‘人’身上给出乐观错误结论。", preconditions: ["pn-01"], expectedEffects: ["铜哨成为哨站入场凭证", "词条‘可自行行走’被三步推翻", "主角以自利理由救人"], requiredOutcomes: ["瓦恩活到第2章末", "不是道德承担"], forbiddenOutcomes: ["第1章完成人格命题", "瓦恩在第3章当消耗品"], dependencies: ["pn-01"], unlocks: ["pn-02"] };
const planChange = { baseRevisionId: plan.id, updatedPlotNodes: [pn21], updatedChapterContracts: [ch1, ch2, ch3], updatedVolumes: [{ ...plan.volumeContracts[0], hardConstraints: [...plan.volumeContracts[0].hardConstraints, { id: "hc-07", text: "第1章加入瓦恩，但救他的动机必须是自利；第1章不许完成‘别人值不值得救’的人格命题。" }] }], maturity: "OUTLINED" };
const pp = await command({ command: "PLAN_PROPOSE", scope, changeSet: planChange });
if (!pp.success) throw new Error(JSON.stringify(pp.error));
const pa = await command({ command: "PLAN_ACCEPT", proposalId: pp.data.id, expectedCurrentRevisionId: plan.id });
if (!pa.success) throw new Error(JSON.stringify(pa.error));
console.log(JSON.stringify({ design: da.data.id, plan: pa.data.id, designNumber: da.data.revisionNumber, planNumber: pa.data.revisionNumber }, null, 2));
