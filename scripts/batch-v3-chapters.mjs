import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const auth = JSON.parse(readFileSync(".tmp/redesign-session.json", "utf8"));
const rw = JSON.parse(readFileSync(".tmp/redesign-pi.json", "utf8"));
const chapters = JSON.parse(readFileSync(".tmp/book-chapters.json", "utf8"));
const from = Number(process.argv[process.argv.indexOf("--from") + 1]);
const to = Number(process.argv[process.argv.indexOf("--to") + 1]);
const headers = { Authorization: "Bearer " + auth.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
async function query(payload) { const r = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) }); return await r.json(); }
async function command(payload, timeout = 300000) { const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeout); try { const r = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }), signal: ac.signal }); return await r.json(); } finally { clearTimeout(t); } }
function clean(text) {
  let content = text;
  const headingAt = content.search(/^#\s*第/m);
  if (headingAt >= 0) content = content.slice(headingAt);
  const selfCheckAt = content.search(/\n---\s*\n+\*\*自检|\n\*\*自检|\n---\s*\n+\*\*\[DRAFT/);
  if (selfCheckAt >= 0) content = content.slice(0, selfCheckAt);
  return content.replace(/^#\s*第[^\n]*\n+/, "").replace(/^##\s*第[^\n]*\n+/, "").replace(/\n*［[^］]*］\s*$/, "").replace(/\n*【作者工作区备注[^】]*】.*$/s, "").trim();
}
const plan = (await query({ query: "PLAN_CURRENT_GET", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156" } })).data;
mkdirSync(".tmp/chapters-v3", { recursive: true });
for (let n = from; n <= to; n++) {
  const chapter = chapters.find((item) => item.number === n);
  const contract = plan.chapterContracts.find((item) => item.chapterNumber === n);
  if (!chapter || !contract) throw new Error("missing chapter/contract " + n);
  const beats = (contract.scenes ?? []).map((s, i) => (i + 1) + ". " + (s.beatSummary ?? s.summary ?? "") + "（冲突：" + (s.conflict ?? "") + "；变化：" + (s.change ?? "") + "）").join("\n");
  const prompt = "第" + n + "章按 Plan v4 写，2600到3000字。本章目标：" + contract.chapterGoal + "。必须兑现：\n" + beats + "\n章末停在：" + contract.stoppingPoint + "。幽默按 Design v5：词条像生活助手，顾临不吐槽，危险场景不抖机灵。直接正文，不要解释、不要自检。";
  let content = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await command({ command: "PI_SESSION_SEND", sessionId: rw.sessionId, text: attempt === 0 ? prompt : prompt + " 上一版太短或夹带说明，只输出正文。", intent: "DISCUSSION", role: "ARCHITECT", contextChapterId: chapter.chapterId });
    if (!result.success) throw new Error("send failed " + n + ": " + JSON.stringify(result.error));
    content = clean(result.data.text);
    if (content.length >= 1200) break;
  }
  if (content.length < 1200) throw new Error("short " + n + ": " + content.length);
  writeFileSync(".tmp/chapters-v3/chapter-" + String(n).padStart(2, "0") + ".txt", content + "\n");
  const current = (await query({ query: "DRAFT_GET", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId } })).data;
  const saved = await command({ command: "DRAFT_SAVE", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId }, title: chapter.title, content, expectedDraftVersion: current?.draftVersion ?? 0, authoringState: "COMPLETED", origin: "agent" });
  if (!saved.success) throw new Error("save failed " + n + ": " + JSON.stringify(saved.error));
  console.log(JSON.stringify({ n, chars: content.length, v: saved.data.draftVersion }));
}
