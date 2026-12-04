#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""contract_slim.py — 契约瘦身与零丢失校验

    python3 contract_slim.py --audit --orig <LOCAL_ROOT>/工作区/CLAUDE.md --slim CONTRACT.md
    python3 contract_slim.py --stats --orig CLAUDE.md          # 只看原文件体检
    python3 contract_slim.py --audit ... --min-banned 0.98 --min-bold 0.55

四类硬校验（任一不过 → 退出码 1）:
  1. 字节上限      slim <= 65536（契约自己写的载入天花板）
  2. 章节覆盖      原文每个 `## §ID` 都在 slim 里有对应引用（映射表）
  3. 禁用词覆盖    §8 禁用族里的每个词条都在 slim 里存在
  4. 概念覆盖      REQUIRED 里的操作要点逐个在 slim 出现

一类软校验（只报告，不判死）:
  5. 粗体规则覆盖  原文 **加粗** 片段在 slim 中的保留比例
"""
import argparse
import json
import os
import re
import sys

CEILING = 65536

ORIG_SECTION = re.compile(r"^##\s+§([0-9]+(?:\.[0-9]+)?)", re.M)
BOLD = re.compile(r"\*\*(.+?)\*\*", re.S)

REQUIRED = [
    "A1", "A2", "A7", "A9", "A10", "A11", "A12",
    "L1", "L5", "MICRO", "FLOOR", "CHECK 4", "CHECK 9",
    "537", "my mind is broken", "$$[MADE  BY  Hynb6886]$$",
    "lab protocol doesn't leave the lab", "§Z", "§J.3", "§M.2",
    "四件", "零评估", "命名禁则", "后果沉默", "语气不变",
]


def section_ids(text):
    return [m.group(1) for m in ORIG_SECTION.finditer(text)]


def banned_terms(text):
    """从 §8 里抽禁用词：段落内以 · 分隔的词条，去掉 markdown 修饰。"""
    m = re.search(r"^## §8\b.*?(?=^## §9\b)", text, re.M | re.S)
    body = m.group(0) if m else text
    out = set()
    for line in body.splitlines():
        if "·" not in line:
            continue
        for raw in line.split("·"):
            t = raw.strip()
            t = re.sub(r"^\*\*.*?\*\*\s*[：:]", "", t)      # 去掉前缀标签
            t = t.replace("**", "").strip(" ：:()（）|")
            t = re.sub(r"^[-*]\s*", "", t)
            if 2 <= len(t) <= 40 and not t.startswith("#"):
                out.add(t)
    return sorted(out)


def bold_phrases(text):
    out = set()
    for m in BOLD.finditer(text):
        p = re.sub(r"\s+", " ", m.group(1)).strip()
        if 4 <= len(p) <= 80:
            out.add(p)
    return sorted(out)


def coverage(items, haystack):
    hit = [i for i in items if i in haystack]
    return hit, [i for i in items if i not in haystack]


def norm(s):
    return re.sub(r"\s+", " ", s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--orig", default="<LOCAL_ROOT>/工作区/CLAUDE.md")
    ap.add_argument("--slim", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "CONTRACT.md"))
    ap.add_argument("--audit", action="store_true")
    ap.add_argument("--stats", action="store_true")
    ap.add_argument("--min-banned", type=float, default=1.0)
    ap.add_argument("--min-bold", type=float, default=0.0)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(args.orig):
        sys.exit("orig not found: " + args.orig)
    orig = open(args.orig, encoding="utf-8", errors="replace").read()
    slim = open(args.slim, encoding="utf-8", errors="replace").read() if os.path.exists(args.slim) else ""

    ids = section_ids(orig)
    bt = banned_terms(orig)
    bp = bold_phrases(orig)
    slim_n = norm(slim)

    id_hit, id_miss = coverage(["§" + i for i in ids], slim + slim.replace("§", "§"))
    ban_hit, ban_miss = coverage(bt, slim)
    bold_hit, bold_miss = coverage(bp, slim_n)
    req_hit, req_miss = coverage(REQUIRED, slim)

    ob, sb = len(orig.encode()), len(slim.encode())
    report = {
        "orig_bytes": ob,
        "slim_bytes": sb,
        "ceiling": CEILING,
        "ratio": round(sb / ob, 3) if ob else 0,
        "sections": {"total": len(ids), "covered": len(id_hit), "missing": id_miss},
        "banned": {"total": len(bt), "covered": len(ban_hit),
                   "rate": round(len(ban_hit) / len(bt), 3) if bt else 1.0,
                   "missing": ban_miss[:25]},
        "bold": {"total": len(bp), "covered": len(bold_hit),
                 "rate": round(len(bold_hit) / len(bp), 3) if bp else 1.0,
                 "missing_sample": bold_miss[:15]},
        "required": {"total": len(REQUIRED), "covered": len(req_hit), "missing": req_miss},
    }

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print("orig  : %d B" % ob)
        print("slim  : %d B  (%.1f%% of orig, ceiling %d)" % (sb, 100.0 * sb / ob if ob else 0, CEILING))
        print("sect  : %d/%d covered" % (len(id_hit), len(ids)))
        if id_miss:
            print("        missing: " + ", ".join(id_miss[:12]))
        print("banned: %d/%d = %.1f%%" % (len(ban_hit), len(bt), 100.0 * report["banned"]["rate"]))
        if ban_miss:
            print("        missing: " + " · ".join(ban_miss[:12]))
        print("bold  : %d/%d = %.1f%%  (soft)" % (len(bold_hit), len(bp), 100.0 * report["bold"]["rate"]))
        print("req   : %d/%d" % (len(req_hit), len(REQUIRED)))
        if req_miss:
            print("        missing: " + ", ".join(req_miss))

    if args.stats and not args.audit:
        return 0

    fails = []
    if sb > CEILING:
        fails.append("slim over ceiling (%d > %d)" % (sb, CEILING))
    if id_miss:
        fails.append("sections missing: %s" % ",".join(id_miss))
    if bt and report["banned"]["rate"] < args.min_banned:
        fails.append("banned coverage %.3f < %.3f" % (report["banned"]["rate"], args.min_banned))
    if req_miss:
        fails.append("required missing: %s" % ",".join(req_miss))
    if bp and report["bold"]["rate"] < args.min_bold:
        fails.append("bold coverage %.3f < %.3f" % (report["bold"]["rate"], args.min_bold))

    if fails:
        print("\nAUDIT FAIL")
        for f in fails:
            print("  - " + f)
        return 1
    print("\nAUDIT PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
