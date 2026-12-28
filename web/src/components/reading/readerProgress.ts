import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadingProgress } from '../../../server/shared/reading';
import { saveReading } from '../../lib/readingApi';
import { progressKey } from '../../lib/readingOffline';

export interface RecordExtra {
  anchor?: string;
  fraction?: number;
  chapter?: number;
  key?: string;
}

export function useReaderProgress(
  owner: string,
  bookId: string,
  chapter: number,
  key: string | undefined,
  initial: number,
  downloaded: boolean,
  disconnected: boolean,
  remember: (position: ReadingProgress) => void,
  initialAnchor?: string,
  initialFraction?: number,
) {
  const state = useRef({
    chapter,
    key,
    offset: initial,
    anchor: initialAnchor,
    fraction: initialFraction,
  });
  state.current.chapter = chapter;
  state.current.key = key;

  const offset = useRef(initial);
  const anchorRef = useRef(initialAnchor);
  const rememberRef = useRef(remember);
  rememberRef.current = remember;
  const [percent, setPercent] = useState(Math.round(initial * 100));
  const [failed, setFailed] = useState(false);
  const schedule = useRef(() => {});

  useEffect(() => {
    let timer: number;
    let lastSig = '';
    let moved = false;
    let active = true;

    function sync() {
      clearTimeout(timer);
      const cur = state.current;
      const sig = `${cur.chapter}|${cur.offset.toFixed(4)}|${cur.anchor || ''}|${cur.fraction?.toFixed(4) ?? ''}`;
      if (sig === lastSig) return;
      lastSig = sig;
      const position = {
        chapter: cur.chapter,
        offset: cur.offset,
        key: cur.key,
        ...(cur.anchor ? { anchor: cur.anchor } : {}),
        ...(cur.fraction !== undefined ? { fraction: cur.fraction } : {}),
      };
      const progress = { ...position, updated: Date.now() };
      if (downloaded) {
        try {
          localStorage.setItem(progressKey(owner, bookId), JSON.stringify({ ...progress, pending: disconnected }));
        } catch {
          if (active) setFailed(true);
        }
      }
      if (disconnected) return;
      saveReading(bookId, position).then(confirmed => {
        rememberRef.current(confirmed);
        if (active) setFailed(false);
      }).catch(() => {
        lastSig = '';
        if (downloaded && active) {
          try {
            localStorage.setItem(progressKey(owner, bookId), JSON.stringify({ ...progress, pending: true }));
          } catch { /* The sync warning remains visible. */ }
        }
        if (active) setFailed(true);
      });
    }

    function onHide() { if (document.hidden) sync(); }
    let lastScheduled = Date.now();
    schedule.current = () => {
      moved = true;
      clearTimeout(timer);
      if (Date.now() - lastScheduled > 5000) {
        lastScheduled = Date.now();
        sync();
      } else {
        timer = window.setTimeout(sync, 350);
      }
    };
    timer = window.setTimeout(sync, 120);
    window.addEventListener('pagehide', sync);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      active = false;
      clearTimeout(timer);
      if (moved) sync();
      window.removeEventListener('pagehide', sync);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [owner, bookId, chapter, key, downloaded, disconnected]);

  const record = useCallback((value: number, extra?: RecordExtra) => {
    const clamped = Math.max(0, Math.min(1, value));
    offset.current = clamped;
    state.current.offset = clamped;
    if (extra?.chapter !== undefined) state.current.chapter = extra.chapter;
    if (extra?.key !== undefined) state.current.key = extra.key;
    if (extra?.anchor !== undefined) {
      anchorRef.current = extra.anchor;
      state.current.anchor = extra.anchor;
    }
    if (extra?.fraction !== undefined) {
      state.current.fraction = Math.max(0, Math.min(1, extra.fraction));
    }
    setPercent(Math.round(clamped * 100));
    schedule.current();
  }, []);

  return { offset, anchorRef, percent, failed, record };
}
