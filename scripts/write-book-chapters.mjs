import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const session = JSON.parse(readFileSync(".tmp/authoring-session.json", "utf8"));
const headers = { Authorization: "Bearer " + session.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const scope = { projectId, branchId };
const chapters = JSON.parse(readFileSync(".tmp/book-chapters.json", "utf8"));
const from = Number(process.argv[process.argv.indexOf("--from") + 1] || 2);
const to = Number(process.argv[process.argv.indexOf("--to") + 1] || 30);
mkdirSync(".tmp/chapters", { recursive: true });

async function query(payload) {
  const response = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) });
  return await response.json();
}
async function command(payload, timeout = 300000) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }), signal: controller.signal });
    return await response.json();
  } finally { clearTimeout(timer); }
}
const plan = (await query({ query: "PLAN_CURRENT_GET", scope })).data;
const design = (await query({ query: "DESIGN_CURRENT_GET", scope })).data;
if (!plan || !design) throw new Error("PLAN_DESIGN_MISSING");
const cast = design.artifacts.find((artifact) => artifact.id === "design-volume1-cast");
const volume = plan.volumeContracts.find((item) => item.id === "vol-01");

function chapterFile(number) { return ".tmp/chapters/chapter-" + String(number).padStart(2, "0") + ".txt"; }
function chapterTitle(number) { return chapters.find((chapter) => chapter.number === number).title; }
function chapterContract(number) { return plan.chapterContracts.find((chapter) => chapter.chapterNumber === number); }
function previousText(number) {
  if (number <= 1) return "";
  const file = chapterFile(number - 1);
  if (existsSync(file)) return readFileSync(file, "utf8");
  return "";
}
function storySoFar(number) {
  const lines = [];
  for (let i = 1; i < number; i += 1) {
    const contract = chapterContract(i);
    if (contract) lines.push("第" + i + "章 " + chapterTitle(i) + "：目标=" + contract.chapterGoal + "；收束=" + (contract.stoppingPoint ?? ""));
  }
  return lines.join("\n");
}
function sceneText(contract) {
  return (contract.scenes ?? []).map((scene) => {
    if (scene.beat !== undefined) return "beat" + scene.beat + "：" + scene.summary + "｜冲突：" + scene.conflict + "｜变化：" + scene.change + "｜认知：" + scene.characterKnowledge;
    return "scene" + (scene.sceneNumber ?? "") + "：" + (scene.beatSummary ?? JSON.stringify(scene));
  }).join("\n");
}

for (let number = from; number <= to; number += 1) {
  const chapter = chapters.find((item) => item.number === number);
  const contract = chapterContract(number);
  if (!chapter || !contract) throw new Error("CHAPTER_CONTRACT_MISSING " + number);
  const previous = previousText(number).slice(-2200);
  const task = "写《万物词条》第" + number + "章《" + chapter.title.replace(/^第\d+章\s*/, "") + "》的完整正文。只输出章节正文，不要解释、不要大纲、不要 Markdown 标题。\n" +
    "\n【本书固定事实】\n" +
    "- 主角顾临（工作名）不知道自己是AI/模拟世界/实验对象；本卷绝不解释这些。\n" +
    "- 词条不是系统、不是神谕：必须有感知输入；会混合事实/推断/概率/错误；语气像生活助手；他不会称之为系统。\n" +
    "- 黑潮是灾难，不是副本/任务/结算；卷一只给异常与线索，不解释来源。\n" +
    "- 第一卷人格命题：别人值不值得救。第10/17章必须收‘正确性税’；第20章误判不可逆；第22章小满死亡且无人原谅。\n" +
    "- 人物：顾临、弥拉（本地搭档）、赫德（老兵）、卡尔（务实主义者）、小满（16岁脚程慢，第22章死）、伊莱（幸存者/潜在背叛者）、赛拉（医者）。\n" +
    "- 文风：第三人称限知，克制、具体、有画面；对话短；不要哲学议论；不要总结陈词。\n" +
    "- 长度 2200-3000 个中文字符。承接上一章，但本章必须有独立的起承转合和章末钩子。\n" +
    "\n【第一卷已发生概要】\n" + storySoFar(number) + "\n" +
    "\n【上一章结尾（仅用于承接，不要复述）】\n" + previous + "\n" +
    "\n【本章合同】\n目标：" + contract.chapterGoal + "\n" + sceneText(contract) + "\n章末：" + (contract.stoppingPoint ?? "") + "\n";
  const result = await command({
    command: "AGENT_RUN_TASK",
    scope,
    operationType: "WRITER_CONTINUE_CHAPTER",
    role: "WRITER",
    executionMode: "TEXT_DRAFT",
    task,
    boundaryChapterId: chapter.chapterId,
    candidateOnly: true,
    requiresReviewGate: false
  }, 300000);
  if (!result.success) throw new Error("WRITE_FAILED " + number + ": " + JSON.stringify(result.error));
  const output = result.data?.output;
  if (!output || output.kind !== "TEXT_CANDIDATE" || typeof output.text !== "string") throw new Error("NO_TEXT_CANDIDATE " + number + ": " + JSON.stringify(output).slice(0, 1000));
  const text = output.text.trim();
  if (text.length < 1200) throw new Error("TEXT_TOO_SHORT " + number + ":" + text.length);
  const current = (await query({ query: "DRAFT_GET", scope: { ...scope, chapterId: chapter.chapterId } })).data;
  const saved = await command({ command: "DRAFT_SAVE", scope: { ...scope, chapterId: chapter.chapterId }, title: chapter.title, content: text, expectedDraftVersion: current?.draftVersion ?? 0, authoringState: "COMPLETED" }, 120000);
  if (!saved.success) throw new Error("DRAFT_SAVE_FAILED " + number + ": " + JSON.stringify(saved.error));
  writeFileSync(chapterFile(number), text + "\n");
  const usage = result.data?.agentResult?.output?.kind === "TEXT_CANDIDATE" ? result.data?.agentResult?.provenance?.model : null;
  console.log(JSON.stringify({ number, title: chapter.title, chars: text.length, usage: result.data?.agentResult?.transcript ? undefined : undefined, ok: true }));
}
console.log("DONE " + from + "-" + to);
