import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { accountScope } from '../services/accounts.js';
import { builtins, matchChapter, normalize, runSource, sourceId, type Source, type Contents, type Candidate, type ComicImage } from '../services/readingSources.js';
import { createReadingUpdates, chapterKey } from '../services/readingUpdates.js';
import { sourceRequest } from '../services/readingTransport.js';
import type { OnlineChapter, ReadingBook, ReadingSearch } from '../shared/reading.js';

type ById = { Params: { id: string } };
type OnlineBook = { book: ReadingBook; refs: Candidate[]; primary: string; toc: Contents };
const owner = () => accountScope.getStore()!.id;
const admin = () => accountScope.getStore()!.role === 'admin';
const clean = (s: unknown, limit = 150) => typeof s === 'string' ? s.trim().slice(0, limit) : '';
function webUrl(s: unknown) {
  return typeof s === 'string' && /^https?:\/\//i.test(s) && URL.canParse(s) && s.length <= 8192 ? s : '';
}

export function groupBooks(hits: Candidate[], sources: Source[]) {
  const groups: Candidate[][] = [];
  for (const hit of hits) {
    const type = sources.find(s => s.id === hit.source)?.type;
    const sameTitle = groups.filter(g => normalize(g[0].title) === normalize(hit.title) &&
      sources.find(s => s.id === g[0].source)?.type === type);
    const matches = sameTitle.filter(g => g.every(item => !item.author || !hit.author ||
      normalize(item.author) === normalize(hit.author)));
    if (matches.length !== 1) groups.push([hit]);
    else if (!matches[0].some(item => item.source === hit.source)) matches[0].push(hit);
  }
  return groups;
}

export function registerOnline(app: FastifyInstance, db: DatabaseSync, execute = runSource) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading (
      owner TEXT, id TEXT, saved INTEGER DEFAULT 0, chapter INTEGER, offset REAL, updated INTEGER,
      PRIMARY KEY(owner,id)
    );
    CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, name TEXT, type TEXT, rule TEXT, enabled INTEGER);
    CREATE TABLE IF NOT EXISTS online (
      owner TEXT, id TEXT, book TEXT, refs TEXT, primarySource TEXT, toc TEXT, preferred TEXT,
      PRIMARY KEY(owner,id)
    );
  `);
  function sources(): Source[] {
    const rows = db.prepare('SELECT * FROM sources').all();
    // Preserve existing imports and their enabled state when a source becomes built in.
    const local = new Map(rows.map(row => [row.id, row]));
    return [...builtins.filter(s => !local.get(s.id)?.rule).map(s => ({
      ...s, enabled: Boolean(local.get(s.id)?.enabled ?? s.enabled),
    })), ...rows.filter(row => row.rule).map(r => ({
        id: String(r.id), name: String(r.name), type: r.type as Source['type'], rule: String(r.rule),
        enabled: !!r.enabled, builtin: false,
      }))];
  }
  function online(id: string): OnlineBook | undefined {
    const row = db.prepare('SELECT * FROM online WHERE owner=? AND id=?').get(owner(), id);
    if (!row) return;
    return { book: JSON.parse(String(row.book)), refs: JSON.parse(String(row.refs)),
      primary: String(row.primarySource), toc: JSON.parse(String(row.toc)) };
  }
  // Opaque, short-lived references keep client-supplied URLs out of content and image requests.
  const searches = new Map<string, { owner: string; refs: Candidate[][]; expires: number }>();
  const images = new Map<string, { owner: string; pages: ComicImage[]; source: string; id: string; chapter: string; expires: number }>();
  function cache<T extends { expires: number }>(map: Map<string, T>, value: T) {
    for (const [key, item] of map) if (item.expires < Date.now()) map.delete(key);
    if (map.size >= 128) map.delete(map.keys().next().value!);
    const key = randomUUID();
    map.set(key, value);
    return key;
  }

  app.get('/api/reading/sources', async () => sources().map(({ rule: _, ...source }) => source));

  app.post<{ Body: { text: string } }>('/api/reading/sources', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    if (!admin()) return reply.code(403).send({ error: '仅管理员可导入源' });
    let raw = clean(req.body?.text, 2 * 1024 * 1024);
    let rules: string[];
    let type: Source['type'];
    try {
      let origin = '';
      if (webUrl(raw) && !raw.includes('\n')) {
        const file = await sourceRequest(raw);
        if (file.status !== 200) throw Error();
        raw = file.body.trim();
        origin = file.url;
      }
      if (/^[\[{]/.test(raw)) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed[0]?.fileName) {
          if (!origin) return reply.code(400).send({ error: '请粘贴 Venera 目录直链，以便解析相对文件路径' });
          const catalog = parsed.slice(0, 500).flatMap(item => {
            const url = new URL(item.fileName, origin);
            const name = clean(item.name, 80);
            return name && url.origin === new URL(origin).origin && url.pathname.endsWith('.js')
              ? [{ name, url: url.href }] : [];
          });
          return { catalog };
        }
        rules = (Array.isArray(parsed) ? parsed : [parsed]).map(item => JSON.stringify(item));
        type = 'legado';
      } else {
        rules = [raw];
        type = 'venera';
      }
    } catch { return reply.code(400).send({ error: '无法下载或解析源文件' }); }
    if (!rules.length || rules.length > 100) return reply.code(400).send({ error: '每次支持 1 至 100 条规则' });
    const added: string[] = [], skipped: string[] = [];
    for (const rule of rules) {
      try {
        if (rule.length > 256000) throw Error('规则过大');
        if (type === 'legado' && !JSON.parse(rule)?.ruleSearch) throw Error('请选择 Legado 书源或单个 Venera JS 文件');
        const meta = await execute({ type, rule }, 'check');
        const name = clean(meta.name, 60);
        if (!name || !clean(meta.key)) throw Error('缺少源名称或标识');
        const id = sourceId(type, meta.key);
        const all = sources();
        if (all.some(s => s.builtin && s.id === id)) throw Error('同名内置源已存在');
        if (all.filter(s => !s.builtin).length >= 32 && !all.some(s => s.id === id)) throw Error('已达到 32 个自定义源的上限');
        db.prepare('INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?)').run(id, name, type, rule, 1);
        added.push(name);
      } catch (err) {
        const name = type === 'legado' ? clean(JSON.parse(rule)?.bookSourceName) : '';
        skipped.push([name, (err as Error).message].filter(Boolean).join(' · '));
      }
    }
    return { added, skipped };
  });

  app.put<ById & { Body: { enabled: boolean } }>('/api/reading/sources/:id', async (req, reply) => {
    if (!admin()) return reply.code(403).send({ error: '仅管理员可管理源' });
    const { id } = req.params;
    if (!sources().some(s => s.id === id) || typeof req.body?.enabled !== 'boolean') return reply.code(400).send({ error: '源参数错误' });
    db.prepare('INSERT INTO sources(id,enabled) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled')
      .run(id, Number(req.body.enabled));
    return { ok: true };
  });

  app.delete<ById>('/api/reading/sources/:id', async (req, reply) => {
    if (!admin()) return reply.code(403).send({ error: '仅管理员可管理源' });
    if (!db.prepare('DELETE FROM sources WHERE id=? AND rule IS NOT NULL').run(req.params.id).changes) {
      return reply.code(400).send({ error: '只能删除导入的源' });
    }
    return { ok: true };
  });

  app.get<{ Querystring: { q: string } }>('/api/reading/search', async (req, reply) => {
    const keyword = clean(req.query.q, 80);
    if (!keyword) return reply.code(400).send({ error: '请填写关键词' });
    const list = sources().filter(s => s.enabled);
    async function search(s: Source) {
      try {
        const hits = await execute(s, 'search', { keyword });
        const seen = new Set<string>();
        return hits.flatMap(h => {
          const title = clean(h.title), id = clean(h.id, 4096);
          if (!title || !id || seen.has(id)) return [];
          seen.add(id);
          return [{ title, id, author: clean(h.author), source: s.id }];
        });
      } catch { return null; }
    }
    // Feed sources to the four workers as slots open, preserving source priority.
    const batches: (Candidate[] | null)[] = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (cursor < list.length) {
        const index = cursor++;
        batches[index] = await search(list[index]);
      }
    }));
    const groups = groupBooks(batches.flatMap(b => b || []), list);
    const term = normalize(keyword);
    // Several sites include unrelated recommendations in their results.
    function relevance(refs: Candidate[]) {
      const title = normalize(refs[0].title);
      if (title === term) return 3;
      if (title.includes(term)) return 2;
      return Number(refs.some(ref => normalize(ref.author).includes(term)));
    }
    groups.sort((a, b) => relevance(b) - relevance(a) || b.length - a.length);
    const token = cache(searches, { refs: groups, owner: owner(), expires: Date.now() + 900000 });
    const data: ReadingSearch = {
      results: groups.map((refs, i) => ({
        key: token + '.' + i, title: refs[0].title, author: refs.find(h => h.author)?.author || '',
        kind: list.find(s => s.id === refs[0].source)?.type === 'legado' ? 'novel' : 'comic',
        sources: refs.map(r => list.find(s => s.id === r.source)!.name),
      })),
      status: list.map((s, i) => ({ name: s.name, count: batches[i]?.length || 0, failed: !batches[i] })),
    };
    return data;
  });

  async function getToc(source: Source, ref: Candidate) {
    const result = await execute(source, 'toc', { id: ref.id });
    const chapters = result.chapters.slice(0, 20000).map(c => ({ title: clean(c.title, 240), id: clean(c.id, 4096) }))
      .filter(c => c.title);
    if (!chapters.length) throw Error('目录为空');
    return { chapters, url: webUrl(result.url), description: clean(result.description, 500) };
  }

  const updates = createReadingUpdates(db, async (primary, id) => {
    const source = sources().find(s => s.id === primary && s.enabled);
    if (!source) throw Error('目录源已停用');
    return getToc(source, { id, title: '', author: '', source: primary });
  });

  app.post<ById>('/api/reading/open/:id', async (req, reply) => {
    const [token, n] = req.params.id.split('.');
    const batch = searches.get(token);
    const refs = batch?.refs[Number(n)];
    if (!refs || batch?.owner !== owner() || batch.expires < Date.now()) {
      return reply.code(410).send({ error: '搜索结果已过期，请重新搜索' });
    }
    const all = sources();
    const list = all.filter(s => s.enabled && refs.some(r => r.source === s.id));
    if (!list.length) return reply.code(400).send({ error: '对应源已停用，请重新搜索' });
    const author = refs.find(h => h.author)?.author || '';
    const kind = list[0]?.type === 'legado' ? 'novel' : 'comic';
    const id = 'net-' + sourceId(kind, normalize(refs[0].title) + ':' + normalize(author));
    const existing = online(id);
    const candidates = [...refs, ...(existing?.refs.filter(r => !refs.some(h => h.source === r.source)) || [])];
    const available = all.filter(s => candidates.some(r => r.source === s.id)).map(({ id, name }) => ({ id, name }));
    if (existing && updates.list(owner())[id]?.enabled) {
      db.prepare('UPDATE online SET refs=?,book=? WHERE owner=? AND id=?')
        .run(JSON.stringify(candidates), JSON.stringify({ ...existing.book, sources: available }), owner(), id);
      await updates.check(owner(), id);
      return { id };
    }
    for (const source of list) {
      try {
        const toc = await getToc(source, refs.find(r => r.source === source.id)!);
        const book: ReadingBook = { id, title: refs[0].title, author, kind, format: 'online', sources: available,
          description: toc.description, count: toc.chapters.length };
        if (existing) {
          const old = db.prepare('SELECT chapter FROM reading WHERE owner=? AND id=?').get(owner(), id);
          const chapter = existing.toc.chapters[Number(old?.chapter)];
          if (chapter) {
            const matched = matchChapter(chapter.title, toc.chapters, book.title);
            if (!matched) continue;
            db.prepare('UPDATE reading SET chapter=? WHERE owner=? AND id=?').run(toc.chapters.indexOf(matched), owner(), id);
          }
        }
        db.prepare(`INSERT INTO online(owner,id,book,refs,primarySource,toc) VALUES(?,?,?,?,?,?)
          ON CONFLICT(owner,id) DO UPDATE SET book=excluded.book,refs=excluded.refs,primarySource=excluded.primarySource,toc=excluded.toc`)
          .run(owner(), id, JSON.stringify(book), JSON.stringify(candidates), source.id, JSON.stringify(toc));
        return { id };
      } catch { /* 尝试下一份目录 */ }
    }
    if (existing) return { id };
    return reply.code(502).send({ error: '所有匹配源均无法取得目录，请稍后重试' });
  });

  app.get<{ Params: { id: string; index: string }; Querystring: { prefer?: string; skip?: string; key?: string; download?: string } }>(
    '/api/reading/chapters/:id/:index', async (req, reply) => {
      const { id, index } = req.params;
      const work = online(id);
      const chapter = req.query.key && work
        ? work.toc.chapters.find(c => chapterKey(work.primary, c) === req.query.key)
        : work?.toc.chapters[Number(index)];
      if (!work || !chapter) return reply.code(404).send({ error: '章节不存在' });
      const preferred = clean(req.query.prefer) || db.prepare('SELECT preferred FROM online WHERE owner=? AND id=?').get(owner(), id)?.preferred || work.primary;
      const skipped = clean(req.query.skip, 900).split(',').filter(Boolean);
      const list = sources().filter(s => s.enabled && !skipped.includes(s.id));
      const refs = [...work.refs].sort((a, b) => Number(b.source === preferred) - Number(a.source === preferred));
      for (const ref of refs) {
        const source = list.find(s => s.id === ref.source);
        if (!source) continue;
        try {
          const toc = source.id === work.primary ? work.toc : await getToc(source, ref);
          const entry = source.id === work.primary ? chapter : matchChapter(chapter.title, toc.chapters, work.book.title);
          if (!entry || entry.title.startsWith('🔒')) continue;
          const data = await execute(source, 'content', { id: ref.id, chapter: entry.id });
          const result: OnlineChapter = {
            source: source.id, name: source.name, switched: source.id !== preferred || skipped.length > 0, url: toc.url,
          };
          if (work.book.kind === 'novel') {
            const text = clean(data.text, 1500000);
            if (!text || /^(请先登录|章节不存在|请完成验证|本章为VIP章节)/i.test(text)) continue;
            result.text = text;
          } else {
            const pages = data.pages?.map(p => ({ url: webUrl(p.url), referer: webUrl(p.referer), deferred: p.deferred }));
            if (!pages?.length || pages.some(p => !p.url)) continue;
            const token = cache(images, { owner: owner(), source: source.id, id: ref.id, chapter: entry.id, pages, expires: Date.now() + 3600000 });
            result.pages = pages.map((_, i) => '/api/reading/images/' + token + '/' + i);
          }
          if (!req.query.download) db.prepare('UPDATE online SET preferred=? WHERE owner=? AND id=?').run(source.id, owner(), id);
          return result;
        } catch { /* 源不可用时保留原作品和章节 */ }
      }
      return reply.code(502).send({ error: '没有可用的同章内容，可能需要登录、付费或源站暂时不可用' });
    });

  app.get<{ Params: { token: string; page: string } }>('/api/reading/images/:token/:page', async (req, reply) => {
    const item = images.get(req.params.token);
    const page = item?.pages[Number(req.params.page)];
    if (!page || item?.owner !== owner() || item.expires < Date.now()) return reply.code(404).send();
    try {
      let image = page;
      if (page.deferred) {
        const source = sources().find(s => s.enabled && s.id === item.source);
        if (!source) return reply.code(404).send();
        image = await execute(source, 'image', { id: item.id, chapter: item.chapter, url: page.url });
      }
      const result = await sourceRequest(webUrl(image.url), { headers: image.referer ? { referer: webUrl(image.referer) } : {} }, true);
      return reply.type(result.type).header('X-Content-Type-Options', 'nosniff').send(result.bytes);
    } catch { return reply.code(502).send(); }
  });
  return { online, updates };
}
