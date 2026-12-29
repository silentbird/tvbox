import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, type TestContext } from 'node:test';
import worker from '../deploy/sports-relay-worker.js';
import {
  CF_WORKER_RELAY_SNIPPET,
  readCachedSportsWebSignal,
  resolveSportsWebSignal,
  resolveWikisportInApp,
} from '../src/lib/sportsApi';

const browseUrl = 'https://wikisport.cc/live/browse?token=game';
const relayUrl = 'https://relay.workers.dev';
const media = 'https://cdn.example.org/live/game.m3u8?sig=a+b%2Fc&expires=123';
const playerUrl = 'https://wikisport.cc/p/ah.html?url=' + media;
const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegment.ts\n';
const dir = mkdtempSync(join(tmpdir(), 'tvbox-wikisport-'));
process.env.TVBOX_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

// 模拟 /play 页的分块数据，使用虚构地址和令牌。
function playPage(url: string) {
  const payload = btoa(JSON.stringify({ url, type: 'iframe' }));
  const hex = Buffer.from(payload).toString('hex').replace(/[a-f]/g, c => 'lskvzo'[c.charCodeAt(0) - 97]);
  const data = hex.match(/.{1,8}/g)!.reverse().map(part => '_0x' + part);
  return `<script>const data = ${JSON.stringify(data)};</script>`;
}

function mockSource(t: TestContext, player: string, manifest = new Response(playlist), edge?: typeof worker, entry = browseUrl) {
  const streams = { ok: true, code: 200, title: 'NBA', streams: [{ name: 'Stream', token: 'line' }] };
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://tv.example.org');
    if (url.searchParams.get('mode') === 'wikisport') {
      return edge ? edge.fetch(new Request(url), {}) : Response.json({ ok: false });
    }
    const target = url.origin === relayUrl ? url.searchParams.get('url') || input : input;
    requests.push(target);
    if (url.pathname === '/api/sports/resolve-link') return Response.json({ ok: true, url: entry });
    if (target === media) return manifest;
    if (target.startsWith('https://www.90zhibo.com/zhibo.html')) return new Response(`atob('${btoa(entry)}')`);
    if (target === browseUrl) return new Response(`window.location=atob('${btoa('/live?game')}')`);
    if (target === 'https://wikisport.cc/live?game') {
      return new Response(`<body data-api="${btoa('//ns.wikisport.cc/api')}" data-token="game">`);
    }
    if (target === 'https://wikisport.cc/tool/geo?game') return Response.json({});
    if (target === '/api/sports/wikisport/streams' || target === 'https://ns.wikisport.cc/api') {
      return Response.json(streams);
    }
    if (target === 'https://wikisport.cc/play?token=line') return new Response(playPage(player));
    if (target === '/api/sports/wikisport/resolve' && JSON.parse(String(init?.body)).playUrl === player) {
      return Response.json({ ok: true, urls: [media] });
    }
    if (target === '/api/sports/wikisport/cache') return Response.json({ ok: true });
    if (target.startsWith('/api/sports/wikisport/cached?')) return Response.json({ hit: false });
    throw new Error(`Unexpected request: ${target}`);
  });
  return requests;
}

const options = { relayUrl, canUseExtension: false };

test('直播大厅粘贴 Wikisport 播放器链接可按 HLS 播放，保留内层参数', async () => {
  const { parseLiveInput, resolveLiveRoom } = await import('../server/services/live/index.js');
  for (const input of [playerUrl, '比赛直播 ' + playerUrl, '/p/ah.html?url=' + encodeURIComponent(media), media]) {
    assert.deepEqual(await parseLiveInput(input), { platform: 'direct', roomId: media });
  }
  const room = await resolveLiveRoom('direct', playerUrl);
  assert.equal(room.sources[0].type, 'hls');
  assert.equal(room.sources[0].url, media);
});

test('仅识别 Wikisport 指定播放器，拒绝私网和非 HLS 目标', async () => {
  const { parseLiveInput, resolveLiveRoom } = await import('../server/services/live/index.js');
  for (const input of [
    playerUrl.replace('wikisport.cc', 'wikisport.cc.example.org'),
    playerUrl.replace('/p/ah.html', '/unknown'),
    playerUrl.replace('cdn.example.org', '127.0.0.1'),
    playerUrl.replace('cdn.example.org', '[::1]'),
    playerUrl.replace('game.m3u8', 'login.html'),
  ]) await assert.rejects(parseLiveInput(input));
  await assert.rejects(resolveLiveRoom('direct', playerUrl.replace('cdn.example.org', '127.0.0.1')));
});

test('Wikisport 解析接口提取播放器内的 HLS 地址，不由服务器拉取媒体', async t => {
  const { resolveWikisportPlayUrl } = await import('../server/services/sports/wikisport.js');
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const result = await resolveWikisportPlayUrl(playerUrl);
  assert.deepEqual(result.urls, [media], result.error);
  assert.equal(requests.mock.callCount(), 0);
});

for (const [name, entry] of [['播放器', playerUrl], ['HLS 直链', media]]) {
  test(`赛程跳转到${name}时无需再走入口页或申请令牌`, async t => {
    const requests = mockSource(t, '', new Response(playlist), undefined, entry);
    const result = await resolveSportsWebSignal('entry-' + name, { relayUrl: '', canUseExtension: false });
    assert.deepEqual(result.urls, [media], result.error);
    assert.equal(requests.includes('/api/sports/wikisport/streams'), false);
    assert.equal(requests.filter(url => url === media).length, 1);
  });
}

test('播放页直接返回 m3u8 时也会检查清单，不缓存 404', async t => {
  const requests = mockSource(t, media, new Response(null, { status: 404 }));
  const result = await resolveSportsWebSignal('direct-gone', options);
  assert.match(result.error || '', /404/);
  assert.equal(requests.includes('/api/sports/wikisport/cache'), false);
});

test('比赛页稍后拿到中继配置时重新解析，相同配置的并发请求仍只取流一次', async t => {
  const requests = mockSource(t, '/p/ah.html?url=' + media);
  const [initial, configured, duplicate] = await Promise.all([
    resolveSportsWebSignal('late-config', { canUseExtension: false }),
    resolveSportsWebSignal('late-config', options),
    resolveSportsWebSignal('late-config', options),
  ]);
  assert.equal(initial.ok, false);
  assert.deepEqual(configured.urls, [media], configured.error);
  assert.deepEqual(duplicate.urls, [media]);
  assert.equal(requests.filter(url => url === browseUrl).length, 1);
});

test('Wikisport 相对播放器保留直播地址中的 +、转义和多个查询参数', async t => {
  const requests = mockSource(t, '/p/ah.html?url=' + media);
  const result = await resolveWikisportInApp(browseUrl, options);
  assert.deepEqual(result.urls, [media], result.error);
  assert.equal(result.title, 'NBA');
  assert.equal(requests.includes('/api/sports/wikisport/resolve'), false);
});

test('Wikisport 支持完整播放器地址中的编码清单，通过验证后缓存', async t => {
  const requests = mockSource(t, 'https://wikisport.cc/p/ah.html?url=' + encodeURIComponent(media));
  const result = await resolveSportsWebSignal('wrapped', options);
  assert.deepEqual(result.urls, [media], result.error);
  assert.deepEqual(readCachedSportsWebSignal('wrapped')?.urls, [media]);
  assert.deepEqual(requests.slice(-2), [media, '/api/sports/wikisport/cache']);
});

test('Wikisport 上游清单 404 不写入缓存，并提示切换信号', async t => {
  const requests = mockSource(t, '/p/ah.html?url=' + media, new Response(null, { status: 404 }));
  const result = await resolveSportsWebSignal('ended', options);
  assert.equal(result.ok, false);
  assert.match(result.error || '', /404.*切换信号/);
  assert.equal(readCachedSportsWebSignal('ended'), null);
  assert.equal(requests.includes('/api/sports/wikisport/cache'), false);
});

test('Wikisport 不把 HTML 错误页当成 HLS 清单', async t => {
  mockSource(t, '/p/ah.html?url=' + media, new Response('<html>unavailable</html>'));
  const result = await resolveWikisportInApp(browseUrl, options);
  assert.equal(result.ok, false);
  assert.match(result.error || '', /清单/);
});

test('Wikisport 拒绝内网、非 HTTPS 和非清单地址，不发起媒体请求', async t => {
  for (const url of [
    'https://127.0.0.1/a.m3u8',
    'https://[::1]/a.m3u8',
    'http://cdn.example.org/a.m3u8',
    'https://cdn.example.org/a.html',
    '%ZZ',
  ]) {
    const requests = mockSource(t, '/p/ah.html?url=' + url);
    const result = await resolveWikisportInApp(browseUrl, options);
    assert.equal(result.ok, false);
    assert.equal(requests.at(-1), 'https://wikisport.cc/play?token=line');
    t.mock.restoreAll();
  }
});

test('Wikisport 原有完整播放器地址仍由服务端解析', async t => {
  const requests = mockSource(t, 'https://wikisport.info/player?id=game');
  const result = await resolveWikisportInApp(browseUrl, options);
  assert.deepEqual(result.urls, [media], result.error);
  assert.equal(requests.at(-1), '/api/sports/wikisport/resolve');
});

for (const name of ['部署脚本', '设置页脚本']) {
  const loadWorker = async () => name === '部署脚本'
    ? worker
    : (await import('data:text/javascript;base64,' + Buffer.from(CF_WORKER_RELAY_SNIPPET).toString('base64'))).default;

  test(`Wikisport ${name}识别赛程直接给出的播放器，交给浏览器校验`, async t => {
    const requests = mockSource(t, '', new Response(playlist), await loadWorker(), playerUrl);
    const result = await resolveSportsWebSignal('edge-' + name, options);
    assert.equal(result.via, 'edge', result.error);
    assert.deepEqual(result.urls, [media]);
    assert.equal(requests.includes(playerUrl), false);
    assert.equal(requests.filter(url => url === media).length, 1);
  });

  test(`Wikisport ${name}支持相对播放器且无需回退重复解析`, async t => {
    const requests = mockSource(t, '/p/ah.html?url=' + media, new Response(playlist), await loadWorker());
    const result = await resolveSportsWebSignal(name, options);
    assert.equal(result.via, 'edge', result.error);
    assert.deepEqual(result.urls, [media]);
    assert.equal(requests.filter(url => url === browseUrl).length, 1);
    assert.deepEqual(readCachedSportsWebSignal(name)?.urls, [media]);
  });
}
