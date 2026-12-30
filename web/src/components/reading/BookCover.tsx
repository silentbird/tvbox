import { useState } from 'react';
import type { ReadingBook } from '../../../server/shared/reading';

// 记录已完成加载的封面 URL：切回 Tab 或跨路由重建 DOM 时改用同步解码，避免浏览器重新懒加载闪烁。
const loadedCoverUrls = new Set<string>();

export function isCoverLoaded(url?: string): boolean {
  return Boolean(url && loadedCoverUrls.has(url));
}

export function markCoverLoaded(url?: string): void {
  if (!url) return;
  if (loadedCoverUrls.size >= 1000) {
    const oldest = loadedCoverUrls.values().next().value;
    if (oldest) loadedCoverUrls.delete(oldest);
  }
  loadedCoverUrls.add(url);
}

export function BookCover({ book, title = book?.title, src, directSrc, kind = book?.kind, author = book?.author }: {
  book?: ReadingBook; title?: string; src?: string; directSrc?: string; kind?: ReadingBook['kind']; author?: string;
}) {
  const [failed, setFailed] = useState('');
  const [directFailed, setDirectFailed] = useState('');
  const proxyUrl = src || (book?.format === 'pepper' ? '/reading/cover1.jpg'
    : book?.hasCover && navigator.onLine ? '/api/reading/covers/' + book.id : '');
  const candidateDirect = directSrc || (!src ? book?.directCover : undefined) || '';
  const usingDirect = Boolean(candidateDirect && directFailed !== candidateDirect);
  const url = usingDirect ? candidateDirect : proxyUrl;
  const loaded = isCoverLoaded(url);
  if (kind === 'novel' && (!url || failed === url)) return <div aria-hidden className="cm-cover rd-cover" data-book={book?.id}>
    <strong>{title}</strong>
    <small>{author?.split(' · ')[0] || book?.format.toUpperCase()}</small>
  </div>;
  return <span className="cm-cover" aria-hidden>
    {url && failed !== url
      ? <img
          src={url}
          referrerPolicy={usingDirect ? 'no-referrer' : undefined}
          loading={loaded ? 'eager' : 'lazy'}
          decoding={loaded ? 'sync' : 'async'}
          alt=""
          onLoad={() => markCoverLoaded(url)}
          onError={() => {
            if (usingDirect) setDirectFailed(candidateDirect);
            else setFailed(url);
          }}
        />
      : <strong>{title}</strong>}
    {book?.format === 'pepper' && <b>小辣椒<br />与萝卜头</b>}
  </span>;
}
