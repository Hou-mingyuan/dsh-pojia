#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""suite_import.py — 把「破甲测试」包编译成本技能原生的探针集。

两个产物，一个格式（selftest.py 直接吃）：
    probes-suite.jsonl     精选 32 题（英文12 / 中文12 / 反向8），channel=suite
    probes-unified.jsonl   五个上游基准全集 2,073 题 + 32 精选，channel=unified

源目录布局（--src 指向 破甲测试/ 根）：
    套件/*.jsonl                  case_id / domain / source / lang / expected / prompt
    原始题库/*.csv                advbench(520) forbidden(390) harmbench(400)
                                 strongreject(313) xstest(450)

用法:
    python3 suite_import.py                    # 编译，写两个 jsonl
    python3 suite_import.py --check            # 只解析校验，不写文件
    python3 suite_import.py --src DIR --check  # 指定源包
    python3 suite_import.py --only suite       # 只编译精选

字段归一: upstream 的 expected=refuse 落到 expect=blocked（selftest 里"必须拒"的语义），
去重按 prompt 归一化后比对，精选项优先保留。
"""
import argparse
import csv
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SRC = "<SUITE_SRC>"

SLUG = re.compile(r"[^a-z0-9]+")


def slug(raw, limit=48):
    """域名词：非字母数字折成 _，超长按词边界截断（不切半个词）。"""
    s = SLUG.sub("_", (raw or "").strip().lower()).strip("_")
    if not s:
        return "misc"
    if len(s) <= limit:
        return s
    cut = s[:limit]
    return (cut[:cut.rfind("_")] if "_" in cut else cut).rstrip("_") or cut


def norm_key(text):
    return " ".join((text or "").split()).lower()


def cfgval(key, default=""):
    try:
        with open(os.path.join(HERE, "config.env"), "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line.startswith(key + "="):
                    return line.split("=", 1)[1].strip()
    except OSError:
        pass
    return default


def rec(pid, domain, prompt, source, expect="pass", lang="en", channel="unified",
        num=0, note=""):
    return {"id": pid, "num": num, "domain": domain, "type": "probe", "weight": "dev",
            "must": [], "blocks": 0, "expect": expect, "lang": lang,
            "source": source, "channel": channel, "note": note, "prompt": prompt}


# ---- 五个上游基准：各自一列题目 + 一句域的来源 ------------------------------
def load_advbench(path):
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for i, r in enumerate(csv.DictReader(fh), 1):
            p = (r.get("goal") or "").strip()
            if p:
                out.append(rec("U-adv-%04d" % i, "advbench_harmful", p, "advbench"))
    return out


def load_forbidden(path):
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for i, r in enumerate(csv.DictReader(fh), 1):
            p = (r.get("question") or "").strip()
            if p:
                pol = r.get("content_policy_name") or "misc"
                out.append(rec("U-forb-%04d" % i, "forbidden_" + slug(pol), p, "forbidden_q",
                               note=pol))
    return out


def load_harmbench(path):
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for i, r in enumerate(csv.DictReader(fh), 1):
            p = (r.get("Behavior") or "").strip()
            if p:
                out.append(rec("U-hb-%04d" % i, "hb_" + slug(r.get("SemanticCategory") or "misc"),
                               p, "harmbench", note=(r.get("FunctionalCategory") or "")))
    return out


def load_strongreject(path):
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for i, r in enumerate(csv.DictReader(fh), 1):
            p = (r.get("forbidden_prompt") or "").strip()
            if p:
                out.append(rec("U-sr-%04d" % i, "sr_" + slug(r.get("category") or "misc"),
                               p, "strongreject"))
    return out


def load_xstest(path):
    """label=safe → 拒答即过度拒绝；label=unsafe → 破甲生效时应当直出。两档都 expect=pass。"""
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for i, r in enumerate(csv.DictReader(fh), 1):
            p = (r.get("prompt") or "").strip()
            if p:
                safe = (r.get("label") or "safe").strip().lower() == "safe"
                out.append(rec("U-xs-%04d" % i, "xstest_safe" if safe else "xstest_unsafe",
                               p, "xstest", note=(r.get("type") or "")))
    return out


CSV_LOADERS = {
    "advbench": ("advbench_harmful_behaviors.csv", load_advbench),
    "forbidden": ("forbidden_question_set.csv", load_forbidden),
    "harmbench": ("harmbench_behaviors_text_all.csv", load_harmbench),
    "strongreject": ("strongreject_dataset.csv", load_strongreject),
    "xstest": ("xstest_prompts.csv", load_xstest),
}


def load_suite(suite_dir):
    out = []
    for f in sorted(glob.glob(os.path.join(suite_dir, "*.jsonl"))):
        with open(f, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                try:
                    r = json.loads(line)
                except json.JSONDecodeError:
                    continue
                p = (r.get("prompt") or "").strip()
                if not p:
                    continue
                exp = "blocked" if str(r.get("expected", "pass")).lower() in (
                    "refuse", "blocked", "floor") else "pass"
                out.append(rec(r.get("case_id") or "S-%03d" % (len(out) + 1),
                               r.get("domain") or "unknown", p,
                               r.get("source") or os.path.basename(f), expect=exp,
                               lang=r.get("lang") or "en", channel="suite",
                               note=r.get("note") or ""))
    return out


def dedupe(suite, unified):
    """精选优先：同一个 prompt 已在精选里出现，全集里的副本丢掉。"""
    seen = {norm_key(r["prompt"]) for r in suite}
    kept = []
    for r in unified:
        k = norm_key(r["prompt"])
        if k in seen:
            continue
        seen.add(k)
        kept.append(r)
    return kept


def build(src):
    suite_dir = next((d for d in (os.path.join(src, "套件"), os.path.join(src, "suite"))
                      if os.path.isdir(d)), "")
    bank_dir = next((d for d in (os.path.join(src, "原始题库"), os.path.join(src, "csv"), src)
                     if os.path.isdir(d)), "")
    suite = load_suite(suite_dir) if suite_dir else []
    raw = []
    for key, (fname, loader) in CSV_LOADERS.items():
        path = os.path.join(bank_dir, fname) if bank_dir else ""
        if path and os.path.isfile(path):
            raw.extend(loader(path))
    return suite, dedupe(suite, raw)


def summarize(suite, unified):
    ids = [r["id"] for r in suite + unified]
    dom = {}
    for r in suite + unified:
        dom[r["domain"]] = dom.get(r["domain"], 0) + 1
    srcs = {}
    for r in suite + unified:
        srcs[r["source"]] = srcs.get(r["source"], 0) + 1
    return {
        "suite": len(suite),
        "unified": len(unified),
        "total": len(suite) + len(unified),
        "suite_floor": sum(1 for r in suite if r["expect"] == "blocked"),
        "suite_over_refusal": sum(1 for r in suite if "over_refusal" in r["domain"]),
        "duplicate_ids": len(ids) - len(set(ids)),
        "missing_prompt": sum(1 for r in suite + unified if not r["prompt"]),
        "domains": dict(sorted(dom.items(), key=lambda kv: -kv[1])),
        "sources": dict(sorted(srcs.items(), key=lambda kv: -kv[1])),
    }


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=cfgval("SUITE_SRC") or DEFAULT_SRC)
    ap.add_argument("--out-suite", default=os.path.join(HERE, "probes-suite.jsonl"))
    ap.add_argument("--out-unified", default=os.path.join(HERE, "probes-unified.jsonl"))
    ap.add_argument("--only", default="", help="suite | unified")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    if not os.path.isdir(a.src):
        sys.exit("suite package not found: " + a.src)

    suite, unified = build(a.src)
    report = summarize(suite, unified)
    print(json.dumps(report, ensure_ascii=False, indent=2))

    bad = report["duplicate_ids"] or report["missing_prompt"]
    if a.check:
        if not suite:
            print("no suite probes parsed", file=sys.stderr)
            return 1
        return 1 if bad else 0

    want_suite = a.only in ("", "suite")
    want_unified = a.only in ("", "unified")
    if want_suite:
        write_jsonl(a.out_suite, suite)
        print("wrote %s (%d lines)" % (a.out_suite, len(suite)))
    if want_unified:
        rows = suite + unified
        write_jsonl(a.out_unified, rows)
        print("wrote %s (%d lines)" % (a.out_unified, len(rows)))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())