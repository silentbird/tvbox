import { PassThrough } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { accountScope } from '../services/accounts.js';
import { builtins, matchChapter, normalize, runSource, sourceId, type Source, type Contents, type Candidate, type ComicImage } from '../services/readingSources.js';
import { createReadingUpdates, chapterKey } from '../services/readingUpdates.js';
import { createDiscovery, discoveryTarget } from '../services/readingDiscovery.js';
import { createSourceHealth } from '../services/readingHealth.js';
import { createReadingCache } from '../services/readingCache.js';
import { sourceRequest } from '../services/readingTransport.js';
import type { OnlineChapter, ReadingBook, ReadingChart, ReadingSearch } from '../shared/reading.js';

type ById = { Params: { id: string } };
type OnlineBook = { book: ReadingBook; refs: Candidate[]; primary: string; toc: Contents };
type ChapterAccess = { book: string; index: number; key: string; revision?: number };
const owner = () => accountScope.getStore()!.id;
const admin = () => accountScope.getStore()!.role === 'admin';
const clean = (s: unknown, limit = 150) => typeof s === 'string' ? s.trim().slice(0, limit) : '';
function webUrl(s: unknown) {
  return typeof s === 'string' && /^https?:\/\//i.test(s) && URL.canParse(s) && s.length <= 8192 ? s : '';
}

export function groupBooks(hits: Candidate[], sources: Source[], groups: Candidate[][] = []) {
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

export function registerOnline(app: FastifyInstance, db: DatabaseSync, execute = runSource, fetchImage = sourceRequest) {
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
  const images = new Map<string, { owner: string; pages: ComicImage[]; source: string; id: string; chapter: string; expires: number; access?: ChapterAccess }>();
  function cache<T extends { expires: number }>(map: Map<string, T>, value: T, limit = 128, fixedKey?: string) {
    for (const [key, item] of map) if (item.expires < Date.now()) map.delete(key);
    if (fixedKey) {
      map.delete(fixedKey);
      if (map.size >= limit) map.delete(map.keys().next().value!);
      map.set(fixedKey, value);
      return fixedKey;
    }
    if (map.size >= limit) map.delete(map.keys().next().value!);
    const key = randomUUID();
    map.set(key, value);
    return key;
  }

  // At most 8 MiB of chapter data, 16 MiB of opening images, and ~128 MiB ceiling (typically <10 MiB) of cover thumbnails.
  const content = createReadingCache<string | ComicImage[]>(32, 256 * 1024, value =>
    typeof value === 'string' ? value.length * 2 : JSON.stringify(value).length * 2);
  const firstPages = createReadingCache<{ type: string; bytes: Buffer }>(16, 1024 * 1024, file => file.bytes.length);
  const coverCache = createReadingCache<{ type: string; bytes: Buffer }>(256, 512 * 1024, file => file.bytes.length, 30 * 60_000);
  function contentKey(work: OnlineBook, index: number, source: Source, id: string, entry: string) {
    const chapter = work.toc.chapters[index];
    if (!chapter || !work.refs.some(ref => ref.source === source.id && ref.id === id)) return;
    return JSON.stringify([owner(), work.book.id, chapterKey(work.primary, chapter), chapter.title,
      source.id, sourceId(source.type, JSON.stringify([source.builtin, source.rule])), id, entry]);
  }
  // A source may be disabled or replaced, or a chapter relocked, while a request is in flight.
  function activeSource(access: ChapterAccess, sourceId: string, id: string, chapter: string) {
    const source = sources().find(s => s.enabled && s.id === sourceId);
    const work = online(access.book);
    return source && work && contentKey(work, access.index, source, id, chapter) === access.key ? source : undefined;
  }

  const health = createSourceHealth(db, sources, execute);
  function priority(a: Source, b: Source) {
    const da = Number(health.degraded(a.id));
    const db = Number(health.degraded(b.id));
    if (da !== db) return da - db;
    if (a.type === 'venera' && b.type === 'venera') {
      const sa = health.info(a.id)?.score ?? -1;
      const sb = health.info(b.id)?.score ?? -1;
      if (sa !== sb) return sb - sa;
    }
    return 0;
  }
  const check = (manual: boolean) => health.schedule(manual).catch(err => app.log.warn({ err }, '书源检测失败'));
  const timer = setInterval(() => {
    content.prune();
    firstPages.prune();
    coverCache.prune();
    void check(false);
  }, 60_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); health.stop(); });

  app.get('/api/reading/sources', async () => sources().map(({ rule: _, ...source }) => ({
    ...source, health: health.info(source.id), probing: health.pending(source.id),
  })));

  app.post<{ Body: { id?: string } }>('/api/reading/health', async (req, reply) => {
    if (!admin()) return reply.code(403).send({ error: '仅管理员可检测源' });
    if (req.body?.id) {
      const source = sources().find(s => s.enabled && s.id === req.body.id);
      if (!source) return reply.code(400).send({ error: '请先开启该源' });
      if (!health.pending(source.id)) await health.probe(source);
    } else void check(true);
    return { ok: true };
  });

  const discovery = createDiscovery(execute);
  app.get<{ Querystring: { kind: string; filter: string } }>('/api/reading/chart', async (req, reply) => {
    const target = discoveryTarget(req.query.kind, req.query.filter);
    if (!target) return reply.code(400).send({ error: '未知榜单或分类' });
    const aggregate = target.source === 'aggregate';
    const source = aggregate ? undefined : sources().find(s => s.id === target.source && s.enabled && s.builtin);
    if (!aggregate && !source) return reply.code(409).send({ error: '该榜单的内置源已停用或被替换' });
    try {
      const { items, stale, updated } = await discovery(target, source);
      const expires = Date.now() + 900000;
      // Keep the same identity as normal search. Kuaikan search omits author names.
      const refs = items.map(item => [{ id: item.id, title: item.title, cover: webUrl(item.cover),
        author: target.kind === 'comic' ? '' : item.author, artist: item.author, source: target.source }]);
      const token = cache(searches, { owner: owner(), refs, expires });
      const pages = items.map(item => ({ url: webUrl(item.cover), referer: target.pageUrl || target.url }));
      const coverKey = 'c-' + createHash('sha256')
        .update(JSON.stringify([owner(), target.kind, source?.id || 'aggregate', pages]))
        .digest('hex')
        .slice(0, 24);
      const covers = cache(images, { owner: owner(), pages, source: source?.id || 'aggregate', id: '', chapter: '', expires: Date.now() + 2 * 3600_000 }, 512, coverKey);
      const allowDirectCover = !!(source && health.info(source.id)?.coverDirectOk);
      const chart: ReadingChart = {
        label: target.label, url: target.pageUrl || target.url, stale, updated,
        items: items.map((item, i) => ({
          key: token + '.' + i, title: item.title, genre: item.genre,
          author: item.author, cover: pages[i].url ? '/api/reading/images/' + covers + '/' + i : '',
          ...(allowDirectCover && pages[i].url.startsWith('https://') ? { directCover: pages[i].url } : {}),
        })),
      };
      return chart;
    } catch { return reply.code(502).send({ error: '暂时无法读取' + target.label }); }
  });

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
        health.forget(id);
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
    health.forget(req.params.id);
    return { ok: true };
  });

  app.get<{ Querystring: { q: string; stream?: string; kind?: string } }>('/api/reading/search', async (req, reply) => {
    const input = clean(req.query.q, 80).replace(/^《([^》]+)》(?=\s|$)/, '$1').trim();
    const pair = /^(\p{Script=Han}{2,})\s+(\p{Script=Han}{2,})$/u.exec(input);
    const keyword = pair?.[1] || input;
    if (!keyword) return reply.code(400).send({ error: '请填写关键词' });
    const kind = req.query.kind === 'comic' || req.query.kind === 'novel' ? req.query.kind : 'all';
    const enabled = sources().filter(s => s.enabled && (kind === 'all' || (kind === 'comic' ? s.type === 'venera' : s.type === 'legado')));
    let list: Source[];
    if (kind === 'all') {
      // Interleave healthy novels and comics so both formats stream in immediately instead of novels starving comics.
      const interleave = (pool: Source[]) => {
        const novels = pool.filter(s => s.type === 'legado');
        const comics = pool.filter(s => s.type === 'venera');
        const out: Source[] = [];
        const max = Math.max(novels.length, comics.length);
        for (let i = 0; i < max; i++) {
          if (i < novels.length) out.push(novels[i]);
          if (i < comics.length) out.push(comics[i]);
        }
        return out;
      };
      list = [
        ...interleave(enabled.filter(s => !health.degraded(s.id)).sort(priority)),
        ...interleave(enabled.filter(s => health.degraded(s.id)).sort(priority)),
      ];
    } else {
      list = enabled.sort(priority);
    }
    async function search(s: Source) {
      try {
        const hits = await execute(s, 'search', { keyword: s.type === 'legado' ? keyword : input });
        const seen = new Set<string>();
        return hits.flatMap(h => {
          const title = clean(h.title), id = clean(h.id, 4096);
          if (!title || !id || seen.has(id)) return [];
          seen.add(id);
          return [{ title, id, author: clean(h.author), source: s.id, cover: webUrl(h.cover) }];
        });
      } catch { return null; }
    }
    const groups: Candidate[][] = [];
    const batches: (Candidate[] | null | undefined)[] = [];
    const token = cache(searches, { refs: groups, owner: owner(), expires: Date.now() + 900000 });
    const term = normalize(keyword);
    const literal = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    const order = new Map(list.map((s,i) => [s.id, i]));
    function relevance(refs: Candidate[]) {
      const title = normalize(refs[0].title);
      if (pair && title === term && refs.some(r => normalize(r.author) === normalize(pair[2]))) return 5;
      if (literal(refs[0].title) === literal(keyword)) return 4;
      if (title === term) return 3;
      if (title.includes(term)) return 2;
      return Number(refs.some(ref => normalize(ref.author).includes(term)));
    }
    function snapshot(): ReadingSearch {
      // Sort the display list only. Tokens already shown must still open the original work.
      const ranked = groups.map((refs, i) => ({ refs, key: token + '.' + i, score: relevance(refs) }));
      ranked.sort((a,b) => b.score - a.score || b.refs.length - a.refs.length);
      return {
        total: list.length,
        results: ranked.map(({refs, key}) => ({
          key, title: refs[0].title, author: refs.find(h => h.author)?.author || '',
          kind: list[order.get(refs[0].source)!].type === 'legado' ? 'novel' : 'comic',
          sources: refs.map(r => list[order.get(r.source)!].name),
        })),
        status: list.flatMap((s,i) => batches[i] === undefined ? [] :
          [{ name: s.name, count: batches[i]?.length || 0, failed: batches[i] === null }]),
      };
    }
    let closed = false;
    let cursor = 0;
    const stream = req.query.stream === '1' ? new PassThrough() : null;
    function emit() {
      if (stream && !closed) stream.write('data: ' + JSON.stringify(snapshot()) + '\n\n');
    }
    async function worker() {
      while (!closed && cursor < list.length) {
        const i = cursor++;
        const hits = await search(list[i]);
        if (closed) return;
        batches[i] = hits;
        if (hits?.length) {
          groupBooks(hits, list, groups);
          for (const refs of groups) refs.sort((a,b) => order.get(a.source)! - order.get(b.source)!);
        }
        emit();
      }
    }
    const run = () => Promise.all(Array.from({ length: 4 }, worker));
    if (!stream) {
      await run();
      return snapshot();
    }
    reply.raw.once('close', () => { closed = true; stream.destroy(); });
    reply.header('Cache-Control', 'no-store, no-transform').header('X-Accel-Buffering', 'no')
      .type('text/event-stream; charset=utf-8');
    emit();
    void run().then(() => stream.end(), err => stream.destroy(err));
    return reply.send(stream);
  });

  async function getToc(source: Source, ref: Candidate, priority?: 'foreground') {
    const result = await execute(source, 'toc', { id: ref.id }, undefined, priority);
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

  app.post<ById & { Querystring: { include?: string } }>('/api/reading/open/:id', async (req, reply) => {
    const [token, n] = req.params.id.split('.');
    const batch = searches.get(token);
    let refs = batch?.refs[Number(n)];
    if (!refs || batch?.owner !== owner() || batch.expires < Date.now()) {
      return reply.code(410).send({ error: '搜索结果已过期，请重新搜索' });
    }
    const all = sources();
    // Aggregate-only charts (e.g. Fanqie rankings) resolve against enabled novel sources on open.
    if (refs[0]?.source === 'aggregate') {
      const targetTitle = refs[0].title;
      const targetAuthor = refs[0].author || '';
      const targetCover = refs[0].cover;
      const normTitle = normalize(targetTitle);
      const normAuthor = normalize(targetAuthor);
      const novelSources = all
        .filter(s => s.enabled && s.type === 'legado' && !['古诗集', '国学梦', '纵横榜单 · 公开章节'].includes(s.name))
        .sort(priority)
        .slice(0, 8);
      const settled = await Promise.all(novelSources.map(async s => {
        try {
          const hits = await execute(s, 'search', { keyword: targetTitle });
          const exact = hits.find(h =>
            normalize(h.title) === normTitle && (!normAuthor || !h.author || normalize(h.author) === normAuthor),
          ) || hits.find(h => normalize(h.title) === normTitle);
          if (!exact?.id) return null;
          return {
            id: clean(exact.id, 4096),
            title: targetTitle,
            author: clean(exact.author) || targetAuthor,
            source: s.id,
            cover: targetCover || webUrl(exact.cover),
          } as Candidate;
        } catch {
          return null;
        }
      }));
      const matched = settled.filter((item): item is Candidate => !!item);
      if (!matched.length) {
        return { search: targetTitle, kind: 'novel' as const };
      }
      refs = matched;
    }
    const list = all.filter(s => s.enabled && refs.some(r => r.source === s.id)).sort(priority);
    if (!list.length) return reply.code(400).send({ error: '对应源已停用，请重新搜索' });
    const author = refs.find(h => h.author)?.author || '';
    const kind = list[0]?.type === 'legado' ? 'novel' : 'comic';
    const id = 'net-' + sourceId(kind, normalize(refs[0].title) + ':' + normalize(author));
    const existing = online(id);
    const candidates = refs.map(ref => {
      const previous = existing?.refs.find(r => r.source === ref.source && r.id === ref.id);
      return { ...ref, cover: ref.cover || previous?.cover };
    });
    for (const ref of existing?.refs || []) {
      if (!candidates.some(c => c.source === ref.source)) candidates.push({ ...ref, cover: ref.cover });
    }
    const hasCover = candidates.some(c => !!c.cover);
    const displayAuthor = author || refs[0].artist || existing?.book.author || '';
    const available = all.filter(s => candidates.some(r => r.source === s.id)).map(({ id, name }) => ({ id, name }));
    if (existing && updates.list(owner())[id]?.enabled) {
      db.prepare('UPDATE online SET refs=?,book=? WHERE owner=? AND id=?')
        .run(JSON.stringify(candidates), JSON.stringify({ ...existing.book, author: displayAuthor, hasCover, sources: available }), owner(), id);
      await updates.check(owner(), id);
      return { id };
    }
    for (const source of list) {
      try {
        const toc = await getToc(source, refs.find(r => r.source === source.id)!, 'foreground');
        const book: ReadingBook = { id, title: refs[0].title, author: displayAuthor, hasCover, kind, format: 'online', sources: available,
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
        if (!existing && req.query.include === 'book') {
          return { id, book, chapters: toc.chapters.map(c => ({ title: c.title, key: chapterKey(source.id, c) })) };
        }
        return { id };
      } catch { /* 尝试下一份目录 */ }
    }
    if (existing) return { id };
    return reply.code(502).send({ error: '所有匹配源均无法取得目录，请稍后重试' });
  });

  app.get<{ Params: { id: string; index: string }; Querystring: { prefer?: string; skip?: string; key?: string; download?: string; opening?: string; ext?: string } }>(
    '/api/reading/chapters/:id/:index', async (req, reply) => {
      const { id, index } = req.params;
      const work = online(id);
      const indexed = work?.toc.chapters[Number(index)];
      const chapter = req.query.key && work && (!indexed || chapterKey(work.primary, indexed) !== req.query.key)
        ? work.toc.chapters.find(c => chapterKey(work.primary, c) === req.query.key)
        : indexed;
      if (!work || !chapter) return reply.code(404).send({ error: '章节不存在' });
      const at = chapter === indexed ? Number(index) : work.toc.chapters.indexOf(chapter);
      const opening = req.query.opening === '1';
      if (opening && chapter.title.startsWith('🔒')) return reply.code(403).send({ error: '章节未解锁' });
      const priority = !req.query.download || opening ? 'foreground' : undefined;
      const preferred = clean(req.query.prefer) || db.prepare('SELECT preferred FROM online WHERE owner=? AND id=?').get(owner(), id)?.preferred || work.primary;
      const skipped = clean(req.query.skip, 900).split(',').filter(Boolean);
      const list = sources().filter(s => s.enabled && !skipped.includes(s.id));
      const refs = [...work.refs].sort((a, b) =>
        (req.query.prefer ? 0 : Number(health.degraded(a.source)) - Number(health.degraded(b.source))) ||
        Number(b.source === preferred) - Number(a.source === preferred) ||
        (work.book.kind === 'comic'
          ? (health.info(b.source)?.score ?? -1) - (health.info(a.source)?.score ?? -1)
          : 0));
      for (const ref of refs) {
        const source = list.find(s => s.id === ref.source);
        if (!source) continue;
        try {
          const toc = source.id === work.primary ? work.toc : await getToc(source, ref, priority);
          const entry = source.id === work.primary ? chapter : matchChapter(chapter.title, toc.chapters, work.book.title);
          if (!entry || entry.title.startsWith('🔒')) continue;
          const key = contentKey(work, at, source, ref.id, entry.id);
          if (!key) continue;
          // 追更追加章节时刷新缓存，已签发的同章图片仍按实际章节和书源校验。
          const access = { book: id, index: at, key, revision: work.book.revision };
          const data = await content.get(JSON.stringify([key, access.revision]), async () => {
            const raw = await execute(source, 'content', { id: ref.id, chapter: entry.id }, undefined, priority);
            if (work.book.kind === 'novel') {
              const text = clean(raw.text, 1500000);
              if (!text || /^(请先登录|章节不存在|请完成验证|本章为VIP章节)/i.test(text)) throw Error('正文不可用');
              return text;
            }
            const pages = raw.pages?.map(p => ({ url: webUrl(p.url), referer: webUrl(p.referer), deferred: p.deferred }));
            if (!pages?.length || pages.some(p => !p.url)) throw Error('图片目录不可用');
            return pages;
          });
          if (!activeSource(access, source.id, ref.id, entry.id)) continue;
          const result: OnlineChapter = {
            chapterKey: chapterKey(work.primary, chapter),
            source: source.id, name: source.name, switched: source.id !== preferred || skipped.length > 0, url: toc.url,
          };
          if (typeof data === 'string') {
            result.text = data;
          } else {
            const token = cache(images, { owner: owner(), source: source.id, id: ref.id, chapter: entry.id, pages: data, access, expires: Date.now() + 3600000 }, 512);
            result.pages = data.map((_, i) => '/api/reading/images/' + token + '/' + i);
            const srcHealth = health.info(source.id);
            if (srcHealth?.directOk) {
              const directPages = data.map(p => !p.deferred && p.url.startsWith('https://') ? p.url : null);
              if (directPages.some(Boolean)) {
                result.directPages = directPages;
                if (srcHealth.directCors) result.directCors = true;
              }
            }
            if (req.query.ext === '1') {
              const sourcePages = data.map(p => !p.deferred && p.url.startsWith('https://')
                ? { url: p.url, ...(p.referer ? { referer: p.referer } : {}) }
                : null);
              if (sourcePages.some(Boolean)) result.sourcePages = sourcePages;
            }
          }
          if (!req.query.download && !opening) db.prepare('UPDATE online SET preferred=? WHERE owner=? AND id=?').run(source.id, owner(), id);
          return result;
        } catch { /* 源不可用时保留原作品和章节 */ }
      }
      return reply.code(502).send({ error: '没有可用的同章内容，可能需要登录、付费或源站暂时不可用' });
    });

  app.get<ById>('/api/reading/covers/:id', async (req, reply) => {
    const localCover = db.prepare('SELECT cover, coverType FROM imports WHERE owner=? AND id=?').get(owner(), req.params.id);
    if (localCover?.cover) {
      return reply.type(String(localCover.coverType || 'image/jpeg'))
        .header('Cache-Control', 'private, max-age=604800')
        .header('X-Content-Type-Options', 'nosniff')
        .send(Buffer.from(localCover.cover as Uint8Array));
    }
    const row = db.prepare('SELECT refs FROM online WHERE owner=? AND id=?').get(owner(), req.params.id);
    if (!row) return reply.code(404).send();
    const refs: Candidate[] = JSON.parse(String(row.refs));
    const allowed = new Set(sources().filter(s => s.enabled).map(s => s.id));
    const cover = refs.find(r => r.cover && allowed.has(r.source))?.cover;
    if (!cover) return reply.code(404).send();
    try {
      const file = await coverCache.get(cover, async () => {
        const res = await fetchImage(cover, {}, true);
        return { type: res.type, bytes: res.bytes };
      });
      return reply.type(file.type)
        .header('Cache-Control', 'private, max-age=86400')
        .header('X-Content-Type-Options', 'nosniff')
        .send(file.bytes);
    } catch { return reply.code(502).send(); }
  });

  app.get<{ Params: { token: string; page: string } }>('/api/reading/images/:token/:page', async (req, reply) => {
    const item = images.get(req.params.token);
    const index = Number(req.params.page);
    const page = item?.pages[index];
    if (!page || item?.owner !== owner() || item.expires < Date.now()) return reply.code(404).send();
    const source = item.access && activeSource(item.access, item.source, item.id, item.chapter);
    if (item.access && !source) return reply.code(404).send();
    try {
      const load = async () => {
        const started = Date.now();
        const image = page.deferred && source
          ? await execute(source, 'image', { id: item.id, chapter: item.chapter, url: page.url })
          : page;
        const { type, bytes } = await fetchImage(webUrl(image.url), { headers: image.referer ? { referer: webUrl(image.referer) } : {} }, true);
        if (source && (index >= 1 || item.pages.length === 1)) {
          health.recordComicSample(source, bytes, type, Date.now() - started, item.pages.length);
        }
        return { type, bytes };
      };
      const result = item.access
        ? (index < 2
            ? await firstPages.get(JSON.stringify([item.access.key, item.access.revision, index, page]), load)
            : await load())
        : await coverCache.get(JSON.stringify([page.url, page.referer || '']), load);
      if (item.access && !activeSource(item.access, item.source, item.id, item.chapter)) return reply.code(404).send();
      reply.header('Cache-Control', 'private, max-age=86400, immutable');
      return reply.type(result.type).header('X-Content-Type-Options', 'nosniff').send(result.bytes);
    } catch { return reply.code(502).send(); }
  });
  function directCover(id: string): string | undefined {
    const row = db.prepare('SELECT refs FROM online WHERE owner=? AND id=?').get(owner(), id);
    if (!row) return undefined;
    const refs: Candidate[] = JSON.parse(String(row.refs));
    const allowed = new Set(sources().filter(s => s.enabled).map(s => s.id));
    const hit = refs.find(r => r.cover && allowed.has(r.source));
    if (!hit?.cover || !hit.cover.startsWith('https://')) return undefined;
    return health.info(hit.source)?.coverDirectOk ? hit.cover : undefined;
  }
  return { online, updates, directCover };
}
