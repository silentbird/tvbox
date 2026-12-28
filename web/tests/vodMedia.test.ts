import assert from 'node:assert/strict';
import test from 'node:test';
import { probeMediaHeaderInBrowser } from '../src/lib/clientMediaProbe';

test('手动测速只访问公网直链，跳过待解析链接、站内代理和私网地址', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: new URL('https://app.example.org/') } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  for (const url of [
    '需要解析', '/api/proxy/stream/s', 'https://app.example.org/video.m3u8', 'https://localhost/video.mp4',
    'http://example.org/unsafe.m3u8', 'https://example.org/share/1', 'https://192.168.1.5/test.mp4',
  ]) assert.equal((await probeRouteInBrowser(url)).ok, false);
  assert.equal(request.mock.callCount(), 0);
});

test('本机 HLS 实测命中主清单分辨率后立即结束，重复点击复用结果', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const url = 'https://example.org/quality.m3u8';
  const request = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.equal(target, url);
    assert.equal(init.credentials, 'omit');
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nchild.m3u8');
  });
  const [first, second] = await Promise.all([probeRouteInBrowser(url), probeRouteInBrowser(url)]);
  assert.equal(first.label, '1080P');
  assert.deepEqual(first, second);
  await probeRouteInBrowser(url);
  assert.equal(request.mock.callCount(), 1);
});

test('跨域失败或受限不判死线，也不回退到服务器', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (url.includes('blocked')) throw new TypeError('Failed to fetch');
    return new Response('', { status: 403 });
  });
  const input = ['https://example.org/blocked.m3u8', 'https://example.org/forbidden.m3u8'];
  for (const url of input) {
    const result = await probeRouteInBrowser(url);
    assert.equal(result.ok, false);
    assert.ok(!result.dead);
  }
  assert.deepEqual(urls, input);
});

test('HLS 只抽测一个分片，即使 CDN 忽略 Range 也及时停止读取', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const url = 'https://example.org/media.m3u8';
  let cancelled = false;
  let reads = 0;
  const request = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    if (target === url) return new Response('#EXTM3U\n#EXTINF:9,\na.ts\n#EXTINF:10,\nb.ts\n#EXT-X-ENDLIST');
    assert.equal(target, 'https://example.org/a.ts');
    assert.equal(new Headers(init.headers).get('Range'), 'bytes=0-131071');
    return new Response(new ReadableStream({
      pull(controller) {
        if (++reads > 20) return controller.close();
        controller.enqueue(new Uint8Array(32 * 1024));
      },
      cancel() { cancelled = true; },
    }));
  });
  const result = await probeRouteInBrowser(url);
  assert.equal(result.durationSec, 19);
  assert.equal(request.mock.callCount(), 2);
  assert.ok(cancelled && reads <= 5);
});

test('主清单引用本地地址时不跟进，异常大清单也不整份下载', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const urls: string[] = [];
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async (target: string) => {
    urls.push(target);
    if (target.includes('child')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900\nhttp://localhost/proxy.m3u8');
    let reads = 0;
    return new Response(new ReadableStream({
      pull(controller) {
        if (++reads > 6) return controller.close();
        controller.enqueue(new Uint8Array(96 * 1024));
      },
      cancel() { cancelled = true; },
    }));
  });
  const input = ['https://example.org/child.m3u8', 'https://example.org/large.m3u8'];
  for (const url of input) assert.equal((await probeRouteInBrowser(url)).ok, false);
  assert.deepEqual(urls, input);
  assert.ok(cancelled);
});

test('关闭面板时取消取样，重新测速不复用已取消的结果', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const url = 'https://example.org/cancel.m3u8';
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    if (++attempts === 1) return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('cancelled')));
    });
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\nchild.m3u8');
  });
  const controller = new AbortController();
  const pending = probeRouteInBrowser(url, controller.signal);
  controller.abort();
  assert.equal((await pending).ok, false);
  assert.equal((await probeRouteInBrowser(url)).label, '720P');
  assert.equal(attempts, 2);
});

test('MP4 直链复用浏览器文件头探测读取画面尺寸，不请求站点解析服务', async t => {
  const { probeRouteInBrowser } = await import('../src/lib/clientMediaProbe');
  const url = 'https://example.org/test.mp4';
  const bytes = Buffer.alloc(108);
  bytes.writeUInt32BE(16, 0);
  bytes.write('ftyp', 4);
  bytes.write('avc1', 8);
  bytes.writeUInt32BE(92, 16);
  bytes.write('tkhd', 20);
  bytes.writeUInt16BE(1920, 100);
  bytes.writeUInt16BE(1080, 104);
  const request = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.equal(target, url);
    assert.equal(new Headers(init.headers).get('Range'), 'bytes=0-65535');
    return new Response(bytes, { status: 206, headers: { 'Content-Range': 'bytes 0-107/108' } });
  });
  assert.equal((await probeRouteInBrowser(url)).label, '1080P');
  assert.equal(request.mock.callCount(), 1);
});

test('视频源忽略 Range 时最多读取 64KB，不再重复整片下载或发起无效尾部请求', async t => {
  let cancelled = false;
  let read = 0;
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      if (++read > 12) return controller.close();
      const chunk = new Uint8Array(32 * 1024);
      chunk.set(new TextEncoder().encode('ftyp'), 4);
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  }), { status: 200, headers: { 'content-length': String(12 * 32 * 1024) } }));
  const info = await probeMediaHeaderInBrowser('https://example.org/video.mp4');
  assert.equal(info?.fileSizeBytes, 12 * 32 * 1024);
  assert.equal(request.mock.callCount(), 1);
  assert.ok(cancelled && read <= 3);
});

test('HLS 预热只复用完成的点播清单，保留跳转后的基地址，消费后失效', async t => {
  const { warmVodPlaylist, takeVodPlaylist } = await import('../src/lib/vodPlaylist');
  const url = 'https://example.org/1.m3u8';
  const data = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nfile.ts\n#EXT-X-ENDLIST\n';
  const request = t.mock.method(globalThis, 'fetch', async () => {
    const reply = new Response(data);
    Object.defineProperty(reply, 'url', { value: 'https://cdn.example.org/chapter/playlist.m3u8' });
    return reply;
  });
  await Promise.all([warmVodPlaylist(url), warmVodPlaylist(url)]);
  assert.equal(request.mock.callCount(), 1);
  const hit = await takeVodPlaylist(url);
  assert.equal(hit?.data, data);
  assert.equal(hit?.url, 'https://cdn.example.org/chapter/playlist.m3u8');
  assert.equal(takeVodPlaylist(url), undefined);
});

test('过期、直播、无效及超大清单均走正常播放器请求，不预拉视频分片', async t => {
  const { warmVodPlaylist, takeVodPlaylist } = await import('../src/lib/vodPlaylist');
  const url = 'https://example.org/2.m3u8';
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const items = ['<html>出错</html>', '#EXTM3U\n#EXTINF:3,\n0.ts', '#EXTM3U\n' + 'a'.repeat(1024 * 1024) + '\n#EXT-X-ENDLIST', '#EXTM3U\n#EXTINF:6,\n0.ts\n#EXT-X-ENDLIST'];
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(items.shift()));
  for (let i = 0; i < 3; i++) {
    await warmVodPlaylist(url);
    assert.equal(await takeVodPlaylist(url), undefined);
  }
  await warmVodPlaylist(url);
  now += 5 * 60_000;
  assert.equal(takeVodPlaylist(url), undefined);
  assert.equal(request.mock.callCount(), 4);
});

test('用户退出后清空内存中的预热清单，快速浏览时只保留少量并发请求', async t => {
  const { warmVodPlaylist, takeVodPlaylist } = await import('../src/lib/vodPlaylist');
  const { api } = await import('../src/lib/api');
  const gate = Promise.withResolvers<void>();
  let fetching = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/auth/logout') return Response.json({ ok: true });
    fetching++;
    await gate.promise;
    return new Response('#EXTM3U\n#EXTINF:6,\n0.ts\n#EXT-X-ENDLIST');
  });
  const urls = Array.from({ length: 6 }, (_, i) => 'https://example.org/p' + i + '.m3u8');
  const tasks = urls.map(url => warmVodPlaylist(url));
  gate.resolve();
  await Promise.all(tasks);
  assert.equal(fetching, 2);
  await api.logout();
  for (const url of urls) assert.equal(takeVodPlaylist(url), undefined);
});

test('多清晰度索引只预取入口清单，保留播放器之后的清晰度选择', async t => {
  const { warmVodPlaylist, takeVodPlaylist } = await import('../src/lib/vodPlaylist');
  const url = 'https://example.org/master.m3u8';
  const body = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=560000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nhigh.m3u8\n';
  const fetches = t.mock.method(globalThis, 'fetch', async () => new Response(body));
  await warmVodPlaylist(url);
  assert.equal((await takeVodPlaylist(url))?.data, body);
  assert.equal(fetches.mock.callCount(), 1);
});
