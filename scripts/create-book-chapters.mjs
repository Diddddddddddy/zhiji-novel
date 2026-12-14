import { readFileSync, writeFileSync } from "node:fs";
const session = JSON.parse(readFileSync(".tmp/authoring-session.json", "utf8"));
const headers = { Authorization: "Bearer " + session.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
const scope = { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156" };
const existingChapterId = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
const titles = ["不建议食用","边境哨站","防线崩溃","会走路的人","第一次挨打","样本","队伍","两个方向","正确的一队","抄近道的人","新类型","幸存者","安全点","痕迹","装不进去的东西","赢不了","越级","代价清单","最优解","92%","无法确认","死了谁","清算","不看的人","自己","线","谁进去","越线","另一侧","推测"];
async function command(payload, timeout = 120000) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try { const response = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }), signal: controller.signal }); return await response.json(); }
  finally { clearTimeout(timer); }
}
const chapters = [];
const first = await command({ command: "CHAPTER_REGISTER", scope: { ...scope, chapterId: existingChapterId }, title: "第一章 " + titles[0], narrativeOrder: 1 });
console.log("register1", first.success, first.error?.message ?? "");
chapters.push({ number: 1, chapterId: existingChapterId, title: "第一章 " + titles[0] });
for (let i = 2; i <= 30; i += 1) {
  const result = await command({ command: "CHAPTER_CREATE", scope, title: "第" + i + "章 " + titles[i - 1], narrativeOrder: i });
  if (!result.success) throw new Error("CHAPTER_CREATE_FAILED " + i + ": " + JSON.stringify(result.error));
  chapters.push({ number: i, chapterId: result.data.chapterId, title: result.data.title });
}
writeFileSync(".tmp/book-chapters.json", JSON.stringify(chapters, null, 2) + "\n");
console.log(JSON.stringify(chapters, null, 2));
