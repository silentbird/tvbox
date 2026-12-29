import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { getIosLiveFallback, resolveLivePlaybackUrl } from '../src/lib/directPlayExtension';
import { getNextDouyuLine } from '../src/lib/liveTypes';

const flv = {
  type: 'flv' as const,
  url: 'https://al.flv.huya.com/src/room.flv?ratio=0',
  headers: { Referer: 'https://www.huya.com/31457104' },
  quality: 0,
};
const hls = { ...flv, type: 'hls' as const, url: 'https://cdn.example.org/live.m3u8' };
const proxyUrl = 'http://127.0.0.1:7970/stream?id=live';

function mockShell(t: TestContext, page: string, bridge: object) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: new URL(page), ...bridge },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

const ios = {
  __CINEBOX_IOS__: {
    platform: 'ios',
    localProxyBaseUrl: 'http://127.0.0.1:7970',
    registerStreamRule: async () => ({ ok: true, proxyUrl }),
  },
};

for (const source of [flv, hls]) {
  test(`iOS HTTPS 页面播放 ${source.type} 直播时不降级到 HTTP 本机代理`, async t => {
    mockShell(t, 'https://tv.example.org/', ios);
    assert.equal(await resolveLivePlaybackUrl(source, 1), source.url);
  });
}

test('iOS HTTP 页面仍可通过本机代理注入直播请求头', async t => {
  mockShell(t, 'http://tv.example.org/', ios);
  assert.equal(await resolveLivePlaybackUrl(flv, 1), proxyUrl);
  assert.equal(await resolveLivePlaybackUrl(hls, 1), proxyUrl);
});

test('Android 保留直播代理，同时无自定义请求头的 HTTPS HLS 仍直连', async t => {
  mockShell(t, 'https://tv.example.org/', {
    __CINEBOX_ANDROID__: { platform: 'android', registerStreamRule: () => proxyUrl },
  });
  assert.equal(await resolveLivePlaybackUrl(flv, 1), proxyUrl);
  assert.equal(await resolveLivePlaybackUrl({ ...hls, headers: {} }, 1), hls.url);
});

test('iOS 双内核客户端可接管不同来源的 FLV 和 HLS 直播', t => {
  const player = { load: async () => {} };
  mockShell(t, 'https://tv.example.org/', {
    __CINEBOX_IOS__: { ...ios.__CINEBOX_IOS__, hasKsPlayer: true, player },
  });
  assert.equal(getIosLiveFallback(flv), player);
  assert.equal(getIosLiveFallback({ ...flv, url: 'https://cdn.example.org/live.flv' }), player);
  assert.equal(getIosLiveFallback(hls), player);
  assert.equal(getIosLiveFallback({ ...hls, headers: undefined }), player);
  assert.equal(getIosLiveFallback(undefined), undefined);
});

test('轻量版 iOS 仅接管系统可播的 HLS，不将 FLV 交给 AVPlayer', t => {
  const player = { load: async () => {} };
  mockShell(t, 'https://tv.example.org/', {
    __CINEBOX_IOS__: { ...ios.__CINEBOX_IOS__, hasKsPlayer: false, player },
  });
  assert.equal(getIosLiveFallback(hls), player);
  assert.equal(getIosLiveFallback(flv), undefined);
});

test('没有内嵌播放器的客户端保持原有网页播放和切线流程', t => {
  mockShell(t, 'https://tv.example.org/', ios);
  assert.equal(getIosLiveFallback(flv), undefined);
  assert.equal(getIosLiveFallback(hls), undefined);
});

test('斗鱼当前流失败后按线路 ID 重新解析，末条线路不回跳', () => {
  const room = {
    platform: 'douyu' as const,
    line: 'scdnctshh',
    lines: [{ value: 'scdnctshh', label: '线路1' }, { value: 'hw-h5', label: '线路7' }],
  };
  assert.equal(getNextDouyuLine(room, ''), 'hw-h5');
  assert.equal(getNextDouyuLine(room, 'hw-h5'), undefined);
  assert.equal(getNextDouyuLine({ ...room, platform: 'bilibili' }, ''), undefined);
});
