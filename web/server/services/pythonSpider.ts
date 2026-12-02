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
  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    // 24 小时内直接复用缓存脚本
    if (Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000 && stat.size > 0) {
      return filePath;
    }
  }

  const { res, text } = await fetchAuthSafe(site.api, { ua: OKHTTP_UA, timeoutMs: 15_000 });
  if (!res.ok || !text.trim()) {
    throw new Error(`下载 Python 爬虫脚本失败 (HTTP ${res.status})`);
  }
  fs.writeFileSync(filePath, text, 'utf8');
  return filePath;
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
