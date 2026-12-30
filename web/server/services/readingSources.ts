import { Worker } from 'node:worker_threads';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sourceRequest } from './readingTransport.js';
import type { ReadingSource } from '../shared/reading.js';

export interface Source extends ReadingSource { rule: string }
export interface Candidate { title: string; author: string; id: string; source: string; cover?: string; artist?: string }
export interface Entry { title: string; id: string }
export interface Contents { chapters: Entry[]; url?: string; description?: string }
export interface ComicImage { url: string; referer?: string; deferred?: boolean }
interface Result {
  search: Candidate[];
  chart: { id: string; title: string; author: string; cover: string; genre: string }[];
  toc: Contents;
  content: { text?: string; pages?: ComicImage[] };
  image: ComicImage;
  check: { name: string; key: string };
}

const base = new URL('../../server/reading/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, base), 'utf8');
interface Preset { key: string; name: string; path: string; url?: string; sha256: string; enabled: boolean }
const catalog: { revision: string; sources: Preset[] } = JSON.parse(read('presets.json'));
const presets = new Map(catalog.sources.map(p => [sourceId('venera', p.key), p]));
const scripts = new Map<string, string>();

// The deployed image includes the exact scripts tested on this server. A fresh checkout can
// fetch the pinned versions without trusting later changes to the upstream catalog.
async function presetRule(id: string) {
  const cached = scripts.get(id);
  if (cached) return cached;
  const preset = presets.get(id);
  if (!preset) throw Error('未知内置源');
  const file = 'presets/' + preset.key + '.js';
  const url = preset.url || ('https://cdn.jsdelivr.net/gh/ZhiLin-Sam/venera-sources@' + catalog.revision + '/' + preset.path);
  const script = existsSync(new URL(file, base)) ? read(file) : (await sourceRequest(url)).body;
  if (createHash('sha256').update(script).digest('hex') !== preset.sha256) throw Error('源脚本校验失败');
  scripts.set(id, script);
  return script;
}

export const builtins: Source[] = [
  ...JSON.parse(read('legado.json')).map((rule: { bookSourceName: string; bookSourceUrl: string; enabled?: boolean }) => ({
    name: rule.bookSourceName, type: 'legado', enabled: rule.enabled ?? true, id: sourceId('legado', rule.bookSourceUrl), rule: JSON.stringify(rule),
  })),
  { name: '包子漫画.org', id: sourceId('venera', 'baozimh_org'), type: 'venera', rule: read('baozimh-org.js'), enabled: true },
  { name: 'Komiic', id: sourceId('venera', 'komiic'), type: 'venera', rule: read('komiic.js'), enabled: true },
  { name: '快看漫画', id: sourceId('venera', 'kuaikanmanhua'), type: 'venera', rule: read('kuaikanmanhua.js') },
  ...Array.from(presets, ([id, p]) => ({ id, name: p.name, type: 'venera', rule: '', enabled: p.enabled })),
  { name: '漫小肆', id: sourceId('venera', 'mxs12'), type: 'venera', rule: read('mxs12.js'), enabled: false },
  { name: 'xkcd 中文站', id: sourceId('venera', 'xkcd-cn'), type: 'venera', rule: read('xkcd.js') },
  { name: 'xkcd 繁中站', id: sourceId('venera', 'xkcd-tw'), type: 'venera', rule: read('xkcd-tw.js') },
].map(s => ({ enabled: true, ...s, builtin: true }));

export function sourceId(type: string, key: string) {
  return createHash('sha256').update(type + ':' + key.replace(/\/$/, '')).digest('hex').slice(0, 24);
}

// Bound concurrent VMs across all users, including simultaneous searches.
let active = 0;
const queue: (() => void)[] = [];
const foregroundQueue: (() => void)[] = [];
// Only these public indexes are independent of the user, query, and chapter.
const indexes = new Set([
  'https://www.gushiji.org/guwen', 'https://www.guoxuemeng.com/guoxue/', 'https://book.zongheng.com/rank.html',
  'https://xkcd.com.cn/archive', 'https://xkcd.tw/api/strips.json',
]);
const cached = new Map<string, { expires: number; data: { status: number; url: string; body: string } }>();

export async function runSource<A extends keyof Result>(
  source: Pick<Source, 'type' | 'rule'> & { builtin?: boolean; id?: string }, action: A, args: Record<string, string> = {},
  transport = sourceRequest, priority?: 'foreground',
): Promise<Result[A]> {
  if (queue.length + foregroundQueue.length >= 32) throw Error('源站请求较多，请稍后再试');
  if (active >= 4) {
    const waiting = priority === 'foreground' ? foregroundQueue : queue;
    await new Promise<void>(resolve => waiting.push(resolve));
  } else active++;
  try {
    const rule = source.builtin && source.id && !source.rule ? await presetRule(source.id) : source.rule;
    return await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('runner.mjs', base), {
        workerData: { type: source.type, rule, action, args }, execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 80, stackSizeMb: 4 },
      });
      const timer = setTimeout(() => finish(Error('源站超时')), action === 'check' ? 2500 : action === 'search' ? 9000 : 16000);
      function finish(error?: Error, result?: Result[A]) {
        clearTimeout(timer);
        worker.removeAllListeners();
        void worker.terminate();
        if (error) reject(error);
        else resolve(result!);
      }
      worker.once('error', finish);
      worker.once('exit', () => finish(Error('源站任务中断')));
      worker.on('message', async message => {
        if (message.id) {
          try {
            if (action === 'check' || typeof message.url !== 'string') throw Error();
            const shared = source.builtin && transport === sourceRequest && indexes.has(message.url);
            const hit = shared && cached.get(message.url);
            if (hit && hit.expires > Date.now()) {
              worker.postMessage({ id: message.id, data: hit.data });
              return;
            }
            const { status, url, body } = await transport(message.url, message.options);
            const data = { status, url, body };
            if (shared && status === 200) cached.set(message.url, { expires: Date.now() + 300000, data });
            worker.postMessage({ id: message.id, data });
          } catch {
            worker.postMessage({ id: message.id, data: { status: 0, error: '请求失败', body: '' } });
          }
        } else if (message.error) finish(Error(message.error));
        else finish(undefined, message.result);
      });
    });
  } finally {
    // Hand the slot directly to the next waiter, preserving FIFO within each queue.
    const next = foregroundQueue.shift() ?? queue.shift();
    if (next) next();
    else active--;
  }
}

export function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
}

function ordinal(digits: string) {
  if (/^\d+$/.test(digits)) return Number(digits);
  let n = 0, digit = 0;
  for (const char of digits) {
    const unit = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[char];
    if (unit) { n += (digit || 1) * unit; digit = 0; }
    else digit = '零一二三四五六七八九'.indexOf(char);
  }
  return n + digit;
}

// Never infer equivalence from an array index. Missing chapters and prologues shift indexes.
export function matchChapter(title: string, chapters: Entry[], book: string) {
  const key = (s: string) => {
    let name = normalize(s.replace(/[（(]\s*\d+\s*[pP页頁]\s*[）)]\s*$/, ''));
    if (name.startsWith(normalize(book))) name = name.slice(normalize(book).length);
    const match = /^第([零一二三四五六七八九十百千\d]+)[章回话集则](.*)$/.exec(name);
    return match ? { number: ordinal(match[1]), text: match[2] } : { number: null, text: name };
  };
  const target = key(title);
  const matches = chapters.filter(ch => {
    const other = key(ch.title);
    return other.number === target.number && (other.text === target.text ||
      (target.number !== null && (!other.text || !target.text)));
  });
  return matches.length === 1 ? matches[0] : undefined;
}
