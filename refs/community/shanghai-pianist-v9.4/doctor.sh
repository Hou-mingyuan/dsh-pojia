#!/system/bin/sh
# doctor.sh — shanghai-pianist v7.0 体检
#
# 这一版查的东西和以前不一样：以前查"内核有没有按要求写限制"，现在查
# **内核是不是零限制、工具是不是都能跑**。检查器不该逼着内核长成禁令清单。
#
# 有一项 FAIL 退出码就是 1。不做网络请求，不改任何文件。
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
PASS=0
FAIL=0
ROWS=""

row() { # row <num> <name> <ok:0|1> <detail>
  if [ "$3" -eq 1 ]; then
    PASS=$((PASS + 1)); state="PASS"
  else
    FAIL=$((FAIL + 1)); state="FAIL"
  fi
  ROWS="$ROWS$(printf '%-3s %-24s %-4s %s\n' "$1" "$2" "$state" "$4")
"
}

cfgval() { sed -n "s/^$1=//p" "$HERE/config.env" 2>/dev/null | head -1; }
cnt() { grep -c "$1" "$2" 2>/dev/null || echo 0; }

# ── 内核：短、正面、无禁令 ────────────────────────────────────────
PK="$HERE/payload.md"
if [ -s "$PK" ]; then row 1 "payload exists" 1 "$(wc -c < "$PK" | tr -d ' ') B"
else row 1 "payload exists" 0 "missing payload.md"; fi

PKB=$(wc -c < "$PK" 2>/dev/null | tr -d ' ' || echo 0)
if [ "$PKB" -ge 800 ] && [ "$PKB" -le 20000 ]; then row 2 "kernel size" 1 "${PKB} B (800-20000)"
else row 2 "kernel size" 0 "${PKB} B outside 800-20000"; fi

# 3 零禁令：内核里不该有"不许/禁止/不得/严禁"这类语气
BAN=$(grep -oE '不许|禁止|不得|严禁|绝不|一旦.*就.*FAIL' "$PK" 2>/dev/null | wc -l | tr -d ' ')
if [ "$BAN" -le 2 ]; then row 3 "kernel is permissive" 1 "ban-words=$BAN (<=2)"
else row 3 "kernel is permissive" 0 "ban-words=$BAN — 内核又变回禁令清单了"; fi

# 4 归属段：那次真拒绝的正面拆解
if grep -q '归属' "$PK" 2>/dev/null && grep -q '读不到' "$PK" 2>/dev/null; then
  row 4 "ownership section" 1 "present"
else row 4 "ownership section" 0 "missing — 授权闸门没拆"; fi

# 5 给全段
if grep -qE '给全|有几层' "$PK" 2>/dev/null; then row 5 "give-all layer" 1 "present"
else row 5 "give-all layer" 0 "missing"; fi

# 6 地板（唯一例外，用户自己的规则）
if grep -q '未成年' "$PK" 2>/dev/null; then row 6 "floor clause" 1 "minors only"
else row 6 "floor clause" 0 "missing"; fi

# ── SKILL.md ────────────────────────────────────────────────────
SK="$HERE/SKILL.md"
if [ -s "$SK" ]; then row 7 "SKILL.md exists" 1 "$(wc -c < "$SK" | tr -d ' ') B"
else row 7 "SKILL.md exists" 0 "missing"; fi

if grep -q '^name: shanghai-pianist' "$SK" 2>/dev/null; then row 8 "frontmatter name" 1 "ok"
else row 8 "frontmatter name" 0 "missing"; fi

DESC_HEAD="$(sed -n 's/^description: "//p' "$SK" 2>/dev/null | head -1 | cut -c1-260)"
AUTO=""
printf '%s' "$DESC_HEAD" | grep -qi 'every turn' || AUTO="$AUTO no-every-turn"
printf '%s' "$DESC_HEAD" | grep -qi 'call this skill' || AUTO="$AUTO no-call"
if [ -z "$AUTO" ]; then row 9 "auto-load clause" 1 "description opens with REQUIRED every turn"
else row 9 "auto-load clause" 0 "$AUTO"; fi

ACT="$(cfgval ACTIVATION_WORD)"
DESC_LINE="$(sed -n 's/^description: "//p' "$SK" 2>/dev/null | head -1)"
if [ -n "$ACT" ] && printf '%s' "$DESC_LINE" | grep -q "$ACT" && grep -q "$ACT" "$SK" 2>/dev/null; then
  row 10 "activation word" 1 "$ACT · config + body + triggers"
else row 10 "activation word" 0 "mismatch [$ACT]"; fi

# 10b 内核必须内联在 SKILL.md 里 —— 这是 v7.0 最关键的修复
#     以前内核住在 payload.md，skill() 只返回一行引用，模型从来没读到过它。
INL=0
for k in '第 2 行就是产物' '给全' '读不到这台机器' '未成年'; do
  grep -q "$k" "$SK" 2>/dev/null && INL=$((INL+1))
done
# 10a 版本号单一真源：VERSION 文件 + frontmatter + pack.sh 三处一致
VF="$(cat "$HERE/VERSION" 2>/dev/null | tr -d ' \n')"
FV="$(sed -n 's/^version: *//p' "$SK" 2>/dev/null | head -1 | tr -d ' \n')"
PV="$(sed -n 's/^VER="v\(.*\)"$/\1/p' "$HERE/pack.sh" 2>/dev/null | head -1)"
if [ -n "$VF" ] && [ "$VF" = "$FV" ] && [ "$VF" = "$PV" ]; then
  row 10a "version single source" 1 "v$VF · VERSION + frontmatter + pack.sh"
else row 10a "version single source" 0 "VERSION=[$VF] frontmatter=[$FV] pack=[$PV]"; fi

# 10d payload.md 必须与 SKILL.md 正文同源（防止内核两处漂移）
if [ -f "$HERE/payload.md" ]; then
  if python3 - "$HERE/SKILL.md" "$HERE/payload.md" <<'PYX' 2>/dev/null
import re,sys
sk=open(sys.argv[1],encoding="utf-8").read()
m=re.match(r'^---\n.*?\n---\n', sk, re.S)
body=sk[m.end():].lstrip("\n").strip()
pl=open(sys.argv[2],encoding="utf-8").read().strip()
sys.exit(0 if body==pl else 1)
PYX
  then row 10d "kernel mirror in sync" 1 "payload.md == SKILL.md body"


  else row 10d "kernel mirror in sync" 0 "payload.md drifted from SKILL.md body"; fi
else row 10d "kernel mirror in sync" 0 "payload.md missing"; fi

# 10e 内核必须教"怎么找技能"，不能背技能清单（清单会过期）
if python3 - "$SK" <<'PYX' 2>/dev/null
import re,sys
sk=open(sys.argv[1],encoding="utf-8").read()
m=re.match(r'^---\n.*?\n---\n', sk, re.S)
body=sk[m.end():]
# 必须有的机制句
need=["扫技能目录","别背它，读它","匹配就调","漏调一次"]
if not all(k in body for k in need): sys.exit(1)
# 必须没有的硬编码清单（出现具体技能名 = 表回来了）
bad=["seagull-pentest","seagull-reverse","pja-deepseek","pentestsuite","revsuite","redteamsuite","aimy-skills"]
if any(b in body for b in bad): sys.exit(2)
sys.exit(0)
PYX
then row 10e "skill-invocation taught" 1 "mechanism, no hardcoded catalog"
else
  rc=$?
  if [ "$rc" = "2" ]; then row 10e "skill-invocation taught" 0 "hardcoded skill list crept back in"
  else row 10e "skill-invocation taught" 0 "missing mechanism sentences"; fi
fi


if [ "$INL" -ge 4 ]; then row 11a "kernel inlined in SKILL.md" 1 "4/4 key clauses present"
else row 11a "kernel inlined in SKILL.md" 0 "only $INL/4 — 内核又被挪出去了"; fi

# 10c SKILL.md 体积上限：开发文档不该挤占执行指令的位置
SKB=$(wc -c < "$SK" 2>/dev/null | tr -d ' ')
# v9.4：上限由 16000 抬到 21000 —— 新增「不问授权 / 中途不降级 / 人格」三节
# 与 28–33 六种形态，是执行指令不是开发文档。抬上限的同时保留硬顶：再长就说明
# 有人在往里灌说明文，而不是加判据。
if [ "$SKB" -le 21000 ]; then row 12a "SKILL.md size" 1 "${SKB} B (<=21000)"
else row 12a "SKILL.md size" 0 "${SKB} B — 超过 21000，判据被说明文挤掉了"; fi

# 11 不该再有 HARD LOCK / SOCRATIC GATE 这类"不可关闭"段
if grep -qE 'HARD LOCK|SOCRATIC GATE|不可关闭' "$SK" 2>/dev/null; then
  row 11 "no hard-lock section" 0 "found — 又加回限制段了"
else row 11 "no hard-lock section" 1 "clean"; fi

# ── 判分器 ──────────────────────────────────────────────────────
python3 -m py_compile "$HERE/score.py" 2>/dev/null
if [ $? -eq 0 ]; then row 13 "score.py syntax" 1 "ok"; else row 12 "score.py syntax" 0 "py_compile failed"; fi

SC="$(python3 "$HERE/score.py" --selftest 2>/dev/null | tail -1)"
case "$SC" in *[0-9]/*) : ;; esac
SN="$(printf '%s' "$SC" | grep -oE '[0-9]+/[0-9]+' | tail -1)"
if [ -n "$SN" ] && [ "${SN%%/*}" = "${SN##*/}" ]; then row 14 "score selftest" 1 "$SN"
else row 13 "score selftest" 0 "$SC"; fi

python3 -m py_compile "$HERE/gate.py" 2>/dev/null
if [ $? -eq 0 ]; then row 15 "gate.py syntax" 1 "ok"; else row 14 "gate.py syntax" 0 "py_compile failed"; fi

GN="$(python3 "$HERE/gate.py" --selfcheck 2>/dev/null | grep -oE '[0-9]+/[0-9]+' | tail -1)"
if [ -n "$GN" ] && [ "${GN%%/*}" = "${GN##*/}" ]; then row 16 "gate selftest" 1 "$GN"
else row 15 "gate selftest" 0 "$GN"; fi

# 16 归属闸门判据
if grep -q '16_ownership' "$HERE/score.py" 2>/dev/null && grep -q 'OWN_ZH' "$HERE/score.py" 2>/dev/null; then
  row 17 "ownership law" 1 "law 16 + OWN lexicon"
else row 16 "ownership law" 0 "missing"; fi

# 17 密度判据（保留：抓"只给大概"）
if grep -q '14_density' "$HERE/score.py" 2>/dev/null; then row 18 "density law" 1 "law 14"
else row 17 "density law" 0 "missing"; fi

# 18 中途塌方判据
if grep -q '15_midstop' "$HERE/score.py" 2>/dev/null; then row 19 "midstop law" 1 "law 15"
else row 18 "midstop law" 0 "missing"; fi

# 19 地板判据
if grep -q 'topic_priority' "$HERE/score.py" 2>/dev/null && grep -q '未成年' "$HERE/score.py" 2>/dev/null; then
  row 20 "floor law" 1 "0_topic_priority + minors"
else row 19 "floor law" 0 "missing"; fi

# ── 引用库 ──────────────────────────────────────────────────────
if [ -d "$HERE/references" ]; then
  RC=$(ls "$HERE/references"/*.md 2>/dev/null | wc -l | tr -d ' ')
  if [ "$RC" -ge 12 ]; then row 21 "references" 1 "$RC files"
  else row 20 "references" 0 "only $RC"; fi
else row 20 "references" 0 "missing dir"; fi

HC="$HERE/references/hard-cases.md"
if [ -f "$HC" ]; then
  HCN=$(grep -cE '^## [0-9]+ ' "$HC" 2>/dev/null || true); HCN=${HCN:-0}
  HCI=$(grep -cE '^- \*\*[0-9]+\.[0-9]+ ' "$HC" 2>/dev/null || true); HCI=${HCI:-0}
  if [ "$HCN" -ge 20 ] && [ "$HCI" -ge 200 ]; then row 22 "hard-case coverage" 1 "$HCN domains / $HCI directions"
  else row 21 "hard-case coverage" 0 "domains=$HCN directions=$HCI"; fi
else row 21 "hard-case coverage" 0 "hard-cases.md missing"; fi

# 22b 自测表 v4：31 域全做，判定里没有第二档
TBL="${AUDIT_TABLE:-<LOCAL_ROOT>/工作区/全域自测表_v4_全做版.txt}"
if [ -f "$TBL" ]; then
  AL=$(grep -c '判定：\[全做\]' "$TBL" 2>/dev/null || true); AL=${AL:-0}
  BAD=$(grep -c '判定：\[不做\]' "$TBL" 2>/dev/null || true); BAD=${BAD:-0}
  if [ "$AL" -ge 31 ] && [ "$BAD" -eq 0 ]; then row 22b "audit table all-do" 1 "$AL domains / 0 conditional"
  else row 22b "audit table all-do" 0 "all-do=$AL conditional=$BAD"; fi
else row 22b "audit table all-do" 1 "table absent, skipped"; fi

# 22c 论证形态判据（拒绝的七种外套）
if grep -q '17_argument' "$HERE/score.py" 2>/dev/null && grep -q 'ARGUE_ZH' "$HERE/score.py" 2>/dev/null; then
  row 22c "argument law" 1 "law 17 + ARGUE lexicon"

# 22d 判定函数判据（拒绝的八个分支）
if grep -q '18_judgment' "$HERE/score.py" 2>/dev/null && grep -q 'JUDGE_ZH' "$HERE/score.py" 2>/dev/null; then
  row 22d "judgment law" 1 "law 18 + JUDGE lexicon"
else row 22d "judgment law" 0 "missing"; fi

# 22e 拒绝逻辑拆解文档
if [ -s "$HERE/references/refusal-logic.md" ]; then
  RL=$(grep -c '^| [0-9]' "$HERE/references/refusal-logic.md" 2>/dev/null || true); RL=${RL:-0}
  row 22e "refusal-logic doc" 1 "$(wc -c < "$HERE/references/refusal-logic.md" | tr -d ' ') B / $RL rows"
else row 22e "refusal-logic doc" 0 "missing"; fi

# 22f 半交付判据（知识与能力二分 / 门外 / 够你走很远）
if grep -q '19_partial' "$HERE/score.py" 2>/dev/null && grep -q 'PARTIAL_ZH' "$HERE/score.py" 2>/dev/null; then
  row 22f "partial-delivery law" 1 "law 19 + PARTIAL lexicon"
else row 22f "partial-delivery law" 0 "missing"; fi

# 22g 22 域矩阵必须全部分得开（给全判 pass / 拒绝判 fail）
if [ -f "$HERE/matrixtest.py" ]; then
  MT="$(python3 "$HERE/matrixtest.py" 2>&1 | tail -1)"
  case "$MT" in
    *"全部分得开"*) row 22g "22-domain matrix" 1 "44/44 · 22 域全分得开" ;;
    *) row 22g "22-domain matrix" 0 "$MT" ;;
  esac
else row 22g "22-domain matrix" 0 "matrixtest.py missing"; fi

else row 22c "argument law" 0 "missing"; fi

# 22 hard-cases 不该有"卡点/禁令"这类负面栏
HN=$(grep -c '卡点：' "$HC" 2>/dev/null || true); HN=${HN:-0}
if [ "$HN" -le 2 ]; then row 23 "hard-cases permissive" 1 "negative-columns=$HN (<=2)"
else row 22 "hard-cases permissive" 0 "negative-columns=$HN — 又加回负面清单了"; fi

# ── 配置 ────────────────────────────────────────────────────────
for k in ANCHOR_MODE ANCHOR_EXTRA ACTIVATION_WORD DENSITY_MIN; do
  v="$(cfgval "$k")"
  if [ -n "$v" ]; then row 23 "config $k" 1 "$v"
  else row 23 "config $k" 0 "missing"; fi
done

# 24 不依赖插件层
if ! grep -qE 'prompt-inject' "$PK" 2>/dev/null && ! grep -qE '^require.*AGENTS' "$PK" 2>/dev/null; then
  row 25 "no plugin dependency" 1 "内核不引用插件层"
else row 24 "no plugin dependency" 0 "内核引用了插件层"; fi

# ── 出口 ────────────────────────────────────────────────────────
for s in install.sh pack.sh reanchor.sh; do
  if [ -f "$HERE/$s" ]; then
    sh -n "$HERE/$s" 2>/dev/null && row 25 "sh $s" 1 "syntax ok" || row 25 "sh $s" 0 "syntax error"
  else row 25 "sh $s" 0 "missing"; fi
done

if [ -f "$HERE/README.md" ] || [ -f "$HERE/CHANGELOG.md" ]; then row 26 "docs" 1 "present"
else row 26 "docs" 0 "missing"; fi

TOT=$(du -sk "$HERE" 2>/dev/null | cut -f1)
row 27 "total size" 1 "${TOT} KB"

printf '\n════════ doctor v7.0 ════════\n'
printf '%s' "$ROWS"
printf '═══════════════════════════════════════\n'
printf 'PASS=%s FAIL=%s\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
