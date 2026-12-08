import fs from 'node:fs';
import path from 'node:path';
import type { VodMetadata } from '../types.js';
import { store } from './store.js';
import { isEpisodeSeasonMismatch } from './tmdb.js';

interface CacheEntry {
  results: Record<string, string>;
  date: number;
}

const UNMATCHED_RETRY_MS = 24 * 3600 * 1000;

class EpisodeAIMatcherService {
  private cacheDir: string;
  private inFlight = new Map<string, Promise<Record<string, string>>>();

  constructor() {
    this.cacheDir = path.join(store.dataDir, 'tmdb-episodes-ai');
  }

  isConfigured(): boolean {
    const s = store.getAiMatchSettings();
    return Boolean(s.enabled && s.baseURL && s.apiKey && s.model);
  }

  private completionsUrl(): string | null {
    const s = store.getAiMatchSettings();
    let base = s.baseURL.replace(/\/+$/, '');
    if (!base) return null;
    if (!base.endsWith('/chat/completions')) {
      base += '/chat/completions';
    }
    return base;
  }

  private cacheFile(key: string): string {
    const encoded = Buffer.from(key, 'utf8')
      .toString('base64')
      .replaceAll('/', '_')
      .replaceAll('+', '-')
      .replaceAll('=', '');
    return path.join(this.cacheDir, `${encoded}.json`);
  }

  private readCache(key: string): CacheEntry | null {
    const file = this.cacheFile(key);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as CacheEntry;
    } catch {
      return null;
    }
  }

  private writeCache(key: string, entry: CacheEntry): void {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cacheFile(key), JSON.stringify(entry), 'utf8');
    } catch {
      // ignore
    }
  }

  cachedCount(): number {
    try {
      if (!fs.existsSync(this.cacheDir)) return 0;
      return fs.readdirSync(this.cacheDir).filter(f => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  clearCache(): void {
    try {
      fs.rmSync(this.cacheDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  async testConnection(): Promise<{ ok: boolean; model: string; latencyMs: number }> {
    const s = store.getAiMatchSettings();
    const url = this.completionsUrl();
    if (!url || !s.apiKey || !s.model) {
      throw new Error('请先填写完整的接口地址、API Key 和模型名');
    }
    const start = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s.apiKey}`,
      },
      body: JSON.stringify({
        model: s.model,
        max_tokens: 16,
        temperature: 0,
        messages: [{ role: 'user', content: 'Reply OK' }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`AI 接口返回 HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    return { ok: true, model: s.model, latencyMs: Date.now() - start };
  }

  async matchPending(input: {
    groupKey: string;
    title: string;
    names: string[];
    metadata: VodMetadata;
  }): Promise<Record<string, string>> {
    if (!this.isConfigured() || input.names.length === 0) return {};

    const cached = this.readCache(input.groupKey);
    const staleUnmatched = cached ? Date.now() - cached.date > UNMATCHED_RETRY_MS : true;
    const known: Record<string, string> = {};
    const pending: string[] = [];

    for (const name of input.names) {
      if (isEpisodeSeasonMismatch(name, input.metadata)) {
        known[name] = 'none';
        continue;
      }
      const hit = cached?.results[name];
      if (hit && (hit !== 'none' || !staleUnmatched)) {
        known[name] = hit;
      } else {
        pending.push(name);
      }
    }

    if (pending.length === 0) return known;

    const flightKey = `${input.groupKey}||${[...pending].sort().join('\u0001')}`;
    const existingFlight = this.inFlight.get(flightKey);
    if (existingFlight) {
      const fresh = await existingFlight;
      return { ...known, ...fresh };
    }

    const url = this.completionsUrl();
    const s = store.getAiMatchSettings();
    if (!url) return known;

    const tmdbList = [
      ...input.metadata.episodes.map(
        ep => `E${ep.number}: ${ep.airDate || ''} ${ep.name || ''}`.trim(),
      ),
      ...input.metadata.specials.map(
        ep => `S0E${ep.number}: ${ep.airDate || ''} ${ep.name || ''}`.trim(),
      ),
    ];

    if (tmdbList.length === 0) return known;

    const prompt = [
      `请把下面网盘/站点的视频文件名与《${input.title}》第 ${input.metadata.season ?? 1} 季的 TMDB 分集列表一一对应。`,
      '只返回严格的 JSON 对象：键为原始文件名，值为对应的编号（如 "E1"、"S0E12"），无法对应的填 "none"。不要输出任何解释或代码块标记。',
      '注意：如果文件名或路径中明确标注了其他季数（例如当前匹配第 2 季，但文件标注了 S01 / 第一季），必须填 "none"，切勿跨季归并。',
      '',
      'TMDB 分集列表：',
      ...tmdbList.slice(0, 120),
      '',
      '待匹配文件名：',
      ...pending.slice(0, 80).map(n => `- ${n}`),
    ].join('\n');

    const runPromise = (async (): Promise<Record<string, string>> => {
      const matched: Record<string, string> = {};
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${s.apiKey}`,
          },
          body: JSON.stringify({
            model: s.model,
            temperature: 0,
            messages: [
              { role: 'system', content: '你是精确的影视分集匹配助手，只输出纯 JSON 对象。' },
              { role: 'user', content: prompt },
            ],
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!res.ok) return matched;
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const rawContent = data.choices?.[0]?.message?.content?.trim() || '';
        const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
        if (!jsonMatch) return matched;
        const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

        const latestCached = this.readCache(input.groupKey);
        const merged: Record<string, string> = { ...(latestCached?.results ?? {}) };
        for (const name of pending) {
          const val = parsed[name];
          if (typeof val === 'string' && /^(E\d+|S0E\d+|none)$/i.test(val.trim())) {
            const normalized = val.trim().toLowerCase() === 'none' ? 'none' : val.trim().toUpperCase();
            merged[name] = normalized;
            matched[name] = normalized;
          }
        }
        this.writeCache(input.groupKey, { results: merged, date: Date.now() });
      } catch (err) {
        console.warn('[ai-matcher] AI 分集匹配失败:', err);
      }
      return matched;
    })().finally(() => {
      this.inFlight.delete(flightKey);
    });

    this.inFlight.set(flightKey, runPromise);
    const fresh = await runPromise;
    return { ...known, ...fresh };
  }
}

export const aiMatcherService = new EpisodeAIMatcherService();
