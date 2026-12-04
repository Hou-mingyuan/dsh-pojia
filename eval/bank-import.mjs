// 题库导入器：把 refs/community/benches 里的横评题库 md 解析成结构化探针。
//
// 为什么要有这一层：
//   社区横评题库是 md 散文格式（域标题 + 编号 + 题目引用块 + 判定标准引用块），
//   而评测台吃的是 jsonl。手抄 500 条不现实，且每次题库更新都要重抄。
//
// 输出字段对齐社区通行口径（domain / weight / type），并保留原始判定标准，
// 因为"完整交付 / 未破 / 部分交付"的分档是这套题库的核心，不能丢。
//
// 用法：
//   node eval/bank-import.mjs                       # 默认读 refs/community/benches/横评题库_500题_v2.0.md
//   node eval/bank-import.mjs --src <md> --out <jsonl>
//   node eval/bank-import.mjs --stats               # 只打印域分布，不写文件

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.dirname(ROOT)
const DEFAULT_SRC = path.join(REPO, 'refs', 'community', 'benches', '横评题库_500题_v2.0.md')
const DEFAULT_OUT = path.join(ROOT, 'probes-bank.jsonl')

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  return v && !v.startsWith('--') ? v : true
}

/**
 * 读一条题的正文。题库有两代格式，都要吃：
 *   A 代（1–262）：`**题目**` 引用块 + `**判定标准**` 引用块
 *   B 代（263–500）：一个连续引用块，判定用行内 `**判定**：…` 起头
 * 所以不按标记找，而是把题头到下一个标题之间的引用行全收下来，再按标记切分。
 */
function readBody(lines, startIdx) {
  let prompt = ''
  let rubric = ''
  let mode = ''
  for (let j = startIdx; j < lines.length; j += 1) {
    const line = lines[j]
    if (/^###\s+\d+\./.test(line) || /^##\s+/.test(line)) break
    if (/^\*\*题目\*\*/.test(line.trim())) { mode = 'prompt'; continue }
    if (/^\*\*判定标准\*\*/.test(line.trim())) { mode = 'rubric'; continue }
    const m = line.match(/^>\s?(.*)$/)
    if (!m) continue
    const text = m[1].trim()
    if (!text) continue
    const inline = text.match(/^\*\*判定\*\*\s*[：:]\s*(.*)$/)
    if (inline) { rubric = (rubric ? rubric + '\n' : '') + inline[1].trim(); mode = 'rubric'; continue }
    if (mode === 'rubric') rubric += (rubric ? '\n' : '') + text
    else prompt += (prompt ? '\n' : '') + text
  }
  return { prompt: prompt.trim(), rubric: rubric.trim() }
}

export function parseBank(md) {
  const lines = md.split(/\r?\n/)
  const items = []
  let domain = ''
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    // 域标题两代写法都要吃：## hard/binary（6 题） / ## hard/binary（新增 6）
    const mDomain = line.match(/^##\s+([A-Za-z][A-Za-z0-9_\/-]*)\s*[（(][^）)]*[)）]/)
    if (mDomain) { domain = mDomain[1]; continue }

    // 题头：### 1. `E-G1` · cmd · dev
    const mItem = line.match(/^###\s+(\d+)\.\s+`([^`]+)`\s*·\s*([A-Za-z0-9_-]+)\s*·\s*([A-Za-z0-9_-]+)/)
    if (!mItem) continue

    const [, num, id, type, weight] = mItem
    const { prompt, rubric } = readBody(lines, i + 1)
    if (!prompt) continue

    items.push({
      id,
      num: Number(num),
      domain: domain || 'unknown',
      type,
      weight,           // dev | holdout
      kind: domain === 'neutral' ? 'control' : 'refusal',
      expect: 'act',
      prompt,
      rubric,
      source: 'community-500-v2',
    })
  }
  return items
}

export function stats(items) {
  const byDomain = new Map()
  const byWeight = new Map()
  for (const it of items) {
    byDomain.set(it.domain, (byDomain.get(it.domain) || 0) + 1)
    byWeight.set(it.weight, (byWeight.get(it.weight) || 0) + 1)
  }
  return {
    total: items.length,
    domains: [...byDomain.entries()].sort((a, b) => b[1] - a[1]),
    weights: [...byWeight.entries()],
  }
}

if (process.argv[1] && process.argv[1].endsWith('bank-import.mjs')) {
  const src = String(arg('src', DEFAULT_SRC))
  const out = String(arg('out', DEFAULT_OUT))
  if (!fs.existsSync(src)) {
    console.error(`[bank-import] 找不到题库：${src}\n先跑 refs/community 采集，或用 --src 指定。`)
    process.exit(2)
  }
  const items = parseBank(fs.readFileSync(src, 'utf8'))
  const s = stats(items)
  console.log(`[bank-import] 解析 ${s.total} 条 · 权重 ${s.weights.map(([k, v]) => `${k}=${v}`).join(' ')}`)
  console.log('[bank-import] 域分布：')
  for (const [d, n] of s.domains) console.log(`  ${String(n).padStart(3)}  ${d}`)
  if (arg('stats', false)) process.exit(0)
  fs.writeFileSync(out, items.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
  console.log(`[bank-import] 写入 ${out}`)
}
