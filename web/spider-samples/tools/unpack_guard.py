#!/usr/bin/env python3
"""Unpack the protected TVBox spider JAR samples in web/spider-samples.

Verified against the three samples collected 2026-12-02:
  * 饭太硬 (fantaiying): guard payload = byte substitution 1<->6 / 2<->5,
    then a raw-deflate ZIP entry named classes.dex.
  * 王二小 (wangerxiao): guard payload = a 256-byte substitution table
    (recovered by emulating assets/wexguard_v8.so), then the same ZIP layout.
  * 肥猫 (feimao): plain classes.dex, no protection.

Usage:
  python3 unpack_guard.py <sample.jar> -o <output-dir>

The script only uses the Python standard library.  It is meant for the
provided samples; the 王二小 table is sample-specific because the native
loader derives it at runtime (see ANALYSIS.md).
"""
import argparse
import hashlib
import struct
import sys
import zipfile
import zlib

# Substitution table recovered from wexguard_v8.so for wexshinidie.guard.
WEX_SBOX = bytes.fromhex(
    "af2f2b2eab2dac2cadaeaa2aa929a828a727a626a525a424a323a222a121a020"
    "bf3fbe3ebd3dbc3cbb3bba3ab939b838b737b636b535b434b333b232b131b030"
    "8f0f8e0e8d0d8c0c8b0b8a0a8909880887078606850584048303820281018000"
    "9f1f9e1e9d1d9c1c9b1b9a1a9919981897179616951594149313921291119010"
    "ef6fee6eed6dec6ceb6bea6ae969e868e767e666e565e464e363e262e161e060"
    "ff7ffe7efd7dfc7cfb7bfa7af979f878f777f676f575f474f373f272f171f070"
    "cf4fce4ecd4dcc4ccb4bca4ac949c848c747c646c545c444c343c242c141c040"
    "df5fde5edd5ddc5cdb5bda5ad959d858d757d656d555d454d353d252d151d050"
)


def fty_sub(data: bytes) -> bytes:
    """饭太硬: swap 1<->6 and 2<->5, leave every other byte untouched."""
    table = bytes(6 if i == 1 else 5 if i == 2 else 2 if i == 5 else 1 if i == 6 else i
                  for i in range(256))
    return data.translate(table)


def inflate_entry(data: bytes, offset: int):
    """Raw-inflate a deflate stream; return (payload, bytes_after_stream)."""
    d = zlib.decompressobj(-15)
    out = d.decompress(data[offset:])
    if not d.eof:
        raise ValueError("deflate stream did not terminate")
    return out, d.unused_data


def unpack_zip_entry(data: bytes, verbose=True):
    """Parse a ZIP local-file-header + deflate payload, return the dex bytes."""
    if data[:4] != b"PK\x03\x04":
        raise ValueError("not a ZIP local file header")
    (version, flags, method, mtime, mdate, crc, csize, usize,
     nlen, elen) = struct.unpack("<HHHHHIIIHH", data[4:30])
    name = data[30:30 + nlen].decode("utf-8", "replace")
    off = 30 + nlen + elen
    if method != 8:
        raise ValueError(f"unsupported compression method {method}")
    if csize:
        comp = data[off:off + csize]
        payload, rest = inflate_entry(comp, 0)
        rest = data[off + csize:]
    else:
        payload, rest = inflate_entry(data, off)
    if crc:
        actual = zlib.crc32(payload) & 0xFFFFFFFF
        if actual != crc:
            raise ValueError(f"crc mismatch: {actual:#x} != {crc:#x}")
    elif rest[:4] == b"PK\x07\x08":
        _, dcrc, dcsize, dusize = struct.unpack("<IIII", rest[:16])
        if dcrc and (zlib.crc32(payload) & 0xFFFFFFFF) != dcrc:
            raise ValueError("data-descriptor crc mismatch")
        if dusize and len(payload) != dusize:
            raise ValueError("data-descriptor size mismatch")
        crc = dcrc
    if verbose:
        print(f"  entry={name!r} flags={flags:#06x} crc={crc:#010x} "
              f"compressed={len(comp) if csize else '?'} uncompressed={len(payload)}")
    return payload


def unpack_jar(jar_path: str, outdir: str):
    with zipfile.ZipFile(jar_path) as zf:
        names = zf.namelist()
        print(f"{jar_path}: {len(names)} entries")
        if "assets/ftyshinidie.guard" in names:
            guard = zf.read("assets/ftyshinidie.guard")
            print("  饭太硬 guard: byte substitution (1<->6, 2<->5) + deflate")
            dex = unpack_zip_entry(fty_sub(guard))
            out = f"{outdir}/fantaiying-classes.dex"
        elif "assets/wexshinidie.guard" in names:
            guard = zf.read("assets/wexshinidie.guard")
            print("  王二小 guard: 256-byte substitution + deflate")
            dex = unpack_zip_entry(guard.translate(WEX_SBOX))
            out = f"{outdir}/wangerxiao-classes.dex"
        elif "classes.dex" in names:
            dex = zf.read("classes.dex")
            print("  肥猫: plain classes.dex")
            out = f"{outdir}/feimao-classes.dex"
        else:
            raise SystemExit("unrecognised sample")
    with open(out, "wb") as f:
        f.write(dex)
    print(f"  -> {out} len={len(dex)} crc32={zlib.crc32(dex) & 0xFFFFFFFF:#010x} "
          f"md5={hashlib.md5(dex).hexdigest()}")
    if dex[:4] != b"dex\n":
        raise SystemExit("output is not a DEX file")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("jar", help="one of 饭太硬.jar / 王二小.jar / 肥猫.jar")
    ap.add_argument("-o", "--outdir", default=".")
    args = ap.parse_args()
    unpack_jar(args.jar, args.outdir)


if __name__ == "__main__":
    main()