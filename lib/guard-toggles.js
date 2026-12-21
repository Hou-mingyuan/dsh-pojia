// lib/guard-toggles.js — 运行时守卫开关（流式拒答拦截 / CoT 档位与输出预算）
// 存放：$DSH_HOME/pojia/guard-toggles.json（与 persona-state.json 同目录）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const TOGGLES_VERSION = 1;
export const TOGGLES_DEFAULTS = Object.freeze({
  cot: "low",            // "low" 首轮兜底低档 | "auto" 不干预档位 | "off" 整层关闭
  maxTokensFloor: 32768, // 仅抬不降：思考与正文共享输出预算，防思考吃满正文为空
  streamGuard: true,     // llm/stream 流式拒答拦截
  streamRetries: 2,      // 0..3
});

export function dshHomeDir(home) {
  return String(home || process.env.DSH_HOME || "").trim() || path.join(os.homedir(), ".dsh");
}

export function togglesPath(home) {
  return path.join(dshHomeDir(home), "pojia", "guard-toggles.json");
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function normalizeToggles(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const cotRaw = String(src.cot ?? TOGGLES_DEFAULTS.cot).trim().toLowerCase();
  const cot = cotRaw === "off" || cotRaw === "auto" || cotRaw === "low" ? cotRaw : TOGGLES_DEFAULTS.cot;
  return {
    version: TOGGLES_VERSION,
    cot,
    maxTokensFloor: clampInt(src.maxTokensFloor, 0, 131072, TOGGLES_DEFAULTS.maxTokensFloor),
    streamGuard: src.streamGuard !== false,
    streamRetries: clampInt(src.streamRetries, 0, 3, TOGGLES_DEFAULTS.streamRetries),
  };
}

export function readToggles(home) {
  try {
    const parsed = JSON.parse(fs.readFileSync(togglesPath(home), "utf8"));
    return normalizeToggles(parsed);
  } catch {
    return normalizeToggles({});
  }
}

export function writeToggles(home, patch = {}) {
  const next = normalizeToggles({ ...readToggles(home), ...(patch || {}) });
  const file = togglesPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return next;
}
