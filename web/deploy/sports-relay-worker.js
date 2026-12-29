/**
 * CineBox Sports Schedule & Wikisport Fast Relay (Cloudflare Worker)
 *
 * 用途：
 *   1. 通用 HTML 中继（?url=...）：解决国内机房直连 90zhibo / wikisport 返回 403 问题
 *   2. 极速边缘单跳解析（?mode=wikisport&rawId=...）：在 Cloudflare 边缘节点一次性串完
 *      90zhibo -> wikisport browse -> live -> api/stream -> play -> wikisport.info -> luvas.click，
 *      把浏览器侧原本 7 次往返压缩为 1 次 HTTP 请求，大幅降低冷启动延迟。
 *
 * 可选环境变量（Cloudflare Worker Settings -> Variables）：
 *   - RELAY_TOKEN: 自定义密钥，配置后仅携带相同 X-Relay-Token 的请求允许转发
 *   - ALLOWED_HOSTS: 逗号分隔的允许转发域名后缀，默认 "90zhibo.com,wikisport.cc,wikisport.info,luvas.click"
 */

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeBase64Loose(input) {
  const normalized = String(input || '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return atob(padded);
}

function decodeAtobUrl(html) {
  const re = /atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const decoded = decodeBase64Loose(m[1]).trim();
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch {
      // ignore
    }
  }
  return null;
}

function parseBrowsePath(html) {
  const re = /window\.location\s*=\s*atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const decoded = decodeBase64Loose(m[1]).trim();
      if (decoded.startsWith('/') || /^https?:\/\//i.test(decoded)) return decoded;
    } catch {
      // ignore
    }
  }
  return null;
}

function parseLivePage(html) {
  const apiMatch = /data-api\s*=\s*["']([^"']+)["']/i.exec(html);
  const tokenMatch = /data-token\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!apiMatch || !tokenMatch) return null;
  try {
    let apiUrl = decodeBase64Loose(apiMatch[1].replace(/&amp;/g, '&')).trim();
    if (apiUrl.startsWith('//')) apiUrl = `https:${apiUrl}`;
    if (!/^https:\/\//i.test(apiUrl)) return null;
    const token = tokenMatch[1].trim();
    return token ? { apiUrl, token } : null;
  } catch {
    return null;
  }
}

const WIKISPORT_HLS_SOURCE = /^(?:(?:https:\/\/wikisport\.cc)?\/p\/ah\.html\?url=(.+)|https:\/\/[^?#]+\.m3u8(?:[?#].*)?)$/i;

function decodePlayOption(html) {
  const arrMatch = /const\s+data\s*=\s*(\[[\s\S]*?\]);/.exec(html);
  if (!arrMatch) return null;
  let data;
  try {
    data = JSON.parse(arrMatch[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(data) || data.some(item => typeof item !== 'string')) return null;
  const digitMap = { l: 'a', s: 'b', k: 'c', v: 'd', z: 'e', o: 'f' };
  const hexParts = data
    .map(item => item.replace(/[lskvzo]/g, ch => digitMap[ch] || ch))
    .reverse()
    .map(item => item.replace(/^_0x/, ''));
  let decoded = '';
  for (const hex of hexParts) {
    if (hex.length % 2 !== 0) return null;
    for (let i = 0; i < hex.length; i += 2) {
      const code = Number.parseInt(hex.slice(i, i + 2), 16);
      if (!Number.isFinite(code)) return null;
      decoded += String.fromCharCode(code);
    }
  }
  try {
    const option = JSON.parse(decodeBase64Loose(decoded));
    if (typeof option.url === 'string' && (/^https?:\/\//i.test(option.url) || WIKISPORT_HLS_SOURCE.test(option.url))) {
      return { url: option.url, type: typeof option.type === 'string' ? option.type : undefined };
    }
  } catch {
    // ignore
  }
  return null;
}

function parseLuvasUrls(html) {
  const match = /const\s+CONFIG\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/i.exec(html);
  if (match) {
    try {
      const cfg = JSON.parse(match[1]);
      if (Array.isArray(cfg.urls)) {
        const urls = Array.from(new Set(cfg.urls.filter(u => typeof u === 'string' && /^https:\/\//i.test(u))));
        if (urls.length > 0) {
          return {
            urls: urls.slice(0, 4),
            expires: typeof cfg.expires === 'number' ? cfg.expires : undefined,
            channel: typeof cfg.channel === 'string' ? cfg.channel : undefined,
          };
        }
      }
    } catch {
      // ignore
    }
  }
  const normalized = html.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
  const re = /https:\/\/[^"'\s<>\\]+?\.m3u8(?:\?[^"'\s<>\\]*)?/gi;
  const found = new Set();
  let m;
  while ((m = re.exec(normalized)) !== null) found.add(m[0]);
  return found.size > 0 ? { urls: Array.from(found).slice(0, 4) } : null;
}

async function edgeFetchText(url, referer, init = {}) {
  const headers = new Headers({
    'User-Agent': BROWSER_UA,
    Accept: 'text/html,application/json,application/xhtml+xml,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(init.headers || {}),
  });
  if (referer) headers.set('Referer', referer);
  const res = await fetch(url, {
    method: init.method || 'GET',
    headers,
    body: init.body,
    redirect: 'follow',
  });
  const text = await res.text();
  return { status: res.status, text, finalUrl: res.url || url };
}

async function resolveWikisportOnEdge(reqUrl, cfCountry) {
  const rawId = (reqUrl.searchParams.get('rawId') || '').trim();
  const browseInput = (reqUrl.searchParams.get('browseUrl') || '').trim();
  const base = (reqUrl.searchParams.get('base') || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const sf = reqUrl.searchParams.get('sf') === '0' ? '0' : '1';
  const cc = (reqUrl.searchParams.get('cc') || cfCountry || '').trim().toUpperCase().slice(0, 8);

  let browseUrl = browseInput;
  if (!browseUrl) {
    if (!rawId) return { ok: false, error: 'Missing rawId or browseUrl' };
    const z90Url = `${base}/zhibo.html?id=${encodeURIComponent(rawId)}`;
    const z90 = await edgeFetchText(z90Url, `${base}/`);
    const decoded = decodeAtobUrl(z90.text);
    if (!decoded) return { ok: false, error: 'Failed to decode 90zhibo redirect', status: z90.status };
    browseUrl = decoded;
  }

  if (WIKISPORT_HLS_SOURCE.test(browseUrl)) return { ok: true, browseUrl, playUrl: browseUrl };

  let host;
  try {
    host = new URL(browseUrl).hostname.toLowerCase();
  } catch {
    return { ok: false, browseUrl, error: 'Invalid browseUrl' };
  }
  if (host !== 'wikisport.cc' && !host.endsWith('.wikisport.cc')) {
    return { ok: true, browseUrl, urls: [], nonWikisport: true };
  }

  const browse = await edgeFetchText(browseUrl, `${base}/`);
  const livePath = parseBrowsePath(browse.text);
  if (!livePath) return { ok: false, browseUrl, error: 'Failed to parse wikisport browse path' };
  const liveUrl = new URL(livePath, 'https://wikisport.cc').toString();

  const live = await edgeFetchText(liveUrl, 'https://wikisport.cc/live/browse');
  const page = parseLivePage(live.text);
  if (!page) return { ok: false, browseUrl, error: 'Failed to parse wikisport live page token' };

  const body = new URLSearchParams({ api: 'stream', token: page.token, cc, sf }).toString();
  const streamsRes = await edgeFetchText(page.apiUrl, 'https://wikisport.cc/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Origin: 'https://wikisport.cc',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body,
  });

  let streamData;
  try {
    streamData = JSON.parse(streamsRes.text);
  } catch {
    return { ok: false, browseUrl, error: `Invalid wikisport stream response (${streamsRes.status})` };
  }
  const firstToken = Array.isArray(streamData?.streams)
    ? streamData.streams.find(s => s && typeof s.token === 'string' && s.token.trim())?.token?.trim()
    : '';
  if (!firstToken) {
    return { ok: false, browseUrl, code: streamData?.code, error: 'No streams available' };
  }

  const playPageUrl = `https://wikisport.cc/play?token=${encodeURIComponent(firstToken)}`;
  const playPage = await edgeFetchText(playPageUrl, liveUrl);
  const option = decodePlayOption(playPage.text);
  if (!option) return { ok: false, browseUrl, error: 'Failed to decode wikisport play option' };
  if (WIKISPORT_HLS_SOURCE.test(option.url)) {
    // 由观看端验证嵌入的清单，不在 Worker 上请求任意 url 参数。
    return { ok: true, browseUrl, playUrl: option.url, title: streamData.title };
  }

  let currentUrl = option.url;
  let ref = 'https://wikisport.cc/';
  for (let hop = 0; hop < 3; hop++) {
    const hopRes = await edgeFetchText(currentUrl, ref);
    const parsed = parseLuvasUrls(hopRes.text);
    if (parsed && parsed.urls.length > 0) {
      return {
        ok: true,
        browseUrl,
        urls: parsed.urls,
        expires: parsed.expires,
        channel: parsed.channel,
        title: typeof streamData.title === 'string' ? streamData.title : undefined,
      };
    }
    const iframeMatch = /<iframe[^>]+src\s*=\s*["']([^"']+)["']/i.exec(hopRes.text);
    if (!iframeMatch) break;
    ref = hopRes.finalUrl;
    currentUrl = new URL(iframeMatch[1].replace(/&amp;/g, '&'), hopRes.finalUrl).toString();
  }

  return { ok: false, browseUrl, error: 'Failed to extract m3u8 from player page' };
}

export default {
  async fetch(request, env) {
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'X-Relay-Token, Content-Type',
    };
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405, headers: corsHeaders });
    }

    const expectedToken = String(env.RELAY_TOKEN || '').trim();
    if (expectedToken) {
      const got = String(request.headers.get('x-relay-token') || '').trim();
      if (got !== expectedToken) {
        return new Response('Unauthorized', { status: 401, headers: corsHeaders });
      }
    }

    const reqUrl = new URL(request.url);
    if (reqUrl.searchParams.get('mode') === 'wikisport') {
      try {
        const result = await resolveWikisportOnEdge(reqUrl, request.cf?.country || '');
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: {
            ...corsHeaders,
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          {
            status: 200,
            headers: {
              ...corsHeaders,
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            },
          },
        );
      }
    }

    const targetRaw = reqUrl.searchParams.get('url');
    if (!targetRaw) {
      return new Response('CineBox Sports Relay OK. Pass ?url=https://www.90zhibo.com/live/wangqiu/', {
        status: 200,
        headers: { ...corsHeaders, 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    let target;
    try {
      target = new URL(targetRaw);
    } catch {
      return new Response('Invalid url', { status: 400, headers: corsHeaders });
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return new Response('Unsupported protocol', { status: 400, headers: corsHeaders });
    }

    const allowedList = String(
      env.ALLOWED_HOSTS || '90zhibo.com,wikisport.cc,wikisport.info,luvas.click',
    )
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    const host = target.hostname.toLowerCase();
    const allowed = allowedList.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
    if (!allowed) {
      return new Response(`Host not allowed: ${host}`, { status: 403, headers: corsHeaders });
    }

    const headers = new Headers({
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    });
    const referer = reqUrl.searchParams.get('referer');
    if (referer && /^https?:\/\//i.test(referer)) {
      headers.set('Referer', referer);
    }

    const upstream = await fetch(target.href, {
      method: 'GET',
      headers,
      redirect: 'follow',
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        ...corsHeaders,
        'content-type': upstream.headers.get('content-type') || 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  },
};
