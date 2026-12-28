import { useEffect, useRef, useState } from 'react';
import type { ReadingProgress } from '../../../server/shared/reading';
import { saveReading } from '../../lib/readingApi';
import { progressKey } from '../../lib/readingOffline';

export function useReaderProgress(owner: string, bookId: string, chapter: number, key: string | undefined,
  initial: number, downloaded: boolean, disconnected: boolean, remember: (position: ReadingProgress) => void) {
  const offset = useRef(initial);
  const [percent, setPercent] = useState(Math.round(initial * 100));
  const [failed, setFailed] = useState(false);
  const schedule = useRef(() => {});
  useEffect(() => {
    let timer: number;
    let last = -1;
    let moved = false;
    let active = true;
    function sync() {
      clearTimeout(timer);
      if (offset.current === last) return;
      last = offset.current;
      const position = { chapter, offset: last, key };
      const progress = { ...position, updated: Date.now() };
      if (downloaded) {
        try { localStorage.setItem(progressKey(owner, bookId), JSON.stringify({ ...progress, pending: disconnected })); }
        catch { if (active) setFailed(true); }
      }
      if (disconnected) return;
      saveReading(bookId, position).then(confirmed => {
        remember(confirmed);
        if (active) setFailed(false);
      }).catch(() => {
        last = -1;
        if (downloaded && active) {
          try { localStorage.setItem(progressKey(owner, bookId), JSON.stringify({ ...progress, pending: true })); }
          catch { /* The sync warning remains visible. */ }
        }
        if (active) setFailed(true);
      });
    }
    function onHide() { if (document.hidden) sync(); }
    let lastScheduled = Date.now();
    schedule.current = () => {
      moved = true;
      clearTimeout(timer);
      // Continuous auto-scroll also needs periodic checkpoints.
      if (Date.now() - lastScheduled > 5000) {
        lastScheduled = Date.now();
        sync();
      } else timer = window.setTimeout(sync, 350);
    };
    timer = window.setTimeout(sync, 100);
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

  function record(value: number) {
    offset.current = Math.max(0, Math.min(1, value));
    setPercent(Math.round(offset.current * 100));
    schedule.current();
  }
  return { offset, percent, failed, record };
}
