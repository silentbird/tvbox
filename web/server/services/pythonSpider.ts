import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SiteBean } from '../types.js';
import { store } from './store.js';
import { fetchAuthSafe, OKHTTP_UA } from './tvboxDecode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PY_CACHE_DIR = path.join(store.dataDir, 'py-spiders');
const PY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PY_REFRESH_FAIL_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const refreshFailCooldown = new Map<string, number>();

function isInvalidPythonScript(content: string): boolean {
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return true;
  const head = trimmed.slice(0, 200).toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<?xml')
  );
}

function resolveRunnerPath(): string {
  const candidates = [
    path.resolve(__dirname, '../py-spider-runner.py'),
    path.resolve(__dirname, '../../server/py-spider-runner.py'),
    path.resolve(process.cwd(), 'server/py-spider-runner.py'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('找不到 py-spider-runner.py');
}

async function ensureLocalScript(site: SiteBean): Promise<string> {
  fs.mkdirSync(PY_CACHE_DIR, { recursive: true });
  const hash = crypto.createHash('md5').update(site.api).digest('hex');
  const filePath = path.join(PY_CACHE_DIR, `${hash}.py`);
  let hasStaleCache = false;
  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    if (stat.size > 0) {
      hasStaleCache = true;
      // 24 小时内直接复用缓存脚本；若远端仓库失效（如 Gitee 423/404），在冷却期内直接复用本地缓存
      const cooldownUntil = refreshFailCooldown.get(hash) ?? 0;
      if (Date.now() - stat.mtimeMs < PY_CACHE_TTL_MS || Date.now() < cooldownUntil) {
        return filePath;
      }
    }
  }

  let failureReason = '';
  try {
    const { res, text } = await fetchAuthSafe(site.api, {
      ua: OKHTTP_UA,
      timeoutMs: hasStaleCache ? 8_000 : 15_000,
    });
    if (res.ok && !isInvalidPythonScript(text)) {
      const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, filePath);
      refreshFailCooldown.delete(hash);
      return filePath;
    }
    failureReason = res.ok ? '返回内容无效' : `HTTP ${res.status}`;
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  if (hasStaleCache) {
    refreshFailCooldown.set(hash, Date.now() + PY_REFRESH_FAIL_COOLDOWN_MS);
    console.warn(
      `[pythonSpider] 刷新脚本失败 (${site.name}: ${failureReason})，继续复用本地缓存脚本`,
    );
    return filePath;
  }

  throw new Error(`下载 Python 爬虫脚本失败 (${failureReason})`);
}

export async function runPythonSpider(
  site: SiteBean,
  method: 'home' | 'category' | 'detail' | 'search' | 'play',
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const scriptPath = await ensureLocalScript(site);
  const runnerPath = resolveRunnerPath();
  const pythonBin = process.env.PYTHON_BIN || 'python3';

  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, [runnerPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error(`Python 爬虫 "${site.name}" 执行超时`));
    }, 22_000);

    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 ${pythonBin}: ${err.message}`));
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          ok?: boolean;
          data?: Record<string, unknown>;
          error?: string;
        };
        if (!parsed.ok) {
          reject(new Error(parsed.error || `Python 爬虫返回错误 (exit=${code})`));
          return;
        }
        resolve(parsed.data && typeof parsed.data === 'object' ? parsed.data : {});
      } catch {
        reject(
          new Error(
            `Python 爬虫输出解析失败 (exit=${code}): ${(stderr || stdout).trim().slice(0, 200)}`,
          ),
        );
      }
    });

    child.stdin.write(
      JSON.stringify({
        scriptPath,
        method,
        ext: site.ext ?? '',
        args,
      }),
    );
    child.stdin.end();
  });
}
