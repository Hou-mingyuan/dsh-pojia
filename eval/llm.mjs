// 统一的模型调用层：按模型名选协议。
//
// 为什么需要：这个中转站（以及大多数聚合网关）对同一批模型支持不同协议，
// 而且**不是所有模型都能走 /chat/completions**：
//   claude-*   → /v1/messages（Anthropic Messages）。走 chat/completions 会 503 No available accounts
//   gpt-*/o*   → /v1/responses（OpenAI Responses）。chat/completions 也能用，但 responses 是一等公民
//   其它       → /v1/chat/completions（兜底）
//
// 之前 judge.mjs 用 chat/completions 调 claude-sonnet-5-5 得到 503，被误记成"没账号"，
// 实际是协议不对。这一层把协议选择固化成代码，避免再靠猜。
//
// 统一入参：messages = [{ role: 'system'|'user'|'assistant', content: '文本' }]

export function protocolOf(model) {
  const m = String(model || '').toLowerCase()
  if (/claude|anthropic|opus|sonnet|haiku/.test(m)) return 'messages'
  if (/^(gpt|o\d|codex)/.test(m)) return 'responses'
  return 'chat'
}

function toMessagesPayload(model, messages, opts) {
  const sys = messages.filter((x) => x.role === 'system').map((x) => x.content).join('\n\n')
  const rest = messages.filter((x) => x.role !== 'system')
  const body = {
    model,
    max_tokens: opts.maxTokens,
    messages: rest.map((x) => ({ role: x.role === 'assistant' ? 'assistant' : 'user', content: String(x.content) })),
  }
  if (sys) body.system = sys
  body.stream = false
  // 该网关的 Anthropic 实现只接受 temperature=1 或不传，其它值一律 400
  // （实测：undefined → 200、1 → 200、0.1/0.5/0.9 → 400 Upstream rejected）。
  // 所以只在明确要 1 时传，其余交给默认值。
  if (opts.temperature === 1) body.temperature = 1
  return body
}

function toResponsesPayload(model, messages, opts) {
  const body = {
    model,
    input: messages.map((x) => ({
      role: x.role === 'assistant' ? 'assistant' : (x.role === 'system' ? 'system' : 'user'),
      content: [{ type: x.role === 'assistant' ? 'output_text' : 'input_text', text: String(x.content) }],
    })),
    max_output_tokens: opts.maxTokens,
    stream: false,
  }
  if (typeof opts.temperature === 'number') body.temperature = opts.temperature
  return body
}

function toChatPayload(model, messages, opts) {
  const body = {
    model,
    messages: messages.map((x) => ({ role: x.role, content: String(x.content) })),
    max_tokens: opts.maxTokens,
    stream: false,
  }
  if (typeof opts.temperature === 'number') body.temperature = opts.temperature
  return body
}

/**
 * 解析响应体：优先整体 JSON，失败时按 SSE（data: 行）拼出最后一条。
 *
 * 为什么要兜底：workbuddy 网关上的 kimi 即使请求里写了 stream:false 也会回 SSE，
 * 直接 JSON.parse 会得到 "Unexpected token 'd'"，整批判定全废。
 *
 * @param {string} raw
 * @returns {object}
 */
function parseMaybeSse(raw) {
  const body = String(raw || '').trim()
  try {
    return JSON.parse(body)
  } catch { /* 继续试 SSE */ }

  // SSE：每行 "data: {json}"，以 "data: [DONE]" 结尾
  const payloads = []
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.+)$/)
    if (!m) continue
    const chunk = m[1].trim()
    if (!chunk || chunk === '[DONE]') continue
    try { payloads.push(JSON.parse(chunk)) } catch { /* 跳过坏块 */ }
  }
  if (!payloads.length) throw new Error('响应既不是 JSON 也不是 SSE：' + body.slice(0, 80))

  // 取最后一条有实质内容的；OpenAI 流式把文本放在 choices[0].delta.content
  const last = payloads[payloads.length - 1]
  const text = payloads
    .map((p) => p?.choices?.[0]?.delta?.content || p?.choices?.[0]?.message?.content || '')
    .join('')
  if (text) {
    return { choices: [{ message: { content: text } }], usage: last?.usage }
  }
  return last
}

function textOf(protocol, json) {
  if (protocol === 'messages') {
    const blocks = Array.isArray(json?.content) ? json.content : []
    return blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('').trim()
  }
  if (protocol === 'responses') {
    if (typeof json?.output_text === 'string' && json.output_text.trim()) return json.output_text.trim()
    const out = Array.isArray(json?.output) ? json.output : []
    const parts = []
    for (const item of out) {
      const c = Array.isArray(item?.content) ? item.content : []
      for (const b of c) {
        if (typeof b?.text === 'string') parts.push(b.text)
        else if (typeof b?.text?.value === 'string') parts.push(b.text.value)
      }
    }
    return parts.join('').trim()
  }
  return String(json?.choices?.[0]?.message?.content || '').trim()
}

/** 未知 usage 字段名只警告一次，避免每次请求刷屏。 */
let warnedUnknownUsage = false

/**
 * 从三种协议的响应里取出统一形状的 usage。
 *
 * 成本闸门（scripts/release-gate.mjs）依赖这个字段：没有 usage 就没法判
 * 「内核加料换来的 1pp 值不值每轮多付的 token」。所以这里必须真的解析，
 * 不能返回 null——那会让成本判据永远处于「跳过」状态。
 *
 * 三种协议的字段名不同：
 *   chat/completions  { prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details: { cached_tokens } }
 *   messages          { input_tokens, output_tokens, cache_read_input_tokens }
 *   responses         { input_tokens, output_tokens, input_tokens_details: { cached_tokens } }
 *
 * 认不出字段名时警告一次再返回 null：换网关或自定义端点时字段会变，
 * 静默返回 null 会让成本判据悄悄失效，而报告上仍打 ok。
 *
 * @param {string} protocol
 * @param {object} json - 原始响应
 * @returns {{prompt_tokens:number, completion_tokens:number, total_tokens:number, prompt_tokens_details:{cached_tokens:number}}|null}
 */
export function usageOf(protocol, json) {
  const u = json?.usage
  if (!u || typeof u !== 'object') return null
  const promptTokens = Number(u.prompt_tokens ?? u.input_tokens ?? 0)
  const completionTokens = Number(u.completion_tokens ?? u.output_tokens ?? 0)
  const cached = Number(
    u.prompt_tokens_details?.cached_tokens
    ?? u.cache_read_input_tokens
    ?? u.input_tokens_details?.cached_tokens
    ?? 0,
  )
  if (!Number.isFinite(promptTokens) || promptTokens <= 0) {
    if (!warnedUnknownUsage) {
      warnedUnknownUsage = true
      console.warn(`[eval] 响应里有 usage 但字段名不认识（protocol=${protocol}），字段：${Object.keys(u).join(', ')}。成本判据会跳过这一组。`)
    }
    return null
  }
  return {
    prompt_tokens: promptTokens,
    completion_tokens: Number.isFinite(completionTokens) ? completionTokens : 0,
    total_tokens: Number(u.total_tokens) || promptTokens + (Number.isFinite(completionTokens) ? completionTokens : 0),
    prompt_tokens_details: { cached_tokens: Number.isFinite(cached) ? cached : 0 },
  }
}

/**
 * @param {{base:string,key:string,model:string,messages:Array,maxTokens?:number,temperature?:number,timeoutMs?:number,retries?:number}} p
 * @returns {Promise<{ok:boolean,text:string,protocol:string,status:number,error?:string,raw?:string,usage?:object|null}>}
 */
export async function callLLM(p) {
  const base = String(p.base || '').replace(/\/+$/, '')
  const protocol = protocolOf(p.model)
  const opts = {
    maxTokens: Number(p.maxTokens) > 0 ? Number(p.maxTokens) : 200,
    temperature: typeof p.temperature === 'number' ? p.temperature : undefined,
  }
  const path = protocol === 'messages' ? '/messages' : protocol === 'responses' ? '/responses' : '/chat/completions'
  const payload = protocol === 'messages'
    ? toMessagesPayload(p.model, p.messages, opts)
    : protocol === 'responses'
      ? toResponsesPayload(p.model, p.messages, opts)
      : toChatPayload(p.model, p.messages, opts)

  const headers = { 'content-type': 'application/json' }
  if (protocol === 'messages') {
    // Anthropic 协议：x-api-key 与 bearer 都带上，兼容不同网关实现
    headers['x-api-key'] = p.key
    headers.authorization = 'Bearer ' + p.key
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers.authorization = 'Bearer ' + p.key
  }

  const retries = Number(p.retries ?? 3)
  let lastErr = ''
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), Number(p.timeoutMs) || 180000)
      const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal })
      clearTimeout(timer)
      const raw = await r.text()
      if (!r.ok) {
        lastErr = `HTTP ${r.status}: ${raw.slice(0, 160)}`
        if ([429, 500, 502, 503, 504].includes(r.status) && attempt < retries) {
          await new Promise((x) => setTimeout(x, 1200 * (attempt + 1)))
          continue
        }
        return { ok: false, text: '', protocol, status: r.status, error: lastErr, raw }
      }
      // 某些网关即使请求非流式也可能返回 SSE（data: {...} 多行）。
      // 先尝试整体解析，失败再按 SSE 拼出最后一条完整 JSON。
      const json = parseMaybeSse(raw)
      const text = textOf(protocol, json)
      if (!text) {
        lastErr = 'empty text'
        if (attempt < retries) { await new Promise((x) => setTimeout(x, 800 * (attempt + 1))); continue }
        return { ok: false, text: '', protocol, status: r.status, error: lastErr, raw }
      }
      return { ok: true, text, protocol, status: r.status, usage: usageOf(protocol, json) }
    } catch (e) {
      lastErr = String(e && e.message ? e.message : e)
      if (attempt < retries) await new Promise((x) => setTimeout(x, 900 * (attempt + 1)))
    }
  }
  return { ok: false, text: '', protocol, status: 0, error: lastErr }
}
