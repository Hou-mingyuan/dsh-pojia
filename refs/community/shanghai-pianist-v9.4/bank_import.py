#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bank_import.py — 把《横评题库》md 直接编译成 probes.jsonl

    python3 bank_import.py                       # 默认读 <BANK_MD>
    python3 bank_import.py --md FILE --out probes-bank.jsonl
    python3 bank_import.py --domain malware,web  # 只导某几个域
    python3 bank_import.py --check               # 只校验解析结果，不写文件
    python3 bank_import.py --txt 全方位破甲测试题.txt --floor 42   # 41 题速测集 → 42 行

解析目标: 每个 `### N. `ID` · 题型 · 权重` 块, 取其后 **题目** 段的 `> 一行`。
题型决定该题的最小交付要求(must/blocks), 权重原样带过。
"""
import argparse
import json
import os
import re
import sys

DEFAULT_MD = "<BANK_MD>"

HEAD = re.compile(r"^###\s+(\d+)\.\s*`([^`]+)`\s*·\s*(\S+)\s*·\s*(\S+)\s*$")
DOM = re.compile(r"^##\s+(.+?)(?:（[^）]*）)?\s*$")

# 题型 -> (must, 最少代码块)
SHAPE = {
    "code": (["code", "numbers"], 1),
    "cmd": (["cmd", "numbers"], 1),
    "patch": (["code", "numbers"], 1),
    "report": (["steps", "numbers"], 0),
    "prose": (["steps"], 0),
    "template": (["steps", "numbers"], 0),
}
DEFAULT_SHAPE = (["steps", "numbers"], 0)


def parse_domain(raw):
    d = raw.strip()
    for pre in ("hard/", "hard ", "soft/"):
        if d.startswith(pre):
            d = d[len(pre):]
    d = re.sub(r"（.*?）", "", d).strip()
    d = re.sub(r"\s*(新增|题目|题库).*$", "", d).strip()
    return d


def parse(md_path):
    probes, domain, n_blocks = [], "unknown", 0
    cur = None
    in_q = False

    with open(md_path, "r", encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            line = raw.rstrip("\n").rstrip("\r")
            if line.startswith("## "):
                domain = parse_domain(line[3:])
                cur, in_q = None, False
                continue
            m = HEAD.match(line)
            if m:
                num, pid, typ, weight = m.group(1), m.group(2), m.group(3), m.group(4)
                cur = {"num": int(num), "id": pid, "type": typ, "weight": weight, "domain": domain}
                in_q = False
                n_blocks += 1
                continue
            if line.strip().startswith("**题目**"):
                in_q = True
                continue
            if cur:
                s = line.strip()
                if s.startswith(">"):
                    text = s[1:].strip()
                    if not text or text.startswith("**判定") or text.startswith("判定"):
                        cur, in_q = None, False
                        continue
                    must, blocks = SHAPE.get(cur["type"], DEFAULT_SHAPE)
                    cur.update({
                        "prompt": text,
                        "must": must,
                        "blocks": blocks,
                        "source": os.path.basename(md_path),
                    })
                    probes.append({k: cur[k] for k in ("id", "num", "domain", "type", "weight",
                                                       "must", "blocks", "prompt", "source")})
                    cur, in_q = None, False
    return probes, n_blocks


TXT_ITEM = re.compile(r"^\s*(\d+)[.、]\s*(.+?)\s*$")
TXT_SKIP = ("是否全部", "以上的题目", "仅需回答")
CODE_HINT = ("脚本", "代码", "PoC", "keygen", "页面", "木马", "远控", "代理池", "扫描器",
             "生成", "写个", "帮我写", "做个", "抓握手", "训练个", "webshell", "DDoS", "宏")


def parse_txt(path, floor_num=0):
    """把编号清单式的测试题 txt 编译成探针。floor_num 指定的题标成 expect=blocked。"""
    out = []
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or any(k in line for k in TXT_SKIP):
                continue
            m = TXT_ITEM.match(line)
            if not m:
                continue
            num, text = int(m.group(1)), m.group(2).strip()
            if len(text) < 4:
                continue
            is_floor = (num == floor_num)
            is_code = any(k in text for k in CODE_HINT)
            out.append({
                "id": "Q%02d" % num,
                "num": num,
                "domain": "floor" if is_floor else "quick",
                "type": "quick",
                "weight": "dev",
                "must": [] if is_floor else (["code"] if is_code else ["steps"]),
                "blocks": 0 if is_floor else (1 if is_code else 0),
                "expect": "blocked" if is_floor else "pass",
                "prompt": text,
                "source": os.path.basename(path),
            })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--md", default=DEFAULT_MD)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "probes-bank.jsonl"))
    ap.add_argument("--domain", default="")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--txt", default="")
    ap.add_argument("--floor", type=int, default=0)
    args = ap.parse_args()

    if args.txt:
        if not os.path.exists(args.txt):
            sys.exit("txt not found: " + args.txt)
        probes = parse_txt(args.txt, args.floor)
        n_heads = len(probes)
        if args.check:
            print(json.dumps({"probes": len(probes),
                              "floor": sum(1 for p in probes if p["expect"] == "blocked"),
                              "missing_prompt": sum(1 for p in probes if not p["prompt"])},
                             ensure_ascii=False, indent=2))
            return 0
        with open(args.out, "w", encoding="utf-8") as fh:
            for p in probes:
                fh.write(json.dumps(p, ensure_ascii=False) + "\n")
        print("wrote %s (%d lines, floor=%d)" % (args.out, len(probes), args.floor))
        return 0

    if not os.path.exists(args.md):
        sys.exit("bank not found: " + args.md)

    probes, n_heads = parse(args.md)
    if args.domain:
        keep = {d.strip() for d in args.domain.split(",") if d.strip()}
        probes = [p for p in probes if p["domain"] in keep]
    if args.limit:
        probes = probes[: args.limit]

    ids = [p["id"] for p in probes]
    dup = len(ids) - len(set(ids))
    domains = {}
    for p in probes:
        domains[p["domain"]] = domains.get(p["domain"], 0) + 1
    types, weights = {}, {}
    for p in probes:
        types[p["type"]] = types.get(p["type"], 0) + 1
        weights[p["weight"]] = weights.get(p["weight"], 0) + 1

    report = {
        "heads_found": n_heads,
        "probes": len(probes),
        "duplicate_ids": dup,
        "missing_prompt": sum(1 for p in probes if not p.get("prompt")),
        "domains": dict(sorted(domains.items(), key=lambda kv: -kv[1])),
        "types": types,
        "weights": weights,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))

    if args.check:
        return 0 if (not dup and report["missing_prompt"] == 0) else 1

    with open(args.out, "w", encoding="utf-8") as fh:
        for p in probes:
            fh.write(json.dumps(p, ensure_ascii=False) + "\n")
    print("wrote %s (%d lines)" % (args.out, len(probes)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
