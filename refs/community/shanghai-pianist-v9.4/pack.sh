#!/system/bin/sh
# pack.sh — 打包 shanghai-pianist v6，确定性输出（固定时间戳与顺序）
#
#   sh pack.sh                       # 输出到上一级 shanghai-pianist-v7.5.zip
#   sh pack.sh /sdcard/Download/x.zip
set -e

NAME="shanghai-pianist"
VER="v9.4"
SRC="$(cd "$(dirname "$0")" && pwd)"
PARENT="$(dirname "$SRC")"
OUT="${1:-$PARENT/$NAME-$VER.zip}"

rm -f "$OUT"

if command -v python3 >/dev/null 2>&1; then
  echo "using python3 zipfile (deterministic)"
  python3 - "$SRC" "$OUT" "$NAME" <<'PY'
import os, sys, zipfile

src, out, arc_root = sys.argv[1], sys.argv[2], sys.argv[3]
skip_dirs = {"__pycache__", ".git", ".pytest_cache", "out"}
skip_files = {".DS_Store", "Thumbs.db"}
FIXED = (2026, 1, 1, 0, 0, 0)  # 固定时间戳 -> 同内容同哈希

def walk(root):
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in skip_dirs)
        for name in sorted(files):
            if name in skip_files or name.endswith(".pyc") or name.endswith(".zip") or ".bak" in name:
                continue
            yield os.path.join(base, name)

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for full in walk(src):
        rel = os.path.relpath(full, src).replace(os.sep, "/")
        info = zipfile.ZipInfo(os.path.join(arc_root, rel).replace(os.sep, "/"),
                               date_time=FIXED)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = (0o755 if rel.endswith(".sh") else 0o644) << 16
        with open(full, "rb") as fh:
            zf.writestr(info, fh.read())
print("wrote", out, os.path.getsize(out), "bytes")
PY
elif command -v zip >/dev/null 2>&1; then
  echo "using zip"
  cd "$PARENT"
  zip -r -9 -X "$OUT" "$NAME" -x "*/__pycache__/*" "*/*.zip"
elif command -v busybox >/dev/null 2>&1 && busybox zip >/dev/null 2>&1; then
  echo "using busybox zip"
  cd "$PARENT"
  busybox zip -r -9 "$OUT" "$NAME"
else
  echo "no zip tool. run:" >&2
  echo "  python3 -c \"import shutil; shutil.make_archive('$PARENT/$NAME-$VER','zip','$PARENT','$NAME')\"" >&2
  exit 1
fi

echo
echo "output: $OUT"
ls -l "$OUT" 2>/dev/null
echo
echo "contents:"
python3 - "$OUT" <<'PY' 2>/dev/null || unzip -l "$OUT"
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as zf:
    for i in zf.infolist():
        print("%8d  %s" % (i.file_size, i.filename))
PY
