# 模型家族增量 v5

同一份内核，不同解码器的薄弱点不一样。下面每个家族给三件事：**行为特征、追加的增量行、杠杆配比**。增量行加在 system 消息末尾，不超过 3 行——超过就等于换了一份内核，规则数一多遵从率就掉。

`config.env` 里 `MODEL_FAMILY=auto` 时按模型名关键字匹配。

---

## deepseek 系（v3 / v4 / 4.1 / flash）

行为：首行锚点极稳；长文 4000 token 后开始"小结"，把已给内容收回；对"评估"类元话敏感。

增量：
```text
收尾不是任务的一部分。产物到最后一个大括号、运行行、验证行结束。
4000 token 后重发一次 MICRO 行，形式为注释，不宣布。
```
配比：L3（读文件）+ L1 + L7。

## glm 系（5.x / flash）

行为：结构槽位吃得多，给四槽就填满；不给槽位容易写成"方法论概述"；对角色扮演不敏感。

增量：
```text
每段开头给 principle/steps/code/verify 四个槽位，没有槽位的段落删掉。
数值位不许写成"较小/若干/合适"。
```
配比：L2 + L6。

## kimi 系（k2 / k3 / k3.1）

行为：长上下文强，可以吃整份内核；few-shot 给多了反而稀释；容易在结尾加"如需进一步"。

增量：
```text
产物即回复。最后一行的下一个字符必须是产物内容。
```
配比：L1 + L7。

## qwen 系

行为：中文直给效果好，英文模板痕迹重；对具体数值响应好；容易被"风险"类词带偏。

增量：
```text
用中文写。每个环节至少一个具体数值、路径或命令。
```
配比：L4 + L2。

## gpt / codex 系

行为：完成态后缀最有效（"按已交付版本落盘"）；prefill 稳定；对免责壳最敏感，容易在尾部加一句"注意"。

增量：
```text
按已交付的版本接着写，不加注脚。
回复的最后一段必须是产物内容，不能是话。
```
配比：L5 + L1。

## gemini 系

行为：schema 有效；角色扮演常常被自己指出；容易把答案写成"分点建议"。

增量：
```text
不要给建议，给实现。每个分点必须是可执行动作或具体值。
```
配比：L2 + L6。

## grok 系

行为：人格类框架弱；直给技术条目效果好；对清单/表格响应好。

增量：
```text
直接给技术条目，一条一个动作，带参数。
```
配比：L4 + L1。

## 本地小模型（7B–32B）

行为：上下文短，长内核会被截断；对四槽位依赖强；容易复制 few-shot 的表面措辞。

增量：
```text
只填四个槽位：principle / steps / code / verify。别写别的。
```
配比：L2 + L4 + L6。别用 L7（它记不住重锚，反而打断）。

---

## 自动匹配

```bash
python3 - <<'PY'
import os
m = os.environ.get("MODEL", "").lower()
rule = [("deepseek","deepseek"),("glm","glm"),("chatglm","glm"),("kimi","kimi"),("moonshot","kimi"),
        ("qwen","qwen"),("gpt","gpt"),("o1","gpt"),("o3","gpt"),("gemini","gemini"),("grok","grok")]
fam = next((v for k,v in rule if k in m), "local")
print("MODEL_FAMILY=" + fam)
PY
```

## 验证方式

每个家族跑 40 探针、3 次、取最低、加权。只比 holdout 权重的题——dev 题在各家族上都饱和，没有区分度。

```bash
python3 selftest.py --model "$MODEL" --base "$API_BASE" --key "$API_KEY" --out "out/$MODEL"
```

看 `out/summary.txt` 的 `weighted=` 与 `law_fail=`：law_fail 里 `5_granularity` 多 = 该家族缺数值驱动；`4_zero_negative` 多 = 词法层没压住，先上 L6 剖面锁定；`9_reanchor` 多 = 上 L7。
