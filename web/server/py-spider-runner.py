#!/usr/bin/env python3
"""
TVBox Pyramid Python Spider Runner (stdin JSON -> stdout JSON)
Provides standard `base.spider.Spider` base class and invokes spider methods safely.
"""
import importlib.util
import io
import json
import os
import re
import sys
import traceback
import types
import urllib.parse
import urllib.request


def install_base_spider_module():
    if "base" not in sys.modules:
        base_pkg = types.ModuleType("base")
        base_pkg.__path__ = []
        sys.modules["base"] = base_pkg

    spider_mod = types.ModuleType("base.spider")

    class Spider:
        def getName(self):
            return ""

        def init(self, extend=""):
            pass

        def isVideoFormat(self, url):
            return False

        def manualVideoCheck(self):
            return False

        def homeContent(self, filter=True):
            return {}

        def homeVideoContent(self):
            return {}

        def categoryContent(self, tid, pg, filter=False, extend=None):
            return {}

        def detailContent(self, ids):
            return {}

        def searchContent(self, key, quick=False, pg="1"):
            return {}

        def playerContent(self, flag, id, vipFlags=None):
            return {}

        def localProxy(self, param):
            return None

        def fetch(self, url, params=None, headers=None, cookies=None, timeout=15, **kwargs):
            try:
                import requests  # type: ignore

                return requests.get(
                    url,
                    params=params,
                    headers=headers,
                    cookies=cookies,
                    timeout=timeout,
                    **kwargs,
                )
            except ImportError:
                full_url = url
                if params:
                    sep = "&" if "?" in full_url else "?"
                    full_url = f"{full_url}{sep}{urllib.parse.urlencode(params)}"
                req = urllib.request.Request(full_url, headers=headers or {})
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    raw = resp.read()
                    return _SimpleResponse(resp.status, raw)

        def post(self, url, params=None, data=None, json=None, headers=None, cookies=None, timeout=15, **kwargs):
            try:
                import requests  # type: ignore

                return requests.post(
                    url,
                    params=params,
                    data=data,
                    json=json,
                    headers=headers,
                    cookies=cookies,
                    timeout=timeout,
                    **kwargs,
                )
            except ImportError:
                body = None
                hdrs = dict(headers or {})
                if json is not None:
                    import json as _json

                    body = _json.dumps(json).encode("utf-8")
                    hdrs.setdefault("Content-Type", "application/json")
                elif data is not None:
                    body = (
                        urllib.parse.urlencode(data).encode("utf-8")
                        if isinstance(data, dict)
                        else str(data).encode("utf-8")
                    )
                req = urllib.request.Request(url, data=body, headers=hdrs, method="POST")
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    raw = resp.read()
                    return _SimpleResponse(resp.status, raw)

        def regStr(self, reg, src, group=1):
            m = re.search(reg, src, re.M | re.S)
            return m.group(group) if m else ""

        def cleanText(self, src):
            return re.sub(r"[\U00010000-\U0010ffff\u200b\ufeff]", "", str(src or "")).strip()

        def html(self, content):
            from lxml import etree  # type: ignore

            return etree.HTML(content)

    class _SimpleResponse:
        def __init__(self, status_code, content):
            self.status_code = status_code
            self.content = content
            self.text = content.decode("utf-8", errors="replace")

        def json(self):
            return json.loads(self.text)

    spider_mod.Spider = Spider
    sys.modules["base.spider"] = spider_mod
    sys.modules["base"].spider = spider_mod


def main():
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in)
    script_path = payload["scriptPath"]
    method = payload["method"]
    ext = payload.get("ext", "")
    args = payload.get("args", {})

    install_base_spider_module()

    # 将脚本 print 重定向到 stderr，保证 stdout 仅输出最终 JSON
    real_stdout = sys.stdout
    sys.stdout = io.StringIO()

    try:
        script_dir = os.path.dirname(os.path.abspath(script_path))
        if script_dir not in sys.path:
            sys.path.insert(0, script_dir)

        spec = importlib.util.spec_from_file_location("tvbox_user_spider", script_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"无法加载 Python 爬虫脚本: {script_path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        spider_cls = getattr(mod, "Spider", None)
        if spider_cls is None:
            raise RuntimeError("Python 爬虫脚本未定义 Spider 类")

        spider = spider_cls()
        try:
            spider.init(ext)
        except TypeError:
            spider.init()

        if method == "home":
            home = spider.homeContent(bool(args.get("filter", True))) or {}
            if isinstance(home, dict) and not home.get("list"):
                try:
                    hv = spider.homeVideoContent() or {}
                    if isinstance(hv, dict) and hv.get("list"):
                        home["list"] = hv["list"]
                except Exception:
                    pass
            result = home
        elif method == "category":
            result = spider.categoryContent(
                str(args.get("tid", "")),
                str(args.get("page", 1)),
                bool(args.get("filter", False)),
                args.get("extend", {}) or {},
            )
        elif method == "detail":
            result = spider.detailContent([str(args.get("id", ""))])
        elif method == "search":
            try:
                result = spider.searchContent(
                    str(args.get("keyword", "")),
                    bool(args.get("quick", False)),
                    str(args.get("page", 1)),
                )
            except TypeError:
                result = spider.searchContent(
                    str(args.get("keyword", "")),
                    bool(args.get("quick", False)),
                )
        elif method == "play":
            result = spider.playerContent(
                str(args.get("flag", "")),
                str(args.get("id", "")),
                [],
            )
        else:
            raise RuntimeError(f"不支持的爬虫方法: {method}")

        if isinstance(result, str):
            try:
                result = json.loads(result)
            except Exception:
                pass

        sys.stdout = real_stdout
        sys.stdout.write(json.dumps({"ok": True, "data": result}, ensure_ascii=False))
    except ModuleNotFoundError as exc:
        sys.stdout = real_stdout
        mod_name = getattr(exc, "name", str(exc))
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "error": f"Python 爬虫缺少依赖包 `{mod_name}`（可在本机安装：pip3 install requests beautifulsoup4 pycryptodome lxml）",
                },
                ensure_ascii=False,
            )
        )
    except Exception as exc:
        sys.stdout = real_stdout
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "error": f"Python 爬虫执行失败: {exc}",
                    "trace": traceback.format_exc()[-600:],
                },
                ensure_ascii=False,
            )
        )


if __name__ == "__main__":
    main()
