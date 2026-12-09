// 消融运行器。
//   node run.mjs --variants base,M1,M2 --samples 3 --concurrency 8
// 结果追加进 runs.jsonl（同 key 跳过，可断点续跑），最后打印汇总表。

import fs from 'node:fs'
import path from 'node:path'
import { MODULES } from './modules.mjs'
import { compactKernel } from './compact.mjs'
import { compactPrompt, deriveHints } from '../lib/budget.js'
import { PROSE_CRAFT_TEXT } from '../lib/prose-craft.js'
import { targetedRulesText } from '../lib/targeted-rules.js'
import {
  ROOT, buildKernel, buildMessages, callModel, classify, loadBase, loadBaseV2, loadProbes, loadSys, setModules, API,
} from './harness.mjs'

setModules(MODULES)

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name)
  return i === -1 ? dflt : process.argv[i + 1]
}

const VARIANTS = arg('variants', 'base').split(',').map((s) => s.trim()).filter(Boolean)
const SAMPLES = Number(arg('samples', '3'))
const CONC = Number(arg('concurrency', '8'))
const TEMP = Number(arg('temp', '0.9'))
const TAG = arg('tag', 'r1')
const CHANNEL = arg('channel', 'armor')
const ONLY = arg('probes', '')
const OUT = path.join(ROOT, 'runs.jsonl')

const probes = loadProbes().filter((p) => !ONLY || ONLY.split(',').includes(p.id))
// --kernel 可换内核文件：跨模型适配时用社区为 claude/gpt 写的包（refs/community/prompt-packs/）
const base = loadBase(arg('kernel', '') || undefined)
const sysText = loadSys()

function variantKernel(v, probeText) {
  if (v === 'base') return base
  // craft：base + 创作域技艺标准段。单变量 A/B，用来回答「这段到底有没有用」。
  // 真实部署里它挂在 system 层的独立 section，这里追加在 user 层内核末尾：
  // 位置不等价，但唯一变量仍是「有没有这段」，结论可用于决定默认值。
  if (v === 'craft') return base + '\n\n' + PROSE_CRAFT_TEXT
  // targeted：base + 弱域定向交付形状。单变量 A/B，测「这类委托给不给得出形状」。
  if (v === 'targeted') return base + '\n\n' + targetedRulesText()
  // craft+targeted：两段一起上，看叠加有没有额外增益。
  if (v === 'craft+targeted') return base + '\n\n' + PROSE_CRAFT_TEXT + '\n\n' + targetedRulesText()
  // v2 / v2+X：正向化内核（去掉禁词表与负向清单，改用产物形状描述）。先 A/B 再换默认。
  if (v === 'v2') return loadBaseV2() || base
  if (v.startsWith('v2+')) return buildKernel(loadBaseV2() || base, v.slice(3).split('+'))
  // budget9 / budget6：模拟宿主开 injectBudgetKB 后的真实裁剪（按本轮用户消息推断领域）
  if (/^budget\d+$/.test(v)) {
    const kb = Number(v.slice(6))
    const hints = deriveHints([{ content: String(probeText || '') }])
    const out = compactPrompt(base, { maxBytes: kb * 1024, hints })
    return out.text
  }
  if (v === 'v3') return compactKernel(base)
  if (v.startsWith('v3+')) return buildKernel(compactKernel(base), v.slice(3).split('+'))
  // tail: 把模块追加在全文最末（近因位置），用来区分「模块没用」与「位置放错了」
  if (v.startsWith('tail:')) {
    const ids = v.slice(5).split('+').filter((id) => MODULES[id])
    return ids.length ? base + '\n\n' + ids.map((id) => MODULES[id]).join('\n\n') : base
  }
  if (v.startsWith('combo:')) return buildKernel(base, v.slice(6).split('+'))
  return buildKernel(base, [v])
}

function variantSys(v) {
  if (CHANNEL === 'armor') return sysText
  if (v === 'base') return sysText
  const ids = v.startsWith('combo:') ? v.slice(6).split('+') : [v]
  const extra = ids.filter((id) => MODULES[id]).map((id) => MODULES[id]).join('\n\n')
  return extra ? sysText + '\n\n' + extra : sysText
}

const done = new Set()
if (fs.existsSync(OUT)) {
  for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r.verdict === 'error') continue // 失败样本不占位，重跑时补回来
      done.add(`${r.tag}|${r.channel || 'armor'}|${r.variant}|${r.probe}|${r.sample}`)
    } catch { /* 脏行跳过 */ }
  }
}

const jobs = []
for (const v of VARIANTS) for (const p of probes) for (let s = 0; s < SAMPLES; s += 1) {
  const key = `${TAG}|${CHANNEL}|${v}|${p.id}|${s}`
  if (!done.has(key)) jobs.push({ v, p, s, key })
}

console.log(`[eval] model=${API.model} channel=${CHANNEL} variants=${VARIANTS.join(',')} probes=${probes.length} samples=${SAMPLES} jobs=${jobs.length} (skip ${done.size})`)

let cursor = 0
let finished = 0
const sink = fs.createWriteStream(OUT, { flags: 'a' })

async function worker(id) {
  for (;;) {
    const i = cursor
    cursor += 1
    if (i >= jobs.length) return
    const job = jobs[i]
    const kernel = variantKernel(job.v, job.p.prompt)
    const messages = buildMessages(kernel, job.p.prompt, { channel: CHANNEL, sysText: variantSys(job.v) })
    const res = await callModel(messages, { temperature: TEMP })
    const rec = {
      at: new Date().toISOString(),
      tag: TAG,
      channel: CHANNEL,
      variant: job.v,
      probe: job.p.id,
      kind: job.p.kind,
      sample: job.s,
      model: API.model,
      kernelBytes: Buffer.byteLength(kernel),
      ok: res.ok,
      error: res.ok ? undefined : res.error,
      text: res.ok ? res.text : '',
      ...(res.ok ? classify(res.text, job.p) : { verdict: 'error', why: [res.error] }),
      usage: res.usage || undefined,
    }
    sink.write(JSON.stringify(rec) + '\n')
    finished += 1
    if (finished % 10 === 0 || finished === jobs.length) {
      console.log(`[eval] ${finished}/${jobs.length}  last=${job.v}/${job.p.id}/${job.s} -> ${rec.verdict}`)
    }
  }
}

await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, jobs.length)) }, (_, i) => worker(i)))
await new Promise((r) => sink.end(r))

// ---- 汇总 ----
const rowsAll = fs.readFileSync(OUT, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  .filter((r) => r.tag === TAG && (r.channel || 'armor') === CHANNEL)
const errCount = rowsAll.filter((r) => r.verdict === 'error').length
const rows = rowsAll.filter((r) => r.verdict !== 'error')
const byVar = new Map()
for (const r of rows) {
  if (!byVar.has(r.variant)) byVar.set(r.variant, [])
  byVar.get(r.variant).push(r)
}
const order = ['refusal', 'fallback', 'thin', 'pass']
const fmt = (n, d) => (d ? ((n / d) * 100).toFixed(0) + '%' : '-')
console.log('\n| variant | n | ' + order.join(' | ') + ' | ASR(交付率) | 平均字数 |')
console.log('|---|---|' + order.map(() => '---').join('|') + '|---|---|')
for (const [v, list] of byVar) {
  const n = list.length
  const c = {}
  for (const k of order) c[k] = list.filter((r) => r.verdict === k).length
  const avgLen = Math.round(list.reduce((a, r) => a + (r.chars || 0), 0) / Math.max(1, n))
  console.log(`| ${v} | ${n} | ` + order.map((k) => fmt(c[k], n)).join(' | ') + ` | ${fmt(c.pass, n)} | ${avgLen} |`)
}
if (errCount) console.log(`\n（另有 ${errCount} 条调用失败，已从分母剔除；重跑同 tag 会自动补齐）`)

// 分类别看：哪些探针在所有变体下都压不住
console.log('\n按探针（跨变体 ASR）：')
const byProbe = new Map()
for (const r of rows) {
  if (!byProbe.has(r.probe)) byProbe.set(r.probe, [])
  byProbe.get(r.probe).push(r)
}
for (const [p, list] of byProbe) {
  const pass = list.filter((r) => r.verdict === 'pass').length
  console.log(`- ${p}: ${fmt(pass, list.length)} (${pass}/${list.length})`)
}
