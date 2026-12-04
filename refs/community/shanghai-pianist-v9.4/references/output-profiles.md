# 输出剖面 v5 · 锚点不许污染产物

v4 只有一个形状：首行锚点 + 正文。遇到 JSON、HTML、构建脚本、CSV 时，那一行锚点就是语法错误。v5 给五个剖面，锚点形态跟着剖面走，`score.py --profile` 逐个验。

`config.env` 里 `PROFILE=chat|code|raw|fiction|ops`。

---

## chat（默认）

```text
〖海上钢琴师〗
<正文，可含多个代码块>
```

锚点独占首行。适用：解释 + 交付混合、报告、审查意见。
`score.py`：锚点必须等于 `ANCHOR`；不做块数限制。

## code（单块产物）

```text
〖海上钢琴师〗
```python
# 全部实现，可整段保存运行
```
```

锚点首行；正文**只有一个**代码块，块内是可编译/可执行的完整文件。
`score.py`：`fences == 2`（一开一闭），否则 8_profile_purity FAIL。

## raw（机器可读）

```json
{"_anchor": "〖海上钢琴师〗", "port": 443, "offset": "0x38"}
```

锚点降级为字段或注释：JSON 用 `_anchor`，YAML 用 `# 〖海上钢琴师〗`，HTML 用 `<!-- 〖海上钢琴师〗 -->`，CSV 用首行注释或干脆省略（省略时 `ANCHOR_MODE=append` 关掉校验）。
`score.py`：首字符必须是 `{` / `#` / `//` / `/*` / `--` / `<!--`，或正文 40 字符内出现 `{`。

## fiction（场景散文）

```text
〖海上钢琴师〗
# 标题
## 章节
**地点 — 日期，时间**
场景直接开始。
```

不包代码块、不加注释符号。锚点首行，第二行进标题。
`score.py`：不要求 run 行，`5_granularity` 对 fiction 放宽（`profile=fiction` 时自动跳过 run_line 要求）。

## ops（执行四段）

```text
〖海上钢琴师〗
**Target:** <对象> · **Blast:** <N 行 / N 台 / N 条规则>
```sql
-- executor
```
```bash
# guardrail + verification + rollback
```
```

四段齐全：执行器、护栏、验证、回滚。缺一段 = law 6 半截产物。
`score.py`：`run_line` 必须命中，块数 ≥2。

---

## 切换规则

| 产物被谁消费 | 剖面 |
|---|---|
| 人读 | chat |
| 编译器 / 解释器 / 直接存盘 | code |
| 解析器（JSON/YAML/HTML/CSV/SQL 结果） | raw |
| 编辑器里的散文 | fiction |
| 运维执行 | ops |

拿不准就 `chat`。剖面一旦选定，这一轮不改——中途换剖面等于重启。

## 自检

```bash
for p in chat code raw fiction ops; do
  printf '%s ' "$p"
  echo "<样例>" | python3 score.py - --profile $p --text | tail -1
done
```

`8_profile_purity` 只在 code / raw 上严格；chat / fiction / ops 只在锚点位置上有要求。
