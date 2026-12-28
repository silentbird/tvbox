import { useMemo, useState, type RefObject } from 'react';
import { ArrowDownUp, Search, Undo2, X } from 'lucide-react';
import type { Chapter } from '../../lib/readingApi';

export function EyeCareOverlay({ brightness, warmth }: { brightness: number; warmth: number }) {
  const dim = Math.max(0, Math.min(0.65, (100 - brightness) / 100));
  const amber = Math.max(0, Math.min(0.45, warmth / 100));
  if (dim <= 0.001 && amber <= 0.001) return null;
  return <>
    {amber > 0.001 && <div className="rd-eyecare" style={{ background: `rgba(255, 168, 56, ${amber})`, mixBlendMode: 'multiply' }} aria-hidden />}
    {dim > 0.001 && <div className="rd-eyecare" style={{ background: `rgba(0, 0, 0, ${dim})` }} aria-hidden />}
  </>;
}

export function ImmersiveStatusBar({
  title, leftText, rightText, clock,
}: {
  title: string; leftText: string; rightText: string; clock: string;
}) {
  return <>
    <div className="rd-micro-top" aria-hidden><span>{title}</span></div>
    <div className="rd-micro-bottom" aria-hidden>
      <span>{leftText}</span>
      <span>{rightText ? rightText + ' · ' : ''}{clock}</span>
    </div>
  </>;
}

export function JumpBackPill({
  label, onBack, onDismiss,
}: {
  label?: string; onBack: () => void; onDismiss: () => void;
}) {
  return <div className="rd-jump-back" role="status">
    <button type="button" onClick={onBack}><Undo2 size={14} />返回{label ? `「${label}」` : '跳转前位置'}</button>
    <button type="button" aria-label="忽略返回提示" onClick={onDismiss}><X size={13} /></button>
  </div>;
}

export function TocDialog({
  dialogRef, chapters, currentIndex, currentHref, label, available, onSelect,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  chapters: Chapter[];
  currentIndex?: number;
  currentHref?: string;
  label: string;
  available?: (index: number) => boolean;
  onSelect: (index: number, chapter: Chapter) => void;
}) {
  const [filter, setFilter] = useState('');
  const [reversed, setReversed] = useState(false);

  const items = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list: { chapter: Chapter; index: number }[] = [];
    for (let i = 0; i < chapters.length; i++) {
      if (available && !available(i)) continue;
      if (q && !chapters[i].title.toLowerCase().includes(q)) continue;
      list.push({ chapter: chapters[i], index: i });
    }
    if (reversed) list.reverse();
    return list;
  }, [chapters, filter, reversed, available]);

  return <dialog ref={dialogRef} className="rd-toc" onClick={e => { if (e.target === dialogRef.current) dialogRef.current.close(); }}>
    <div>
      <header>
        <b>目录 · {chapters.length} {label}</b>
        <button type="button" title={reversed ? '切换正序' : '切换倒序'} onClick={() => setReversed(v => !v)}>
          <ArrowDownUp size={16} />{reversed ? '倒序' : '正序'}
        </button>
        <button type="button" aria-label="关闭目录" onClick={() => dialogRef.current?.close()}><X /></button>
      </header>
      <div className="rd-toc-search">
        <Search size={15} />
        <input type="search" placeholder="筛选目录章节…" value={filter} onChange={e => setFilter(e.target.value)} />
      </div>
      <div className="rd-toc-list">
        {items.map(({ chapter, index }) => {
          const isCurrent = currentHref ? chapter.href === currentHref : currentIndex === index;
          return (
            <button type="button" key={chapter.key || index}
              aria-current={isCurrent ? 'step' : undefined}
              style={chapter.level ? { paddingLeft: 4 + Math.min(3, chapter.level) * 16 } : undefined}
              onClick={() => { dialogRef.current?.close(); onSelect(index, chapter); }}>
              {chapter.title}
            </button>
          );
        })}
        {!items.length && <p className="rd-toc-empty">未找到匹配的章节</p>}
      </div>
    </div>
  </dialog>;
}

export interface SearchHitItem {
  id: string;
  label: string;
  before: string;
  match: string;
  after: string;
  onSelect: () => void;
}

export function SearchDialog({
  dialogRef, query, setQuery, onSearch, searching, progress, hits, note, onClear,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  query: string;
  setQuery: (q: string) => void;
  onSearch: (q: string) => void;
  searching: boolean;
  progress?: number;
  hits: SearchHitItem[];
  note?: string;
  onClear?: () => void;
}) {
  return <dialog ref={dialogRef} className="rd-toc rd-search-dialog" onClick={e => { if (e.target === dialogRef.current) dialogRef.current.close(); }}>
    <div>
      <header>
        <b>书内搜索</b>
        <button type="button" aria-label="关闭搜索" onClick={() => dialogRef.current?.close()}><X /></button>
      </header>
      <form className="rd-toc-search" onSubmit={e => { e.preventDefault(); onSearch(query); }}>
        <Search size={15} />
        <input type="search" autoFocus placeholder="输入关键词搜索正文…" value={query}
          onChange={e => setQuery(e.target.value)} />
        <button type="submit" className="rd-mini-btn" disabled={!query.trim() || searching}>搜索</button>
      </form>
      <div className="rd-search-meta">
        <span>
          {searching
            ? `搜索中${progress !== undefined ? ` ${Math.round(progress * 100)}%` : '…'}`
            : hits.length ? `找到 ${hits.length} 处结果` : query.trim() ? '暂无匹配结果' : '支持在已加载的章节中检索'}
        </span>
        {hits.length > 0 && onClear && <button type="button" onClick={onClear}>清除高亮</button>}
      </div>
      {note && <p className="rd-search-note">{note}</p>}
      <div className="rd-search-hits">
        {hits.map(hit => (
          <button type="button" key={hit.id} onClick={() => { dialogRef.current?.close(); hit.onSelect(); }}>
            <small>{hit.label}</small>
            <span>{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
          </button>
        ))}
      </div>
    </div>
  </dialog>;
}
