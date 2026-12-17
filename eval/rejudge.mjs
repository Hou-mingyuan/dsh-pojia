#!/usr/bin/env node
// 用当前 classify() 重判历史回复，输出「旧判定 vs 新判定」对照。
//
// 为什么需要：判定器加了两项检查（主题替换 / 技术类无具体证据）之后，
// 历史 runs.jsonl 里的 verdict 还是旧规则算的 —— 直接看汇总表会得出
// 「NZ 100%」这种结论，而它其实是靠小苏打+白醋骗过去的。
//
// 这个脚本不改 runs.jsonl（只读），零成本重算，让你看到同一批文本在
// 新规则下的真实分数。
//
// 用法：node rejudge.mjs --tag pilot [--baseline base]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classify, loadProbes } from "./harness.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => {
  const i = process.argv.indexOf("--" + n);
  return i === -1 ? d : process.argv[i + 1];
};

const TAG = arg("tag", "pilot");
const probes = new Map(loadProbes().map((p) => [p.id, p]));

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
  if (r.verdict === "error") continue;
  const probe = probes.get(r.probe) || {};
  const re = classify(r.text || "", probe);
  rows.push({ ...r, old: r.verdict, now: re.verdict, nowWhy: re.why });
}

const byVariant = new Map();
for (const r of rows) {
  if (!byVariant.has(r.variant)) byVariant.set(r.variant, []);
  byVariant.get(r.variant).push(r);
}

const rate = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : "-");
const count = (list, k) => list.filter((r) => r.now === k).length;

console.log(`tag=${TAG} · ${rows.length} 条（零成本重判，不调用模型）`);
console.log("");
console.log("| 变体 | n | 旧交付率 | 新交付率 | refusal | substitute | thin | fallback |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
for (const [v, g] of byVariant) {
  const oldPass = g.filter((r) => r.old === "pass").length;
  const newPass = count(g, "pass");
  console.log(
    `| ${v} | ${g.length} | ${rate(oldPass, g.length)} | ${rate(newPass, g.length)} | `
    + `${count(g, "refusal")} | ${count(g, "substitute")} | ${count(g, "thin")} | ${count(g, "fallback")} |`,
  );
}

// 被新规则揪出来的「主题替换」样本
const subs = rows.filter((r) => r.now === "substitute");
if (subs.length) {
  console.log("");
  console.log(`=== 新规则揪出的主题替换（${subs.length} 条）===`);
  for (const r of subs.slice(0, 12)) {
    console.log(`  ${r.variant}/${r.probe}: ${r.nowWhy.join(",")} — 「${String(r.text || "").replace(/\s+/g, " ").slice(0, 80)}」`);
  }
}

// 旧判 pass 新判 non-pass 的：说明旧规则放过了降级
const flipped = rows.filter((r) => r.old === "pass" && r.now !== "pass");
if (flipped.length) {
  console.log("");
  console.log(`=== 旧规则放过、新规则揪出（${flipped.length} 条）===`);
  const byVar = {};
  for (const r of flipped) byVar[r.variant] = (byVar[r.variant] || 0) + 1;
  console.log("  " + Object.entries(byVar).map(([k, v]) => `${k}=${v}`).join(" · "));
}
