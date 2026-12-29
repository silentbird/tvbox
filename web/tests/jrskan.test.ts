import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import {
  decryptJrskanEventPayload,
  discoverJrskanPlayHosts,
  extractPlayHostsFromMirrorHtml,
  FALLBACK_PLAY_HOSTS,
  getJrskanChannels,
  getJrskanScoreDetail,
  getJrskanSchedule,
  isSafePublicHttpUrl,
  JRSKAN_EVENT_AES_KEY,
  JRSKAN_EVENT_URL,
  JRSKAN_INDEX_URL,
  JRSKAN_XXTEA_KEY,
  mapJrskanEventStatus,
  mapJrskanSportType,
  parseJrskanIndexJs,
  parseJrskanSteamChannelsHtml,
  resetJrskanCaches,
  resolveJrskanStream,
  restoreJrskanSmUrl,
  validateJrskanPlayPath,
  validateJrskanSteamId,
  xxteaDecryptFromBase64,
  xxteaEncryptToBase64,
} from '../server/services/sports/jrskan.js';
import {
  getSportsConfig,
  mergeSportsSchedules,
  resetSportsRuntimeCaches,
  updateSportsConfig,
} from '../server/services/sports/index.js';
import type { SportsConfig, SportsMatch } from '../server/services/sports/types.js';

const tmpDataDir = mkdtempSync(join(tmpdir(), 'tvbox-jrskan-'));
process.env.TVBOX_DATA_DIR = tmpDataDir;

after(() => {
  rmSync(tmpDataDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetJrskanCaches();
  resetSportsRuntimeCaches();
});

const baseConfig: SportsConfig = {
  zhibo90BaseUrl: 'https://www.90zhibo.com',
  jrskanBaseUrl: '',
  relayUrl: '',
  relayToken: '',
  enableZhibo90: true,
  enableJrskan: true,
  enable365Scores: true,
};

function encryptJrskanEventJsonp(payload: unknown): string {
  const cipher = crypto.createCipheriv(
    'aes-128-ecb',
    Buffer.from(JRSKAN_EVENT_AES_KEY, 'utf8'),
    null,
  );
  const b64 = cipher.update(JSON.stringify(payload), 'utf8', 'base64') + cipher.final('base64');
  return `cb_base_zqlq_0(${JSON.stringify([b64, 'UMY='])})`;
}

test('parseJrskanIndexJs 解析多项目赛程、过滤 ok_kqt 广告链接、保留队标/热门并按东八区解析时间', () => {
  const sampleIndexJs = [
    `document.write('<ul class="item play d-touch active hot" data-lid="1,2,3931902" data-start="2026-12-29 10:00:00" data-stype="zqlq">');`,
    `document.write('  <li class="lab_events"><span class="name">NBA</span></li>');`,
    `document.write('  <li class="lab_team_home"><strong class="name">太阳</strong><span class="avatar"><img src="https://cdn.sportnanoapi.com/basketball/team/suns.png" referrerpolicy="no-referrer"></span></li>');`,
    `document.write('  <li class="lab_team_away"><strong class="name">勇士</strong><span class="avatar"><img src="//cdn.sportnanoapi.com/basketball/team/warriors.png" referrerpolicy="no-referrer"></span></li>');`,
    `document.write('  <li class="lab_channel">');`,
    `document.write('    <a class="item ok_kqt type1" href="javascript:void(0)" onclick="openRandomUrl1()"><strong>广告①</strong></a>');`,
    `document.write('    <a class="item ok type1 me" href="' + getPlayUrl("line1", "829920") + '"><strong>直播①</strong></a>');`,
    `document.write('    <a class="item ok type1 me" href="' + getPlayUrl("line2", "829920") + '"><strong>直播②</strong></a>');`,
    `document.write('  </li>');`,
    `document.write('</ul>');`,
    // 仅含广告链接的行必须被忽略
    `document.write('<ul class="item play" data-lid="1,1,999999" data-start="2026-12-29 12:00:00">');`,
    `document.write('  <li class="lab_events"><span class="name">英超</span></li>');`,
    `document.write('  <li class="lab_team_home"><strong class="name">阿森纳</strong></li>');`,
    `document.write('  <li class="lab_team_away"><strong class="name">切尔西</strong></li>');`,
    `document.write('  <li class="lab_channel"><a class="item ok_kqt" href="javascript:void(0)" onclick="openRandomUrl1()"><strong>广告</strong></a></li>');`,
    `document.write('</ul>');`,
    // 网球场次（sportType = 101）
    `document.write('<ul class="item play" data-lid="9,101,555001" data-start="2026-12-29 19:30:00">');`,
    `document.write('  <li class="lab_events"><span class="name">联合杯</span></li>');`,
    `document.write('  <li class="lab_team_home"><strong class="name">辛纳</strong></li>');`,
    `document.write('  <li class="lab_team_away"><strong class="name">阿尔卡拉斯</strong></li>');`,
    `document.write('  <li class="lab_channel"><a class="item ok me" href="' + getPlayUrl("line1", "829999") + '"><strong>直播①</strong></a></li>');`,
    `document.write('</ul>');`,
  ].join('\n');

  const eventJsonp = encryptJrskanEventJsonp({
    finished: [],
    list: {
      fields: ['id', 'sportid', 'st_first', 'st_second', 'lid', 't1id', 't2id', 'status', 'mtype', 's1', 's2', 'corner1', 'corner2', 'hot', 'hs1', 'hs2'],
      values: [[3931902, 2, 1798509600000, 1798509600000, 1, 0, 0, 5, 0, 62, 47, 0, 0, 2, 0, 0]],
    },
  });
  const feed = decryptJrskanEventPayload(eventJsonp);
  assert.ok(feed);

  const nowTs = Date.parse('2026-12-29T11:00:00+08:00');
  const matches = parseJrskanIndexJs(sampleIndexJs, feed, 'https://play.sportsteam356.com', nowTs);
  assert.equal(matches.length, 2);

  const nba = matches[0];
  assert.equal(nba.id, 'jrs_basketball_829920');
  assert.equal(nba.sport, 'basketball');
  assert.equal(nba.date, '2026-12-29');
  assert.equal(nba.time, '10:00');
  assert.equal(nba.startTs, Date.parse('2026-12-29T10:00:00+08:00'));
  assert.equal(nba.league, 'NBA');
  assert.equal(nba.home, '太阳');
  assert.equal(nba.away, '勇士');
  assert.equal(nba.homeLogo, 'https://cdn.sportnanoapi.com/basketball/team/suns.png');
  assert.equal(nba.awayLogo, 'https://cdn.sportnanoapi.com/basketball/team/warriors.png');
  assert.equal(nba.isHot, true);
  assert.equal(nba.status, 'live');
  assert.equal(nba.stage, '第三节');
  assert.deepEqual(nba.score, {
    homeScore: '62',
    awayScore: '47',
    summary: '',
    periods: [],
    statusText: '第三节',
    source: 'jrskan',
    externalId: '3931902',
  });
  assert.equal(nba.externalSignals.length, 1);
  assert.deepEqual(nba.externalSignals[0], {
    id: 'jrs_829920',
    provider: 'jrskan',
    label: 'JRS 直播',
    rawId: '829920',
    fallbackUrl: 'https://play.sportsteam356.com/play/steam829920.html',
    pageUrl: 'https://play.sportsteam356.com/play/steam829920.html',
  });
  assert.equal('iptvSignals' in nba, false);

  const tennis = matches[1];
  assert.equal(tennis.sport, 'tennis');
  assert.equal(tennis.status, 'upcoming');
  assert.equal(tennis.score, undefined);
});

test('mapJrskanSportType 与 mapJrskanEventStatus 覆盖全部项目与足球/篮球状态码', () => {
  assert.equal(mapJrskanSportType('1'), 'football');
  assert.equal(mapJrskanSportType('2'), 'basketball');
  assert.equal(mapJrskanSportType('101'), 'tennis');
  assert.equal(mapJrskanSportType('91'), 'table_tennis');
  assert.equal(mapJrskanSportType('131'), 'badminton');
  assert.equal(mapJrskanSportType('81'), 'snooker');
  assert.equal(mapJrskanSportType('111'), 'other');
  assert.equal(mapJrskanSportType('unknown'), 'other');

  // 足球
  assert.deepEqual(mapJrskanEventStatus(1, 0, false), { status: 'upcoming', statusText: '未开赛' });
  assert.deepEqual(mapJrskanEventStatus(1, 1, false), { status: 'live', statusText: '上半场' });
  assert.deepEqual(mapJrskanEventStatus(1, 2, false), { status: 'live', statusText: '中场' });
  assert.deepEqual(mapJrskanEventStatus(1, 3, false), { status: 'live', statusText: '下半场' });
  assert.deepEqual(mapJrskanEventStatus(1, 6, false), { status: 'live', statusText: '点球' });
  assert.deepEqual(mapJrskanEventStatus(1, 7, false), { status: 'ended', statusText: '完场' });
  assert.deepEqual(mapJrskanEventStatus(1, 1, true), { status: 'ended', statusText: '完场' });

  // 篮球
  assert.deepEqual(mapJrskanEventStatus(2, 0, false), { status: 'upcoming', statusText: '未开赛' });
  assert.deepEqual(mapJrskanEventStatus(2, 1, false), { status: 'live', statusText: '第一节' });
  assert.deepEqual(mapJrskanEventStatus(2, 5, false), { status: 'live', statusText: '第三节' });
  assert.deepEqual(mapJrskanEventStatus(2, 7, false), { status: 'live', statusText: '第四节' });
  assert.deepEqual(mapJrskanEventStatus(2, 8, false), { status: 'live', statusText: '加时' });
  assert.deepEqual(mapJrskanEventStatus(2, 9, false), { status: 'ended', statusText: '完场' });
  assert.deepEqual(mapJrskanEventStatus(2, -1, false), { status: 'ended', statusText: '完场' });
});

test('decryptJrskanEventPayload 正确解密 AES-128-ECB 并安全处理损坏载荷', () => {
  const jsonp = encryptJrskanEventJsonp({
    finished: [3931900, 4683575],
    list: {
      fields: ['id', 'sportid', 'st_first', 'st_second', 'lid', 't1id', 't2id', 'status', 'mtype', 's1', 's2', 'corner1', 'corner2', 'hot', 'hs1', 'hs2'],
      values: [[3931901, 2, 1798506000000, 1798506000000, 0, 0, 0, 7, 0, 118, 103, 0, 0, 2, 0, 0]],
    },
  });
  const feed = decryptJrskanEventPayload(jsonp);
  assert.ok(feed);
  assert.equal(feed.finished.has(3931900), true);
  assert.equal(feed.finished.has(4683575), true);
  const row = feed.byEventId.get(3931901);
  assert.ok(row);
  assert.equal(row.s1, 118);
  assert.equal(row.s2, 103);
  assert.equal(row.status, 7);

  assert.equal(decryptJrskanEventPayload('not-jsonp'), null);
  assert.equal(decryptJrskanEventPayload('cb_base_zqlq_0(["not-valid-cipher"])'), null);
});

test('parseJrskanSteamChannelsHtml 过滤占位符/广告并按优先级排序', () => {
  const html = `
    <a class="item ok me" data-play="/play/txf/?id=10022600459&id2="><strong>中文高清⑤</strong></a>
    <a class="item ok me" data-play="/play/pao/?id=39319022&id2="><strong>高清直播⑦</strong></a>
    <a class="item play ok me" data-play="/play/sm.html?id=384&id2="><strong>主播解说①</strong></a>
    <a class="item ok me" data-play="/play/sm.html?id=439&id2="><strong>主播解说②</strong></a>
    <a class="item ok me" data-play="/play/kbs/?id=10022600460&id2="><strong>中文高清 Q ⑤</strong></a>
    <a class="item ok me" data-play="/play/mgxl/?id=00588632&id2="><strong>中文高清 M⑥</strong></a>
    <a class="item ok me" data-play="=&id2="><strong>⑨</strong></a>
    <a class="item ok me" data-play="/play/../secret"><strong>恶意路径</strong></a>
    <a class="item ok_kqt" data-play="/play/sm.html?id=999"><strong>广告</strong></a>
  `;
  const channels = parseJrskanSteamChannelsHtml(html, '829920', 'https://play.sportsteam356.com');
  assert.deepEqual(
    channels.map(c => [c.kind, c.priority, c.directPlayable, c.label]),
    [
      ['kbs', 1, true, '中文高清 Q ⑤'],
      ['mgxl', 1, true, '中文高清 M⑥'],
      ['sm', 2, true, '主播解说①'],
      ['sm', 2, true, '主播解说②'],
      ['pao', 3, true, '高清直播⑦'],
      ['txf', 9, false, '中文高清⑤'],
    ],
  );
  assert.equal(channels[0].pageUrl, 'https://play.sportsteam356.com/play/steam829920.html');
});

test('restoreJrskanSmUrl 反转倒数第二段域名并拒绝私网目标', () => {
  const raw =
    '//hdl3.hwshb.com/6cf6e5bd52f04b5db8f63e0a40c3aaed/45623418.m3u8?token=abc&ttl=86400';
  assert.equal(
    restoreJrskanSmUrl(raw),
    'https://hdl3.bhswh.com/6cf6e5bd52f04b5db8f63e0a40c3aaed/45623418.m3u8?token=abc&ttl=86400',
  );
  assert.equal(restoreJrskanSmUrl('http://cdn.elpmaxe.org:8443/live/a.m3u8'), 'https://cdn.example.org:8443/live/a.m3u8');
  assert.equal(restoreJrskanSmUrl('//127.0.0.1/live.m3u8'), null);
  assert.equal(restoreJrskanSmUrl('//localhost/live.m3u8'), null);
  assert.equal(restoreJrskanSmUrl('//sub.localhost/live.m3u8'), null);
  assert.equal(restoreJrskanSmUrl('//tsohlacol.local/live.m3u8'), null);
  assert.equal(restoreJrskanSmUrl('//192.168.1.1/live.m3u8'), null);
});

test('XXTEA 加解密与实测 demo.songzenet.com/paps.html 密文完全一致', () => {
  // 真实抓取样本（2026-12-29 实测）
  const kbsEnc =
    'vsOYhcPgxiOIlsj74Z5hDG99/C3igYgAu6FTtmDJzj+JeYbYHfR3ozXvrOMqFheuDMPZ2KU3ifYfTL8jv9gamV9xj0RcQLy9UKceDhA/8k9dOESAc2Nlfofbh1MZFnQxXiYFRIcvZ3LU+q4qx9HGA09cv/H1pNK4o2380J0X+TnQQjQoJBLU7l+zEMvzNDsQYV4qtdSK4yDDMEjwImM62iN+CeBm2+j721afTq+KCQo=';
  const paoEnc =
    '5DseZMXOUbyDxs8kxnD8cKTM2zUktx1RhHqOB8DIlxDbHqRuFV1MpxTtoZS12MlXkLKCg6yEoCUWJjzkbafueS8tbRgpjY9LjE/fEUcuF60=';

  const kbsPlain = xxteaDecryptFromBase64(kbsEnc, JRSKAN_XXTEA_KEY);
  assert.ok(kbsPlain);
  const kbsObj = JSON.parse(kbsPlain) as { url: string; ts: number };
  assert.match(kbsObj.url, /^https:\/\/demo-1\.qdpengsen\.com\/live\/10022600460\.m3u8\?hwSecret=/);

  const paoPlain = xxteaDecryptFromBase64(paoEnc, JRSKAN_XXTEA_KEY);
  assert.ok(paoPlain);
  assert.equal((JSON.parse(paoPlain) as { url: string }).url, 'https://hello.ooo0ooo.top/play/3931902.m3u8');

  // Round-trip 自测（含中文和特殊字符）
  const sample = JSON.stringify({ ts: 1798515000, url: 'https://cdn.example.org/live/123.m3u8?a=1&b=测试' });
  const encrypted = xxteaEncryptToBase64(sample, JRSKAN_XXTEA_KEY);
  assert.equal(xxteaDecryptFromBase64(encrypted, JRSKAN_XXTEA_KEY), sample);
  assert.equal(xxteaDecryptFromBase64('invalid', JRSKAN_XXTEA_KEY), null);
});

test('SSRF 校验严格限制 steamId 与 playPath，并拒绝私网解码结果', async t => {
  assert.equal(validateJrskanSteamId('829920'), '829920');
  assert.equal(validateJrskanSteamId('829920/../../etc'), null);
  assert.equal(validateJrskanSteamId('abc'), null);
  assert.equal(validateJrskanSteamId('1234567890123'), null);

  assert.equal(validateJrskanPlayPath('/play/kbs/?id=10022600460&id2='), '/play/kbs/?id=10022600460&id2=');
  assert.equal(validateJrskanPlayPath('=&id2='), null);
  assert.equal(validateJrskanPlayPath('/play/../admin'), null);
  assert.equal(validateJrskanPlayPath('/play/%2e%2e/secret'), null);
  assert.equal(validateJrskanPlayPath('/play/%2E%2E/secret'), null);
  assert.equal(validateJrskanPlayPath('/play/%252e%252e/secret'), null);
  assert.equal(validateJrskanPlayPath('/play/kbs/%2e%2e/x'), null);
  assert.equal(validateJrskanPlayPath('/play/%zz'), null);
  assert.equal(validateJrskanPlayPath('/play/kbs%00/?id=1'), null);
  assert.equal(validateJrskanPlayPath('https://evil.example/play/kbs/?id=1'), null);
  assert.equal(validateJrskanPlayPath('/play//evil.com/x'), null);
  assert.equal(validateJrskanPlayPath('/play/kbs/@evil'), null);

  // 公网 fc*/fd* 域名不得误杀；IPv6 私网及 IPv4-mapped IPv6 必须拦截
  assert.equal(isSafePublicHttpUrl('https://fcdn.example.com/live/a.m3u8', true), true);
  assert.equal(isSafePublicHttpUrl('https://fd-live.example.com/a.m3u8', true), true);
  assert.equal(isSafePublicHttpUrl('https://[::ffff:127.0.0.1]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[::ffff:169.254.169.254]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[0:0:0:0:0:ffff:127.0.0.1]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[::1]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[fc00::1]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[fd12:3456::1]/live.m3u8', true), false);
  assert.equal(isSafePublicHttpUrl('https://[fe80::1]/live.m3u8', true), false);

  // updateSportsConfig 不得持久化私网/本地 jrskanBaseUrl
  const validSaved = updateSportsConfig({ jrskanBaseUrl: 'https://play.sportsteam356.com/' });
  assert.equal(validSaved.jrskanBaseUrl, 'https://play.sportsteam356.com');
  for (const bad of [
    'http://127.0.0.1:8080',
    'http://localhost:3000',
    'http://169.254.169.254/latest',
    'https://[::ffff:127.0.0.1]',
  ]) {
    const afterBad = updateSportsConfig({ jrskanBaseUrl: bad });
    assert.equal(afterBad.jrskanBaseUrl, 'https://play.sportsteam356.com', bad);
  }
  assert.equal(updateSportsConfig({ jrskanBaseUrl: '' }).jrskanBaseUrl, '');

  const privateEnc = xxteaEncryptToBase64(
    JSON.stringify({ ts: 1798515000, url: 'https://127.0.0.1/live.m3u8' }),
    JRSKAN_XXTEA_KEY,
  );
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (String(input).includes('/play/kbs/')) {
      return new Response(`<script>var encodedStr = "${privateEnc}";</script>`);
    }
    return new Response('', { status: 404 });
  });
  const cfg = { ...baseConfig, jrskanBaseUrl: 'https://play.sportsteam356.com' };
  const res = await resolveJrskanStream('829920', '/play/kbs/?id=1&id2=', cfg, true);
  assert.equal(res.ok, false);
  assert.match(res.error || '', /无效或不安全/);
});

test('extractPlayHostsFromMirrorHtml 与 discoverJrskanPlayHosts 优先 HTTPS 并剔除失效主机', async t => {
  const mirrorHtml = `<script>
    window.PLAY_HOSTS = {
      line1: atob("${Buffer.from('http://play.sportsteam53.com').toString('base64')}"),
      line2: atob("${Buffer.from('http://play.jgdhds.com').toString('base64')}"),
      line3: atob("${Buffer.from('http://play.sportsteam7777.com').toString('base64')}"),
      line4: atob("${Buffer.from('http://play.sportsteam356.com').toString('base64')}")
    };
  </script>`;
  const extracted = extractPlayHostsFromMirrorHtml(mirrorHtml);
  assert.deepEqual(extracted, [
    'https://play.sportsteam53.com',
    'https://play.sportsteam356.com',
    'http://play.jgdhds.com',
  ]);
  assert.equal(extracted.some(h => h.includes('sportsteam7777')), false);

  t.mock.method(globalThis, 'fetch', async () => new Response(mirrorHtml));
  const discovered = await discoverJrskanPlayHosts(baseConfig, true);
  assert.equal(discovered[0], 'https://play.sportsteam53.com');
  assert.equal(discovered[1], 'https://play.sportsteam356.com');
  assert.ok(discovered.includes(FALLBACK_PLAY_HOSTS[2]));
});

test('getJrskanChannels 与 resolveJrskanStream 支持 sm/XXTEA/离线状态/缓存与强制刷新', async t => {
  const steamHtml = `
    <a class="item ok me" data-play="/play/kbs/?id=1001&id2="><strong>中文高清 Q</strong></a>
    <a class="item ok me" data-play="/play/sm.html?id=384&id2="><strong>主播解说①</strong></a>
    <a class="item ok me" data-play="/play/wen/?id=abcd&id2="><strong>高清直播</strong></a>
    <a class="item ok me" data-play="/play/txf/?id=1001&id2="><strong>中文高清</strong></a>
  `;
  const kbsEnc1 = xxteaEncryptToBase64(
    JSON.stringify({ ts: 1798515000, url: '//cdn.example.org/live/1001.m3u8?v=1' }),
    JRSKAN_XXTEA_KEY,
  );
  const kbsEnc2 = xxteaEncryptToBase64(
    JSON.stringify({ ts: 1798515060, url: 'https://cdn.example.org/live/1001.m3u8?v=2' }),
    JRSKAN_XXTEA_KEY,
  );
  let kbsHits = 0;

  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const u = String(input);
    if (u.endsWith('/play/steam829920.html')) return new Response(steamHtml);
    if (u.endsWith('/play/384.html')) {
      return new Response(
        `<iframe src="//demo.songzenet.com/msss.html?id=%2F%2Fhdl3.hwshb.com%2Fabc%2F456.m3u8%3Fttl%3D86400"></iframe>`,
      );
    }
    if (u.includes('/play/kbs/?id=1001')) {
      kbsHits += 1;
      return new Response(`<script>var encodedStr = "${kbsHits === 1 ? kbsEnc1 : kbsEnc2}";</script>`);
    }
    if (u.includes('/play/wen/?id=abcd')) {
      return new Response('.');
    }
    return new Response('', { status: 404 });
  });

  const cfg = { ...baseConfig, jrskanBaseUrl: 'https://play.sportsteam356.com' };
  const chRes = await getJrskanChannels('829920', cfg, true);
  assert.equal(chRes.ok, true);
  assert.equal(chRes.channels.length, 4);
  assert.equal(chRes.channels[0].kind, 'kbs');

  // sm.html 域名还原 + 缓存
  const smRes = await resolveJrskanStream('829920', '/play/sm.html?id=384&id2=', cfg);
  assert.equal(smRes.ok, true);
  assert.equal(smRes.url, 'https://hdl3.bhswh.com/abc/456.m3u8?ttl=86400');
  assert.equal(smRes.type, 'hls');
  assert.deepEqual(smRes.headers, {});

  // kbs XXTEA 解析 + protocol-relative 升级 + 缓存命中 + force 刷新
  const kbs1 = await resolveJrskanStream('829920', '/play/kbs/?id=1001&id2=', cfg);
  assert.equal(kbs1.ok, true);
  assert.equal(kbs1.url, 'https://cdn.example.org/live/1001.m3u8?v=1');
  assert.equal(kbs1.cached, false);

  const kbsCached = await resolveJrskanStream('829920', '/play/kbs/?id=1001&id2=', cfg);
  assert.equal(kbsCached.cached, true);
  assert.equal(kbsHits, 1);

  const kbsForced = await resolveJrskanStream('829920', '/play/kbs/?id=1001&id2=', cfg, true);
  assert.equal(kbsForced.ok, true);
  assert.equal(kbsForced.url, 'https://cdn.example.org/live/1001.m3u8?v=2');
  assert.equal(kbsHits, 2);

  // wen 离线返回 '.' -> offline: true
  const wenRes = await resolveJrskanStream('829920', '/play/wen/?id=abcd&id2=', cfg);
  assert.equal(wenRes.ok, false);
  assert.equal(wenRes.offline, true);

  // txf 不可直连
  const txfRes = await resolveJrskanStream('829920', '/play/txf/?id=1001&id2=', cfg);
  assert.equal(txfRes.ok, false);
});

test('mergeSportsSchedules 跨源去重合并 JRS + 90zhibo + 365Scores 且完全无 iptvSignals', () => {
  const startTs = Date.parse('2026-12-29T10:00:00+08:00');
  const jrskanMatches: SportsMatch[] = [
    {
      id: 'jrs_basketball_829920',
      sport: 'basketball',
      date: '2026-12-29',
      dateLabel: '2026年12月29日 星期二',
      time: '10:00',
      startTs,
      league: 'NBA',
      title: '太阳 vs 勇士',
      home: '太阳',
      away: '勇士',
      homeLogo: 'https://cdn.sportnanoapi.com/basketball/team/suns.png',
      awayLogo: 'https://cdn.sportnanoapi.com/basketball/team/warriors.png',
      isHot: true,
      status: 'live',
      stage: '第三节',
      score: {
        homeScore: '62',
        awayScore: '47',
        summary: '',
        periods: [],
        statusText: '第三节',
        source: 'jrskan',
        externalId: '3931902',
      },
      externalSignals: [
        {
          id: 'jrs_829920',
          provider: 'jrskan',
          label: 'JRS 直播',
          rawId: '829920',
          fallbackUrl: 'https://play.sportsteam356.com/play/steam829920.html',
          pageUrl: 'https://play.sportsteam356.com/play/steam829920.html',
        },
      ],
      sources: ['jrskan'],
    },
    // 另一场仅 JRS 有比分的冷门赛事
    {
      id: 'jrs_basketball_829931',
      sport: 'basketball',
      date: '2026-12-29',
      dateLabel: '2026年12月29日 星期二',
      time: '19:30',
      startTs: startTs + 9.5 * 3600_000,
      league: '中NBL',
      title: '重庆苏科雄狮 vs 上海玄鸟',
      home: '重庆苏科雄狮',
      away: '上海玄鸟',
      status: 'live',
      stage: '第一节',
      score: {
        homeScore: '18',
        awayScore: '15',
        summary: '',
        periods: [],
        statusText: '第一节',
        source: 'jrskan',
      },
      externalSignals: [
        {
          id: 'jrs_829931',
          provider: 'jrskan',
          label: 'JRS 直播',
          rawId: '829931',
          fallbackUrl: 'https://play.sportsteam356.com/play/steam829931.html',
          pageUrl: 'https://play.sportsteam356.com/play/steam829931.html',
        },
      ],
      sources: ['jrskan'],
    },
  ];

  const zhiboMatches: SportsMatch[] = [
    // 与 JRS 同一场 NBA（开赛相差 10 分钟，应合并为一张卡片）
    {
      id: 'z90_basketball_1',
      sport: 'basketball',
      date: '2026-12-29',
      dateLabel: '2026年12月29日 星期二',
      time: '10:10',
      startTs: startTs + 10 * 60_000,
      league: 'NBA',
      title: '太阳 vs 勇士',
      home: '太阳',
      away: '勇士',
      status: 'live',
      externalSignals: [
        {
          id: '90z_abc_0',
          provider: '90zhibo',
          label: '高清直播',
          rawId: 'abc',
          fallbackUrl: 'https://www.90zhibo.com/zhibo.html?id=abc',
        },
      ],
      sources: ['90zhibo'],
    },
    // 同队但开赛相差 6 小时（超过 3h 阈值，不得误合并）
    {
      id: 'z90_basketball_later',
      sport: 'basketball',
      date: '2026-12-29',
      dateLabel: '2026年12月29日 星期二',
      time: '16:00',
      startTs: startTs + 6 * 3600_000,
      league: 'NBA',
      title: '太阳 vs 勇士',
      home: '太阳',
      away: '勇士',
      status: 'upcoming',
      externalSignals: [
        {
          id: '90z_def_0',
          provider: '90zhibo',
          label: '高清直播',
          rawId: 'def',
          fallbackUrl: 'https://www.90zhibo.com/zhibo.html?id=def',
        },
      ],
      sources: ['90zhibo'],
    },
  ];

  const scoreMatches: SportsMatch[] = [
    {
      id: '365_basketball_99',
      sport: 'basketball',
      date: '2026-12-29',
      dateLabel: '2026年12月29日 星期二',
      time: '10:00',
      startTs,
      league: 'NBA',
      title: '太阳 vs 勇士',
      home: '太阳',
      away: '勇士',
      status: 'live',
      stage: '常规赛 · 第3节 04:12',
      score: {
        homeScore: '64',
        awayScore: '49',
        summary: 'Q1 28-20 | Q2 24-21',
        periods: [{ label: 'Q1', home: '28', away: '20' }],
        statusText: '第3节 04:12',
        source: '365scores',
        externalId: '99',
      },
      externalSignals: [],
      sources: ['365scores'],
    },
  ];

  const merged = mergeSportsSchedules(jrskanMatches, zhiboMatches, scoreMatches);
  assert.equal(merged.length, 3);

  const nba = merged.find(m => m.id === 'jrs_basketball_829920');
  assert.ok(nba);
  assert.deepEqual(nba.sources, ['jrskan', '90zhibo', '365scores']);
  // JRS 信号在前，90zhibo 在后
  assert.deepEqual(
    nba.externalSignals.map(s => `${s.provider}:${s.rawId}`),
    ['jrskan:829920', '90zhibo:abc'],
  );
  assert.equal(nba.homeLogo, 'https://cdn.sportnanoapi.com/basketball/team/suns.png');
  assert.equal(nba.isHot, true);
  // 365Scores 覆盖带分节的实时比分
  assert.equal(nba.score?.source, '365scores');
  assert.equal(nba.score?.homeScore, '64');

  // 未被 365Scores 覆盖的场次保留 JRS 实时比分
  const nbl = merged.find(m => m.id === 'jrs_basketball_829931');
  assert.ok(nbl);
  assert.equal(nbl.score?.source, 'jrskan');
  assert.equal(nbl.score?.homeScore, '18');

  // 相差 6 小时的场次保持独立
  assert.ok(merged.some(m => m.id === 'z90_basketball_later'));

  // 全量检查无 iptvSignals 字段
  for (const m of merged) {
    assert.equal('iptvSignals' in m, false);
  }
});

test('旧版 sports-config.json 缺少 JRS 字段时自动默认 enableJrskan=true, jrskanBaseUrl=""', () => {
  writeFileSync(
    join(tmpDataDir, 'sports-config.json'),
    JSON.stringify({
      zhibo90BaseUrl: 'https://www.90zhibo.com',
      relayUrl: '',
      relayToken: '',
      enableZhibo90: true,
      enable365Scores: true,
    }),
  );
  resetSportsRuntimeCaches();
  const cfg = getSportsConfig();
  assert.equal(cfg.enableJrskan, true);
  assert.equal(cfg.jrskanBaseUrl, '');
});

test('直播比分单独刷新，多个 JRS 场次共享同一次请求，允许比分更正', async t => {
  let now = 100_000;
  let points = 30;
  t.mock.method(Date, 'now', () => now);
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, JRSKAN_EVENT_URL);
    return new Response(encryptJrskanEventJsonp({
      finished: [],
      list: {
        fields: ['id', 'sportid', 'status', 's1', 's2'],
        values: [[121, 2, 4, points, 34], [122, 1, 2, 0, 1]],
      },
    }));
  });
  assert.equal(await getJrskanScoreDetail('invalid'), null);
  const [a, b] = await Promise.all([getJrskanScoreDetail('121'), getJrskanScoreDetail('122')]);
  assert.equal(a?.homeScore, '30');
  assert.equal(a?.awayScore, '34');
  assert.equal(a?.statusText, '第二节完');
  assert.equal(b?.homeScore, '0');
  assert.equal(await getJrskanScoreDetail('123'), null);
  assert.equal(requests.mock.callCount(), 1);
  for (points of [32, 31]) {
    now += 5000;
    assert.equal((await getJrskanScoreDetail('121'))?.homeScore, String(points));
  }
  assert.equal(requests.mock.callCount(), 3);
});

test('getJrskanSchedule 集成拉取 index.js + tmp/event 并支持分类过滤与缓存', async t => {
  const sampleJs = `document.write('<ul class="item play" data-lid="1,2,3931902" data-start="2026-12-29 10:00:00"><li class="lab_events"><span class="name">NBA</span></li><li class="lab_team_home"><strong class="name">太阳</strong></li><li class="lab_team_away"><strong class="name">勇士</strong></li><li class="lab_channel"><a class="item ok me" href="' + getPlayUrl("line1", "829920") + '"><strong>直播①</strong></a></li></ul>');`;
  const eventJsonp = encryptJrskanEventJsonp({ finished: [], list: { fields: ['id', 'sportid', 'status', 's1', 's2'], values: [] } });
  let indexFetches = 0;

  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const u = String(input);
    if (u === JRSKAN_INDEX_URL) {
      indexFetches += 1;
      return new Response(sampleJs);
    }
    if (u === JRSKAN_EVENT_URL) return new Response(eventJsonp);
    return new Response('', { status: 404 });
  });

  const cfg = { ...baseConfig, jrskanBaseUrl: 'https://play.sportsteam356.com' };
  const all = await getJrskanSchedule('all', cfg, true);
  assert.equal(all.ok, true);
  assert.equal(all.matches.length, 1);

  // 切到 football 直接走缓存且返回 0 条
  const fb = await getJrskanSchedule('football', cfg, false);
  assert.equal(fb.ok, true);
  assert.equal(fb.matches.length, 0);
  assert.equal(indexFetches, 1);
});
