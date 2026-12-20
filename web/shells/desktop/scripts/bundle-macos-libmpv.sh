#!/usr/bin/env bash
set -euo pipefail

# Bundle Homebrew libmpv.2.dylib and all non-system transitive Mach-O dylib dependencies
# into CineBox Desktop.app/Contents/Frameworks/, rewrite install names to @loader_path,
# ad-hoc codesign for Apple Silicon / Gatekeeper stability, and optionally create a .dmg.
#
# Usage:
#   ./bundle-macos-libmpv.sh <path/to/CineBox Desktop.app> [output.dmg] [path/to/libmpv.2.dylib]

if [ $# -lt 1 ]; then
  echo "Usage: $0 <AppBundle.app> [Output.dmg] [libmpv.2.dylib]" >&2
  exit 1
fi

APP_BUNDLE="$1"
OUT_DMG="${2:-}"
LIBMPV_ARG="${3:-}"

if [ ! -d "$APP_BUNDLE" ]; then
  echo "Error: App bundle not found: $APP_BUNDLE" >&2
  exit 1
fi

find_libmpv() {
  if [ -n "$LIBMPV_ARG" ] && [ -f "$LIBMPV_ARG" ]; then
    echo "$LIBMPV_ARG"
    return 0
  fi
  if command -v brew >/dev/null 2>&1; then
    local mpv_prefix
    mpv_prefix="$(brew --prefix mpv 2>/dev/null || true)"
    if [ -n "$mpv_prefix" ] && [ -f "$mpv_prefix/lib/libmpv.2.dylib" ]; then
      echo "$mpv_prefix/lib/libmpv.2.dylib"
      return 0
    fi
  fi
  for cand in \
    /opt/homebrew/lib/libmpv.2.dylib \
    /opt/homebrew/opt/mpv/lib/libmpv.2.dylib \
    /usr/local/lib/libmpv.2.dylib \
    /usr/local/opt/mpv/lib/libmpv.2.dylib; do
    if [ -f "$cand" ]; then
      echo "$cand"
      return 0
    fi
  done
  return 1
}

LIBMPV_SRC="$(find_libmpv)" || {
  echo "Error: libmpv.2.dylib not found. Please run: brew install mpv" >&2
  exit 1
}

FRAMEWORKS_DIR="$APP_BUNDLE/Contents/Frameworks"
mkdir -p "$FRAMEWORKS_DIR"

echo "==> Bundling libmpv from: $LIBMPV_SRC"
echo "==> Target Frameworks dir: $FRAMEWORKS_DIR"

python3 - "$LIBMPV_SRC" "$FRAMEWORKS_DIR" <<'PY'
import os
import shutil
import subprocess
import sys
from collections import deque

libmpv_src = os.path.realpath(sys.argv[1])
frameworks_dir = os.path.abspath(sys.argv[2])

SYSTEM_PREFIXES = (
    "/System/",
    "/usr/lib/",
)

SEARCH_DIRS = [
    "/opt/homebrew/lib",
    "/usr/local/lib",
]
brew_prefix = ""
try:
    brew_prefix = subprocess.check_output(["brew", "--prefix"], text=True).strip()
    if brew_prefix:
        SEARCH_DIRS.insert(0, os.path.join(brew_prefix, "lib"))
except Exception:
    pass


def otool_deps(path: str):
    out = subprocess.check_output(["otool", "-L", path], text=True)
    lines = out.splitlines()[1:]
    deps = []
    for line in lines:
        s = line.strip()
        if not s:
            continue
        dep = s.split(" (", 1)[0].strip()
        deps.append(dep)
    return deps


def otool_rpaths(path: str):
    out = subprocess.check_output(["otool", "-l", path], text=True)
    rpaths = []
    lines = out.splitlines()
    for i, line in enumerate(lines):
        if "cmd LC_RPATH" in line:
            for j in range(i + 1, min(i + 6, len(lines))):
                s = lines[j].strip()
                if s.startswith("path "):
                    rpaths.append(s.split("path ", 1)[1].split(" (offset", 1)[0].strip())
                    break
    return rpaths


def is_system_dep(dep: str) -> bool:
    return any(dep.startswith(p) for p in SYSTEM_PREFIXES)


def resolve_dep(dep: str, loader_real: str, rpaths):
    loader_dir = os.path.dirname(loader_real)
    candidates = []
    if dep.startswith("@loader_path/"):
        rel = dep[len("@loader_path/"):]
        candidates.append(os.path.join(loader_dir, rel))
    elif dep.startswith("@rpath/"):
        rel = dep[len("@rpath/"):]
        for rp in rpaths:
            if rp.startswith("@loader_path"):
                rp_abs = os.path.join(loader_dir, rp[len("@loader_path"):].lstrip("/"))
                candidates.append(os.path.join(rp_abs, rel))
            elif rp.startswith("/"):
                candidates.append(os.path.join(rp, rel))
        for sd in SEARCH_DIRS:
            candidates.append(os.path.join(sd, rel))
    elif dep.startswith("@executable_path/"):
        rel = dep[len("@executable_path/"):]
        candidates.append(os.path.join(loader_dir, rel))
        for sd in SEARCH_DIRS:
            candidates.append(os.path.join(sd, rel))
    elif dep.startswith("/"):
        candidates.append(dep)
    else:
        for sd in SEARCH_DIRS:
            candidates.append(os.path.join(sd, dep))

    for c in candidates:
        if os.path.exists(c):
            return os.path.realpath(c)
    # Fallback by basename in brew opt trees
    base = os.path.basename(dep)
    for sd in SEARCH_DIRS:
        p = os.path.join(sd, base)
        if os.path.exists(p):
            return os.path.realpath(p)
    return None


# Map: original_real_path -> target_basename
copied_by_real = {}
# Map: target_basename -> original_real_path
used_names = {}
# Queue of (original_real_path, target_basename)
queue = deque()

# Always expose the entry dylib as libmpv.2.dylib so MpvFfi finds it deterministically
entry_name = "libmpv.2.dylib"
copied_by_real[libmpv_src] = entry_name
used_names[entry_name] = libmpv_src
queue.append((libmpv_src, entry_name))

# Track rewrites needed per copied file: target_path -> list[(old_dep, new_dep)]
rewrites = {}

while queue:
    real_path, target_name = queue.popleft()
    dst_path = os.path.join(frameworks_dir, target_name)
    if not os.path.exists(dst_path):
        shutil.copy2(real_path, dst_path)
        os.chmod(dst_path, 0o755)

    rpaths = otool_rpaths(real_path)
    deps = otool_deps(real_path)
    file_rewrites = []

    for idx, dep in enumerate(deps):
        if is_system_dep(dep):
            continue
        # First entry in otool -L for a dylib is typically its own install name (LC_ID_DYLIB)
        if idx == 0 and (os.path.basename(dep) == os.path.basename(real_path) or os.path.basename(dep) == target_name):
            continue
        resolved = resolve_dep(dep, real_path, rpaths)
        if not resolved:
            print(f"[warn] unresolved dep '{dep}' referenced by {target_name}", file=sys.stderr)
            continue
        if resolved == real_path:
            continue
        if resolved not in copied_by_real:
            dep_name = os.path.basename(dep)
            if dep_name in used_names and used_names[dep_name] != resolved:
                dep_name = os.path.basename(resolved)
            copied_by_real[resolved] = dep_name
            used_names[dep_name] = resolved
            queue.append((resolved, dep_name))
        target_dep_name = copied_by_real[resolved]
        new_ref = f"@loader_path/{target_dep_name}"
        if dep != new_ref:
            file_rewrites.append((dep, new_ref))

    rewrites[dst_path] = (target_name, file_rewrites)

for dst_path, (target_name, file_rewrites) in rewrites.items():
    cmd = ["install_name_tool", "-id", f"@loader_path/{target_name}"]
    seen_pairs = set()
    for old_dep, new_ref in file_rewrites:
        if (old_dep, new_ref) in seen_pairs:
            continue
        seen_pairs.add((old_dep, new_ref))
        cmd.extend(["-change", old_dep, new_ref])
    cmd.append(dst_path)
    subprocess.check_call(cmd)

# Create libmpv.dylib symlink alongside libmpv.2.dylib
symlink_path = os.path.join(frameworks_dir, "libmpv.dylib")
if os.path.lexists(symlink_path):
    os.unlink(symlink_path)
os.symlink("libmpv.2.dylib", symlink_path)

print(f"Bundled {len(copied_by_real)} dylibs into {frameworks_dir}")
PY

echo "==> Ad-hoc signing bundled dylibs and app bundle"
find "$FRAMEWORKS_DIR" -type f -name "*.dylib" -print0 | while IFS= read -r -d '' dylib; do
  codesign --force --sign - "$dylib"
done
codesign --force --deep --sign - "$APP_BUNDLE"

echo "==> Verifying bundled libmpv has no external Homebrew references"
EXT_REFS="$(otool -L "$FRAMEWORKS_DIR/libmpv.2.dylib" | tail -n +2 | awk '{print $1}' | grep -E '^/(opt/homebrew|usr/local)/' || true)"
if [ -n "$EXT_REFS" ]; then
  echo "Error: libmpv.2.dylib still references external dylibs:" >&2
  echo "$EXT_REFS" >&2
  exit 1
fi

if [ -n "$OUT_DMG" ]; then
  echo "==> Creating DMG: $OUT_DMG"
  STAGING_DIR="$(mktemp -d /tmp/cinebox-dmg.XXXXXX)"
  trap 'rm -rf "$STAGING_DIR"' EXIT
  cp -R "$APP_BUNDLE" "$STAGING_DIR/"
  ln -s /Applications "$STAGING_DIR/Applications"
  mkdir -p "$(dirname "$OUT_DMG")"
  rm -f "$OUT_DMG"
  hdiutil create \
    -volname "CineBox Desktop" \
    -srcfolder "$STAGING_DIR" \
    -ov \
    -format UDZO \
    "$OUT_DMG"
  echo "==> DMG ready: $OUT_DMG ($(du -h "$OUT_DMG" | awk '{print $1}'))"
fi
