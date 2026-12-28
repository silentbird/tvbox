import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

const dir = mkdtempSync(join(tmpdir(), 'cinebox-quark-'));
process.env.TVBOX_DATA_DIR = dir;
delete process.env.TVBOX_PASSWORD;
after(() => rmSync(dir, { recursive: true, force: true }));

const duration = 3279;
const variants = [
  { level: '4k', height: 2160, size: 2744538739 },
  { level: 'super', height: 810, size: 529760486 },
  { level: 'high', height: 540, size: 491850000 },
  { level: 'low', height: 270, size: 189395040 },
];
const videoList = variants.map(v => ({
  accessable: true, trans_status: 'success', resolution: v.level,
  video_info: {
    url: 'https://media.quark.cn/' + v.level + '.m3u8', height: v.height, size: v.size,
    duration, format: 'm3u8', finish: true, success: true,
  },
}));

test('273 KB/s 的连接选 810p 而非 4K，网络进一步变慢时只降档，不换片或选预览片段', async () => {
  const { selectQuarkStream } = await import('../server/shared/quark.js');
  const { quarkBudget, quarkPressure } = await import('../src/lib/quarkQuality.js');
  const streams = videoList.map(({ video_info: v }) => ({
    url: v.url, format: v.format, height: v.height, sizeBytes: v.size, durationSec: duration,
    bytesPerSecond: Math.round(v.size / duration),
  }));
  const sample = { loading: true, speedBps: 273 * 1024, bufferAheadSec: 0.5, avgBitrateBps: 1.82 * 1024 ** 2 };
  const first = selectQuarkStream(streams, quarkBudget(sample.speedBps, 1), sample.avgBitrateBps, duration);
  assert.equal(first?.height, 810);
  assert.equal(selectQuarkStream(streams, quarkBudget(100 * 1024, 1), first?.bytesPerSecond, duration)?.height, 270);
  assert.equal(selectQuarkStream(streams, quarkBudget(sample.speedBps, 2))?.height, 270);
  assert.equal(selectQuarkStream(streams, 1024 ** 2, streams[3].bytesPerSecond, duration), undefined);
  assert.equal(selectQuarkStream([{ ...streams[0], durationSec: 60 }], 1024 ** 2, 0, duration), undefined);
  assert.equal(quarkPressure(sample, 1), 2);
  assert.equal(quarkPressure({ ...sample, loading: false, bufferAheadSec: 10 }, 1), 0);
  assert.equal(quarkPressure({ ...sample, loading: false, speedBps: 3 * 1024 ** 2 }, 1), 0);
});

test('夸克原画起播不等备选画质，卡顿时只查询已转存的同一文件，不下载视频或再次转存', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { configService } = await import('../server/services/config.js');
  await registerApiRoutes(app, 0);
  mkdirSync(join(dir, 'catnode'), { recursive: true });
  const saveAccount = (value: string) => writeFileSync(join(dir, 'catnode', 'wexfnwconfig.json'),
    JSON.stringify({ pan: { quark: { cookie: '__pus=' + value } } }));
  saveAccount('test-private');
  t.mock.method(configService, 'getSite', () => ({ key: 'demo', type: 3, runtime: 'android-jar' }));
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string, options: RequestInit) => {
    const url = new URL(target);
    const path = url.pathname.replace('/1/clouddrive', '');
    paths.push(path);
    assert.equal(url.hostname, 'drive-pc.quark.cn');
    if (path === '/file/sort') return Response.json({ data: { list: url.searchParams.get('pdir_fid') === '0'
      ? [{ dir: true, file_name: 'TVBox_Temp', fid: 'temp' }]
      : [{ file_name: 'ep2.mp4', fid: 'saved-ep2' }, { file_name: 'ep1.mp4', fid: 'saved-ep1' }] } });
    if (path === '/file/download') return Response.json({ data: [{ download_url: 'https://media.quark.cn/ep2.mp4', size: 6243221504 }] });
    assert.equal(path, '/file/v2/play');
    assert.equal(JSON.parse(String(options.body)).fid, 'saved-ep2');
    return Response.json({ data: { video_list: [
      ...videoList, { ...videoList[0], accessable: false },
      { ...videoList[0], video_info: { ...videoList[0].video_info, success: false } },
      { ...videoList[0], video_info: { ...videoList[0].video_info, url: 'https://other.example/private' } },
    ] } });
  });
  const id = Buffer.from(JSON.stringify({ a: 'quark', c: 'original', b: JSON.stringify({
    a: 'ep2', b: 'file-token', c: 'share-id', d: 'token', e: 'ep2.mp4',
  }) })).toString('base64');
  const play = (flag: string) => app.inject({
    method: 'POST', url: '/api/spider/play', payload: { siteKey: 'demo', flag, id, directOnly: true },
  });
  const first = (await play('夸克原画')).json();
  assert.equal(first.rawUrl, 'https://media.quark.cn/ep2.mp4');
  assert.equal(first.quark.original, true);
  assert.equal(first.quark.sizeBytes, 6243221504);
  assert.equal((await play('夸克原画')).json().quark.key, first.quark.key);
  assert.deepEqual(paths, ['/file/sort', '/file/sort', '/file/download']);
  const options = (key: string) => app.inject({ method: 'POST', url: '/api/quark/streams', payload: { key } });
  const result = await options(first.quark.key);
  assert.equal(result.statusCode, 200);
  assert.doesNotMatch(result.body, /test-private|saved-ep2|file-token/);
  const streams = result.json().streams;
  assert.deepEqual(streams.map((v: { height: number }) => v.height), [2160, 810, 540, 270]);
  assert.equal(streams[1].bytesPerSecond, Math.round(529760486 / duration));
  assert.deepEqual(paths.slice(3), ['/file/v2/play']);
  const smooth = (await play('夸克流畅')).json();
  assert.equal(smooth.quark.original, false);
  assert.equal(smooth.quark.height, 810);
  assert.equal(smooth.streamType, 'hls');
  assert.equal(smooth.rawUrl, videoList[1].video_info.url);
  const count = paths.length;
  assert.deepEqual((await options('unrelated')).json().streams, []);
  saveAccount('test-other');
  assert.deepEqual((await options(first.quark.key)).json().streams, []);
  assert.equal(paths.length, count);
});
