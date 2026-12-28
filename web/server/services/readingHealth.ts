import type { DatabaseSync } from 'node:sqlite';
import type { ReadingHealth, ReadingHealthStage } from '../shared/reading.js';
import { type Source, type runSource } from './readingSources.js';
import { sourceRequest } from './readingTransport.js';

function sample(source: Source) {
  if (source.type === 'legado') {
    if (/古诗集|国学梦/.test(source.name)) return '西游记';
    if (source.name.includes('纵横')) return '无敌天命';
    if (source.name.includes('晋江')) return '天官赐福';
    return '诡秘之主';
  }
  const samples: [RegExp, string][] = [
    [/快看/, '非人哉'], [/腾讯动漫/, '狐妖小红娘'], [/xkcd 中文站/, '大峡谷'], [/xkcd/i, '1234'],
    [/咚漫/, '女神降临'], [/崩坏/, '崩坏'], [/泰拉/, '罗德岛'], [/漫本/, '兮兮罗曼史'],
    [/漫画1234|漫画160/, '斗罗大陆'], [/comick/i, 'Naruto'], [/米卡/, '猫'], [/嬉皮/, '皇帝'],
  ];
  return samples.find(([pattern]) => pattern.test(source.name))?.[1] || '柯南';
}

async function checkImage(url: string, referer?: string) {
  await sourceRequest(url, { headers: referer ? { referer } : {} }, true);
}

export function createSourceHealth(db: DatabaseSync, sources: () => Source[], execute: typeof runSource,
  image = checkImage) {
  db.exec('CREATE TABLE IF NOT EXISTS reading_health (id TEXT PRIMARY KEY, result TEXT)');
  const results = new Map<string, ReadingHealth>();
  for (const row of db.prepare('SELECT * FROM reading_health').all()) {
    results.set(String(row.id), JSON.parse(String(row.result)));
  }
  const running = new Map<string, Promise<void>>();
  const queued = new Set<string>();
  let stopped = false;
  const info = (id: string) => results.get(id);
  const degraded = (id: string) => !!info(id)?.degraded;

  async function test(source: Source) {
    const start = Date.now();
    let stage: ReadingHealthStage = 'search';
    try {
      const keyword = sample(source);
      const hits = await execute(source, 'search', { keyword });
      const matches = hits.filter(h => h.title && h.id)
        .sort((a, b) => Number(b.title === keyword) - Number(a.title === keyword));
      if (!matches.length) { stage = 'empty'; return; }
      stage = 'toc';
      // One unavailable or locked work shouldn't mark an otherwise readable provider down.
      for (const hit of matches.slice(0, 2)) {
        if (stopped) return;
        try {
          const toc = await execute(source, 'toc', { id: hit.id });
          const chapter = toc.chapters.find(c => c.title && !c.title.startsWith('🔒'));
          if (!chapter) continue;
          stage = source.type === 'legado' ? 'text' : 'image';
          const args = { id: hit.id, chapter: chapter.id };
          const content = await execute(source, 'content', args);
          if (stage === 'text') {
            const text = content.text?.trim();
            if (!text || text.length < 25 || /^(请先登录|章节不存在|请完成验证|本章为VIP章节)/i.test(text)) continue;
          } else {
            let page = content.pages?.[0];
            if (!page?.url) continue;
            if (page.deferred) page = await execute(source, 'image', { ...args, url: page.url });
            await image(page.url, page.referer);
          }
          stage = 'ok';
          break;
        } catch {
          if (Date.now() - start > 10000) break;
        }
      }
    } catch {
      // Only publish the failing phase. Upstream errors can contain private request parameters.
    } finally {
      if (!stopped && sources().some(s => s.id === source.id && s.enabled && s.rule === source.rule)) {
        const previous = info(source.id)?.failures || 0;
        const failures = stage === 'ok' ? 0 : stage === 'empty' ? previous : previous + 1;
        const result = { checked: Date.now(), elapsed: Date.now() - start, stage, failures, degraded: failures >= 2 };
        results.set(source.id, result);
        db.prepare('INSERT OR REPLACE INTO reading_health VALUES(?,?)').run(source.id, JSON.stringify(result));
      }
    }
  }

  function probe(source: Source) {
    if (!running.has(source.id)) {
      running.set(source.id, test(source).finally(() => running.delete(source.id)));
    }
    return running.get(source.id)!;
  }

  async function schedule(force = false) {
    if (stopped || queued.size) return;
    for (const s of sources()) {
      const last = info(s.id);
      if (s.enabled && (force || !last || Date.now() - last.checked >= (last.failures ? 3600000 : 12 * 3600000))) queued.add(s.id);
    }
    for (const id of queued) {
      if (stopped) return;
      const source = sources().find(s => s.enabled && s.id === id);
      try { if (source) await probe(source); }
      finally { queued.delete(id); }
    }
  }
  function forget(id: string) {
    results.delete(id);
    db.prepare('DELETE FROM reading_health WHERE id=?').run(id);
  }
  return { info, degraded, probe, schedule, forget,
    pending: (id: string) => running.has(id) || queued.has(id),
    stop() { stopped = true; queued.clear(); },
  };
}
