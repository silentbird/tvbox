import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowDownNarrowWide, ArrowUpNarrowWide, Bell, BookOpen, Bookmark, BookmarkCheck,
  ChevronDown, ChevronLeft, ChevronRight, LocateFixed, Trash2,
} from 'lucide-react';
import { isRichEbookFormat, type ReadingBook, type ReadingLibrary, type ReadingProgress } from '../../../server/shared/reading';
import { formatComicSourceScore, getReadingSources, type Chapter } from '../../lib/readingApi';
import type { Download } from '../../lib/readingOffline';
import { DownloadPanel, FollowControls } from './ReadingTools';
import { BookCover } from './BookCover';
import { BookLink } from './BookOpening';
import { ReaderPreload } from './readerPreload';

interface Props {
  book: ReadingBook;
  chapters?: Chapter[];
  progress?: ReadingProgress;
  resume?: number;
  offline: boolean;
  available: (index: number) => boolean;
  path: (index: number) => string;
  library?: ReadingLibrary;
  item?: Download;
  refresh: () => Promise<void>;
  saved: boolean;
  pending: boolean;
  onChange: (remove: boolean) => void;
  error?: string;
  canGoOnline: boolean;
}

const batchSize = 100;

export function BookDetail({
  book, chapters, progress, resume, offline, available, path, library, item,
  refresh, saved, pending, onChange, error, canGoOnline,
}: Props) {
  const [reverse, setReverse] = useState(false);
  const [batch, setBatch] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const currentLink = useRef<HTMLAnchorElement>(null);
  const online = book.format === 'online';
  const pepper = book.format === 'pepper';
  const classic = book.format === 'classic';
  const rich = isRichEbookFormat(book.format);
  const novel = book.kind === 'novel';
  const kind = novel ? '小说' : '漫画';
  const edition = online ? '在线' + kind : classic ? '古典小说' : pepper ? '奇幻漫画' : book.format.toUpperCase();
  const unit = novel ? '章' : online ? '话' : pepper ? '集' : '页';
  const removeLabel = online ? '移除在线作品' : '删除导入文件';
  const unread = new Set(!offline && library ? library.follows[book.id]?.unread : []);
  const indices = chapters?.map((_, i) => i).filter(i => !offline || available(i)) ?? [];
  // 富电子书按原书的 section 保存位置，和目录项不一定一一对应。
  const start = rich && available(0) ? resume ?? 0
    : resume !== undefined && indices.includes(resume) ? resume : indices[0];
  const continuing = !!progress && start === progress.chapter;
  if (reverse) indices.reverse();
  const current = progress ? indices.indexOf(progress.chapter) : -1;
  const batches = Math.ceil(indices.length / batchSize);
  const from = Math.min(batch, Math.max(0, batches - 1)) * batchSize;
  const description = book.description?.trim();
  const sourceScores = useQuery({
    queryKey: ['reading-sources'],
    queryFn: getReadingSources,
    enabled: online && !novel && !!book.sources?.length,
    staleTime: 60_000,
  });
  const scoreById = new Map((sourceScores.data ?? []).map(s => [s.id, s.health]));
  const rankedSources = !book.sources ? [] : novel ? book.sources : [...book.sources].sort(
    (a, b) => (scoreById.get(b.id)?.score ?? -1) - (scoreById.get(a.id)?.score ?? -1),
  );

  function showBatch(index: number) {
    setBatch(index);
    sheet.current?.scrollIntoView({ block: 'start' });
  }

  function locate() {
    setBatch(Math.floor(current / batchSize));
    requestAnimationFrame(() => {
      currentLink.current?.focus({ preventScroll: true });
      currentLink.current?.scrollIntoView({ block: 'center' });
    });
  }

  return <div className="cm-detail">
    {!offline && canGoOnline && (online || pepper) && start !== undefined &&
      <ReaderPreload book={book} chapter={chapters?.[start]} index={start} offset={continuing ? progress.offset : 0} />}
    <section className="cm-book-info">
      <div className="cm-book-nav">
        <Link to={'/reading?tab=' + (offline ? 'offline' : book.kind)}>
          <ChevronLeft size={19} />{offline ? '离线书库' : kind + '书库'}
        </Link>
        {!offline && !pepper && !classic && <button type="button" title={removeLabel} aria-label={removeLabel} disabled={pending}
          onClick={() => { if (confirm('确定从当前账号删除《' + book.title + '》和阅读进度？')) onChange(true); }}>
          <Trash2 size={17} />
        </button>}
        {offline && canGoOnline && <BookLink to={'/reading/book/' + book.id}>查看在线目录</BookLink>}
      </div>
      <div className="cm-jacket">
        <div className="cm-jacket-cover"><BookCover book={book} /></div>
        <div>
          <small>{edition} · 共 {book.count} {unit}</small>
          <h1>{book.title}</h1>
          {book.author && <p>{book.author}</p>}
          {start !== undefined && <BookLink className="cm-read" to={path(start)}>
            <BookOpen size={17} />{continuing ? '继续阅读' : '开始阅读'}
            {continuing && typeof progress.fraction === 'number'
              ? <small>已读 {Math.round(progress.fraction * 100)}%</small>
              : (continuing || start > 0) && <small>第 {start + 1} {unit}</small>}
          </BookLink>}
        </div>
      </div>
      {!offline && <div className="cm-book-tools">
        <button className="rd-action" type="button" aria-pressed={saved} disabled={pending} onClick={() => onChange(false)}>
          {saved ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}{saved ? '已在书架' : '加入书架'}
        </button>
        {library && chapters && <DownloadPanel book={book} chapters={chapters} library={library} item={item} />}
        {online && library && <details>
          <summary className="rd-action"><Bell size={16} />追更{unread.size > 0 && <b>{unread.size}</b>}<ChevronDown size={14} /></summary>
          <FollowControls book={book} library={library} refresh={refresh} />
        </details>}
      </div>}
      {error && <p role="alert">{error}</p>}
      {description && <p className="cm-synopsis">
        {expanded || description.length <= 72 ? description : description.slice(0, 70) + '…'}
        {description.length > 72 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开'}
        </button>}
      </p>}
      {!!rankedSources.length && <p className="cm-source-note">可选来源　{rankedSources.map(s => {
        const badge = !novel ? formatComicSourceScore(scoreById.get(s.id)) : '';
        return badge ? `${s.name}（${badge}）` : s.name;
      }).join(' · ')}</p>}
      {classic && <p className="cm-source-note">简体整理自 <a href="https://github.com/xp44mm/hanchuancaolu" target="_blank" rel="noreferrer">漢川草廬</a></p>}
      {pepper && <p className="cm-source-note">© David Revoy · <a href="https://www.peppercarrot.com/cn/webcomics/peppercarrot.html">Pepper&amp;Carrot</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></p>}
    </section>
    <section className="cm-chapter-sheet" aria-label={kind + '目录'} ref={sheet}>
      <div className="cm-chapter-tools">
        <h2>目录</h2>
        {batches > 1 && <select aria-label="目录范围" value={from / batchSize} onChange={e => showBatch(Number(e.target.value))}>
          {Array.from({ length: batches }, (_, i) =>
            <option key={i} value={i}>{indices[i * batchSize] + 1}–{indices[Math.min((i + 1) * batchSize, indices.length) - 1] + 1}</option>)}
        </select>}
        {current >= 0 && <button type="button" title="定位阅读位置" aria-label="定位阅读位置" onClick={locate}>
          <LocateFixed size={16} />定位</button>}
        {indices.length > 1 && <button type="button" aria-pressed={reverse} onClick={() => { setReverse(!reverse); showBatch(0); }}>
          {reverse ? <ArrowUpNarrowWide size={16} /> : <ArrowDownNarrowWide size={16} />}{reverse ? '倒序' : '正序'}
        </button>}
      </div>
      {!chapters ? <p role="status">正在读取目录…</p> : !indices.length ?
        <p>{rich && start !== undefined ? '本书未提供目录，可直接阅读。' : offline ? '本机暂无可读章节' : '暂无章节'}</p> :
        <div className="cm-chapters" key={indices[from]} data-pages={unit === '页' || undefined}>
          {indices.slice(from, from + batchSize).map(i => {
            const active = i === progress?.chapter;
            const level = chapters[i].level;
            return <BookLink key={i} ref={active ? currentLink : undefined} to={path(i)} aria-current={active ? 'step' : undefined}
              style={level ? { paddingInlineStart: 12 + Math.min(3, level) * 14 } : undefined}>
              {active && <Bookmark size={15} fill="currentColor" aria-label="在读" />}
              <strong>{chapters[i].title}</strong>
              {unread.has(i) && <small>新</small>}
              {!offline && (rich ? item?.hasRawFile : available(i)) && <small>已缓存</small>}
              {unit !== '页' && <ChevronRight size={16} />}
            </BookLink>;
          })}
        </div>}
      {from + batchSize < indices.length && <button type="button" className="cm-more-chapters"
        onClick={() => showBatch(from / batchSize + 1)}>
        下一组 · 第 {indices[from + batchSize] + 1} {unit}起 <ChevronRight size={16} />
      </button>}
    </section>
  </div>;
}
