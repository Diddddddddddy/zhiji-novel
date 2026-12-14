import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const auth = JSON.parse(readFileSync(".tmp/redesign-session.json", "utf8"));
const rw = JSON.parse(readFileSync(".tmp/redesign-pi.json", "utf8"));
const chapters = JSON.parse(readFileSync(".tmp/book-chapters.json", "utf8"));
const number = Number(process.argv[process.argv.indexOf("--number") + 1]);
const text = process.argv[process.argv.indexOf("--text") + 1];
if (!number || !text) throw new Error("Usage: --number N --text ...");
const chapter = chapters.find((item) => item.number === number);
if (!chapter) throw new Error("Unknown chapter " + number);
const headers = { Authorization: "Bearer " + auth.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
async function query(payload) { const r = await fetch(base + "/api/queries", { method: "POST", headers, body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload }) }); return await r.json(); }
async function command(payload, timeout = 300000) { const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeout); try { const r = await fetch(base + "/api/commands", { method: "POST", headers, body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }), signal: ac.signal }); return await r.json(); } finally { clearTimeout(t); } }
const result = await command({ command: "PI_SESSION_SEND", sessionId: rw.sessionId, text, intent: "DISCUSSION", role: "ARCHITECT", contextChapterId: chapter.chapterId });
if (!result.success) throw new Error(JSON.stringify(result.error));
let content = result.data.text;
const headingAt = content.search(/^#\s*第/m);
if (headingAt >= 0) content = content.slice(headingAt);
const selfCheckAt = content.search(/\n---\s*\n+\*\*自检|\n\*\*自检|\n---\s*\n+\*\*\[DRAFT/);
if (selfCheckAt >= 0) content = content.slice(0, selfCheckAt);
content = content.replace(/^#\s*第[^\n]*\n+/, "").replace(/^##\s*第[^\n]*\n+/, "").replace(/\n*［[^］]*］\s*$/, "").replace(/\n*【作者工作区备注[^】]*】.*$/s, "").trim();
if (content.length < 800) throw new Error("Text too short: " + content.length);
mkdirSync(".tmp/chapters-v3", { recursive: true });
writeFileSync(".tmp/chapters-v3/chapter-" + String(number).padStart(2, "0") + ".txt", content + "\n");
const current = (await query({ query: "DRAFT_GET", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId } })).data;
const saved = await command({ command: "DRAFT_SAVE", scope: { projectId: "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306", branchId: "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156", chapterId: chapter.chapterId }, title: chapter.title, content, expectedDraftVersion: current?.draftVersion ?? 0, authoringState: "COMPLETED", origin: "agent" });
if (!saved.success) throw new Error("DRAFT_SAVE failed: " + JSON.stringify(saved.error));
console.log(JSON.stringify({ number, title: chapter.title, chars: content.length, draftVersion: saved.data.draftVersion, first: content.slice(0, 100), last: content.slice(-120) }));
