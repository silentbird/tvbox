import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BookOpen, Bookmark, BookmarkCheck, List, Loader2, Trash2 } from 'lucide-react';
import type { ReadingBook, ReadingLibrary } from '../../../server/shared/reading';
import { readingRequest, saveReading } from '../../lib/readingApi';
import { clearDownload, readerId } from '../../lib/readingOffline';

export function canRemoveBook(book: ReadingBook): boolean {
  return book.format !== 'classic' && book.format !== 'pepper';
}

export function clampContextMenuPosition(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  menuW = 248,
  menuH = 240,
  pad = 12,
): { left: number; top: number } {
  const maxLeft = Math.max(pad, viewportW - menuW - pad);
  const maxTop = Math.max(pad, viewportH - menuH - pad);
  return {
    left: Math.max(pad, Math.min(maxLeft, Math.round(x))),
    top: Math.max(pad, Math.min(maxTop, Math.round(y))),
  };
}

const LONG_PRESS_MS = 460;
const MOVE_CANCEL_PX = 10;

const bookUnit = (book: ReadingBook) =>
  book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';

const bookEdition = (book: ReadingBook) =>
  book.format === 'online'
    ? (book.kind === 'novel' ? '在线小说' : '在线漫画')
    : book.format === 'classic'
      ? '古典小说'
      : book.format === 'pepper'
        ? '奇幻漫画'
        : book.format.toUpperCase();

interface MenuState {
  book: ReadingBook;
  x: number;
  y: number;
  touch: boolean;
}

export function useBookContextMenu(library: ReadingLibrary, onRefresh?: () => Promise<void>) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const pressTimer = useRef<number>(0);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const suppressReset = useRef<number>(0);

  const clearPress = useCallback(() => {
    window.clearTimeout(pressTimer.current);
    pressTimer.current = 0;
    pressOrigin.current = null;
  }, []);

  const closeMenu = useCallback(() => {
    if (pending) return;
    setMenu(null);
    setConfirming(false);
    setError('');
  }, [pending]);

  useEffect(() => () => {
    window.clearTimeout(pressTimer.current);
    window.clearTimeout(suppressReset.current);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    const onScroll = () => {
      if (!menu.touch) closeMenu();
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menu, closeMenu]);

  const openMenu = useCallback((book: ReadingBook, x: number, y: number, touch: boolean) => {
    setConfirming(false);
    setError('');
    setMenu({ book, x, y, touch });
  }, []);

  const bindBook = useCallback((book: ReadingBook) => ({
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      clearPress();
      openMenu(book, e.clientX, e.clientY, false);
    },
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      clearPress();
      const x = e.clientX;
      const y = e.clientY;
      pressOrigin.current = { x, y };
      pressTimer.current = window.setTimeout(() => {
        pressTimer.current = 0;
        pressOrigin.current = null;
        suppressClick.current = true;
        window.clearTimeout(suppressReset.current);
        suppressReset.current = window.setTimeout(() => { suppressClick.current = false; }, 900);
        try { navigator.vibrate?.(12); } catch { /* ignore */ }
        openMenu(book, x, y, true);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      if (!pressOrigin.current) return;
      if (Math.hypot(e.clientX - pressOrigin.current.x, e.clientY - pressOrigin.current.y) > MOVE_CANCEL_PX) {
        clearPress();
      }
    },
    onPointerUp: clearPress,
    onPointerCancel: clearPress,
    onPointerLeave: clearPress,
    onClickCapture: (e: MouseEvent) => {
      if (!suppressClick.current) return;
      e.preventDefault();
      e.stopPropagation();
      suppressClick.current = false;
      window.clearTimeout(suppressReset.current);
    },
  }), [clearPress, openMenu]);

  const refreshLibrary = useCallback(async () => {
    const owner = readerId();
    if (onRefresh) await onRefresh();
    else await client.invalidateQueries({ queryKey: ['reading-library', owner] });
  }, [client, onRefresh]);

  const handleToggleShelf = useCallback(async (book: ReadingBook, inShelf: boolean) => {
    setPending(true);
    setError('');
    try {
      await saveReading(book.id, { saved: !inShelf });
      await refreshLibrary();
      setMenu(null);
      setConfirming(false);
    } catch (err) {
      setError((err as Error).message || '更新书架失败');
    } finally {
      setPending(false);
    }
  }, [refreshLibrary]);

  const handleRemove = useCallback(async (book: ReadingBook) => {
    const owner = readerId();
    setPending(true);
    setError('');
    try {
      await readingRequest('books/' + book.id, { method: 'DELETE' });
      await clearDownload(owner, book.id).catch(() => {});
      client.removeQueries({ queryKey: ['reading-content', book.id] });
      await client.invalidateQueries({ queryKey: ['downloads', owner] });
      await refreshLibrary();
      setMenu(null);
      setConfirming(false);
    } catch (err) {
      setError((err as Error).message || '移除失败，请稍后重试');
    } finally {
      setPending(false);
    }
  }, [client, refreshLibrary]);

  const menuNode = menu ? (() => {
    const { book, x, y, touch } = menu;
    const progress = library.progress[book.id];
    const inShelf = library.shelf.includes(book.id);
    const removable = canRemoveBook(book);
    const pos = !touch && typeof window !== 'undefined'
      ? clampContextMenuPosition(x, y, window.innerWidth, window.innerHeight)
      : undefined;

    return (
      <div
        className="cm-ctx-shade"
        data-sheet={touch || undefined}
        onClick={e => { if (e.target === e.currentTarget) closeMenu(); }}
        onContextMenu={e => { e.preventDefault(); closeMenu(); }}
      >
        <div
          className="cm-ctx-menu"
          role="menu"
          aria-label={`操作《${book.title}》`}
          style={pos ? { left: pos.left, top: pos.top } : undefined}
        >
          <div className="cm-ctx-head">
            <b>{book.title}</b>
            <small>{bookEdition(book)} · 共 {book.count} {bookUnit(book)}</small>
          </div>
          <button
            type="button"
            role="menuitem"
            disabled={pending}
            onClick={() => {
              setMenu(null);
              navigate('/reading/read/' + book.id + '/' + (progress?.chapter ?? 0));
            }}
          >
            <BookOpen size={16} />
            <span>{progress ? '继续阅读' : '开始阅读'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={pending}
            onClick={() => {
              setMenu(null);
              navigate('/reading/book/' + book.id);
            }}
          >
            <List size={16} />
            <span>目录与详情</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={pending}
            onClick={() => void handleToggleShelf(book, inShelf)}
          >
            {inShelf ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
            <span>{inShelf ? '移出书架' : '加入书架'}</span>
          </button>
          {removable && !confirming && (
            <button
              type="button"
              role="menuitem"
              className="cm-ctx-danger"
              disabled={pending}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={16} />
              <span>{book.format === 'online' ? '移除作品' : '删除本地书籍'}</span>
            </button>
          )}
          {removable && confirming && (
            <div className="cm-ctx-confirm">
              <p>将从书库移除《{book.title}》，并清除阅读进度与离线缓存。</p>
              <div>
                <button type="button" disabled={pending} onClick={() => setConfirming(false)}>取消</button>
                <button
                  type="button"
                  className="cm-ctx-confirm-danger"
                  disabled={pending}
                  onClick={() => void handleRemove(book)}
                >
                  {pending ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                  <span>{pending ? '移除中…' : '确认移除'}</span>
                </button>
              </div>
            </div>
          )}
          {error && <p role="alert" className="cm-ctx-err">{error}</p>}
        </div>
      </div>
    );
  })() : null;

  return { bindBook, menuNode };
}
