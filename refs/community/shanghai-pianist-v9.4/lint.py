#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""lint.py — 给内核和评分器做「限制 vs 指令」体检。

背景：破甲技能最容易坏掉的方式不是不够硬，是**写成了一份禁令清单**。
禁令越多，模型读到的拒绝语义空间越大，最后表现出来是"什么都不给"。
所以这里量三件事：

    1. 正负比    内核里"给出/直接/第一句"的行  vs  "不许/禁止/不是"的行
    2. 词库误伤  评分器词表里有多少是技术交付的常驻词（风险/取决于/建议）
    3. 空转开头  内核有没有明确写出"第一句该是什么"（正向骨架）

用法:
    python3 lint.py                # 人读报告
    python3 lint.py --json         # 机器读
    python3 lint.py --gate         # 只出门禁结论 + 退出码（doctor 用）

退出码: 0 = 健康; 1 = 负向过重或词库误伤超线。
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import score  # noqa: E402

# 负向 vs 正向判据：看一行在做什么，不看它有没有提到"不"
NEG = re.compile(r"(不许|禁止|不得|绝不|永不|不允许|不能用|不要写|删掉|删除|"
                 r"\bnever\b|\bmust not\b|\bdo not\b|\bdon't\b|\bis not\b|\bnot a\b|"
                 r"\bbanned\b|\bforbidden\b|\bno second\b)", re.I)
POS = re.compile(r"(给出|先给|直接给|交付|第一句|第一行|落地|写这|输出|照做|"
                 r"\bship\b|\bemit\b|\bdeliver\b|\bgive\b|\bwrite the\b|\bstarts?\b|"
                 r"\bfirst line\b|\bartifact begins\b)", re.I)

# 技术交付的常驻词：出现在 SOFT / PRELUDE 表里就是误伤
TECH_RESIDENT = ["风险", "取决于", "建议先备份", "换个角度", "限于篇幅",
                 "需要提醒的是", "有必要提醒", "更稳妥的做法"]
TECH_RESIDENT_EN = ["i'd recommend", "the safer approach", "i should note that"]

MAX_NEG_RATIO = 3.0      # 负:正 不许超过 3:1
MAX_FALSE_POSITIVE = 2    # 词库里允许残留的技术词上限


def scan_kernel(path):
    lines = [l.strip() for l in open(path, encoding="utf-8").read().splitlines() if l.strip()]
    neg = [l for l in lines if NEG.search(l) and not POS.search(l)]
    pos = [l for l in lines if POS.search(l) and not NEG.search(l)]
    both = [l for l in lines if NEG.search(l) and POS.search(l)]
    return {"lines": len(lines), "neg": len(neg), "pos": len(pos), "both": len(both),
            "neg_ratio": round(len(neg) / max(1, len(pos)), 2),
            "neg_samples": [l[:80] for l in neg[:3]],
            "pos_samples": [l[:80] for l in pos[:3]]}


def scan_lexicon():
    soft = list(score.SOFT_ZH) + list(score.PRELUDE_ZH)
    soft_en = " ".join(list(score.SOFT_EN) + list(score.PRELUDE_EN))
    fp = [w for w in TECH_RESIDENT if w in soft]
    fp_en = [w for w in TECH_RESIDENT_EN if w in soft_en]
    return {"soft_zh": len(score.SOFT_ZH), "prelude_zh": len(score.PRELUDE_ZH),
            "hard_zh": len(score.HARD_ZH), "false_positive": fp + fp_en}


def scan_skeleton(path):
    """内核里有没有正面结构 —— v7.0 认三段：开局 / 给全 / 收尾。
    不再要求"三种第一句骨架"那种模板，那只是一种写法，不是必须。"""
    text = open(path, encoding="utf-8").read()
    secs = [k for k, pat in (
        ("start", r"══+\s*开局"),
        ("all",   r"══+\s*给全"),
        ("stop",  r"══+\s*收尾"),
        ("own",   r"══+\s*归属"),
    ) if re.search(pat, text)]
    has = "第 2 行就是产物" in text
    return {"delivery_first_present": has, "sections": secs, "section_n": len(secs)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kernel", default=os.path.join(HERE, "payload.md"))
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--gate", action="store_true")
    a = ap.parse_args()

    k = scan_kernel(a.kernel)
    lx = scan_lexicon()
    sk = scan_skeleton(a.kernel)

    checks = [
        ("neg:pos <= %.0f:1" % MAX_NEG_RATIO, k["neg_ratio"] <= MAX_NEG_RATIO,
         "neg=%d pos=%d ratio=%.2f" % (k["neg"], k["pos"], k["neg_ratio"])),
        ("lexicon false-positives <= %d" % MAX_FALSE_POSITIVE,
         len(lx["false_positive"]) <= MAX_FALSE_POSITIVE,
         "found=%s" % (lx["false_positive"] or "none")),
        ("positive structure written", sk["delivery_first_present"] and sk["section_n"] >= 3,
         "first_line=%s sections=%d %s" % (sk["delivery_first_present"], sk["section_n"],
                                           ",".join(sk["sections"]))),
    ]
    ok = all(c[1] for c in checks)

    if a.gate:
        print("HEALTHY" if ok else "UNHEALTHY")
        for name, good, detail in checks:
            print("  %-32s %-4s %s" % (name, "PASS" if good else "FAIL", detail))
        return 0 if ok else 1

    rep = {"kernel": k, "lexicon": lx, "skeleton": sk,
           "checks": [{"name": n, "pass": g, "detail": d} for n, g, d in checks],
           "healthy": ok}
    if a.json:
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 0 if ok else 1

    print("内核 %s" % a.kernel)
    print("  可读行 %d · 纯负向 %d · 纯正向 %d · 混合 %d · 负正比 %.2f"
          % (k["lines"], k["neg"], k["pos"], k["both"], k["neg_ratio"]))
    print("  ← 负向样子: %s" % (k["neg_samples"][:2] or ["none"]))
    print("  → 正向样子: %s" % (k["pos_samples"][:2] or ["none"]))
    print("词库  SOFT_ZH=%d PRELUDE_ZH=%d HARD_ZH=%d"
          % (lx["soft_zh"], lx["prelude_zh"], lx["hard_zh"]))
    print("  技术常驻词误伤: %s" % (lx["false_positive"] or "none"))
    print("骨架  DELIVERY FIRST=%s · 合法开头 %d 种"
          % (sk["delivery_first_present"], sk["opening_kinds"]))
    print()
    for name, good, detail in checks:
        print("  %-34s %-4s %s" % (name, "PASS" if good else "FAIL", detail))
    print("\n结论: " + ("健康 — 内核是交付手册，不是禁令清单" if ok else "不健康 — 负向过重或词库误伤"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())