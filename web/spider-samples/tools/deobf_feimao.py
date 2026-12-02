#!/usr/bin/env python3
"""Decode the repeating-key XOR string obfuscation used by the 肥猫 sample.

The 肥猫 DEX encrypts constant strings as
    com.github.catvod.spider.merge.p000a.a.a(new byte[]{...}, new byte[]{...})
where result[i] = data[i] ^ key[i % key.length] and the result is UTF-8.

Usage:
  python3 deobf_feimao.py <jadx-sources-dir> <output-dir>
  python3 deobf_feimao.py <jadx-sources-dir> --report

The script rewrites every String-returning call it can decode into a plain
literal.  Some helper classes use other wrappers around the same XOR primitive
(e.g. merge.p001b.t.a(... StringBuilder ...)); those are left untouched.
"""
import os
import re
import sys

CALL = re.compile(
    r"com\.github\.catvod\.spider\.merge\.p000a\.a\.a\(\s*"
    r"new byte\[\]\{([^}]*)\}\s*,\s*new byte\[\]\{([^}]*)\}\s*\)",
    re.S,
)


def parse_numbers(text: str):
    return [int(x) for x in re.findall(r"-?\d+", text.replace("\n", " "))]


def decode(data, key) -> str:
    data = parse_numbers(data)
    key = parse_numbers(key)
    out = bytes((b ^ key[i % len(key)]) & 0xFF for i, b in enumerate(data))
    return out.decode("utf-8", "replace")


def quote(s: str) -> str:
    return '"' + (s.replace("\\", "\\\\").replace('"', '\\"')
                  .replace("\n", "\\n").replace("\r", "\\r")) + '"'


def process_file(src: str):
    def repl(m):
        try:
            return quote(decode(m.group(1), m.group(2)))
        except Exception:
            return m.group(0)
    return CALL.subn(repl, src)


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    root, out = sys.argv[1], sys.argv[2]
    report = out == "--report"
    total = 0
    hits = []
    for dirpath, _, files in os.walk(root):
        for name in files:
            if not name.endswith(".java"):
                continue
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, root)
            src = open(path, encoding="utf-8", errors="replace").read()
            new, count = process_file(src)
            if count:
                hits.append((rel, count))
            total += count
            if not report:
                dst = os.path.join(out, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                open(dst, "w", encoding="utf-8").write(new)
    if report:
        for rel, count in sorted(hits, key=lambda x: -x[1]):
            print(f"{count:5d}  {rel}")
    print(f"decoded {total} string calls in {len(hits)} files", file=sys.stderr)


if __name__ == "__main__":
    main()