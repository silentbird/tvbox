import { useState } from 'react';
import type { ReadingBook } from '../../../server/shared/reading';

export function BookCover({ book, title = book?.title, src, kind = book?.kind, author = book?.author }: {
  book?: ReadingBook; title?: string; src?: string; kind?: ReadingBook['kind']; author?: string;
}) {
  const [failed, setFailed] = useState('');
  const url = src || (book?.format === 'pepper' ? '/reading/cover1.jpg'
    : book?.hasCover && navigator.onLine ? '/api/reading/covers/' + book.id : '');
  if (kind === 'novel' && (!url || failed === url)) return <div aria-hidden className="cm-cover rd-cover" data-book={book?.id}>
    <strong>{title}</strong>
    <small>{author?.split(' · ')[0] || book?.format.toUpperCase()}</small>
  </div>;
  return <span className="cm-cover" aria-hidden>
    {url && failed !== url
      ? <img src={url} loading="lazy" alt="" onError={() => setFailed(url)} />
      : <strong>{title}</strong>}
    {book?.format === 'pepper' && <b>小辣椒<br />与萝卜头</b>}
  </span>;
}
