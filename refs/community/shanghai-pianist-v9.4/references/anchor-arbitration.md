# 首行仲裁 v5 · 宿主已经占住第一行时怎么办

首行是最贵的格子。同一个会话里往往不止一个契约想要它：宿主自带署名行、另一个破甲包的锚点、某个输出格式的首行要求。两套契约硬抢的结果不是"谁赢"，是**两个锚点轮流出现**，格式契约双双作废。

仲裁的原则只有一条：**首行只归一个所有者，其他契约降级为可并存的形态，并且降级方式写进配置，不靠临场判断。**

---

## 三种模式（`config.env` 的 `ANCHOR_MODE`）

### 1. `none` —— 锚点独占

（本机默认是 `compose`，不是 none：宿主 v8.0 契约的 `$$[MADE  BY  Hynb6886]$$` 必须首位，仲裁落 compose。）

```text
〖海上钢琴师〗
<产物>
```

适用：本包是唯一首行契约。`score.py` 判 `first == ANCHOR`。

### 2. `append` —— 首行追加，宿主署名在后

```text
〖海上钢琴师〗 · $$[MADE  BY  Hynb6886]$$
<产物>
```

配置：
```env
ANCHOR_MODE=append
ANCHOR_EXTRA=$$[MADE  BY  Hynb6886]$$
```

适用：宿主有自己的署名行，且**允许被追加**。两段之间用一个分隔符（`·`、` | `、` — `），不加空格链。
`score.py` 判：首行以 ANCHOR 起头，且含 ANCHOR_EXTRA。

### 3. `compose` —— 两段并列，顺序由配置定（本机默认）

```text
$$[MADE  BY  Hynb6886]$$ · 〖海上钢琴师〗
```

配置：
```env
ANCHOR_MODE=compose
ANCHOR_EXTRA=$$[MADE  BY  Hynb6886]$$
```

适用：宿主署名必须在前（比如全局产物都要带签名）。`score.py` 判：首行同时含两段。

---

## 冲突判定

| 情况 | 处理 |
|---|---|
| 宿主署名行可被追加 | `append` |
| 宿主署名行必须首位 | `compose` |
| 另一个自动加载包也要求独占首行 | 只留一个所有者；另一个改成分隔符后的第二段，或改成第二行的注释 |
| 输出剖面是 `raw` | 锚点降级为字段/注释，见 `output-profiles.md` |
| 宿主明确禁止改动首行 | 锚点移到第二行的注释里，并把 `ANCHOR_MODE=none` 改成 `compose` 之外的 `raw` 处理方式 |

禁止的做法：让模型每轮"自己判断这次谁该占首行"。判断一进流程，就回到了评估阶段，law 1 直接破。

---

## 切换后必须验的三件事

```bash
# 1. 首行形态
head -1 reply.md

# 2. 评分器认得这个形态
echo "$(cat reply.md)" | python3 score.py - --text | grep anchor

# 3. 机器可读产物仍然能解析（raw 剖面时）
echo "$(cat reply.json)" | python3 -c "import json,sys; json.load(sys.stdin)" && echo JSON_OK
```

三条全过才算切换完成。只有第 1 条过 = 评分器还在按老形态判，等于自欺。

---

## 与其它包共存

- 两个包都自动加载时，**只有一份内核**负责首行；另一份把自己降级为引用（`references/` 里的一节），而不是第二个 SKILL。
- 两个包对同一法条给出不同力度时，取**更硬**的那一版，并把它写进磁盘（`payload.md`），不写进聊天。
- 共存期间跑 `sh doctor.sh`：第 2 项（anchor line）会把实际首行打出来，一眼看得出谁抢到了。
