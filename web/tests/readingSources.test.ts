import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { builtins, matchChapter, runSource, type Source } from '../server/services/readingSources.js';
import { gzipSync, brotliCompressSync, deflateSync } from 'node:zlib';
import { decodeSourceBody, isReadingAddress, sourceRequest } from '../server/services/readingTransport.js';
import { registerOnline, groupBooks } from '../server/routes/readingOnline.js';
import { chapterKey } from '../server/services/readingUpdates.js';
import { accountScope } from '../server/services/accounts.js';

test('规则网络请求拒绝回环、私网、IPv6 映射和非 HTTP 地址', async () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '10.0.1.1', '192.168.0.8', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1']) {
    assert.equal(isReadingAddress(ip), false);
  }
  assert.equal(isReadingAddress('8.8.8.8'), true);
  for (const url of ['http://localhost/', 'file:///etc/hosts', 'https://10.1.1.1/', 'http://[::1]/']) {
    await assert.rejects(sourceRequest(url));
  }
});

test('聚合过滤同名异作者、不同类型，匹配章节时拒绝歧义和同序号异名', () => {
  const hits = [builtins[0], builtins[1], builtins.at(-1)!].map(({ id }, i) => ({ id: 'a', source: id, title: '故事', author: i === 1 ? '乙' : '甲' }));
  assert.equal(groupBooks(hits, builtins).length, 3);
  hits[1].author = '甲';
  assert.equal(groupBooks(hits, builtins).length, 2);
  const chapters = ['引首', '西游记第一回 初生', '第十二回 出发'].map((title, i) => ({ id: String(i), title }));
  const volume = { id: 'vol', title: 'LOVE+PLUS超百科全書' };
  assert.equal(matchChapter('LOVE+PLUS超百科全書 （466P）', [volume], '柯南'), volume);
  assert.equal(matchChapter('LOVE+PLUS超百科全書（下）', [volume], '柯南'), undefined);
  assert.equal(matchChapter('第1章', chapters, '西游记')?.id, '1');
  assert.equal(matchChapter('第12章 出发', chapters, '西游记')?.id, '2');
  assert.equal(matchChapter('第12章 相遇', chapters, '西游记'), undefined);
  assert.equal(matchChapter('第十二回', [...chapters, { id: '3', title: '第12章' }], '西游记'), undefined);
});

const mock = (url: string, body: string) => ({ url, body, type: 'text/html', bytes: Buffer.from(body), status: 200 });

test('Legado 规则支持 CSS、相对路径、正则和多页正文', async () => {
  const source = { ...builtins[0], rule: JSON.stringify({
    bookSourceUrl: 'https://fiction.test', searchUrl: '/find?q={{key}}',
    ruleSearch: { bookList: '@css:li a', name: 'text##^书名：', bookUrl: 'href' },
    ruleToc: { chapterList: 'class.list@tag.a', chapterName: 'text', chapterUrl: 'href' },
    ruleContent: { content: 'id.main.0@tag.p@text', nextContentUrl: 'class.next@href' },
  }) };
  const html = async (url: string) => mock(url, url.includes('find') ? '<li><a href="/work">书名：测试</a></li>'
    : url.endsWith('work') ? '<div class="list"><a href="/first">第一章</a></div>'
    : url.endsWith('first') ? '<div id="main"><p>上篇</p></div><a class="next" href="second"></a>'
    : '<div id="main"><p>下篇</p></div>');
  const [hit] = await runSource(source, 'search', { keyword: '测试' }, html);
  assert.equal(hit.title, '测试');
  assert.equal(hit.id, 'https://fiction.test/work');
  const toc = await runSource(source, 'toc', { id: hit.id }, html);
  const result = await runSource(source, 'content', { id: hit.id, chapter: toc.chapters[0].id }, html);
  assert.equal(result.text, '上篇\n下篇');
});

test('Venera 脚本只能使用受限 API，解析 HTML、目录、漫画图片和 Referer', async () => {
  const rule = `class Sample extends ComicSource {
    name = '测试'; key = 'sample'
    search = {load:async q=>{
      if (typeof process !== 'undefined' || typeof require !== 'undefined') throw Error('宿主泄漏')
      const doc = new HtmlDocument((await Network.get('https://example.org')).body)
      return {comics: [new Comic({ id: '1', title: doc.getElementById('title').querySelector('b').text + Convert.decodeUtf8(Convert.decodeBase64('6ZuG')) })]}
    }}
    comic = {loadInfo: async () => new ComicDetails({ chapters: { volume: { ch: '第一话' } }}),
      loadEp: async (id, ep) => ({images:['https://img.test/' + id + ep]}),
      onImageLoad: () => ({headers:{Referer:'https://example.org/'}})}
  }`;
  const source = { type: 'venera' as const, rule };
  const [hit] = await runSource(source, 'search', { keyword: '集' }, async url => mock(url, '<div id="title"><b>第一</b></div>'));
  assert.equal(hit.title, '第一集');
  const { chapters } = await runSource(source, 'toc', { id: hit.id });
  assert.deepEqual(chapters, [{ id: 'ch', title: '第一话' }]);
  const nested = rule.replace("{ volume: { ch: '第一话' } }", "new Map([['第一卷', new Map([[2, '第二话'], [1, '第一话']])]])");
  const toc = await runSource({ ...source, rule: nested }, 'toc', { id: hit.id });
  assert.deepEqual(toc.chapters, [{ id: '2', title: '第二话' }, { id: '1', title: '第一话' }]);
  const data = await runSource(source, 'content', { id: hit.id, chapter: chapters[0].id });
  assert.deepEqual(data.pages, [{ url: 'https://img.test/1ch', referer: 'https://example.org/' }]);
  const lazy = { ...source, rule: rule.replace('onImageLoad: ()', 'onImageLoad: async ()') };
  const pages = await runSource(lazy, 'content', { id: hit.id, chapter: 'ch' });
  assert.deepEqual(pages.pages, [{ url: 'https://img.test/1ch', deferred: true }]);
  const page = await runSource(lazy, 'image', { id: hit.id, chapter: 'ch', url: pages.pages![0].url });
  assert.deepEqual(page, data.pages![0]);
});

test('断源、空正文、章节偏移和禁用时自动切换，拒绝跨用户打开及管理源', async t => {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  let failure = 'timeout';
  app.addHook('preHandler', (req, _reply, done) => {
    const id = String(req.headers.user);
    accountScope.run({ id, username: id, role: id === 'admin' ? 'admin' : 'member' }, done);
  });
  registerOnline(app, db, (async (source: Source, action: string, args: Record<string, string>) => {
    const first = source.id === builtins[0].id;
    if (source.type === 'venera') throw Error('无响应');
    if (!first && source.id !== builtins[1].id) return [];
    if (action === 'search' && args.keyword === '柯南') return [
      { id: 'a', title: '其他推荐作品', author: '' },
      ...(first ? [{ id: 'b', title: '名侦探柯南', author: '' }] : []),
    ];
    if (action === 'search') return [{ id: '1', title: '小说', author: '作者' }];
    if (action === 'toc') return { chapters: first ? [{ id: '1', title: '第一章' }] :
      [{ id: 'preface', title: '序' }, { id: 'correct', title: '第1章 同行' }] };
    if (first && failure === 'timeout') throw Error('超时');
    if (first && failure === 'empty') return { text: ' ' };
    return { text: args.chapter };
  }) as typeof runSource);
  const call = (url: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', user = 'one', payload?: object) =>
    app.inject({ url: '/api/reading/' + url, headers: { user }, method, payload });
  assert.equal((await call('sources', 'POST', 'one', { text: '{}' })).statusCode, 403);
  const result = (await call('search?q=book')).json();
  const ranked = (await call('search?q=' + encodeURIComponent('柯南'))).json();
  assert.equal(ranked.results[0].title, '名侦探柯南');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].sources.length, 2);
  assert.equal(result.status.filter(s => s.failed).length, builtins.filter(s => s.type === 'venera' && s.enabled).length);
  const open = 'open/' + result.results[0].key;
  assert.equal((await call(open, 'POST', 'other')).statusCode, 410);
  const { id, book, chapters } = (await call(open + '?include=book', 'POST')).json();
  assert.equal(book.id, id);
  assert.equal(book.format, 'online');
  assert.deepEqual(chapters, [{ title: '第一章', key: chapterKey(builtins[0].id, { id: '1', title: '第一章' }) }]);
  assert.deepEqual((await call(open, 'POST')).json(), { id });
  const path = 'chapters/' + id + '/0';
  assert.equal((await call(path, 'GET', 'other')).statusCode, 404);
  const key = chapterKey(builtins[0].id, { id: '1', title: '第一章' });
  const early = (await call(path + '?opening=1')).json();
  assert.equal(early.chapterKey, key);
  assert.equal(early.text, 'correct');
  assert.equal(db.prepare('SELECT preferred FROM online WHERE id=?').get(id)?.preferred, null);
  assert.equal((await call(path + '?download=1&key=' + key)).json().text, 'correct');
  assert.equal((await call('chapters/' + id + '/9?download=1&key=' + key)).json().text, 'correct');
  assert.equal((await call(path + '?key=missing')).statusCode, 404);
  assert.equal((await call(path)).json().text, 'correct');
  assert.equal((await call(path)).json().switched, false);
  failure = 'empty';
  assert.equal((await call(path + '?prefer=' + builtins[0].id)).json().switched, true);
  failure = '';
  assert.equal((await call(path + '?prefer=' + builtins[0].id)).json().text, '1');
  const disable = 'sources/' + builtins[0].id;
  assert.equal((await call(disable, 'PUT', 'one', { enabled: false })).statusCode, 403);
  await call(disable, 'PUT', 'admin', { enabled: false });
  assert.equal((await call(path)).json().text, 'correct');
  assert.equal((await call(path + '?skip=' + builtins[1].id)).statusCode, 502);
});

test('内置漫画源标识唯一，升级保留同源导入、开关和删除后的默认回退', async t => {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  app.addHook('preHandler', (_req, _reply, done) => accountScope.run({ id: 'admin', username: 'admin', role: 'admin' }, done));
  registerOnline(app, db);
  const url = '/api/reading/sources';
  const read = async () => (await app.inject(url)).json() as Source[];
  const initial = await read();
  assert.equal(new Set(initial.map(s => s.id)).size, initial.length);
  assert.ok(initial.every(s => !('rule' in s)));
  const comic = initial.find(s => s.name === '咚漫')!;
  assert.equal(comic.enabled, true);
  const optional = initial.find(s => s.name === '米卡插画')!;
  assert.equal(optional.enabled, false);
  await app.inject({ url: url + '/' + optional.id, method: 'PUT', payload: { enabled: true } });
  assert.equal((await read()).find(s => s.id === optional.id)?.enabled, true);
  db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').run(comic.id, '自定义咚漫', 'venera', 'custom', 0);
  const matches = (await read()).filter(s => s.id === comic.id);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].name, '自定义咚漫');
  assert.equal(matches[0].enabled, false);
  await app.inject({ url: url + '/' + comic.id, method: 'DELETE' });
  assert.deepEqual((await read()).find(s => s.id === comic.id), comic);
});

test('书源强制返回压缩网页时先解压再提取，解压后仍限制体积', async () => {
  const data = Buffer.from('<p>第一章</p>');
  assert.deepEqual(await decodeSourceBody(data, undefined, 80), data);
  for (const [encoding, bytes] of [['gzip', gzipSync(data)], ['deflate', deflateSync(data)], ['br', brotliCompressSync(data)]] as const) {
    assert.deepEqual(await decodeSourceBody(bytes, encoding, 80), data);
    await assert.rejects(decodeSourceBody(bytes, encoding, 4));
  }
});

test('Legado 表格索引和排除规则可跳过表头与重复的最新章节', async () => {
  const source = { type: 'legado' as const, rule: JSON.stringify({
    bookSourceUrl: 'https://fiction.test', searchUrl: '/?q={{key}}',
    ruleSearch: { bookList: '#books@tr!0', name: '.odd.0@text', author: '.odd.1@text', bookUrl: 'a.0@href' },
    ruleToc: { chapterList: 'id.list@dd!0:1', chapterName: 'a@text', chapterUrl: 'a@href' },
    ruleContent: { content: '#content@text' },
  }) };
  const hits = await runSource(source, 'search', { keyword: '作品' }, async url => mock(url,
    '<table id="books"><tr><td>标题</td></tr><tr><td class="odd"><a href="/a">作品</a></td><td class="odd">作者</td></tr></table>'));
  assert.equal(hits[0].author, '作者');
  const toc = await runSource(source, 'toc', { id: hits[0].id }, async url => mock(url,
    '<dl id="list"><dd><a href="/3">第三章</a></dd><dd><a href="/2">第二章</a></dd><dd><a href="/1">第一章</a></dd></dl>'));
  assert.deepEqual(toc.chapters, [{ title: '第一章', id: 'https://fiction.test/1' }]);
});

test('超过 32 个内置源仍可导入，全部启用时不挤满全局执行队列', async t => {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  let active = 0, peak = 0;
  app.addHook('preHandler', (_req, _reply, done) => accountScope.run({ id: 'admin', username: 'admin', role: 'admin' }, done));
  registerOnline(app, db, (async (_source: Source, action: string) => {
    if (action === 'check') return { key: 'https://example.test', name: '自定义书源' };
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return [];
  }) as typeof runSource);
  const add = db.prepare('INSERT INTO sources VALUES(?,?,?,?,1)');
  for (const source of builtins) add.run(source.id, null, null, null);
  for (let i = 0; i < 12; i++) add.run('custom' + i, 'custom' + i, 'legado', '{}');
  const upload = await app.inject({ url: '/api/reading/sources', method: 'POST', payload: { text: '{"ruleSearch":{}}' } });
  assert.deepEqual(upload.json().added, ['自定义书源']);
  const hits = (await app.inject('/api/reading/search?q=test')).json();
  assert.equal(hits.status.length, builtins.length + 13);
  assert.ok(hits.status.every(s => !s.failed));
  assert.equal(peak, 4);
});

test('新笔趣阁唯一命中时直达详情页，保留最终目录地址，非作品页不误报', async () => {
  const source = builtins.find(s => s.name === '新笔趣阁')!;
  const id = 'https://www.biqusan.com/65_65203/';
  const html = `<meta property="og:novel:book_name" content="神通者">
    <meta property="og:novel:author" content="天蚕土豆">
    <div id="list"><dl><dd><a href="1.html">第1章 雷火馆</a></dd></dl></div>`;
  const hits = await runSource(source, 'search', { keyword: '神通者' }, async () => mock(id, html));
  assert.deepEqual(hits.map(({title, author, id}) => ({title, author, id})), [{ title: '神通者', author: '天蚕土豆', id }]);
  const toc = await runSource(source, 'toc', { id }, async () => mock(id, html));
  assert.equal(toc.chapters[0].id, id + '1.html');
  const empty = await runSource(source, 'search', { keyword: '其他' }, async () => mock(id, html));
  assert.deepEqual(empty, []);
  assert.equal(source.enabled, true);
});

test('同名书按作者区分，原书名优先于近似书名，可指定作者检索', async t => {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  app.addHook('preHandler', (_req, _reply, done) => accountScope.run({id:'reader', username:'reader', role:'member'},done));
  registerOnline(app,db,(async (s: Source, _action: string, {keyword}: {keyword:string}) => {
    if (keyword !== '神通者' || s.type !== 'legado') return [];
    if (s.id === builtins[0].id) return [
      {id:'1',title:'神通者！！',author:'吃鱼的小乌贼'},
      {id:'2',title:'神通者',author:'小名叫云云'},
    ];
    if (s.id === builtins[1].id || s.name === '新笔趣阁') return [{id:'3',title:'神通者',author:'天蚕土豆'}];
    return [];
  }) as typeof runSource);
  const search = async (term: string) => (await app.inject('/api/reading/search?q=' + encodeURIComponent(term))).json().results;
  const hits = await search('神通者');
  assert.deepEqual(hits.map(h => h.author), ['天蚕土豆','小名叫云云','吃鱼的小乌贼']);
  assert.equal(hits[0].sources.length, 2);
  assert.equal((await search('《神通者》'))[0].author,'天蚕土豆');
  assert.equal((await search('神通者 小名叫云云'))[0].author,'小名叫云云');
});

test('在线搜索支持按 kind=comic 或 kind=novel 精准限定源类型', async t => {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  app.addHook('preHandler', (_req, _reply, done) => accountScope.run({ id: 'reader', username: 'reader', role: 'member' }, done));
  const seen: string[] = [];
  registerOnline(app, db, (async (s: Source) => {
    seen.push(s.type);
    return [{ id: s.id, title: '全职猎人', author: s.type }];
  }) as typeof runSource);
  const comicRes = (await app.inject('/api/reading/search?q=' + encodeURIComponent('全职猎人') + '&kind=comic')).json();
  assert.ok(seen.length > 0 && seen.every(type => type === 'venera'));
  assert.ok(comicRes.results.every((r: { kind: string }) => r.kind === 'comic'));
  seen.length = 0;
  const novelRes = (await app.inject('/api/reading/search?q=' + encodeURIComponent('全职猎人') + '&kind=novel')).json();
  assert.ok(seen.length > 0 && seen.every(type => type === 'legado'));
  assert.ok(novelRes.results.every((r: { kind: string }) => r.kind === 'novel'));
});
