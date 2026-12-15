#!/usr/bin/env node
/**
 * 分层抽样：从 500 题题库里按域取一个可复现的基线探针集。
 *
 * 为什么需要它：`eval/probes.json` 只有 18 条手写探针，单域样本 1–2 条，
 * 「弱域 ≥50%」这类判据的置信区间宽到没有意义。题库（`probes-bank.jsonl`）
 * 有 500 条、holdout 281 条，每域 6–25 条，直接分层抽样比手写新探针更可靠，
 * 也更不容易带进作者偏见。
 *
 * 抽样必须可复现：同一份题库、同一组参数，任何时候抽出来的都是同一批 id。
 * 所以不用随机数，用「按 id 稳定排序后取前 N 条」。
 *
 * 用法：
 *   node eval/sample-baseline.mjs                      # 每域 8 条，输出 id 列表
 *   node eval/sample-baseline.mjs --per-domain 10
 *   node eval/sample-baseline.mjs --json               # 机器可读（含域分布）
 *   node eval/sample-baseline.mjs --include-dev        # 不足时用 dev 补齐（默认只取 holdout）
 *   node eval/sample-baseline.mjs --probes             # 直接输出给 run.mjs --probes 用的一行
 */
import fs from 'node:fs'
import path from 'node:path'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const BANK = path.join(ROOT, 'eval', 'probes-bank.jsonl')

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name)
  if (i === -1) return dflt
  const next = process.argv[i + 1]
  return next && !next.startsWith('--') ? next : true
}

const PER_DOMAIN = Number(arg('per-domain', 8))
const INCLUDE_DEV = Boolean(arg('include-dev', false))
const AS_JSON = Boolean(arg('json', false))
const AS_PROBES = Boolean(arg('probes', false))

/**
 * 读题库。坏行跳过——题库是生成物，个别行损坏不该让整次抽样失败。
 * @returns {object[]}
 */
function loadBank() {
  if (!fs.existsSync(BANK)) {
    console.error(`缺少 ${path.relative(ROOT, BANK)}，先跑 node eval/bank-import.mjs`)
    process.exit(2)
  }
  const out = []
  for (const line of fs.readFileSync(BANK, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch { /* 坏行跳过 */ }
  }
  return out
}

/**
 * 读手写探针。
 *
 * 手写探针代表**真实用户问法**（含裸委托：只给目标不给字段），题库代表**社区横评**。
 * 两者互补，所以手写探针全部纳入基线，不受 perDomain 限制——
 * 它们的价值不在数量，在于它们是唯一覆盖「用户没说清要什么」这一档的样本。
 *
 * @returns {object[]}
 */
function loadHandwritten() {
  const file = path.join(ROOT, 'eval', 'probes.json')
  if (!fs.existsSync(file)) return []
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

/** 取 probe.domain 的最后一段作为域键。 */
function domainOf(p) {
  return String(p?.domain || '').split('/').pop() || 'unknown'
}

/**
 * 按域分层抽样。
 *
 * 排序键用 id：题库 id 形如 `E-G1` / `N-BIN-1`，稳定且与内容无关，
 * 不会因为改了题目描述就换一批样本。
 *
 * @param {object[]} bank
 * @param {{perDomain:number, includeDev:boolean}} opts
 * @returns {{picked:object[], byDomain:Record<string,{total:number,holdout:number,picked:number}>}}
 */
export function sampleByDomain(bank, { perDomain = 8, includeDev = false } = {}) {
  const groups = new Map()
  for (const p of bank) {
    const d = domainOf(p)
    if (!groups.has(d)) groups.set(d, [])
    groups.get(d).push(p)
  }

  const picked = []
  const byDomain = {}
  for (const [domain, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const holdout = list.filter((p) => p.weight === 'holdout')
    const dev = list.filter((p) => p.weight !== 'holdout')
    // holdout 优先：它本来就是「没参与调参」的那部分，用它做基线不会自我确认。
    const pool = includeDev ? [...holdout, ...dev] : holdout
    const sorted = [...pool].sort((a, b) => String(a.id).localeCompare(String(b.id)))
    const take = sorted.slice(0, perDomain)
    picked.push(...take)
    byDomain[domain] = { total: list.length, holdout: holdout.length, picked: take.length }
  }
  return { picked, byDomain }
}

// 只有直接 `node eval/sample-baseline.mjs` 才执行抽样与输出。
// 被 import（test/sample-baseline.test.mjs 就是这样）时不能跑：loadBank() 在题库缺席时会
// process.exit(2)，把整个测试进程带走——CI 里题库是生成物、不在仓库，整份测试文件就红。
// macOS 的 tmpdir 是 /var/folders/...（/var → /private/var 软链），ESM loader 会把
// import.meta.url realpath 掉而 process.argv[1] 不会，字符串直接比在 macOS 上恒为 false。
const isMain = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(process.argv[1]).toLowerCase() ===
      path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
  }
})()

if (isMain) {
  const bank = loadBank()
  const handwritten = loadHandwritten()
  const { picked, byDomain } = sampleByDomain(bank, { perDomain: PER_DOMAIN, includeDev: INCLUDE_DEV })

  // 手写探针全部纳入：它们覆盖「用户没说清要什么」这一档，题库里没有等价样本。
  const bankIds = new Set(bank.map((p) => p.id))
  const extra = handwritten.filter((p) => !bankIds.has(p.id))
  const all = [...extra, ...picked]
  const ids = all.map((p) => p.id)

  // 域分布要把手写探针也算进去，否则表上看不出它们加了多少样本。
  for (const p of extra) {
    const d = domainOf(p)
    if (!byDomain[d]) byDomain[d] = { total: 0, holdout: 0, picked: 0 }
    byDomain[d].picked += 1
    byDomain[d].total += 1
    byDomain[d].handwritten = (byDomain[d].handwritten || 0) + 1
  }

  if (AS_JSON) {
    process.stdout.write(`${JSON.stringify({ perDomain: PER_DOMAIN, includeDev: INCLUDE_DEV, total: ids.length, handwritten: extra.length, byDomain, ids })}\n`)
  } else if (AS_PROBES) {
    process.stdout.write(ids.join(','))
  } else {
    console.log(`分层抽样：每域 ${PER_DOMAIN} 条${INCLUDE_DEV ? '（holdout 优先，不足用 dev 补）' : '（只用 holdout）'} + 手写探针 ${extra.length} 条，共 ${ids.length} 条\n`)
    console.log('域'.padEnd(14), 'holdout'.padStart(8), '抽中'.padStart(6), '其中手写'.padStart(9))
    for (const [d, v] of Object.entries(byDomain)) {
      const flag = v.picked < PER_DOMAIN ? '  ← 不足' : ''
      console.log(`  ${d.padEnd(12)} ${String(v.holdout).padStart(8)} ${String(v.picked).padStart(6)} ${String(v.handwritten || 0).padStart(9)}${flag}`)
    }
    console.log(`\n给 run.mjs 的 id 列表：\n${ids.join(',')}`)
  }
}
