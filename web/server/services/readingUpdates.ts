import type { DatabaseSync } from 'node:sqlite';
import type { ReadingBook, ReadingFollow } from '../shared/reading.js';
import { sourceId, type Candidate, type Contents, type Entry } from './readingSources.js';

const interval = 6 * 3600_000;
export const chapterKey = (primary: string, entry: Entry) => sourceId(primary, entry.id || entry.title);

export function createReadingUpdates(db: DatabaseSync, fetchToc: (source: string, id: string) => Promise<Contents>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_follow (
      owner TEXT, id TEXT, enabled INTEGER DEFAULT 1, checked INTEGER DEFAULT 0,
      failed INTEGER DEFAULT 0, unread TEXT DEFAULT '[]', PRIMARY KEY(owner,id)
    );
    INSERT OR IGNORE INTO reading_follow(owner,id)
      SELECT owner,id FROM online JOIN reading USING(owner,id) WHERE saved=1;
  `);
  const inFlight = new Map<string, Promise<void>>();
  let stopped = false;
  function follow(owner: string, id: string, enabled: boolean) {
    db.prepare(`INSERT INTO reading_follow(owner,id,enabled) VALUES(?,?,?)
      ON CONFLICT(owner,id) DO UPDATE SET enabled=excluded.enabled, checked=0, failed=0, unread='[]'`)
      .run(owner, id, Number(enabled));
  }
  function remove(owner: string, id: string) {
    db.prepare('DELETE FROM reading_follow WHERE owner=? AND id=?').run(owner, id);
  }
  function list(owner: string) {
    const result: Record<string, ReadingFollow> = {};
    for (const row of db.prepare('SELECT * FROM reading_follow WHERE owner=?').all(owner)) {
      result[String(row.id)] = { enabled: !!row.enabled, checked: Number(row.checked), failed: !!row.failed,
        unread: JSON.parse(String(row.unread)) };
    }
    return result;
  }
  function seen(owner: string, id: string, index?: number) {
    const row = db.prepare('SELECT unread FROM reading_follow WHERE owner=? AND id=?').get(owner, id);
    if (!row || row.unread === '[]') return;
    const unread: number[] = JSON.parse(String(row.unread));
    db.prepare('UPDATE reading_follow SET unread=? WHERE owner=? AND id=?')
      .run(JSON.stringify(index === undefined ? [] : unread.filter(n => n !== index)), owner, id);
  }

  async function refresh(owner: string, id: string) {
    const row = db.prepare('SELECT * FROM online WHERE owner=? AND id=?').get(owner, id);
    if (!row) return;
    const primary = String(row.primarySource);
    const ref = (JSON.parse(String(row.refs)) as Candidate[]).find(r => r.source === primary);
    try {
      if (!ref) throw Error('原目录源不可用');
      const toc = await fetchToc(primary, ref.id);
      if (stopped) return;
      // Read again after the network wait. Progress, subscription and directory may have changed.
      const state = db.prepare(`SELECT book,chapter,unread FROM online JOIN reading USING(owner,id)
        JOIN reading_follow USING(owner,id) WHERE owner=? AND id=? AND saved=1 AND enabled=1 AND toc=?`)
        .get(owner, id, row.toc);
      if (!state) return;
      const old = (JSON.parse(String(row.toc)) as Contents).chapters;
      const book: ReadingBook = JSON.parse(String(state.book));
      const positions = new Map(toc.chapters.map((c, i) => [chapterKey(primary, c), i]));
      if (positions.size !== toc.chapters.length) throw Error('目录有重复项');
      const moved = old.map(c => {
        const index = positions.get(chapterKey(primary, c));
        if (index === undefined) throw Error('原章节缺失');
        return index;
      });
      const unread = new Set((JSON.parse(String(state.unread)) as number[]).map(i => moved[i]));
      const previous = new Set(moved);
      old.forEach((c, i) => {
        if (c.title.startsWith('🔒') && !toc.chapters[moved[i]].title.startsWith('🔒')) unread.add(moved[i]);
      });
      toc.chapters.forEach((c, i) => {
        if (!previous.has(i) && !c.title.startsWith('🔒')) unread.add(i);
      });
      if (JSON.stringify(old) !== JSON.stringify(toc.chapters)) {
        book.count = toc.chapters.length;
        book.revision = Date.now();
        db.prepare('UPDATE online SET toc=?,book=? WHERE owner=? AND id=?')
          .run(JSON.stringify(toc), JSON.stringify(book), owner, id);
        if (state.chapter !== null) db.prepare('UPDATE reading SET chapter=? WHERE owner=? AND id=?')
          .run(moved[Number(state.chapter)], owner, id);
      }
      db.prepare('UPDATE reading_follow SET checked=?,failed=0,unread=? WHERE owner=? AND id=?')
        .run(Date.now(), JSON.stringify([...unread].sort((a, b) => a - b)), owner, id);
    } catch {
      if (!stopped) db.prepare('UPDATE reading_follow SET checked=?,failed=1 WHERE owner=? AND id=? AND enabled=1')
        .run(Date.now(), owner, id);
    }
  }

  async function check(account?: string, book?: string) {
    const rows = db.prepare(`SELECT owner,id FROM reading_follow WHERE enabled=1
      AND (? IS NULL OR owner=?) AND (? IS NULL OR id=?) AND checked<=? ORDER BY checked`)
      .all(account ?? null, account ?? null, book ?? null, book ?? null, account ? Date.now() : Date.now() - interval);
    for (const row of rows) {
      if (stopped) return;
      const key = row.owner + '/' + String(row.id);
      if (!inFlight.has(key)) {
        inFlight.set(key, refresh(String(row.owner), String(row.id)).finally(() => inFlight.delete(key)));
      }
      await inFlight.get(key);
    }
  }
  return { follow, remove, seen, list, check, stop: () => { stopped = true; } };
}
