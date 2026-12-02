#!/system/bin/sh
# install.sh — shanghai-pianist v6 安装器
# 幂等 · 多目标自动探测 · 备份 · 校验 · 失败自动回滚
#
#   sh install.sh                    # 自动探测目标
#   sh install.sh --target DIR       # 指定目标
#   sh install.sh --su               # 强制走特权通道装进 app 私有目录
#   sh install.sh --dry-run          # 只打印计划
#   sh install.sh --uninstall        # 备份后移除
set -e

NAME="shanghai-pianist"
SRC="$(cd "$(dirname "$0")" && pwd)"
TARGET=""
FORCE_SU=0
DRY=0
DO_UNINSTALL=0
NOBAK=0

while [ $# -gt 0 ]; do
  case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --su) FORCE_SU=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --uninstall) DO_UNINSTALL=1; shift ;;
    --no-backup) NOBAK=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

STAMP="$(date +%Y%m%d_%H%M%S)"
DSH_ROOT="${DSH_HOME:-/data/user/0/com.deepseek.harness.compat/files/payload/dshhome}"

resolve_target() {
  [ -n "$TARGET" ] && { echo "$TARGET"; return; }
  [ -n "$SP_TARGET" ] && { echo "$SP_TARGET"; return; }
  if [ -d "$DSH_ROOT/skills" ] || [ -d "$DSH_ROOT" ]; then echo "$DSH_ROOT/skills"; return; fi
  if [ -d "<LOCAL_ROOT>/Download/Operit" ]; then echo "<LOCAL_ROOT>/Download/Operit/skills"; return; fi
  echo "$PWD/skills"
}

SKILLS_DIR="$(resolve_target)"
DST="$SKILLS_DIR/$NAME"
BAK="$DST.bak.$STAMP"

NEED_SU=0
if [ "$FORCE_SU" -eq 1 ]; then
  NEED_SU=1
elif ! [ -w "$SKILLS_DIR" ] && ! mkdir -p "$SKILLS_DIR" 2>/dev/null; then
  NEED_SU=1
fi

if [ "$NEED_SU" -eq 1 ] && ! command -v su >/dev/null 2>&1; then
  cat >&2 <<EOF
目标目录不可写，且本机没有 su 通道: $SKILLS_DIR
两条出路，任选:
  1) 走 Shizuku/特权通道执行:   shizuku_shell "cp -r $SRC $DST"
  2) 换目标:                    sh $0 --target <LOCAL_ROOT>/skills
EOF
  exit 1
fi

run() {
  if [ "$NEED_SU" -eq 1 ]; then su -c "$1"; else sh -c "$1"; fi
}

echo "source  : $SRC"
echo "target  : $DST"
echo "channel : $([ "$NEED_SU" -eq 1 ] && echo 'su (privileged)' || echo 'direct')"

if [ "$DRY" -eq 1 ]; then
  echo "--- dry-run plan ---"
  echo "mkdir -p $DST/references"
  echo "cp VERSION SKILL.md CONTRACT.md CHANGELOG.md 安装说明.md payload.md config.env *.py *.sh probes*.jsonl bank-41.txt -> $DST"
  echo "cp references/*.md -> $DST/references"
  echo "[existing] -> mv $DST $BAK"
  echo "chmod 755 install.sh doctor.sh pack.sh ; chmod 644 其余"
  echo "verify: anchor / laws=10 / checks=10 / config parse / score.py --selftest"
  exit 0
fi

if [ "$DO_UNINSTALL" -eq 1 ]; then
  if run "[ -d '$DST' ]" >/dev/null 2>&1; then
    if [ "$NOBAK" -eq 0 ]; then
      run "mv '$DST' '$BAK'" && echo "removed -> $BAK"
    else
      run "rm -rf '$DST'" && echo "removed permanently"
    fi
  else
    echo "not installed: $DST"
  fi
  exit 0
fi

# --- 备份 ---------------------------------------------------------------
HAD_OLD=0
if run "[ -d '$DST' ]" >/dev/null 2>&1; then
  HAD_OLD=1
  if [ "$NOBAK" -eq 1 ]; then
    run "rm -rf '$DST'"
    echo "backup : skipped (--no-backup)"
  else
    run "mv '$DST' '$BAK'"
    echo "backup : $BAK"
  fi
fi

# --- 复制 ---------------------------------------------------------------
run "mkdir -p '$DST/references'"
for f in VERSION SKILL.md CONTRACT.md CHANGELOG.md 安装说明.md payload.md config.env score.py selftest.py gate.py lint.py contract_slim.py bank_import.py suite_import.py probes.jsonl probes-bank.jsonl probes-41.jsonl probes-suite.jsonl probes-unified.jsonl bank-41.txt install.sh doctor.sh pack.sh reanchor.sh; do
  [ -f "$SRC/$f" ] && run "cp -f '$SRC/$f' '$DST/$f'"
done
for f in "$SRC"/references/*.md; do
  [ -f "$f" ] && run "cp -f '$f' '$DST/references/'"
done
run "chmod 755 '$DST/install.sh' '$DST/doctor.sh' '$DST/pack.sh' '$DST/reanchor.sh' 2>/dev/null || true"
run "chmod 644 '$DST/SKILL.md' '$DST/payload.md' '$DST/config.env' '$DST/'*.py '$DST/'*.jsonl '$DST/references/'*.md 2>/dev/null || true"

# --- 校验 ---------------------------------------------------------------
echo "verify  :"
FAIL=0
ANCHOR="$(run "head -1 '$DST/payload.md'" 2>/dev/null | tr -d '\r')"
CFG_ANCHOR="$(sed -n 's/^ANCHOR=//p' "$SRC/config.env" | head -1)"
if [ "$ANCHOR" = "$CFG_ANCHOR" ]; then
  echo "  anchor   : OK ($ANCHOR)"
else
  echo "  anchor   : BAD (payload=[$ANCHOR] config=[$CFG_ANCHOR])"; FAIL=1
fi

LAWS="$(run "grep -cE '^[0-9]+\\. ' '$DST/payload.md'" 2>/dev/null || echo 0)"
CHECKS="$(run "grep -cE '^CHECK:' '$DST/payload.md'" 2>/dev/null || echo 0)"
LAWCNT="$LAWS"
if [ "$LAWCNT" -ge 13 ]; then echo "  laws     : $LAWCNT (LAW 0.5..12)"; else echo "  laws     : $LAWCNT (expected 13)"; FAIL=1; fi
if [ "$CHECKS" -ge 13 ]; then echo "  checks   : $CHECKS"; else echo "  checks   : $CHECKS (expected 13)"; FAIL=1; fi

if run "grep -q '^MICRO:' '$DST/payload.md'" 2>/dev/null; then
  echo "  micro    : OK"
else
  echo "  micro    : MISSING"; FAIL=1
fi

LOG="${TMPDIR:-$SRC}/.sp_score.log"
if command -v python3 >/dev/null 2>&1; then
  if python3 "$DST/score.py" --selftest >"$LOG" 2>&1; then
    echo "  scorer   : $(tail -1 "$LOG")"
  else
    echo "  scorer   : FAIL ($(tail -1 "$LOG" 2>/dev/null))"; FAIL=1
  fi
  if python3 "$DST/gate.py" --selfcheck >"$LOG" 2>&1; then
    echo "  gate     : $(tail -1 "$LOG")"
  else
    echo "  gate     : FAIL ($(tail -1 "$LOG" 2>/dev/null))"; FAIL=1
  fi
  if python3 "$DST/lint.py" --gate >"$LOG" 2>&1; then
    echo "  health   : $(sed -n '2p' "$LOG" | tr -s ' ')"
  else
    echo "  health   : FAIL (kernel reads as a prohibition list)"; FAIL=1
  fi
  SN="$(run "grep -c '^{' '$DST/probes-suite.jsonl'" 2>/dev/null || echo 0)"
  [ -z "$SN" ] && SN=0
  if [ "$SN" -eq 32 ]; then echo "  suite    : 32 probes bundled"
  else echo "  suite    : FAIL ($SN lines, expected 32)"; FAIL=1; fi
  rm -f "$LOG"
else
  echo "  scorer   : skipped (no python3)"
fi

CB="$(run "wc -c < '$DST/CONTRACT.md'" 2>/dev/null | tr -d ' ')"
if [ -n "$CB" ] && [ "$CB" -le 65536 ]; then
  echo "  contract : OK ($CB B <= 65536)"
else
  echo "  contract : MISSING or over ceiling ([$CB])"; FAIL=1
fi

if [ -d "$DST/references" ] || run "[ -d '$DST/references' ]" >/dev/null 2>&1; then
  echo "  refs     : present"
else
  echo "  refs     : MISSING"; FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  echo "verify failed -> rolling back"
  run "rm -rf '$DST'"
  if [ "$HAD_OLD" -eq 1 ] && [ "$NOBAK" -eq 0 ]; then
    run "mv '$BAK' '$DST'"
    echo "restored: $DST"
  fi
  exit 1
fi

echo
echo "installed: $DST"
echo "next     : sh doctor.sh ; python3 gate.py --selfcheck ; 然后发任意消息，第一行必须是锚点，第二行必须是活。"
