import type { DatabaseSync } from 'node:sqlite';
import type { ReadingHealth, ReadingHealthStage } from '../shared/reading.js';
import {
  inspectComicImage,
  scoreComicNode,
  summarizeComicClarity,
  type ComicImageSample,
} from './comicImageMeta.js';
import { type Source, type runSource } from './readingSources.js';
import { probeDirectImageHeader, sourceRequest } from './readingTransport.js';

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
    [/komiic/i, '柯南'],
  ];
  return samples.find(([pattern]) => pattern.test(source.name))?.[1] || '柯南';
}

function pickSampleIndices(pageCount: number, quotaLimited: boolean): number[] {
  if (pageCount <= 0) return [];
  if (quotaLimited || pageCount === 1) return [0];
  if (pageCount === 2) return [0, 1];
  return [1, Math.floor(pageCount / 2)];
}

async function checkImage(url: string, referer?: string): Promise<ComicImageSample | void> {
  const started = Date.now();
  const res = await sourceRequest(url, { headers: referer ? { referer } : {} }, true);
  const elapsedMs = Date.now() - started;
  const meta = inspectComicImage(res.bytes, res.type);
  if (!meta) return;
  return { ...meta, elapsedMs };
}

export function createSourceHealth(db: DatabaseSync, sources: () => Source[], execute: typeof runSource,
  image: (url: string, referer?: string) => Promise<ComicImageSample | void> = checkImage,
  directProbe: typeof probeDirectImageHeader = probeDirectImageHeader) {
  db.exec('CREATE TABLE IF NOT EXISTS reading_health (id TEXT PRIMARY KEY, result TEXT)');
  const results = new Map<string, ReadingHealth>();
  const passiveUpdatedAt = new Map<string, number>();
  const passiveSamples = new Map<string, ComicImageSample[]>();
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
    let imageSamples: ComicImageSample[] = [];
    let pageCount: number | undefined;
    let directOk: boolean | undefined;
    let directCors: boolean | undefined;
    let coverDirectOk: boolean | undefined;
    const isQuotaLimited = /komiic/i.test(source.name);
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
            const pages = content.pages || [];
            if (!pages.length || !pages[0]?.url) continue;
            pageCount = pages.length;
            const indices = pickSampleIndices(pages.length, isQuotaLimited);
            const fetched: ComicImageSample[] = [];
            let okCount = 0;
            let sampleDirectUrl = '';
            for (const idx of indices) {
              if (stopped) return;
              let page = pages[idx];
              if (!page?.url) continue;
              const wasDeferred = !!page.deferred;
              try {
                if (page.deferred) page = await execute(source, 'image', { ...args, url: page.url });
                const sampleMeta = await image(page.url, page.referer);
                okCount++;
                if (sampleMeta) fetched.push(sampleMeta);
                if (!wasDeferred && !sampleDirectUrl && page.url.startsWith('https://')) {
                  sampleDirectUrl = page.url;
                }
              } catch {
                // Allow the other sample page to succeed before failing this chapter.
              }
            }
            if (!okCount) continue;
            imageSamples = fetched;
            if (isQuotaLimited) {
              directOk = false;
              directCors = false;
            } else if (sampleDirectUrl) {
              const probeRes = await directProbe(sampleDirectUrl);
              directOk = probeRes.directOk;
              directCors = probeRes.directCors;
            } else {
              directOk = false;
              directCors = false;
            }
            if (hit.cover?.startsWith('https://')) {
              const coverRes = await directProbe(hit.cover);
              coverDirectOk = coverRes.directOk;
            }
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
        const elapsed = Date.now() - start;
        const result: ReadingHealth = { checked: Date.now(), elapsed, stage, failures, degraded: failures >= 2 };
        if (source.type === 'venera') {
          const summary = stage === 'ok' ? summarizeComicClarity(imageSamples, pageCount) : undefined;
          const scored = scoreComicNode({
            stage,
            failures,
            elapsed,
            clarityScore: summary?.clarityScore,
            pages: pageCount,
            imageMs: summary?.clarity.imageMs,
          });
          Object.assign(result, scored, summary ? { clarity: summary.clarity } : {});
          if (directOk !== undefined) result.directOk = directOk;
          if (directCors !== undefined) result.directCors = directCors;
          if (coverDirectOk !== undefined) result.coverDirectOk = coverDirectOk;
          if (summary) passiveUpdatedAt.set(source.id, result.checked);
        }
        results.set(source.id, result);
        db.prepare('INSERT OR REPLACE INTO reading_health VALUES(?,?)').run(source.id, JSON.stringify(result));
      }
    }
  }

  function recordComicSample(source: Source, bytes: Buffer, contentType: string, elapsedMs: number, pages?: number) {
    if (stopped || source.type !== 'venera') return;
    const meta = inspectComicImage(bytes, contentType);
    if (!meta) return;
    if (pages && pages > 1 && meta.shortEdge < 200) return;
    const prev = info(source.id);
    const now = Date.now();
    const lastPassive = passiveUpdatedAt.get(source.id) ?? 0;
    const bucket = passiveSamples.get(source.id) ?? [];
    bucket.push({ ...meta, elapsedMs });
    if (bucket.length > 3) bucket.shift();
    passiveSamples.set(source.id, bucket);
    if (prev?.clarity && now - lastPassive < 10 * 60_000) return;
    const summary = summarizeComicClarity(bucket, pages ?? prev?.clarity?.pages);
    if (!summary) return;
    const scored = scoreComicNode({
      stage: 'ok',
      failures: 0,
      elapsed: prev?.elapsed ?? elapsedMs,
      clarityScore: summary.clarityScore,
      pages: summary.clarity.pages,
      imageMs: summary.clarity.imageMs,
    });
    const next: ReadingHealth = {
      checked: now,
      elapsed: prev?.elapsed ?? elapsedMs,
      stage: 'ok',
      failures: 0,
      degraded: false,
      ...scored,
      clarity: summary.clarity,
      ...(prev?.directOk !== undefined ? { directOk: prev.directOk } : {}),
      ...(prev?.directCors !== undefined ? { directCors: prev.directCors } : {}),
      ...(prev?.coverDirectOk !== undefined ? { coverDirectOk: prev.coverDirectOk } : {}),
    };
    passiveUpdatedAt.set(source.id, now);
    results.set(source.id, next);
    db.prepare('INSERT OR REPLACE INTO reading_health VALUES(?,?)').run(source.id, JSON.stringify(next));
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
      const needsDirectBackfill = s.type === 'venera' && last?.stage === 'ok'
        && last.directOk === undefined && !/komiic/i.test(s.name);
      if (s.enabled && (force || !last || needsDirectBackfill || Date.now() - last.checked >= (last.failures ? 3600000 : 12 * 3600000))) queued.add(s.id);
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
    passiveSamples.delete(id);
    passiveUpdatedAt.delete(id);
    db.prepare('DELETE FROM reading_health WHERE id=?').run(id);
  }
  return { info, degraded, probe, schedule, forget, recordComicSample,
    pending: (id: string) => running.has(id) || queued.has(id),
    stop() { stopped = true; queued.clear(); },
  };
}
