import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyComicClarity,
  inspectComicImage,
  scoreComicNode,
  summarizeComicClarity,
} from '../server/services/comicImageMeta.js';
import { createSourceHealth } from '../server/services/readingHealth.js';
import { builtins, runSource, sourceId, type Source } from '../server/services/readingSources.js';

function makePng(width: number, height: number, extraBytes = 200): Buffer {
  const buf = Buffer.alloc(24 + extraBytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeJpeg(width: number, height: number, pad = 1000): Buffer {
  const header = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, ...Buffer.alloc(14), // APP0
    0xff, 0xc0, 0x00, 0x11, 0x08, // SOF0
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  return Buffer.concat([header, Buffer.alloc(pad)]);
}

function makeGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(20);
  buf.write('GIF89a', 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function makeWebpVP8X(width: number, height: number, extra = 500): Buffer {
  const buf = Buffer.alloc(30 + extra);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

test('解析 PNG / JPEG / WebP / GIF 图片真实像素尺寸与压缩密度', () => {
  const png = inspectComicImage(makePng(1200, 1700, 400_000), 'image/png');
  assert.ok(png);
  assert.equal(png.format, 'png');
  assert.equal(png.width, 1200);
  assert.equal(png.height, 1700);
  assert.equal(png.shortEdge, 1200);
  assert.ok(png.kbPerMp > 150);

  const jpg = inspectComicImage(makeJpeg(1960, 1101, 220_000), 'image/jpeg');
  assert.ok(jpg);
  assert.equal(jpg.format, 'jpeg');
  assert.equal(jpg.width, 1960);
  assert.equal(jpg.height, 1101);
  assert.equal(jpg.shortEdge, 1101);

  const webp = inspectComicImage(makeWebpVP8X(1440, 2048, 250_000), 'image/webp');
  assert.ok(webp);
  assert.equal(webp.format, 'webp');
  assert.equal(webp.width, 1440);
  assert.equal(webp.height, 2048);

  const gif = inspectComicImage(makeGif(800, 1200), 'image/gif');
  assert.ok(gif);
  assert.equal(gif.format, 'gif');
  assert.equal(gif.shortEdge, 800);

  assert.equal(inspectComicImage(Buffer.from('not an image'), 'image/jpeg'), null);
});

test('漫画清晰度分级与总分以分辨率为核心，WebP 等价密度不吃亏', () => {
  const raw = classifyComicClarity({ shortEdge: 1400, kbPerMp: 54.3, format: 'webp', width: 1584, height: 1400 });
  const hdWide = classifyComicClarity({ shortEdge: 965, kbPerMp: 129.2, format: 'jpeg', width: 965, height: 1500 });
  const hd800 = classifyComicClarity({ shortEdge: 800, kbPerMp: 234.4, format: 'jpeg', width: 800, height: 1132 });
  const tile = classifyComicClarity({ shortEdge: 500, kbPerMp: 129.3, format: 'jpeg', width: 640, height: 500 });
  assert.equal(raw.label, '原画');
  assert.equal(hdWide.label, '高清');
  assert.equal(hd800.label, '高清');
  assert.equal(tile.label, '标清');
  assert.ok(raw.score > hdWide.score && hdWide.score > hd800.score && hd800.score > tile.score);

  const komiicNode = scoreComicNode({ stage: 'ok', failures: 0, elapsed: 7200, clarityScore: raw.score, pages: 183, imageMs: 3418 });
  const dm5Node = scoreComicNode({ stage: 'ok', failures: 0, elapsed: 2100, clarityScore: hdWide.score, pages: 466, imageMs: 140 });
  const qqNode = scoreComicNode({ stage: 'ok', failures: 0, elapsed: 2100, clarityScore: hd800.score, pages: 23, imageMs: 90 });
  const kkNode = scoreComicNode({ stage: 'ok', failures: 0, elapsed: 3900, clarityScore: tile.score, pages: 36, imageMs: 183 });
  assert.ok(komiicNode.score > dm5Node.score && dm5Node.score > qqNode.score && qqNode.score > kkNode.score);
  assert.equal(komiicNode.clarityScore + komiicNode.speedScore + komiicNode.coverageScore, komiicNode.score);
  assert.ok(komiicNode.score <= 100 && kkNode.score >= 0);

  const summary = summarizeComicClarity([
    { width: 500, height: 700, shortEdge: 500, bytes: 30_000, kbPerMp: 85, format: 'jpeg', elapsedMs: 300 },
    { width: 1200, height: 1700, shortEdge: 1200, bytes: 280_000, kbPerMp: 137, format: 'jpeg', elapsedMs: 500 },
    { width: 1600, height: 2200, shortEdge: 1600, bytes: 500_000, kbPerMp: 142, format: 'jpeg', elapsedMs: 700 },
  ], 18);
  assert.ok(summary);
  assert.equal(summary.clarity.shortEdge, 1200);
  assert.equal(summary.clarity.label, '超清');
  assert.equal(summary.clarity.samples, 3);
  assert.equal(summary.clarity.imageMs, 500);
});

test('健康检测对普通漫画抽检双页、对 Komiic 仅抽检 1 页避免浪费额度', async () => {
  const db = new DatabaseSync(':memory:');
  const komiic = builtins.find(s => s.id === sourceId('venera', 'komiic'))!;
  const other = builtins.find(s => s.type === 'venera' && s.name === '动漫屋')!;
  assert.ok(komiic && komiic.enabled);
  const seen: string[] = [];
  const execute = (async (s: Source, action: string) => {
    if (action === 'search') return [{ id: '1', title: '名侦探柯南' }];
    if (action === 'toc') return { chapters: [{ id: '10', title: '第1卷' }] };
    return { pages: Array.from({ length: 20 }, (_, i) => ({ url: `https://img.test/${s.name}/${i}.jpg` })) };
  }) as typeof runSource;
  const health = createSourceHealth(db, () => [komiic, other], execute, async url => {
    seen.push(url);
    return inspectComicImage(makeJpeg(1200, 1700, 260_000), 'image/jpeg')!;
  }, async () => ({ directOk: true, directCors: true }));
  try {
    await health.probe(komiic);
    assert.deepEqual(seen, ['https://img.test/Komiic/0.jpg']);
    assert.equal(health.info(komiic.id)?.clarity?.label, '超清');
    assert.equal(health.info(komiic.id)?.directOk, false);
    assert.ok((health.info(komiic.id)?.score ?? 0) >= 80);

    seen.length = 0;
    await health.probe(other);
    assert.deepEqual(seen, ['https://img.test/动漫屋/1.jpg', 'https://img.test/动漫屋/10.jpg']);
    assert.equal(health.info(other.id)?.clarity?.samples, 2);
    assert.equal(health.info(other.id)?.directOk, true);
    assert.equal(health.info(other.id)?.directCors, true);

    // Passive update should immediately score an unmeasured comic source.
    const extra = builtins.find(s => s.type === 'venera' && s.name === '漫本')!;
    health.recordComicSample(extra, makePng(1440, 2000, 500_000), 'image/png', 400, 16);
    assert.equal(health.info(extra.id)?.clarity?.label, '原画');
  } finally {
    health.stop();
    db.close();
  }
});

test('Komiic 内置源自动序列化 GraphQL 对象、重写封面域名并附带章节页 Referer', async () => {
  const komiic = builtins.find(s => s.id === sourceId('venera', 'komiic'))!;
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  const transport = async (url: string, options?: { method?: string; body?: string }) => {
    calls.push({ url, method: options?.method, body: options?.body });
    const parsed = JSON.parse(String(options?.body || '{}'));
    let data: unknown = {};
    if (parsed.operationName === 'searchComicAndAuthorQuery') {
      data = {
        searchComicsAndAuthors: {
          comics: [{
            id: '141', title: '獵人', imageUrl: 'https://public.komiic.com/comics/abc/cover.jpg',
            authors: [{ id: '1', name: '冨樫義博' }], categories: [{ id: '1', name: '冒險' }],
          }],
        },
      };
    } else if (parsed.operationName === 'comicById') {
      data = { comicById: { id: '141', title: '獵人', imageUrl: 'https://public.komiic.com/comics/abc/cover.jpg', description: '简介' } };
    } else if (parsed.operationName === 'chapterByComicId') {
      data = {
        chaptersByComicId: [
          { id: '99', serial: '00', type: 'special', title: '番外' },
          { id: '20', serial: '390', type: 'chapter', title: null },
          { id: '1963', serial: '01', type: 'book', title: null },
        ],
      };
    } else if (parsed.operationName === 'imagesByChapterId') {
      data = { imagesByChapterId: [{ id: '1', kid: 'kid-1', width: 1960, height: 1101 }] };
    }
    return { status: 200, url, body: JSON.stringify({ data }), type: 'application/json', bytes: Buffer.alloc(0) };
  };

  const hits = await runSource(komiic, 'search', { keyword: '猎人' }, transport);
  assert.equal(hits[0].title, '獵人');
  assert.equal(hits[0].cover, 'https://public.komiic.cc/comics/abc/cover.jpg');
  assert.ok(calls[0].body?.startsWith('{"operationName":"searchComicAndAuthorQuery"'));

  const toc = await runSource(komiic, 'toc', { id: '141' }, transport);
  assert.deepEqual(toc.chapters.map(c => c.title), ['第1卷', '第390话', '番外']);

  const content = await runSource(komiic, 'content', { id: '141', chapter: '1963' }, transport);
  assert.deepEqual(content.pages, [{
    url: 'https://komiic.cc/api/image/kid-1',
    referer: 'https://komiic.cc/comic/141/chapter/1963/page/1',
  }]);
});

test('直连扩展已升级至 1.0.4 并覆盖 image 请求头注入', async () => {
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync(new URL('../public/direct-play-extension/manifest.json', import.meta.url), 'utf8'));
  const contentJs = readFileSync(new URL('../public/direct-play-extension/content.js', import.meta.url), 'utf8');
  const bgJs = readFileSync(new URL('../public/direct-play-extension/background.js', import.meta.url), 'utf8');
  assert.equal(manifest.version, '1.0.4');
  assert.match(contentJs, /VERSION\s*=\s*'1\.0\.4'/);
  assert.match(bgJs, /resourceTypes:\s*\[[^\]]*'image'/);
  assert.match(bgJs, /komiic\.cc/);
  assert.match(bgJs, /cdndm5\.com/);
});
