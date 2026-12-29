import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const dir = mkdtempSync(join(tmpdir(), 'tvbox-accounts-'));
process.env.TVBOX_DATA_DIR = dir;
const ownerPassword = 'test-owner-2026';
process.env.TVBOX_PASSWORD = ownerPassword;
const memberPassword = 'test-viewer-2026';
const app = Fastify({ trustProxy: true });
let owner: string;
let member: string;
let memberId: string;
const work = { siteKey: 'test', vodId: '1', vodName: '同一部剧', tmdbType: 'tv', tmdbId: 42, tmdbSeason: 1 };
const hit = { ...work, id: 'test_1', updatedAt: 1000, progress: 3640, duration: 4200, sourceIndex: 1, episodeIndex: 20, episodeName: '第2期下' };

function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, session = '', payload?: object, headers = {}) {
  return app.inject({ method, url, headers: { host: 'tv.test', cookie: session, 'x-forwarded-proto': 'https', ...headers }, payload });
}
const login = (username: string, password: string) => call('POST', '/api/auth/login', '', { username, password });
const sessionOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0];

before(async () => {
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ watchHistory: [hit], searchHistory: ['管理员搜索'] }));
  const { registerApiRoutes } = await import('../server/routes/api.js');
  await app.register(cookie);
  await registerApiRoutes(app, 0);
});
after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

test('首次使用原访问密码登录管理员，拒绝匿名、错误账号与旧的无用户名登录', async () => {
  assert.equal((await call('GET', '/api/history')).statusCode, 401);
  assert.equal((await call('GET', '/api/accounts')).statusCode, 401);
  assert.equal((await login('unknown', ownerPassword)).statusCode, 401);
  assert.equal((await call('POST', '/api/auth/login', '', { password: ownerPassword })).statusCode, 401);
  const res = await login('admin', ownerPassword);
  assert.equal(res.statusCode, 200);
  owner = sessionOf(res);
  const value = String(res.headers['set-cookie']);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(value.includes(flag));
  const status = (await call('GET', '/api/auth/status', owner)).json();
  assert.equal(status.authenticated, true);
  assert.equal(status.user.username, 'admin');
  assert.equal(status.user.role, 'admin');
  assert.equal((await call('GET', '/api/history', owner)).json().items[0].progress, 3640);
});

test('管理员创建成员，禁止重复用户名、弱口令、提权及跨站写入', async () => {
  const url = '/api/accounts';
  const account = { username: '家人Alice', password: memberPassword, role: 'admin' };
  assert.equal((await call('POST', url, owner, account, { origin: 'https://other.test' })).statusCode, 403);
  assert.equal((await call('POST', url, owner, { ...account, password: '123' })).statusCode, 400);
  const res = await call('POST', url, owner, account, { origin: 'https://tv.test' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().user.role, 'member');
  memberId = res.json().user.id;
  assert.equal((await call('POST', url, owner, { ...account, username: ' 家人ALICE ' })).statusCode, 409);
  const list = await call('GET', url, owner);
  assert.equal(list.json().users.length, 2);
  assert.doesNotMatch(list.body, /password|hash|salt|test-viewer/i);
  member = sessionOf(await login('家人alice', memberPassword));
  assert.equal((await call('GET', '/api/auth/status', member)).json().user.id, memberId);
  for (const path of ['/api/accounts', '/api/config', '/api/backup/export', '/api/settings/pansou', '/api/tmdb/settings']) {
    assert.equal((await call('GET', path, member)).statusCode, 403, path);
  }
  assert.equal((await call('POST', url, member, account)).statusCode, 403);
  assert.equal((await call('POST', '/api/quark/streams', member, { key: 'admin' })).statusCode, 403);
  assert.equal((await call('POST', '/api/site/branding', member, { siteName: 'test' })).statusCode, 403);
  assert.equal((await call('PUT', '/api/sports/config', member, { enableJrskan: false })).statusCode, 403);
  // 普通成员可访问 JRS 直播信号列表与解析接口（参数非法返回 400 而非 403）
  assert.equal((await call('GET', '/api/sports/jrskan/channels?id=bad', member)).statusCode, 400);
  assert.equal(
    (await call('POST', '/api/sports/jrskan/resolve', member, { steamId: 'bad', playPath: 'x' })).statusCode,
    400,
  );
  assert.equal((await call('GET', '/api/sports/resolve-link?provider=jrskan&id=bad', member)).statusCode, 400);
});

test('成员能读取远期赛程和分节比分，匿名请求与成员配置访问仍被拒绝', async t => {
  const upcoming = '/api/sports/upcoming?sport=tennis';
  const score = '/api/sports/score/123?provider=365scores';
  for (const path of [upcoming, score]) {
    assert.equal((await call('GET', path)).statusCode, 401, path);
  }
  assert.equal((await call('GET', '/api/sports/config', member)).statusCode, 403);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ games: [{
    id: 12345, competitionDisplayName: 'Six Kings Slam - Final', statusGroup: 2,
    startTime: new Date(Date.now() + 3 * 86400_000).toISOString(),
    homeCompetitor: { name: 'Lorenzo Musetti' }, awayCompetitor: { name: 'Novak Djokovic' },
  }] }));
  const response = await call('GET', upcoming, member);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().matches[0].stage, '决赛');
  assert.equal((await call('GET', score, member)).statusCode, 200);
});

test('只有管理员能生成邀请码，注册失败不消耗邀请码，成功后以普通成员身份登录', async () => {
  const url = '/api/accounts/invites';
  assert.equal((await call('POST', url)).statusCode, 401);
  assert.equal((await call('POST', url, member)).statusCode, 403);
  const invite = await call('POST', url, owner);
  assert.equal(invite.statusCode, 201);
  const { code, expiresAt } = invite.json();
  assert.ok(code && expiresAt > Date.now());
  assert.equal(readFileSync(join(dir, 'accounts.sqlite')).includes(code), false);
  const body = { username: '新成员', password: memberPassword, role: 'admin' };
  const register = (payload: object, headers = {}) => call('POST', '/api/auth/register', '', payload, headers);
  assert.equal((await register(body)).statusCode, 403);
  assert.equal((await register({ ...body, inviteCode: '无效' })).statusCode, 403);
  const valid = { ...body, inviteCode: code };
  assert.equal((await register(valid, { origin: 'https://other.test' })).statusCode, 403);
  assert.equal((await register({ ...valid, password: '123' })).statusCode, 400);
  assert.equal((await register({ ...valid, username: 'Admin' })).statusCode, 409);
  const res = await register({ ...valid, inviteCode: ` ${code} ` });
  assert.equal(res.statusCode, 201);
  const { user } = res.json();
  assert.equal(user.role, 'member');
  const session = sessionOf(res);
  assert.deepEqual((await call('GET', '/api/auth/status', session)).json().user, user);
  assert.deepEqual((await call('GET', '/api/history', session)).json().items, []);
  assert.equal((await call('GET', '/api/accounts', session)).statusCode, 403);
  assert.equal((await register({ ...valid, username: '另一成员' })).statusCode, 403);
  assert.equal((await login(body.username, body.password)).json().user.id, user.id);
});

test('同一邀请码并发注册只能成功一次，过期后无法注册', async t => {
  const issue = async () => (await call('POST', '/api/accounts/invites', owner)).json();
  const register = (inviteCode: string, username: string) =>
    call('POST', '/api/auth/register', '', { inviteCode, username, password: memberPassword });
  const { code } = await issue();
  const results = await Promise.all([register(code, '成员甲'), register(code, '成员乙')]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [201, 403]);
  const users = (await call('GET', '/api/accounts', owner)).json().users;
  assert.equal(users.filter((u: { username: string }) => ['成员甲', '成员乙'].includes(u.username)).length, 1);
  const expiring = await issue();
  t.mock.method(Date, 'now', () => expiring.expiresAt);
  assert.equal((await register(expiring.code, '成员丙')).statusCode, 403);
});

test('两人观看同一部剧时，进度、搜索、收藏、直播和音乐资料隔离', async t => {
  assert.deepEqual((await call('GET', '/api/search/history', member)).json().items, []);
  assert.deepEqual((await call('GET', '/api/history', member)).json().items, []);
  const another = sessionOf(await login('admin', ownerPassword));
  assert.notEqual(another, owner);
  const writes = await Promise.all([
    call('POST', '/api/history', member, { ...hit, progress: 51, episodeIndex: 2, userId: 'admin' }),
    call('POST', '/api/favorites', member, { ...work, status: 'want', note: '个人笔记' }),
    call('POST', '/api/live/favorites', member, { platform: 'bilibili', roomId: '123' }),
    call('POST', '/api/music/favorites/toggle', member, { track: { id: 'wy:42', songmid: '42', title: '测试', artist: '测试', platform: 'wy' } }),
  ]);
  for (const res of writes) assert.equal(res.statusCode, 200, res.body);
  const { spiderService } = await import('../server/services/spider.js');
  t.mock.method(spiderService, 'detail', async () => {
    await new Promise(resolve => setImmediate(resolve));
    return { sources: [{ flag: '测试' }] };
  });
  const details = await Promise.all([owner, member, another, member].map(cookie =>
    call('GET', '/api/spider/detail?siteKey=test&id=1', cookie)));
  assert.deepEqual(details.map(res => res.json().history.progress), [3640, 51, 3640, 51]);
  assert.deepEqual(details.map(res => res.json().favorite?.note), [undefined, '个人笔记', undefined, '个人笔记']);
  for (const [session, progress, count] of [[owner, 3640, 0], [member, 51, 1]] as const) {
    assert.equal((await call('GET', '/api/history', session)).json().items[0].progress, progress);
    assert.equal((await call('GET', '/api/favorites', session)).json().items.length, count);
    assert.equal((await call('GET', '/api/live/favorites?withStatus=0', session)).json().items.length, count);
    assert.equal((await call('GET', '/api/music/library', session)).json().favorites.length, count);
  }
  await call('DELETE', '/api/history', member);
  assert.equal((await call('GET', '/api/history', another)).json().items.length, 1);
});

test('切换账号后旧标签页不能写入进度、搜索记录或退出新账号', async () => {
  const headers = { 'x-cinebox-account': 'admin' };
  const write = await call('POST', '/api/history', member, hit, headers);
  assert.equal(write.statusCode, 409);
  assert.equal(write.headers['x-cinebox-session'], 'changed');
  assert.equal((await call('GET', '/api/spider/search/stream?keyword=old&viewer=admin', member)).statusCode, 409);
  assert.equal((await call('POST', '/api/auth/logout', member, {}, headers)).statusCode, 409);
  assert.deepEqual((await call('GET', '/api/history', member)).json().items, []);
  assert.deepEqual((await call('GET', '/api/search/history', member)).json().items, []);
});

test('成员可以使用公开线路，但播放和直播接口不得下发管理员的第三方登录凭据', async t => {
  const { spiderService } = await import('../server/services/spider.js');
  const { iptvService } = await import('../server/services/live/iptv.js');
  const headers = { Cookie: 'private-media-cookie', Authorization: 'private-auth' };
  const publicLine = { url: 'https://example.org/demo', headers: { Referer: 'https://example.org' } };
  const lines = [publicLine, { ...publicLine, headers }];
  t.mock.method(spiderService, 'play', async (_site: string, _flag: string, id: string) => ({
    url: publicLine.url, header: id === 'private' ? headers : publicLine.headers, parse: 0, subs: [],
  }));
  t.mock.method(iptvService, 'getChannels', async () => ({ channels: [{ lines }] }));
  t.mock.method(iptvService, 'getChannelEpg', async () => ({ channel: { lines } }));
  t.mock.method(iptvService, 'resolveIptvRoom', async () => ({ isLive: true, sources: lines }));
  const play = (session: string, id: string) => call('POST', '/api/spider/play', session, { siteKey: 'test', id });
  assert.deepEqual((await play(owner, 'private')).json().rawHeaders, headers);
  assert.equal((await play(member, 'private')).statusCode, 403);
  assert.deepEqual((await play(member, 'public')).json().rawHeaders, publicLine.headers);
  for (const path of ['/api/iptv/channels', '/api/iptv/channels/test/epg', '/api/live/resolve?platform=iptv&roomId=test']) {
    const response = await call('GET', path, member);
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(response.body, /private-/);
    assert.match(response.body, /example\.org/);
    assert.match((await call('GET', path, owner)).body, /private-media-cookie/);
  }
});

test('同一部剧的手动关联、分集、选线和跳过片头分别保存在各自账号下', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ title: '同名' }));
  const url = '/api/tmdb/sources/cache';
  const entry = { keyword: work.vodName, date: Date.now(), hits: [], seasons: {}, siteCount: 1 };
  for (const [session, n] of [[owner, 1], [member, 2]] as const) {
    const override = { siteKey: 'test', vodName: '同名', mediaType: 'movie', tmdbID: n };
    assert.equal((await call('POST', '/api/tmdb/override', session, override)).statusCode, 200);
    await call('POST', '/api/tmdb/episodes/override', session, { groupKey: 's1', episodeName: '正片', ref: 'S1E' + n });
    await call('POST', '/api/player/skip', session, { key: 's1', introSec: n * 10 });
    await call('POST', url, session, { type: 'tv', id: 42, entry });
    const selection = { sourceId: 'test|1', flagIdx: n };
    await call('PATCH', url + '/selection', session, { type: 'tv', id: 42, seasonKey: '1', selection });
  }
  for (const [session, n] of [[member, 2], [owner, 1]] as const) {
    const match = await call('POST', '/api/tmdb/match', session, { siteKey: 'test', vodName: '同名' });
    assert.equal(match.json().metadata?.tmdbID, n);
    assert.equal((await call('GET', '/api/tmdb/episodes/overrides?key=s1', session)).json().overrides.正片, 'S1E' + n);
    assert.equal((await call('GET', '/api/player/skip?key=s1', session)).json().introSec, n * 10);
    assert.equal((await call('GET', url + '?type=tv&id=42', session)).json().entry.selectedBySeason['1'].flagIdx, n);
  }
});

test('成员升为管理员后获得管理权限，保留自己的观看记录、音乐库和选线', async () => {
  const username = '第二管理员';
  const created = await call('POST', '/api/accounts', owner, { username, password: memberPassword });
  const session = sessionOf(await login(username, memberPassword));
  const url = '/api/tmdb/sources/cache';
  const entry = { keyword: '测试', date: Date.now(), hits: [], seasons: {}, siteCount: 1,
    selectedBySeason: { '1': { sourceId: 'test|1', flagIdx: 3 } } };
  await call('POST', url, session, { type: 'tv', id: 42, entry });
  await call('POST', '/api/history', session, { ...hit, progress: 123 });
  await call('POST', '/api/music/favorites/toggle', session, {
    track: { id: 'wy:77', songmid: '77', title: '测试', artist: '测试', platform: 'wy' },
  });
  assert.equal((await call('GET', '/api/accounts', session)).statusCode, 403);
  const db = new DatabaseSync(join(dir, 'accounts.sqlite'));
  db.prepare("UPDATE accounts SET role='admin' WHERE id=?").run(created.json().user.id);
  db.close();
  assert.equal((await call('GET', '/api/auth/status', session)).json().user.role, 'admin');
  assert.equal((await call('GET', '/api/accounts', session)).statusCode, 200);
  assert.equal((await call('POST', '/api/accounts/invites', session)).statusCode, 201);
  assert.equal((await call('GET', '/api/history', session)).json().items[0].progress, 123);
  assert.equal((await call('GET', '/api/music/library', session)).json().favorites[0].id, 'wy:77');
  assert.equal((await call('GET', url + '?type=tv&id=42', session)).json().entry.selectedBySeason['1'].flagIdx, 3);
  await call('POST', '/api/history', session, { ...hit, progress: 456 });
  assert.equal((await call('GET', '/api/history', owner)).json().items[0].progress, hit.progress);
});

test('会话过期时停止授权，数据库不含密码或会话令牌原文', async t => {
  const { sessionSeconds } = await import('../server/services/accounts.js');
  const data = readFileSync(join(dir, 'accounts.sqlite'));
  for (const secret of [ownerPassword, memberPassword, owner.split('=')[1], member.split('=')[1]]) {
    assert.equal(data.includes(secret), false);
  }
  const future = Date.now() + sessionSeconds * 1000 + 1;
  t.mock.method(Date, 'now', () => future);
  assert.equal((await call('GET', '/api/history', member)).statusCode, 401);
  assert.equal((await call('GET', '/api/auth/status', owner)).json().user, null);
});

test('注销只撤销本次会话，改密撤销所有旧会话并拒绝原密码', async () => {
  const other = sessionOf(await login('家人Alice', memberPassword));
  await call('POST', '/api/auth/logout', other, {});
  assert.equal((await call('GET', '/api/history', other)).statusCode, 401);
  assert.equal((await call('GET', '/api/history', member)).statusCode, 200);
  const body = { currentPassword: memberPassword, newPassword: 'new-password-2026' };
  assert.equal((await call('PUT', '/api/account/password', member, { ...body, currentPassword: 'wrong' })).statusCode, 401);
  const updated = await call('PUT', '/api/account/password', member, body);
  assert.equal(updated.statusCode, 200);
  assert.equal((await call('GET', '/api/history', member)).statusCode, 401);
  assert.equal((await login('家人Alice', memberPassword)).statusCode, 401);
  member = sessionOf(updated);
  assert.equal((await call('GET', '/api/favorites', member)).json().items[0].note, '个人笔记');
});

test('禁用、重新启用和重置密码都不会恢复已撤销会话，也不影响原有资料', async () => {
  const url = '/api/accounts/' + memberId;
  assert.equal((await call('PATCH', url, owner, { disabled: true })).statusCode, 200);
  assert.equal((await call('GET', '/api/history', member)).statusCode, 401);
  assert.equal((await login('家人Alice', 'new-password-2026')).statusCode, 401);
  await call('PATCH', url, owner, { disabled: false });
  assert.equal((await call('GET', '/api/history', member)).statusCode, 401);
  assert.equal((await call('PATCH', url, owner, { password: 'reset-admin-2026' })).statusCode, 200);
  const restored = sessionOf(await login('家人Alice', 'reset-admin-2026'));
  assert.equal((await call('GET', '/api/favorites', restored)).json().items.length, 1);
  assert.equal((await call('PATCH', '/api/accounts/admin', owner, { disabled: true })).statusCode, 400);
});

test('管理员改密后初始环境密码和旧会话失效，历史记录保留', async () => {
  const newPassword = 'changed-owner-2026';
  const res = await call('PUT', '/api/account/password', owner, { currentPassword: ownerPassword, newPassword });
  assert.equal(res.statusCode, 200);
  assert.equal((await call('GET', '/api/accounts', owner)).statusCode, 401);
  assert.equal((await login('admin', ownerPassword)).statusCode, 401);
  assert.equal((await login('admin', newPassword)).statusCode, 200);
  assert.equal((await call('GET', '/api/history', sessionOf(res))).json().items[0].progress, hit.progress);
});

test('多次登录失败后限制该来源的请求，返回重试时间', async () => {
  const attempt = () => app.inject({
    remoteAddress: '192.0.2.8', method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: '' },
  });
  for (let i = 0; i < 9; i++) assert.equal((await attempt()).statusCode, 401);
  assert.equal((await attempt()).statusCode, 429);
  assert.ok(Number((await attempt()).headers['retry-after']) > 0);
});
