/**
 * CineBox Sports Schedule Relay (Cloudflare Worker)
 *
 * 用途：
 *   当服务端所在机房 IP（如国内 VPS）直连 90zhibo 等体育赛程导航站返回 403 时，
 *   可将本脚本粘贴到免费的 Cloudflare Worker（10万次/天免费额度），
 *   再在 CineBox「体育赛事 -> 源与通道设置」中填入 Worker 地址即可全端通用。
 *
 * 可选环境变量（Cloudflare Worker Settings -> Variables）：
 *   - RELAY_TOKEN: 自定义密钥，配置后仅携带相同 X-Relay-Token 的请求允许转发
 *   - ALLOWED_HOSTS: 逗号分隔的允许转发域名后缀，默认 "90zhibo.com,wikisport.cc"
 */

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
        return new Response('Unauthorized', { status: 401 });
      }
    }

    const reqUrl = new URL(request.url);
    const targetRaw = reqUrl.searchParams.get('url');
    if (!targetRaw) {
      return new Response('CineBox Sports Relay OK. Pass ?url=https://www.90zhibo.com/live/wangqiu/', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    let target;
    try {
      target = new URL(targetRaw);
    } catch {
      return new Response('Invalid url', { status: 400 });
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return new Response('Unsupported protocol', { status: 400 });
    }

    const allowedList = String(env.ALLOWED_HOSTS || '90zhibo.com,wikisport.cc')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    const host = target.hostname.toLowerCase();
    const allowed = allowedList.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
    if (!allowed) {
      return new Response(`Host not allowed: ${host}`, { status: 403 });
    }

    const headers = new Headers({
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
