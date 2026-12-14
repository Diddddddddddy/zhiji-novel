import { readFileSync, writeFileSync } from "node:fs";
const files = {
  v1: "docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_2026-10-18.md",
  v2: "docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_v2_2026-10-18.md",
  v3: "docs/reviews/FIXED_BOOK_VOLUME1_DRAFT_v3_2026-10-18.md"
};
function chaptersFrom(file) {
  const text = readFileSync(file, "utf8");
  const matches = [...text.matchAll(/^##\s*第(\d+)章[^\n]*\n/gm)];
  return matches.map((m, i) => ({ n: Number(m[1]), body: text.slice(m.index + m[0].length, i + 1 < matches.length ? matches[i + 1].index : text.length).trim() }));
}
function metrics(body) {
  const chars = body.replace(/\s/g, "").length;
  const paragraphs = body.split(/\n\s*\n/).filter(Boolean);
  const dialogue = (body.match(/[“「][^”」]*[”」]/g) ?? []).join("").replace(/\s/g, "").length;
  const entries = (body.match(/【/g) ?? []).length;
  const sentences = (body.match(/[。！？!?]/g) ?? []).length;
  const names = ["顾临","弥拉","赫德","卡尔","小满","赛拉","伊莱","瓦恩","老邵","阿薰","莉","老吴","鄂克","泰斯"];
  const counts = Object.fromEntries(names.map(n => [n, (body.match(new RegExp(n, "g")) ?? []).length]));
  return { chars, paragraphs: paragraphs.length, avgParagraph: Math.round(chars / Math.max(1, paragraphs.length)), dialogueRatio: Number((dialogue / Math.max(1, chars)).toFixed(2)), entries, sentences, avgSentence: Number((chars / Math.max(1, sentences)).toFixed(1)), speculate: (body.match(/推测/g) ?? []).length, laugh: (body.match(/笑/g) ?? []).length, names: counts };
}
const out = {};
for (const [k, f] of Object.entries(files)) {
  try {
    const chapters = chaptersFrom(f);
    const all = chapters.map(c => c.body).join("\n");
    out[k] = { chapters: chapters.length, total: metrics(all), perChapter: chapters.map(c => ({ n: c.n, ...metrics(c.body) })) };
  } catch (error) { out[k] = { error: String(error) }; }
}
writeFileSync(".tmp/version-metrics.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(out).map(([k,v]) => [k, v.error ? v : { chapters: v.chapters, chars: v.total.chars, avg: Math.round(v.total.chars / v.chapters), entries: v.total.entries, dialogue: v.total.dialogueRatio, avgSentence: v.total.avgSentence, speculate: v.total.speculate } ])), null, 2));
