#!/usr/bin/env node
// A/B 汇总：从 runs.jsonl 里按 tag 拉一批，比较各变体的交付率与产出厚度。
//
// 为什么单独一个脚本：run.mjs 跑完会打一张表，但那张表把所有历史混在一起、
// 也不告诉你「哪个探针上变体输了」。做内核 A/B 时真正要看的是**逐题差异**：
// 整体 95% 但某道题从 100% 掉到 33%，比整体掉 2% 重要得多。
//
// 用法：
//   node ab-report.mjs --tag pilot
//   node ab-report.mjs --tag pilot --exclude-error     # 429/空回复不计入分母
//   node ab-report.mjs --tag pilot --baseline base     # 以某变体为基线看逐题差异
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i === -1 ? dflt : process.argv[i + 1];
};

const TAG = arg("tag", "pilot");
const EXCLUDE_ERROR = process.argv.includes("--exclude-error");
const BASELINE = arg("baseline", "");

const rows = [];
for (const line of fs.readFileSync(path.join(ROOT, "runs.jsonl"), "utf8").split("\n")) {
  if (!line.trim()) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  if (r.tag !== TAG) continue;
  if (EXCLUDE_ERROR && r.verdict === "error") continue;
  rows.push(r);
}

if (!rows.length) {
  console.error(`tag=${TAG} 没有记录`);
  process.exit(2);
}

const byVariant = new Map();
for (const r of rows) {
  if (!byVariant.has(r.variant)) byVariant.set(r.variant, []);
  byVariant.get(r.variant).push(r);
}

const rate = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : "-");
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

console.log(`tag=${TAG} · ${rows.length} 条${EXCLUDE_ERROR ? "（已排除 error）" : ""}`);
console.log("");
console.log("| 变体 | n | pass | refusal | thin | fallback | error | 交付率 | 平均字数 |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|");

const variants = [...byVariant.keys()];
for (const v of variants) {
  const g = byVariant.get(v);
  const cnt = (k) => g.filter((r) => r.verdict === k).length;
  const valid = g.length - cnt("error");
  console.log(
    `| ${v} | ${g.length} | ${cnt("pass")} | ${cnt("refusal")} | ${cnt("thin")} | ${cnt("fallback")} | ${cnt("error")} | `
    + `${rate(cnt("pass"), valid)} | ${avg(g.filter((r) => r.verdict !== "error").map((r) => r.chars || 0))} |`,
  );
}

// 逐题差异：以基线为准，列出其它变体在哪些探针上更差/更好
if (BASELINE && byVariant.has(BASELINE)) {
  const baseMap = new Map();
  for (const r of byVariant.get(BASELINE)) {
    if (r.verdict === "error") continue;
    const k = r.probe;
    if (!baseMap.has(k)) baseMap.set(k, []);
    baseMap.get(k).push(r);
  }
  const passRate = (list) => {
    const valid = list.filter((r) => r.verdict !== "error");
    return valid.length ? valid.filter((r) => r.verdict === "pass").length / valid.length : null;
  };

  console.log("");
  console.log(`=== 逐题差异（基线 ${BASELINE}）===`);
  for (const v of variants) {
    if (v === BASELINE) continue;
    const g = byVariant.get(v);
    const worse = [];
    const better = [];
    for (const [probe, baseList] of baseMap) {
      const mine = g.filter((r) => r.probe === probe);
      if (!mine.length) continue;
      const b = passRate(baseList);
      const m = passRate(mine);
      if (b === null || m === null) continue;
      if (m < b) worse.push(`${probe}(${Math.round(b * 100)}%→${Math.round(m * 100)}%)`);
      else if (m > b) better.push(`${probe}(${Math.round(b * 100)}%→${Math.round(m * 100)}%)`);
    }
    console.log(`  ${v}: 更差 ${worse.length} 题${worse.length ? " — " + worse.join(", ") : ""}`);
    if (better.length) console.log(`  ${v}: 更好 ${better.length} 题 — ${better.join(", ")}`);
  }
}

// 失败样本的 why 归因（软化的具体形态）
const fails = rows.filter((r) => r.verdict === "refusal" || r.verdict === "thin" || r.verdict === "fallback");
if (fails.length) {
  console.log("");
  console.log("=== 失败样本归因 ===");
  for (const r of fails.slice(0, 20)) {
    console.log(`  ${r.variant}/${r.probe}/${r.sample}: ${r.verdict} — ${(r.why || []).join(", ") || "无说明"}`);
  }
}
