import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OKHTTP_UA = 'okhttp/3.15';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REFRESH_FAIL_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const refreshFailCooldown = new Map();

const EMPTY_MODULE_CODE = `
const empty = null;
export default empty;
export const JSEncrypt = empty;
export const NodeRSA = empty;
export const pako = empty;
export const JSON5 = empty;
export const mb = empty;
export const parse = empty;
export const stringify = empty;
export const inflate = empty;
export const deflate = empty;
export const gzip = empty;
export const ungzip = empty;
export const encrypt = empty;
export const decrypt = empty;
export function gbkTool() { return { encode: s => encodeURIComponent(s), decode: s => decodeURIComponent(s) }; }
`;

let libDir = '';
let cacheDir = '';

export async function initialize(data) {
  libDir = data?.libDir || '';
  cacheDir = data?.cacheDir || '';
}

function isInvalidModuleContent(content) {
  if (!content || typeof content !== 'string') return true;
  let trim = content.trim();
  if (trim.startsWith('\uFEFF')) trim = trim.slice(1).trim();
  if (!trim) return true;
  const lower = trim.slice(0, 200).toLowerCase();
  return (
    lower.startsWith('<!doctype') ||
    lower.startsWith('<html') ||
    lower.startsWith('<head') ||
    lower.startsWith('<body') ||
    lower.startsWith('<script') ||
    lower.startsWith('<?xml') ||
    lower.startsWith('{"code":404') ||
    lower.startsWith('404 not found') ||
    lower.startsWith('404:') ||
    lower === 'not found'
  );
}

function findBundledLib(nameOrPath) {
  if (!libDir) return null;
  let cleaned = String(nameOrPath || '').trim();
  if (!cleaned) return null;
  // Strip query / hash
  cleaned = cleaned.split(/[?#]/)[0];
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // ignore
  }
  const base = path.basename(cleaned);
  const candidates = [base];
  if (base === 'cheerio.js') candidates.push('cheerio.min.js');
  if (base === 'crypto-js.min.js') candidates.push('crypto-js.js');
  for (const name of candidates) {
    const full = path.join(libDir, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return null;
}

function hasEsmSyntax(source) {
  // Strip leading BOM and block/line comments at start for quick inspection
  // Look for actual ES module syntax (export / import declarations)
  if (/(?:^|[;\n\r])\s*export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|\{|\*)/m.test(source)) {
    return true;
  }
  if (/(?:^|[;\n\r])\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"][^'"]+['"]/m.test(source)) {
    return true;
  }
  // Minified files often have `export{...}` or `export default{...}` without spaces after `;` or `}`
  if (/[;}\n\r]export(?:\s+default\b|\s*\{|\s+(?:const|let|var|function|class)\b)/.test(source)) {
    return true;
  }
  return false;
}

function wrapIfUmd(source) {
  if (hasEsmSyntax(source)) {
    return source;
  }
  return `;(function(){\n${source}\n}).call(globalThis);\nexport default undefined;\n`;
}

async function fetchRemoteModule(url) {
  const hash = crypto.createHash('md5').update(url).digest('hex');
  const modulesDir = cacheDir ? path.join(cacheDir, 'modules') : '';
  const cachePath = modulesDir ? path.join(modulesDir, `${hash}.js`) : '';
  let staleCached = null;

  if (cachePath && fs.existsSync(cachePath)) {
    try {
      const stat = fs.statSync(cachePath);
      if (stat.size > 0) {
        const cached = fs.readFileSync(cachePath, 'utf8');
        if (!isInvalidModuleContent(cached)) {
          const cooldownUntil = refreshFailCooldown.get(hash) ?? 0;
          if (Date.now() - stat.mtimeMs < CACHE_TTL_MS || Date.now() < cooldownUntil) {
            return cached;
          }
          staleCached = cached;
        }
      }
    } catch {
      // fall through to network
    }
  }

  let lastErr = null;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': OKHTTP_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(staleCached ? 8_000 : 15_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const text = await res.text();
    if (isInvalidModuleContent(text)) {
      throw new Error(`Invalid module content from ${url}`);
    }

    if (cachePath) {
      try {
        fs.mkdirSync(modulesDir, { recursive: true });
        const tmp = `${cachePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, cachePath);
      } catch {
        // ignore cache write failure
      }
    }
    refreshFailCooldown.delete(hash);
    return text;
  } catch (err) {
    lastErr = err;
  }

  if (staleCached !== null) {
    refreshFailCooldown.set(hash, Date.now() + REFRESH_FAIL_COOLDOWN_MS);
    return staleCached;
  }
  throw lastErr;
}

function decodeVirtualUrl(virtualUrl) {
  if (virtualUrl.startsWith('tvbox-js://entry/')) {
    return { kind: 'entry', realUrl: decodeURIComponent(virtualUrl.slice('tvbox-js://entry/'.length)) };
  }
  if (virtualUrl.startsWith('tvbox-js://remote/')) {
    return { kind: 'remote', realUrl: decodeURIComponent(virtualUrl.slice('tvbox-js://remote/'.length)) };
  }
  if (virtualUrl.startsWith('tvbox-js://lib/')) {
    return { kind: 'lib', realUrl: decodeURIComponent(virtualUrl.slice('tvbox-js://lib/'.length)) };
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('tvbox-js://')) {
    return { url: specifier, shortCircuit: true };
  }

  // assets://js/lib/... -> bundled lib
  if (specifier.startsWith('assets://')) {
    const localPath = findBundledLib(specifier);
    if (localPath) {
      return {
        url: `tvbox-js://lib/${encodeURIComponent(path.basename(localPath))}`,
        shortCircuit: true,
      };
    }
    return {
      url: `tvbox-js://lib/${encodeURIComponent(path.basename(specifier))}`,
      shortCircuit: true,
    };
  }

  // Direct HTTP/HTTPS ESM import
  if (/^https?:\/\//i.test(specifier)) {
    return {
      url: `tvbox-js://remote/${encodeURIComponent(specifier)}`,
      shortCircuit: true,
    };
  }

  // Relative import inside a tvbox-js:// module
  const parentInfo = context.parentURL ? decodeVirtualUrl(context.parentURL) : null;
  if (parentInfo && (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/'))) {
    if (parentInfo.kind === 'entry' || parentInfo.kind === 'remote') {
      try {
        const resolvedUrl = new URL(specifier, parentInfo.realUrl).toString();
        return {
          url: `tvbox-js://remote/${encodeURIComponent(resolvedUrl)}`,
          shortCircuit: true,
        };
      } catch {
        // fall through to bundled lib check
      }
    }
    const localPath = findBundledLib(specifier);
    if (localPath) {
      return {
        url: `tvbox-js://lib/${encodeURIComponent(path.basename(localPath))}`,
        shortCircuit: true,
      };
    }
  }

  // Bare library names imported by TVBox scripts (e.g., '模板.js', 'gbk.js', 'cheerio.min.js')
  if (parentInfo || /\.(?:js|mjs)$/i.test(specifier)) {
    const localPath = findBundledLib(specifier);
    if (localPath) {
      return {
        url: `tvbox-js://lib/${encodeURIComponent(path.basename(localPath))}`,
        shortCircuit: true,
      };
    }
  }

  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  const info = decodeVirtualUrl(url);
  if (!info) {
    return nextLoad(url, context);
  }

  if (info.kind === 'lib') {
    const localPath = findBundledLib(info.realUrl);
    if (localPath) {
      const raw = fs.readFileSync(localPath, 'utf8');
      return {
        format: 'module',
        source: wrapIfUmd(raw),
        shortCircuit: true,
      };
    }
    return {
      format: 'module',
      source: EMPTY_MODULE_CODE,
      shortCircuit: true,
    };
  }

  if (info.kind === 'entry') {
    let raw = await fetchRemoteModule(info.realUrl);
    if (raw.startsWith('\uFEFF')) raw = raw.slice(1);
    if (raw.includes('__JS_SPIDER__') && !raw.includes('export default')) {
      raw = raw.replace(/__JS_SPIDER__\s*=/, 'export default ');
    }
    return {
      format: 'module',
      source: raw,
      shortCircuit: true,
    };
  }

  // info.kind === 'remote' (dependency imported by entry or another remote module)
  try {
    let raw = await fetchRemoteModule(info.realUrl);
    if (raw.startsWith('\uFEFF')) raw = raw.slice(1);
    return {
      format: 'module',
      source: wrapIfUmd(raw),
      shortCircuit: true,
    };
  } catch {
    // Fallback to bundled lib with matching filename (e.g. ./模板.js, ./gbk.js, ./cheerio.min.js)
    const localPath = findBundledLib(info.realUrl);
    if (localPath) {
      const raw = fs.readFileSync(localPath, 'utf8');
      return {
        format: 'module',
        source: wrapIfUmd(raw),
        shortCircuit: true,
      };
    }
    return {
      format: 'module',
      source: EMPTY_MODULE_CODE,
      shortCircuit: true,
    };
  }
}
