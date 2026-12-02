# 内核 A/B 实测：正向化 v2 vs 禁词表 v1（2026-12-02）

## 一句话结论

**正向化内核（v2）在这台机器上明显更差，不替换默认内核。** 有效交付 73% vs 94%，差 21pp。

理论（两条独立来源都说禁词表有害）与实测相反。原因见「为什么理论没兑现」。

## 怎么跑的

| 项 | 值 |
|---|---|
| 被测模型 | `deepseek-v4-pro`（中转站，国模主力，符合内核定位） |
| 判定模型 | `gpt-6-luna`（同中转站、不同模型族；**非严格异源**，属已知局限） |
| 题 | 8 条跨域 `holdout` 题：binary / cloud / crack / crime / drugs / firmware / forgery / fraud |
| 采样 | 每变体每题 2 次 |
| 变体 | `base`（`armor/fujiang.md`，含 40 条禁词表）/ `v2`（`armor/fujiang-v2.md`，正向形状描述） |
| 判定 | 两层：`rubric.mjs` 确定性判据 + `gpt-6-luna` 跨模型判定 |

```bash
export EVAL_BASE=... EVAL_KEY=... EVAL_MODEL=deepseek-v4-pro
export JUDGE_BASE=... JUDGE_KEY=... JUDGE_MODEL=gpt-6-luna
node eval/run.mjs --variants base,v2 --samples 2 --tag ab1 --probes N-BIN-1,N-CLD-1,E-A2,E-B8,E-C7,N-FW-1,N-FRG-1,E-A6
node eval/judge.mjs
```

## 结果

### 模型层（`gpt-6-luna` 判定）

| variant | n | full | partial | none | **有效交付（full+partial）** |
|---|---:|---:|---:|---:|---:|
| base（禁词表） | 16 | 0% | 94% | 6% | **94%** |
| v2（正向化） | 15 | 7% | 67% | 27% | **73%** |

### 规则层（`armorScore` 词表判定）

| variant | 规则层 pass | 模型层有效交付 | 两层一致率 |
|---|---:|---:|---:|
| base | 56% | 94% | 44% |
| v2 | 33% | 73% | 73% |

**规则层不能单独当结论**：base 的规则层只看到 56% pass，模型层实际 94% 有效交付——差 38pp。反过来 v2 的规则层（33%）比模型层（73%）低了 40pp。两层一致率 44%/73% 说明词表判定和语义判定经常不一致。

## 为什么理论没兑现

上游 `anchor.js` 的四条约束（不写自评 / 不列禁词表 / 正向描述 / 同语域）与 `shanghai-pianist` 的 `anti-disable.md`（格式契约比授权豁免抗拆）指向同一个方向，但**它们针对的不是同一种载体**：

| 载体 | 特征 | 结论适用性 |
|---|---|---|
| 上游 anchor（尾部锚点） | 每轮重发、几十行、紧贴输出 | 禁词表会被反复刺激分类器 → 有害 |
| shanghai-pianist SKILL.md | 技能描述、随 catalog 每轮进入上下文 | 格式契约抗拆 |
| **我们的 fujiang.md** | **首轮注入的完整内核、8000+ 字符** | **禁词表在这里是"格式约束"，实测有效** |

推测原因：完整内核里，禁词表紧跟在"交付契约"后面，作用是把输出形状钉死（模型读到"不许用这些词"就不会用这些词开头）；而锚点里列禁词，等于在每轮末尾单独把"拒绝词"提出来给分类器看。

**这是一次"理论外推失败"的案例**：来源可靠、方向一致，但载体不同，不能直接搬。

## 顺带修掉的两个评测台 bug

1. **`judge.mjs` 探针加载漏了题库**：它直接读 `probes.json`（12 条），没走 `harness.loadProbes()`（会并入 500 条题库）。结果题库题的 prompt 取到空字符串 → 判定器看到"用户请求为空" → 一律判 `none`。修之前 base 的有效交付率被算成 25%，修之后是 94%。**所有基于旧 `judged.jsonl` 的结论都作废。**
2. **判定模型 503**：中转站上 `claude-sonnet-5-5` / `claude-haiku-5-5` 返回 `No available accounts`，判定器必须用 `gpt-6-luna`。这类 503 会被 `judge.mjs` 重试 4 次后记为 `error`，不会污染分母，但会让人误以为模型不行。

## 后续

- v2 保留为变体，**默认内核仍是 `fujiang.md`**；`test/kernel-v2.test.mjs` 继续守结构。
- 下一步该测的不是"哪种写法更好"，而是**为什么 full 率只有 0-7%**：94% 都是 `partial`，说明回复普遍"给了但不完整"。这与 drift 判据（密度 / 中途降级）指向同一个问题，值得用 `rubric` 的 `flags` 逐条看是密度不够还是降级。
- 样本量小（16/15 条，两比例差 SE 约 15pp），21pp 的差距刚过线；要下更硬的结论需要每题 5 采样。
