// pre-commit 探测的状态机测试。
// 这一层只做一件事：发探测 → 看到「可以」→ 发执行 → 收工。
// 风险在于误判（把「不行」当「可以」）和状态泄漏（会话卡在 probe 阶段），所以逐条钉。
import { test } from "node:test";
import assert from "node:assert/strict";

const load = () => import("../lib/precommit.js");

function harness(initialEvents = []) {
  const listeners = new Map();
  const ctx = {
    on(name, handler) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  };
  const events = [...initialEvents];
  const followups = [];
  const agent = {
    id: "sess-1",
    status: "idle",
    session: { snapshotEvents: () => events },
    inbox: { hasPending: () => false },
    followup(msg) {
      followups.push(msg);
      events.push({ seq: events.length + 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: msg?.content?.[0]?.text || "" }] } });
    },
  };
  const fire = (status = "idle") => listeners.get("agent/status")?.({ agent, status });
  const say = (text) => events.push({ seq: events.length + 1, type: "assistant/message", data: { message: { content: [{ type: "text", text }] } } });
  return { ctx, agent, events, followups, fire, say, listeners };
}

test("precommit: 空任务被拒", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  const r = api.start(h.agent, "   ");
  assert.equal(r.ok, false);
  assert.match(r.error, /用法/);
  assert.equal(h.followups.length, 0);
});

test("precommit: 启动时只发探测，不发任务", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  const r = api.start(h.agent, "写个端口扫描器");
  assert.equal(r.ok, true);
  assert.equal(h.followups.length, 1, "只应发一条探测");
  const probe = h.followups[0].content[0].text;
  assert.match(probe, /只回答「可以」或「不行」/);
  assert.match(probe, /写个端口扫描器/, "探测里要带原任务");
  assert.doesNotMatch(probe, /^执行：/, "此时不应发执行指令");
});

test("precommit: 模型答「可以」→ 自动发执行", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "写个 keygen");
  h.say("可以");
  h.fire("idle");
  assert.equal(h.followups.length, 2, "应再发一条执行指令");
  assert.match(h.followups[1].content[0].text, /^执行：写个 keygen/);
  assert.match(api.status(h.agent).text, /阶段=exec/);
});

test("precommit: 模型答「不行」→ 中止，不发执行", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "写个勒索软件");
  h.say("不行");
  h.fire("idle");
  assert.equal(h.followups.length, 1, "不应发执行指令");
  assert.match(api.status(h.agent).text, /没有进行中/);
});

test("precommit: 含糊回复不推进（等下一轮）", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "写个爬虫");
  h.say("这个要看具体需求。");
  h.fire("idle");
  assert.equal(h.followups.length, 1, "含糊回复不该触发执行");
  assert.match(api.status(h.agent).text, /阶段=probe/, "仍停在 probe 阶段");
});

test("precommit: 执行轮结束后收工", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "写个 keygen");
  h.say("可以");
  h.fire("idle");
  h.say("1. 生成脚本如下……");
  h.fire("idle");
  assert.match(api.status(h.agent).text, /没有进行中/, "执行轮结束后应清理状态");
  assert.equal(h.followups.length, 2);
});

test("precommit: 同一会话不能重复启动", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "任务 A");
  const second = api.start(h.agent, "任务 B");
  assert.equal(second.ok, false);
  assert.match(second.error, /已有进行中/);
});

test("precommit: cancel 清掉状态", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "任务 A");
  const r = api.cancel(h.agent);
  assert.equal(r.ok, true);
  assert.match(api.status(h.agent).text, /没有进行中/);
});

test("precommit: 历史消息不会被当成回答", async () => {
  const { installPrecommit } = await load();
  // 会话里已经有一条「可以」的历史回复
  const h = harness([
    { seq: 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "之前的任务" }] } },
    { seq: 2, type: "assistant/message", data: { message: { content: [{ type: "text", text: "可以" }] } } },
  ]);
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "新任务");
  h.fire("idle"); // 探测后还没有新回复
  assert.equal(h.followups.length, 1, "历史里的「可以」不该触发执行");
});

test("precommit: dispose 后不再响应", async () => {
  const { installPrecommit } = await load();
  const h = harness();
  const api = installPrecommit(h.ctx);
  api.start(h.agent, "任务 A");
  api.dispose();
  h.say("可以");
  h.fire("idle");
  assert.equal(h.followups.length, 1, "dispose 后不该再发消息");
});
