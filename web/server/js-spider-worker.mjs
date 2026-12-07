import crypto from 'node:crypto';
import module from 'node:module';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

if (!parentPort) {
  throw new Error('js-spider-worker must run inside a Worker thread');
}

const {
  loaderPath,
  libDir,
  cacheDir,
  ctrlBuffer,
  dataBuffer,
  siteKey,
  siteApi,
  siteExt,
} = workerData;

// Register custom ESM loader before importing any TVBox modules
module.register(pathToFileURL(loaderPath).href, {
  data: { libDir, cacheDir },
});

const ctrl = new Int32Array(ctrlBuffer);
const dataBytes = new Uint8Array(dataBuffer);
const textDecoder = new TextDecoder('utf-8');

let httpSeq = 0;
const asyncHttpPending = new Map();
const localStorageMap = new Map();

// ---- Synchronous HTTP over SharedArrayBuffer + Atomics ----
// Protocol on ctrl Int32Array:
//   ctrl[0]: state: 0 = worker waiting for parent, 1 = parent wrote chunk, 2 = worker consumed chunk, 3 = parent done
//   ctrl[1]: totalByteLength
//   ctrl[2]: chunkByteLength
function syncHttpRequest(url, options = {}) {
  const reqId = ++httpSeq;
  const timeoutMs = Math.max(
    1_000,
    Math.min(Number(options?.timeout) || 15_000, 30_000),
  );

  // Clean non-cloneable fields (e.g. functions) from options
  const cleanOpts = {
    method: options?.method || 'GET',
    headers: options?.headers && typeof options.headers === 'object' ? { ...options.headers } : {},
    body: options?.body != null ? String(options.body) : undefined,
    data: options?.data,
    postType: options?.postType,
    redirect: options?.redirect,
    timeout: timeoutMs,
    buffer: Number(options?.buffer ?? 0),
  };

  Atomics.store(ctrl, 0, 0);
  Atomics.store(ctrl, 1, 0);
  Atomics.store(ctrl, 2, 0);

  parentPort.postMessage({
    type: 'sync-http',
    reqId,
    url: String(url || ''),
    options: cleanOpts,
  });

  const chunks = [];
  let totalExpected = -1;
  let received = 0;
  const deadline = Date.now() + timeoutMs + 5_000;

  while (true) {
    const remaining = Math.max(100, deadline - Date.now());
    const state = Atomics.load(ctrl, 0);
    if (state === 0 || state === 2) {
      const waitRes = Atomics.wait(ctrl, 0, state, remaining);
      if (waitRes === 'timed-out') {
        return { headers: {}, content: '' };
      }
      continue;
    }

    if (state === 1 || state === 3) {
      if (totalExpected < 0) {
        totalExpected = Atomics.load(ctrl, 1);
      }
      const chunkLen = Atomics.load(ctrl, 2);
      if (chunkLen > 0) {
        const copy = new Uint8Array(chunkLen);
        copy.set(dataBytes.subarray(0, chunkLen));
        chunks.push(copy);
        received += chunkLen;
      }
      if (state === 3 || (totalExpected >= 0 && received >= totalExpected)) {
        Atomics.store(ctrl, 0, 0);
        break;
      }
      // Ack chunk so parent sends next chunk
      Atomics.store(ctrl, 0, 2);
      Atomics.notify(ctrl, 0, 1);
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  const rawJson = textDecoder.decode(merged);
  try {
    return JSON.parse(rawJson);
  } catch {
    return { headers: {}, content: '' };
  }
}

function asyncHttpRequest(url, options = {}) {
  const reqId = ++httpSeq;
  const timeoutMs = Math.max(
    1_000,
    Math.min(Number(options?.timeout) || 15_000, 30_000),
  );
  const cleanOpts = {
    method: options?.method || 'GET',
    headers: options?.headers && typeof options.headers === 'object' ? { ...options.headers } : {},
    body: options?.body != null ? String(options.body) : undefined,
    data: options?.data,
    postType: options?.postType,
    redirect: options?.redirect,
    timeout: timeoutMs,
    buffer: Number(options?.buffer ?? 0),
  };

  return new Promise(resolve => {
    const timer = setTimeout(() => {
      asyncHttpPending.delete(reqId);
      resolve({ headers: {}, content: '' });
    }, timeoutMs + 5_000);
    asyncHttpPending.set(reqId, res => {
      clearTimeout(timer);
      resolve(res);
    });
    parentPort.postMessage({
      type: 'async-http',
      reqId,
      url: String(url || ''),
      options: cleanOpts,
    });
  });
}

// ---- HtmlParser (faithful JS port of Android HtmlParser.java) ----
const URL_IN_STYLE_RE = /url\((.*?)\)/s;
const NOADD_INDEX_RE = /:eq|:lt|:gt|:first|:last|^body$|^#/;
const URLJOIN_ATTR_RE = /(url|src|href|-original|-src|-play|-url|style)$/i;
const SPECIAL_URL_RE = /^(ftp|magnet|thunder|ws):/i;

function joinUrl(parent, child) {
  const p = String(parent ?? '');
  const c = String(child ?? '');
  if (!p) return c;
  if (!c) return p;
  try {
    return new URL(c, p).href;
  } catch {
    return p;
  }
}

function getParseInfo(nparse) {
  const info = {
    selector: nparse,
    index: null,
    filterOp: null, // 'eq' | 'first' | 'last' | 'lt' | 'gt'
    excludes: null,
  };

  // Handle --excludes first or after pseudo
  let work = nparse;
  if (work.includes('--')) {
    const parts = work.split('--');
    work = parts[0];
    info.excludes = parts.slice(1).filter(Boolean);
  }

  // Handle :eq(n), :lt(n), :gt(n), :first, :last
  const eqMatch = work.match(/^(.*?):eq\((-?\d+)\)(.*)$/);
  if (eqMatch) {
    info.selector = (eqMatch[1] + eqMatch[3]).trim();
    info.filterOp = 'eq';
    info.index = Number.parseInt(eqMatch[2], 10);
    return info;
  }
  const ltMatch = work.match(/^(.*?):lt\((\d+)\)(.*)$/);
  if (ltMatch) {
    info.selector = (ltMatch[1] + ltMatch[3]).trim();
    info.filterOp = 'lt';
    info.index = Number.parseInt(ltMatch[2], 10);
    return info;
  }
  const gtMatch = work.match(/^(.*?):gt\((\d+)\)(.*)$/);
  if (gtMatch) {
    info.selector = (gtMatch[1] + gtMatch[3]).trim();
    info.filterOp = 'gt';
    info.index = Number.parseInt(gtMatch[2], 10);
    return info;
  }
  if (/:first\b/.test(work)) {
    info.selector = work.replace(/:first\b/, '').trim();
    info.filterOp = 'first';
    return info;
  }
  if (/:last\b/.test(work)) {
    info.selector = work.replace(/:last\b/, '').trim();
    info.filterOp = 'last';
    return info;
  }

  info.selector = work.trim();
  return info;
}

function parseHikerToJq(parse, first) {
  if (!parse) return '';
  if (parse.includes('&&')) {
    const parses = parse.split('&&');
    const out = [];
    for (let i = 0; i < parses.length; i++) {
      const pss = parses[i].split(' ');
      const ps = pss[pss.length - 1];
      if (!NOADD_INDEX_RE.test(ps)) {
        if (!first && i >= parses.length - 1) {
          out.push(parses[i]);
        } else {
          out.push(`${parses[i]}:eq(0)`);
        }
      } else {
        out.push(parses[i]);
      }
    }
    return out.join(' ');
  }
  const pss = parse.split(' ');
  const ps = pss[pss.length - 1];
  if (!NOADD_INDEX_RE.test(ps) && first) {
    return `${parse}:eq(0)`;
  }
  return parse;
}

function createHtmlParser(cheerioMod) {
  let pdfhHtml = null;
  let pdfhDoc = null;
  let pdfaHtml = null;
  let pdfaDoc = null;

  function loadDoc(html, isArray) {
    const str = typeof html === 'string' ? html : String(html ?? '');
    if (isArray) {
      if (pdfaHtml !== str || !pdfaDoc) {
        pdfaHtml = str;
        pdfaDoc = cheerioMod.load(str);
      }
      return pdfaDoc;
    }
    if (pdfhHtml !== str || !pdfhDoc) {
      pdfhHtml = str;
      pdfhDoc = cheerioMod.load(str);
    }
    return pdfhDoc;
  }

  function parseOneRule($, nparse, ret) {
    if (!nparse) return ret;
    const info = getParseInfo(nparse);
    const sel = info.selector || '*';

    let next;
    try {
      if (!ret || ret.length === 0) {
        next = $(sel);
      } else {
        // Jsoup Elements.select matches self as well as descendants
        const selfMatches = ret.filter(sel);
        const descMatches = ret.find(sel);
        if (selfMatches.length > 0 && descMatches.length > 0) {
          next = selfMatches.add(descMatches);
        } else if (selfMatches.length > 0) {
          next = selfMatches;
        } else {
          next = descMatches;
        }
      }
    } catch {
      return $([]);
    }

    if (next.length === 0) return next;

    if (info.filterOp === 'eq') {
      const idx = info.index < 0 ? next.length + info.index : info.index;
      next = idx >= 0 && idx < next.length ? next.eq(idx) : $([]);
    } else if (info.filterOp === 'first') {
      next = next.eq(0);
    } else if (info.filterOp === 'last') {
      next = next.eq(next.length - 1);
    } else if (info.filterOp === 'lt') {
      next = next.slice(0, Math.max(0, info.index));
    } else if (info.filterOp === 'gt') {
      next = next.slice(Math.max(0, info.index + 1));
    }

    if (info.excludes && info.excludes.length > 0 && next.length > 0) {
      next = next.clone();
      for (const excl of info.excludes) {
        try {
          next.find(excl).remove();
        } catch {
          // ignore invalid exclude selector
        }
      }
    }

    return next;
  }

  function parseDomForUrl(html, rule, addUrl = '') {
    if (!html || !rule) return '';
    const $ = loadDoc(html, false);
    const trimmedRule = String(rule).trim();
    if (trimmedRule === 'body&&Text' || trimmedRule === 'Text') {
      return ($('body').length ? $('body').text() : $.root().text()) || '';
    }
    if (trimmedRule === 'body&&Html' || trimmedRule === 'Html') {
      return ($('body').length ? $('body').html() : $.root().html()) || '';
    }

    let option = '';
    let selectorRule = trimmedRule;
    if (selectorRule.includes('&&')) {
      const rs = selectorRule.split('&&');
      option = rs[rs.length - 1];
      selectorRule = rs.slice(0, -1).join('&&');
    }

    const jqRule = parseHikerToJq(selectorRule, true);
    const tokens = jqRule.split(' ').filter(Boolean);
    let ret = null;
    for (const token of tokens) {
      ret = parseOneRule($, token, ret);
      if (!ret || ret.length === 0) return '';
    }
    if (!ret || ret.length === 0) return '';

    let result = '';
    if (option) {
      if (option === 'Text') {
        result = ret.text() || '';
      } else if (option === 'Html') {
        result = ret.html() || '';
      } else {
        result = ret.attr(option) ?? '';
        if (option.toLowerCase().includes('style') && result.includes('url(')) {
          const m = result.match(URL_IN_STYLE_RE);
          if (m && m[1]) {
            result = m[1].trim().replace(/^['"]|['"]$/g, '');
          }
        }
        if (result && addUrl) {
          if (URLJOIN_ATTR_RE.test(option) && !SPECIAL_URL_RE.test(result)) {
            if (result.includes('http')) {
              result = result.slice(result.indexOf('http'));
            } else {
              result = joinUrl(addUrl, result);
            }
          }
        }
      }
    } else {
      result = $.html(ret) || '';
    }
    return result;
  }

  function parseDomForArray(html, rule) {
    if (!html || !rule) return [];
    const $ = loadDoc(html, true);
    const jqRule = parseHikerToJq(String(rule).trim(), false);
    const tokens = jqRule.split(' ').filter(Boolean);
    let ret = null;
    for (const token of tokens) {
      ret = parseOneRule($, token, ret);
      if (!ret || ret.length === 0) return [];
    }
    if (!ret || ret.length === 0) return [];

    const out = [];
    ret.each((_, el) => {
      out.push($.html(el) || '');
    });
    return out;
  }

  function parseDomForList(html, p1, listText, listUrl, addUrl = '') {
    const items = parseDomForArray(html, p1);
    return items.map(it => {
      const t = parseDomForUrl(it, listText, '').trim();
      const u = parseDomForUrl(it, listUrl, addUrl);
      return `${t}$${u}`;
    });
  }

  return {
    pdfh: (html, rule) => parseDomForUrl(html, rule, ''),
    pd: (html, rule, addUrl = '') => parseDomForUrl(html, rule, addUrl || ''),
    pdfa: (html, rule) => parseDomForArray(html, rule),
    pdfl: (html, p1, listText, listUrl, addUrl = '') =>
      parseDomForList(html, p1, listText, listUrl, addUrl || ''),
    pdfla: (html, p1, listText, listUrl, addUrl = '') =>
      parseDomForList(html, p1, listText, listUrl, addUrl || ''),
  };
}

// ---- Crypto helpers matching Android Crypto.java ----
function normalizeAesAlgo(mode, keyLen) {
  const bits = keyLen <= 16 ? 128 : keyLen <= 24 ? 192 : 256;
  const upper = String(mode || 'AES/CBC/PKCS5').toUpperCase();
  const blockMode = upper.includes('/ECB/')
    ? 'ecb'
    : upper.includes('/CTR/')
      ? 'ctr'
      : upper.includes('/CFB/')
        ? 'cfb'
        : upper.includes('/OFB/')
          ? 'ofb'
          : 'cbc';
  const noPadding = upper.includes('NOPADDING');
  return { algo: `aes-${bits}-${blockMode}`, blockMode, noPadding };
}

function aesX(mode, encrypt, input, inBase64, key, iv, outBase64) {
  try {
    let keyBuf = Buffer.from(String(key ?? ''), 'utf8');
    if (keyBuf.length < 16) {
      const padded = Buffer.alloc(16);
      keyBuf.copy(padded);
      keyBuf = padded;
    } else if (keyBuf.length > 16 && keyBuf.length < 24) {
      const padded = Buffer.alloc(24);
      keyBuf.copy(padded);
      keyBuf = padded;
    } else if (keyBuf.length > 24 && keyBuf.length < 32) {
      const padded = Buffer.alloc(32);
      keyBuf.copy(padded);
      keyBuf = padded;
    } else if (keyBuf.length > 32) {
      keyBuf = keyBuf.subarray(0, 32);
    }

    const { algo, blockMode, noPadding } = normalizeAesAlgo(mode, keyBuf.length);
    let ivBuf = null;
    if (blockMode !== 'ecb') {
      ivBuf = Buffer.alloc(16);
      if (iv != null) {
        Buffer.from(String(iv), 'utf8').copy(ivBuf);
      }
    }

    const rawIn = String(input ?? '');
    const inBuf = inBase64
      ? Buffer.from(rawIn.replace(/_/g, '/').replace(/-/g, '+'), 'base64')
      : Buffer.from(rawIn, 'utf8');

    const cipher = encrypt
      ? crypto.createCipheriv(algo, keyBuf, ivBuf)
      : crypto.createDecipheriv(algo, keyBuf, ivBuf);
    if (noPadding) cipher.setAutoPadding(false);

    const outBuf = Buffer.concat([cipher.update(inBuf), cipher.final()]);
    return outBase64 ? outBuf.toString('base64') : outBuf.toString('utf8');
  } catch {
    return '';
  }
}

function formatPem(key, isPublic) {
  const clean = String(key ?? '')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const wrapped = clean.match(/.{1,64}/g)?.join('\n') ?? clean;
  return isPublic
    ? `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`
    : `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----`;
}

function rsaX(mode, pub, encrypt, input, inBase64, key, outBase64) {
  try {
    const pem = formatPem(key, Boolean(pub));
    const rawIn = String(input ?? '');
    const inBuf = inBase64
      ? Buffer.from(rawIn.replace(/_/g, '/').replace(/-/g, '+'), 'base64')
      : Buffer.from(rawIn, 'utf8');
    const padding = crypto.constants.RSA_PKCS1_PADDING;
    let outBuf;
    if (encrypt) {
      outBuf = pub
        ? crypto.publicEncrypt({ key: pem, padding }, inBuf)
        : crypto.privateEncrypt({ key: pem, padding }, inBuf);
    } else {
      outBuf = pub
        ? crypto.publicDecrypt({ key: pem, padding }, inBuf)
        : crypto.privateDecrypt({ key: pem, padding }, inBuf);
    }
    return outBase64 ? outBuf.toString('base64') : outBuf.toString('utf8');
  } catch {
    return '';
  }
}

function rsaEncrypt(data, key, options) {
  const type = Number(options?.type ?? 1);
  return rsaX('RSA/ECB/PKCS1Padding', type === 1, true, data, false, key, true);
}

function rsaDecrypt(encryptBase64Data, key, options) {
  const type = Number(options?.type ?? 1);
  return rsaX('RSA/ECB/PKCS1Padding', type === 2, false, encryptBase64Data, true, key, false);
}

// ---- Install TVBox QuickJS globals ----
const DEBUG_JS_SPIDER = process.env.DEBUG_JS_SPIDER === '1';
if (!DEBUG_JS_SPIDER) {
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
}
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.print = DEBUG_JS_SPIDER ? (...args) => console.warn('[js-spider]', ...args) : () => {};

globalThis._http = (url, options = {}) => {
  if (typeof options?.complete === 'function') {
    asyncHttpRequest(url, options)
      .then(res => options.complete(res))
      .catch(() => options.complete({ headers: {}, content: '' }));
    return null;
  }
  return syncHttpRequest(url, options);
};

globalThis.http = (url, options = {}) => {
  if (options?.async === false) {
    return globalThis._http(url, options);
  }
  return asyncHttpRequest(url, options);
};

globalThis.req = (url, options = {}) =>
  globalThis.http(url, Object.assign({ async: false }, options));

globalThis.local = {
  get(ns, k) {
    return localStorageMap.get(`${ns}::${k}`) ?? '';
  },
  set(ns, k, v) {
    localStorageMap.set(`${ns}::${k}`, String(v ?? ''));
  },
  delete(ns, k) {
    localStorageMap.delete(`${ns}::${k}`);
  },
};

globalThis.joinUrl = joinUrl;
globalThis.getProxy = () => 'http://127.0.0.1:7979/proxy?do=js';
globalThis.js2Proxy = (dynamic, siteType, skey, url, headers) => {
  const h = encodeURIComponent(JSON.stringify(headers || {}));
  return `${globalThis.getProxy(dynamic)}&from=catvod&siteType=${siteType}&siteKey=${encodeURIComponent(skey || '')}&header=${h}&url=${encodeURIComponent(url || '')}`;
};
globalThis.s2t = text => String(text ?? '');
globalThis.t2s = text => String(text ?? '');
globalThis.aesX = aesX;
globalThis.rsaX = rsaX;
globalThis.rsaEncrypt = rsaEncrypt;
globalThis.rsaDecrypt = rsaDecrypt;

// ---- Spider lifecycle ----
let spiderObj = null;
let initPromise = null;

function escapeRawControlsInJson(input) {
  let out = '';
  let inString = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = ch.charCodeAt(0);
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        out += '\\\\';
        continue;
      }
      if (next === '\r' || next === '\n') {
        if (next === '\r' && input[i + 2] === '\n') i += 2;
        else i += 1;
        out += '\\n';
        continue;
      }
      out += ch + next;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (code < 0x20) {
      if (ch === '\r') {
        if (input[i + 1] === '\n') continue;
        out += '\\r';
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\t') {
        out += '\\t';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

function parseLooseJsonObject(trimmed) {
  try {
    return JSON.parse(trimmed);
  } catch {
    return JSON.parse(escapeRawControlsInJson(trimmed).replace(/,\s*([}\]])/g, '$1'));
  }
}

function parseResultJson(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = parseLooseJsonObject(trimmed);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

async function ensureInitialized() {
  if (spiderObj) return spiderObj;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    // 1. Load bundled cheerio and install pdfh / pdfa / pd / pdfl / pdfla
    const cheerioMod = await import('tvbox-js://lib/cheerio.min.js');
    const htmlParser = createHtmlParser(cheerioMod);
    globalThis.pdfh = htmlParser.pdfh;
    globalThis.pd = htmlParser.pd;
    globalThis.pdfa = htmlParser.pdfa;
    globalThis.pdfl = htmlParser.pdfl;
    globalThis.pdfla = htmlParser.pdfla;

    // 2. Preload 模板.js onto globalThis.muban / globalThis.getMubans (matching JsSpider.java)
    try {
      const tplMod = await import('tvbox-js://lib/%E6%A8%A1%E6%9D%BF.js');
      const tpl = tplMod.default ?? tplMod;
      if (tpl?.muban) globalThis.muban = tpl.muban;
      if (tpl?.getMubans) globalThis.getMubans = tpl.getMubans;
    } catch {
      // ignore if template preload fails
    }

    // 3. Import entry spider script
    const entryMod = await import(`tvbox-js://entry/${encodeURIComponent(siteApi)}`);

    let isCat = false;
    let obj = null;
    if (globalThis.__JS_SPIDER__) {
      obj = globalThis.__JS_SPIDER__;
    } else if (typeof entryMod.__jsEvalReturn === 'function') {
      globalThis.req = globalThis.http;
      obj = entryMod.__jsEvalReturn();
      if (obj && typeof obj === 'object') obj.is_cat = true;
      isCat = true;
    } else if (entryMod.default) {
      obj = typeof entryMod.default === 'function' ? entryMod.default() : entryMod.default;
    } else if (typeof entryMod.home === 'function' || typeof entryMod.init === 'function') {
      obj = entryMod;
    }

    if (!obj || typeof obj !== 'object') {
      throw new Error(`JS 爬虫未导出有效接口对象 (${siteApi})`);
    }

    // 4. Call init() matching JsSpider.java
    if (typeof obj.init === 'function') {
      let extArg = siteExt ?? '';
      let parsedExt = extArg;
      if (typeof extArg === 'string' && extArg.trim().startsWith('{')) {
        try {
          parsedExt = parseLooseJsonObject(extArg.trim());
        } catch {
          parsedExt = extArg;
        }
      }
      if (isCat) {
        await obj.init({ stype: 3, skey: siteKey, ext: parsedExt });
      } else {
        await obj.init(parsedExt);
      }
    }

    spiderObj = obj;
    return spiderObj;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

async function executeMethod(method, args = {}) {
  const spider = await ensureInitialized();

  if (method === 'home') {
    const filter = Boolean(args.filter ?? true);
    const homeRaw = typeof spider.home === 'function' ? await spider.home(filter) : '{}';
    const data = parseResultJson(homeRaw);
    if ((!Array.isArray(data.list) || data.list.length === 0) && typeof spider.homeVod === 'function') {
      try {
        const vodRaw = await spider.homeVod();
        const vodData = parseResultJson(vodRaw);
        if (Array.isArray(vodData.list) && vodData.list.length > 0) {
          data.list = vodData.list;
        }
      } catch {
        // homeVod is optional; keep home categories even if homeVod fails
      }
    }
    return data;
  }

  if (method === 'category') {
    if (typeof spider.category !== 'function') {
      throw new Error('JS 爬虫未实现 category 方法');
    }
    const tid = String(args.tid ?? '');
    const page = String(args.page ?? 1);
    const filter = Boolean(args.filter ?? false);
    const extend = args.extend && typeof args.extend === 'object' ? args.extend : {};
    const raw = await spider.category(tid, page, filter, extend);
    return parseResultJson(raw);
  }

  if (method === 'detail') {
    if (typeof spider.detail !== 'function') {
      throw new Error('JS 爬虫未实现 detail 方法');
    }
    const id = String(args.id ?? '');
    const raw = await spider.detail(id);
    return parseResultJson(raw);
  }

  if (method === 'search') {
    if (typeof spider.search !== 'function') {
      return { list: [] };
    }
    const wd = String(args.keyword ?? args.wd ?? '');
    const quick = Boolean(args.quick ?? false);
    const pg = Number(args.page ?? 1);
    const raw = await spider.search(wd, quick, pg);
    return parseResultJson(raw);
  }

  if (method === 'play') {
    if (typeof spider.play !== 'function') {
      throw new Error('JS 爬虫未实现 play 方法');
    }
    const flag = String(args.flag ?? '');
    const id = String(args.id ?? '');
    const flags = Array.isArray(args.flags) ? args.flags : [];
    const raw = await spider.play(flag, id, flags);
    return parseResultJson(raw);
  }

  throw new Error(`未知 JS 爬虫方法: ${method}`);
}

parentPort.on('message', async msg => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'async-http-res') {
    const resolver = asyncHttpPending.get(msg.reqId);
    if (resolver) {
      asyncHttpPending.delete(msg.reqId);
      resolver(msg.res || { headers: {}, content: '' });
    }
    return;
  }

  if (msg.type === 'call') {
    try {
      const data = await executeMethod(msg.method, msg.args);
      parentPort.postMessage({ type: 'call-res', id: msg.id, ok: true, data });
    } catch (err) {
      parentPort.postMessage({
        type: 'call-res',
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
});

parentPort.postMessage({ type: 'ready' });
