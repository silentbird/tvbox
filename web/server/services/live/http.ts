import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

interface HealthyIpEntry {
  ip: string;
  at: number;
}

const healthyIpCache = new Map<string, HealthyIpEntry>();
const HEALTHY_TTL_MS = 5 * 60 * 1000;

export interface ResilientResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: () => Promise<string>;
  json: <T = unknown>() => Promise<T>;
}

function decodeBody(buf: Buffer, encoding?: string): Buffer {
  const enc = (encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
  } catch {
    // return raw buffer if decompression fails
  }
  return buf;
}

function requestViaIp(
  parsed: URL,
  ip: string,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const req = mod.request(
      {
        host: ip,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method,
        headers: {
          ...options.headers,
          Host: parsed.host,
          'Accept-Encoding': 'gzip, deflate, br',
        },
        ...(isHttps ? { servername: parsed.hostname } : {}),
        timeout: options.timeoutMs,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const decoded = decodeBody(raw, res.headers['content-encoding']);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: decoded,
          });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`连接超时 (${ip})`));
    });
    req.on('error', reject);

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

/**
 * 面向多 IP CDN（如 B 站 api.bilibili.com / api.live.bilibili.com）的高可用 HTTP 请求：
 * - 解决 Docker 容器内 Node fetch 单 IP 卡死问题（当 DNS 返回的第一个 IPv4 丢包不可达时，
 *   按 250ms 错峰探测所有 IPv4 并缓存最先成功响应的健康 IP）。
 */
export async function resilientFetch(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<ResilientResponse> {
  const parsed = new URL(rawUrl);
  const method = options.method || 'GET';
  const headers = options.headers || {};
  const timeoutMs = options.timeoutMs ?? 6000;

  let ips: string[] = [];
  try {
    const looked = await dns.lookup(parsed.hostname, { all: true });
    const v4 = looked.filter(a => a.family === 4).map(a => a.address);
    const v6 = looked.filter(a => a.family === 6).map(a => a.address);
    ips = [...new Set([...v4, ...(v4.length ? [] : v6)])];
  } catch {
    ips = [parsed.hostname];
  }

  const cached = healthyIpCache.get(parsed.hostname);
  if (cached && Date.now() - cached.at < HEALTHY_TTL_MS) {
    ips = [cached.ip, ...ips.filter(ip => ip !== cached.ip)];
  }

  if (ips.length <= 1) {
    const ip = ips[0] || parsed.hostname;
    const res = await requestViaIp(parsed, ip, { method, headers, body: options.body, timeoutMs });
    return {
      status: res.status,
      headers: res.headers,
      text: async () => res.body.toString('utf8'),
      json: async <T = unknown>() => JSON.parse(res.body.toString('utf8')) as T,
    };
  }

  // 错峰竞速（RFC 8305 风格）：先试主/缓存 IP，300ms 未返回则并发拉起后续备选 IP
  const candidates = ips.slice(0, 4);
  const result = await new Promise<{
    ip: string;
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }>((resolve, reject) => {
    let settled = false;
    let failed = 0;
    let lastErr: Error = new Error('所有上游节点均不可达');
    const timers: NodeJS.Timeout[] = [];

    const clearAll = () => {
      for (const t of timers) clearTimeout(t);
    };

    const launch = (ip: string) => {
      if (settled) return;
      requestViaIp(parsed, ip, {
        method,
        headers,
        body: options.body,
        timeoutMs,
      })
        .then(res => {
          if (settled) return;
          settled = true;
          clearAll();
          resolve({ ip, ...res });
        })
        .catch(err => {
          failed += 1;
          lastErr = err instanceof Error ? err : new Error(String(err));
          if (!settled && failed >= candidates.length) {
            settled = true;
            clearAll();
            reject(lastErr);
          }
        });
    };

    candidates.forEach((ip, idx) => {
      if (idx === 0) {
        launch(ip);
      } else {
        timers.push(setTimeout(() => launch(ip), idx * 300));
      }
    });
  });

  healthyIpCache.set(parsed.hostname, { ip: result.ip, at: Date.now() });

  return {
    status: result.status,
    headers: result.headers,
    text: async () => result.body.toString('utf8'),
    json: async <T = unknown>() => JSON.parse(result.body.toString('utf8')) as T,
  };
}
