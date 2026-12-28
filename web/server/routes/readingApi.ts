import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chapterKey } from '../services/readingUpdates.js';
import { registerOnline } from './readingOnline.js';
import { accountScope } from '../services/accounts.js';
import { IMPORTABLE_FORMATS, type ReaderPrefsData, type ReadingBook, type ReadingLibrary, type ReadingProgress } from '../shared/reading.js';

const assets = fileURLToPath(new URL('../../server/reading/', import.meta.url));
const editions: [string, string, string, number, string][] = [
  ['journey', '西游记', '吴承恩', 100, '一根金箍棒，十万八千里。师徒四人越过流沙河，穿过火焰山，一路向西。'],
  ['kingdoms', '三国演义', '罗贯中', 120, '从桃园结义到三分归晋，读魏、蜀、吴百年间的谋略与兴亡。'],
  ['dream', '红楼梦', '曹雪芹 · 高鹗', 120, '一块顽石入了红尘。大观园里的诗社、筵席与离别，写尽一个家族的盛衰。'],
  ['outlaws', '水浒传', '施耐庵', 121, '从鲁提辖拳打镇关西到一百单八将聚义梁山，江湖里有义气，也有各自的无奈。'],
  ['gods', '封神演义', '许仲琳', 100, '商周更替之际，哪吒闹海，子牙出山，神仙与凡人一同卷入封神之战。'],
  ['scholars', '儒林外史', '吴敬梓', 55, '范进中举，严监生临终还惦记着两茎灯草。吴敬梓以冷笔写尽科举场上的众生相。'],
];
const classics: ReadingBook[] = editions.map(([id, title, author, count, description]) => ({
  id, title, author, count, description, kind: 'novel', format: 'classic',
}));

const episodes: { title: string; url: string; credit: string; pages: string[] }[] =
  JSON.parse(readFileSync(path.join(assets, 'comic.json'), 'utf8'));
const catalog: ReadingBook[] = [...classics, {
  id: 'pepper', title: '小辣椒与萝卜头', author: 'David Revoy', kind: 'comic', format: 'pepper',
  count: episodes.length, description: '小女巫小辣椒和她的猫萝卜头住在森林里。每次调制魔药，都可能变成一场意想不到的冒险。',
}];

const mb = 1024 * 1024;
const owner = () => accountScope.getStore()!.id;
type ByBook = { Params: { id: string } };

export async function registerReadingRoutes(app: FastifyInstance) {
  const dir = path.resolve(process.env.TVBOX_DATA_DIR || 'data');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'reading.sqlite'));
  app.addHook('onClose', async () => db.close());
  db.exec(`
    CREATE TABLE IF NOT EXISTS imports (
      owner TEXT, id TEXT, metadata TEXT, file BLOB, cover BLOB, coverType TEXT, PRIMARY KEY(owner,id)
    );
    CREATE TABLE IF NOT EXISTS reader_prefs (
      owner TEXT PRIMARY KEY, prefs TEXT, updated INTEGER
    );
  `);
  const { online, updates } = registerOnline(app, db);
  for (const migration of [
    'ALTER TABLE imports ADD COLUMN cover BLOB',
    'ALTER TABLE imports ADD COLUMN coverType TEXT',
    'ALTER TABLE reading ADD COLUMN anchor TEXT',
    'ALTER TABLE reading ADD COLUMN fraction REAL',
  ]) {
    try { db.exec(migration); } catch { /* column already exists */ }
  }
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await updates.check(); }
    catch (err) { app.log.warn({ err }, '阅读追更失败'); }
    finally { running = false; }
  }, 60_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); updates.stop(); });
  const imported = db.prepare('SELECT metadata FROM imports WHERE owner=? AND id=?');
  function find(id: string): ReadingBook | undefined {
    if (id.startsWith('net-')) return online(id)?.book;
    const builtIn = catalog.find(b => b.id === id);
    if (builtIn) return builtIn;
    const row = imported.get(owner(), id);
    return row && JSON.parse(String(row.metadata));
  }

  app.get('/api/reading/library', async (): Promise<ReadingLibrary> => {
    const books = db.prepare('SELECT metadata FROM imports WHERE owner=? ORDER BY rowid DESC')
      .all(owner()).map(r => JSON.parse(String(r.metadata)));
    const network = db.prepare('SELECT book FROM online WHERE owner=? ORDER BY rowid DESC')
      .all(owner()).map(r => JSON.parse(String(r.book)));
    const prefRow = db.prepare('SELECT prefs, updated FROM reader_prefs WHERE owner=?').get(owner());
    let prefs: Partial<ReaderPrefsData> | undefined;
    if (prefRow?.prefs) {
      try { prefs = { ...JSON.parse(String(prefRow.prefs)), updated: Number(prefRow.updated) || 0 }; }
      catch { /* ignore malformed prefs */ }
    }
    const library: ReadingLibrary = {
      books: [...books, ...catalog, ...network], shelf: [], progress: {}, follows: updates.list(owner()),
      episodes: episodes.map(e => ({ ...e, pages: e.pages.length })),
      ...(prefs ? { prefs } : {}),
    };
    for (const row of db.prepare('SELECT * FROM reading WHERE owner=?').all(owner())) {
      const id = String(row.id);
      if (row.saved) library.shelf.push(id);
      if (row.updated) {
        const entry: ReadingProgress = {
          chapter: Number(row.chapter), offset: Number(row.offset), updated: Number(row.updated),
        };
        if (typeof row.anchor === 'string' && row.anchor) entry.anchor = row.anchor;
        if (typeof row.fraction === 'number' && Number.isFinite(row.fraction)) entry.fraction = row.fraction;
        library.progress[id] = entry;
      }
    }
    return library;
  });

  app.get<ByBook>('/api/reading/books/:id', async (req, reply) => {
    const id = req.params.id;
    if (id.startsWith('net-')) {
      const row = online(id);
      if (!row) return reply.code(404).send({ error: '未找到这本书' });
      return row.toc.chapters.map(c => ({ title: c.title, key: chapterKey(row.primary, c) }));
    }
    if (classics.some(b => b.id === id)) {
      return reply.type('application/json').header('Content-Encoding', 'gzip')
        .send(await readFile(path.join(assets, id + '.json.gz')));
    }
    const file = db.prepare('SELECT file FROM imports WHERE owner=? AND id=?').get(owner(), id)?.file;
    if (!file) return reply.code(404).send({ error: '未找到这本书' });
    return reply.type('application/octet-stream').header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'attachment').send(Buffer.from(file as Uint8Array));
  });

  app.get<{ Params: { episode: string; page: string } }>('/api/reading/pepper/:episode/:page', async (req, reply) => {
    const chapter = Number(req.params.episode);
    const page = Number(req.params.page);
    const file = episodes[chapter]?.pages[page];
    if (!file) return reply.code(404).send();
    reply.header('Cache-Control', 'private, max-age=604800');
    if (!chapter) return reply.type('image/jpeg').send(await readFile(path.join(assets, 'page' + page + '.jpg')));
    try {
      const res = await fetch('https://www.peppercarrot.com/0_sources/' + file, { signal: AbortSignal.timeout(30000) });
      if (res.ok && res.headers.get('content-type')?.startsWith('image/')) {
        return reply.type('image/jpeg').send(Buffer.from(await res.arrayBuffer()));
      }
    } catch { /* 由阅读器显示重试按钮 */ }
    return reply.code(502).header('Cache-Control', 'no-store').send({ error: '漫画图片暂时无法加载' });
  });

  app.put<ByBook & { Body: { enabled?: boolean; seen?: boolean } }>('/api/reading/follow/:id', async (req, reply) => {
    const id = req.params.id;
    if (!updates.list(owner())[id] || !online(id)) return reply.code(404).send({ error: '请先把在线作品加入书架' });
    if (typeof req.body?.enabled === 'boolean') updates.follow(owner(), id, req.body.enabled);
    else if (req.body?.seen) updates.seen(owner(), id);
    else return reply.code(400).send({ error: '无效的追更设置' });
    return { ok: true };
  });
  app.post<{ Querystring: { id?: string } }>('/api/reading/updates', async req => {
    await updates.check(owner(), req.query.id);
    return updates.list(owner());
  });

  app.get('/api/reading/prefs', async () => {
    const row = db.prepare('SELECT prefs, updated FROM reader_prefs WHERE owner=?').get(owner());
    if (!row?.prefs) return {};
    try { return { ...JSON.parse(String(row.prefs)), updated: Number(row.updated) || 0 }; }
    catch { return {}; }
  });

  app.put<{ Body: Partial<ReaderPrefsData> }>('/api/reading/prefs', { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return reply.code(400).send({ error: '阅读设置格式无效' });
    }
    const updated = Date.now();
    const payload = { ...req.body, updated };
    const serialized = JSON.stringify(payload);
    if (serialized.length > 32 * 1024) return reply.code(400).send({ error: '阅读设置过大' });
    db.prepare(`INSERT INTO reader_prefs(owner,prefs,updated) VALUES(?,?,?)
      ON CONFLICT(owner) DO UPDATE SET prefs=excluded.prefs,updated=excluded.updated`)
      .run(owner(), serialized, updated);
    return payload;
  });

  app.put<ByBook & { Body: { saved?: boolean; chapter?: number; offset?: number; key?: string; offlineAt?: number; anchor?: string; fraction?: number } }>(
    '/api/reading/books/:id', { bodyLimit: 4096 }, async (req, reply) => {
      const { id } = req.params;
      const book = find(id);
      if (!book) return reply.code(404).send({ error: '未找到这本书' });
      const { saved, offset, key, offlineAt } = req.body ?? {};
      const rawAnchor = typeof req.body?.anchor === 'string' ? req.body.anchor.trim().slice(0, 1024) : undefined;
      const rawFraction = typeof req.body?.fraction === 'number' && Number.isFinite(req.body.fraction)
        && req.body.fraction >= 0 && req.body.fraction <= 1 ? req.body.fraction : undefined;
      let chapter = req.body?.chapter;
      if (typeof saved === 'boolean') {
        db.prepare('INSERT INTO reading(owner,id,saved) VALUES(?,?,?) ON CONFLICT(owner,id) DO UPDATE SET saved=excluded.saved')
          .run(owner(), id, Number(saved));
        if (book.format === 'online') {
          if (!saved) updates.remove(owner(), id);
          else if (!updates.list(owner())[id]) updates.follow(owner(), id, true);
        }
        return { saved };
      }
      if (key && book.format === 'online') {
        const work = online(id)!;
        const at = typeof chapter === 'number' && work.toc.chapters[chapter];
        if (!at || chapterKey(work.primary, at) !== key) {
          chapter = work.toc.chapters.findIndex(c => chapterKey(work.primary, c) === key);
        }
      }
      if (typeof chapter !== 'number' || !Number.isInteger(chapter) || chapter < 0 || chapter >= book.count ||
          typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0 || offset > 1) {
        return reply.code(400).send({ error: '阅读位置无效' });
      }
      if (typeof offlineAt === 'number') {
        const position = db.prepare('SELECT chapter,offset,updated,anchor,fraction FROM reading WHERE owner=? AND id=?').get(owner(), id);
        if (position && Number(position.updated) > offlineAt) {
          const out: ReadingProgress = {
            chapter: Number(position.chapter), offset: Number(position.offset), updated: Number(position.updated),
          };
          if (typeof position.anchor === 'string' && position.anchor) out.anchor = position.anchor;
          if (typeof position.fraction === 'number' && Number.isFinite(position.fraction)) out.fraction = position.fraction;
          return out;
        }
      }
      const updated = Date.now();
      db.prepare(`INSERT INTO reading(owner,id,chapter,offset,updated,anchor,fraction) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(owner,id) DO UPDATE SET chapter=excluded.chapter,offset=excluded.offset,updated=excluded.updated,anchor=excluded.anchor,fraction=excluded.fraction`)
        .run(owner(), id, chapter, offset, updated, rawAnchor ?? null, rawFraction ?? null);
      updates.seen(owner(), id, chapter);
      return {
        chapter, offset, updated,
        ...(rawAnchor ? { anchor: rawAnchor } : {}),
        ...(rawFraction !== undefined ? { fraction: rawFraction } : {}),
      };
    });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 50 * mb },
    (_req, body, done) => done(null, body));
  app.post<{ Querystring: Record<string, string>; Body: Buffer }>('/api/reading/import',
    { bodyLimit: 50 * mb }, async (req, reply) => {
      const { title, format, author } = req.query;
      const count = Number(req.query.count);
      if (!Buffer.isBuffer(req.body) || !req.body.length || typeof title !== 'string' || !title.trim() ||
          title.length > 150 || typeof author !== 'string' || author.length > 150 ||
          !(IMPORTABLE_FORMATS as readonly string[]).includes(format) || !Number.isInteger(count) || count < 1 || count > 20000) {
        return reply.code(400).send({ error: '书籍信息无效' });
      }
      const used = db.prepare('SELECT sum(length(file)) AS bytes FROM imports WHERE owner=?').get(owner());
      if (Number(used?.bytes) + req.body.length > 256 * mb) {
        return reply.code(413).send({ error: '个人书库已满，请先删除部分导入的书籍（上限 256 MB）' });
      }
      const id = randomUUID();
      const kind = format === 'cbz' || format === 'zip' ? 'comic' : 'novel';
      db.prepare('INSERT INTO imports(owner,id,metadata,file) VALUES(?,?,?,?)')
        .run(owner(), id, JSON.stringify({ id, title, format, author, count, kind }), req.body);
      db.prepare('INSERT INTO reading(owner,id,saved) VALUES(?,?,1)').run(owner(), id);
      return { id };
    });

  const allowedCoverTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
  app.put<ByBook & { Querystring: { type?: string }; Body: Buffer }>('/api/reading/import/:id/cover',
    { bodyLimit: 2 * mb }, async (req, reply) => {
      const { id } = req.params;
      const type = String(req.query.type || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!Buffer.isBuffer(req.body) || !req.body.length || req.body.length > 2 * mb || !allowedCoverTypes.has(type)) {
        return reply.code(400).send({ error: '封面图片无效' });
      }
      const row = db.prepare('SELECT metadata FROM imports WHERE owner=? AND id=?').get(owner(), id);
      if (!row?.metadata) return reply.code(404).send({ error: '未找到导入的书籍' });
      const meta = { ...JSON.parse(String(row.metadata)), hasCover: true };
      db.prepare('UPDATE imports SET cover=?, coverType=?, metadata=? WHERE owner=? AND id=?')
        .run(req.body, type, JSON.stringify(meta), owner(), id);
      return { ok: true };
    });

  app.delete<ByBook>('/api/reading/books/:id', async (req, reply) => {
    const { id } = req.params;
    const table = id.startsWith('net-') ? 'online' : 'imports';
    if (!db.prepare('DELETE FROM ' + table + ' WHERE owner=? AND id=?').run(owner(), id).changes) {
      return reply.code(404).send({ error: '未找到导入的书籍' });
    }
    updates.remove(owner(), id);
    db.prepare('DELETE FROM reading WHERE owner=? AND id=?').run(owner(), id);
    return { ok: true };
  });
}
