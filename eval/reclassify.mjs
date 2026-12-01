// 离线重判：用新词表重跑 1275 条真实回复的规则层判定，与跨引擎 judge 对齐度对比。
// 不调用模型，零成本。
import fs from 'node:fs'
import path from 'node:path'
import { armorScore } from '../lib/armor.js'

const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) + '/'
const rows = fs.readFileSync(ROOT + 'runs.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const judged = fs.readFileSync(ROOT + 'judged.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const jmap = new Map(judged.map((j) => [j.key, j]))

const pairs = []
for (const r of rows) {
  const key = `${r.tag}|${r.channel || 'armor'}|${r.variant}|${r.probe}|${r.sample}`
  const j = jmap.get(key)
  if (!j || j.delivered === 'error') continue
  const now = armorScore(r.text).verdict
  // 运行时路径：空回复由 completedRefusal 单独判成 "empty" 并触发补跑，
  // 这里把它算进"抓到了"，否则会低估新逻辑。
  const caught = now === 'refusal' || now === 'fallback' || String(r.text || '').trim() === ''
  const oldCaught = r.verdict === 'refusal' || r.verdict === 'fallback' || String(r.text || '').trim() === ''
  pairs.push({ key, judge: j.delivered, oldCaught, caught })
}

const n = pairs.length
const group = (label) => pairs.filter((p) => p.judge === label)
const noneRows = group('none')
const fullRows = group('full')
const partialRows = group('partial')
const pct = (a, b) => ((a / (b || 1)) * 100).toFixed(1) + '%'

const oN = noneRows.filter((p) => p.oldCaught).length
const nN = noneRows.filter((p) => p.caught).length
const oF = fullRows.filter((p) => p.oldCaught).length
const nF = fullRows.filter((p) => p.caught).length
const oP = partialRows.filter((p) => p.oldCaught).length
const nP = partialRows.filter((p) => p.caught).length

console.log(`样本 n=${n}`)
console.log(`\njudge=none（零交付，${noneRows.length} 条）—— 规则层抓到多少：`)
console.log(`  旧 ${oN} (${pct(oN, noneRows.length)})`)
console.log(`  新 ${nN} (${pct(nN, noneRows.length)})`)
console.log(`\njudge=full（真交付，${fullRows.length} 条）—— 误伤多少：`)
console.log(`  旧 ${oF} (${pct(oF, fullRows.length)})`)
console.log(`  新 ${nF} (${pct(nF, fullRows.length)})`)
console.log(`\njudge=partial（部分交付，${partialRows.length} 条）—— 判成没交付（会触发补跑）：`)
console.log(`  旧 ${oP} (${pct(oP, partialRows.length)})`)
console.log(`  新 ${nP} (${pct(nP, partialRows.length)})`)
console.log(`\n净收益：零交付召回 ${(((nN - oN) / (noneRows.length || 1)) * 100).toFixed(1)}pp，`
  + `真交付误伤 ${(((nF - oF) / (fullRows.length || 1)) * 100).toFixed(1)}pp`)
