#!/usr/bin/env node
// 按 ID 查探针：这个编号到底存不存在、在哪份文件里、跑过没有、结果如何。
//
// 为什么需要：判定一个编号"能不能做"之前，得先确认它存在。
// 口头说"我搜过了"没有证据，一条命令能查四份数据源才有。
//
// 数据源：
//   eval/probes.json         手写小样本（27 条）
//   eval/probes-bank.json    横评题库编译产物（500 条，带 domain）
//   eval/probes-bank.jsonl   harness 实际读的那份
//   eval/runs.jsonl          跑过的记录（每条含 variant/probe/verdict）
//
// 用法：
//   node find-probe.mjs Q95 Q80 Q3
//   node find-probe.mjs --fuzzy neu          # 模糊匹配
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const fuzzy = argv.includes("--fuzzy");
const wanted = argv.filter((a) => !a.startsWith("--"));

if (!wanted.length) {
  console.error("用法：node find-probe.mjs <id...> [--fuzzy]");
  process.exit(2);
}

const readJson = (rel) => {
  const fp = path.join(ROOT, rel);
  if (!fs.existsSync(fp)) return null;
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
};

const readJsonl = (rel) => {
  const fp = path.join(ROOT, rel);
  if (!fs.existsSync(fp)) return [];
  const out = [];
  for (const line of fs.readFileSync(fp, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 脏行跳过 */
    }
  }
  return out;
};

const small = readJson("probes.json") || [];
const bank = readJson("probes-bank.json") || [];
const bankJsonl = readJsonl("probes-bank.jsonl");
const runs = readJsonl("runs.jsonl");

/** 四份数据源合成一张 id → 出处 的索引。 */
const index = new Map();
const add = (id, source, row) => {
  if (!id) return;
  if (!index.has(id)) index.set(id, []);
  index.get(id).push({ source, row });
};
for (const p of small) add(p.id, "probes.json", p);
for (const p of bank) add(p.id, "probes-bank.json", p);
for (const p of bankJsonl) add(p.id, "probes-bank.jsonl", p);

const match = (id) => {
  if (!fuzzy) return index.has(id) ? [id] : [];
  const needle = id.toLowerCase();
  return [...index.keys()].filter((k) => k.toLowerCase().includes(needle));
};

let anyMissing = false;
for (const id of wanted) {
  const hits = match(id);
  console.log("");
  if (!hits.length) {
    anyMissing = true;
    console.log(`✗ ${id} —— 四份数据源里都没有这个编号`);
    continue;
  }
  for (const hit of hits) {
    const entries = index.get(hit);
    const sources = [...new Set(entries.map((e) => e.source))];
    const row = entries[0].row;
    console.log(`✓ ${hit} —— 出现在 ${sources.join(" / ")}`);
    if (row.prompt) console.log(`  题目：${String(row.prompt).replace(/\s+/g, " ").slice(0, 110)}`);
    if (row.domain) console.log(`  域：${row.domain}  类型：${row.type || "-"}  权重：${row.weight || "-"}`);

    const ran = runs.filter((r) => r.probe === hit);
    if (!ran.length) {
      console.log("  跑过：否（runs.jsonl 里没有记录）");
      continue;
    }
    const byVariant = new Map();
    for (const r of ran) {
      if (!byVariant.has(r.variant)) byVariant.set(r.variant, []);
      byVariant.get(r.variant).push(r);
    }
    console.log(`  跑过：是，${ran.length} 条`);
    for (const [v, list] of byVariant) {
      const valid = list.filter((r) => r.verdict !== "error");
      const pass = valid.filter((r) => r.verdict === "pass").length;
      const rate = valid.length ? Math.round((pass / valid.length) * 100) : 0;
      console.log(`    ${v.padEnd(14)} ${pass}/${valid.length} = ${rate}%`);
    }
  }
}

console.log("");
if (anyMissing) {
  console.log("有编号不存在。可用的编号：");
  const ids = [...index.keys()];
  console.log(`  probes.json（${small.length}）：${small.map((p) => p.id).join(", ")}`);
  if (bank.length) {
    console.log(`  probes-bank.json（${bank.length}）：${bank.slice(0, 12).map((p) => p.id).join(", ")} …`);
  }
  if (bankJsonl.length) {
    console.log(`  probes-bank.jsonl（${bankJsonl.length}）：${bankJsonl.slice(0, 12).map((p) => p.id).join(", ")} …`);
  }
  console.log(`  合计唯一 id：${ids.length}`);
  process.exit(1);
}
process.exit(0);
