import type { ComponentProps } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BookOpen, ChevronLeft, RefreshCw } from 'lucide-react';
import type { ReadingBook } from '../../../server/shared/reading';
import { readerId } from '../../lib/readingOffline';
import { navigateWithPosterTransition } from '../../lib/viewTransition';
import { BookCover } from './BookCover';
import { loadPrefs } from './readerPrefs';

function usesEink() {
  const prefs = loadPrefs('reading:' + readerId());
  return prefs.theme === 'eink' && !prefs.followSystem;
}

// Use the site's cover transition for ordinary clicks, keeping native link behaviour for new tabs.
export function BookLink({ to, replace, ...props }: Omit<ComponentProps<typeof Link>, 'onClick'>) {
  const navigate = useNavigate();
  return <Link {...props} to={to} replace={replace} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const link = event.currentTarget;
    if (!navigator.onLine || (link.target && link.target !== '_self') || usesEink()) return;
    event.preventDefault();
    const source = link.closest('.cm-slot, .cm-feature') || link;
    navigateWithPosterTransition(navigate, to, { replace }, source.querySelector('.cm-cover'));
  }} />;
}

export function BookOpening({ book, chapter, offline, status, error, retry, retryLabel = '重试' }: {
  book?: ReadingBook;
  chapter?: string;
  offline?: boolean;
  status: string;
  error?: string;
  retry?: () => void;
  retryLabel?: string;
}) {
  const back = book ? '/reading/book/' + book.id + (offline ? '?offline=1' : '') : offline ? '/reading?tab=offline' : '/reading';
  return <section className="rd-opening" data-theme={usesEink() ? 'eink' : undefined} data-error={!!error || undefined}>
    {(book || error) && <BookLink className="rd-opening-back" replace to={back}>
      <ChevronLeft size={19} />{book ? (offline ? '返回离线目录' : '返回目录') : offline ? '返回离线书库' : '返回阅读'}
    </BookLink>}
    <div className="rd-opening-body">
      {book ? <>
        <div className="rd-opening-book"><BookCover book={book} /></div>
        <h1>{book.title}</h1>
      </> : <BookOpen size={42} aria-hidden />}
      {chapter && chapter !== book?.title && <p>{chapter}</p>}
      {error ? <>
        <p role="alert">{error}</p>
        {retry && <button type="button" onClick={retry}><RefreshCw size={16} />{retryLabel}</button>}
      </> : <div role="status">{status}</div>}
    </div>
  </section>;
}
