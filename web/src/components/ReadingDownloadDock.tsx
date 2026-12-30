import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Loader2, Pause, Play, RotateCcw, X } from 'lucide-react';
import { readingDownloadQueue } from '../lib/readingDownloadQueue';
import { readerId } from '../lib/readingOffline';

const COMPLETED_DOCK_TTL_MS = 6500;

export function ReadingDownloadDock() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const owner = readerId();
  const allTasks = useSyncExternalStore(
    readingDownloadQueue.subscribe,
    readingDownloadQueue.getSnapshot,
    readingDownloadQueue.getSnapshot,
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => readingDownloadQueue.onDownloadsChanged(changedOwner => {
    void queryClient.invalidateQueries({ queryKey: ['downloads', changedOwner] });
  }), [queryClient]);

  const recentCompleted = allTasks.filter(
    t => t.owner === owner && t.status === 'completed' && now - t.updatedAt < COMPLETED_DOCK_TTL_MS,
  );

  useEffect(() => {
    if (recentCompleted.length === 0) return;
    const earliestExpiry = Math.min(...recentCompleted.map(t => t.updatedAt + COMPLETED_DOCK_TTL_MS));
    const delay = Math.max(80, earliestExpiry - Date.now() + 40);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [recentCompleted]);

  const isPlayRoute =
    pathname.startsWith('/play/') ||
    pathname.startsWith('/live/watch/') ||
    pathname.startsWith('/live/studio') ||
    pathname.startsWith('/live/sports/watch/');
  if (isPlayRoute) return null;

  const isOfflineTab = pathname === '/reading' && new URLSearchParams(search).get('tab') === 'offline';
  if (isOfflineTab) return null;

  const bookDetailMatch = pathname.match(/^\/reading\/book\/([^/]+)/);
  const currentBookId = bookDetailMatch ? decodeURIComponent(bookDetailMatch[1]) : null;

  const visible = allTasks.filter(task => {
    if (task.owner !== owner) return false;
    if (task.bookId === currentBookId) return false;
    if (task.status === 'downloading' || task.status === 'queued' || task.status === 'paused' || task.status === 'error') {
      return true;
    }
    return task.status === 'completed' && now - task.updatedAt < COMPLETED_DOCK_TTL_MS;
  });

  if (visible.length === 0) return null;

  const activeTask = visible[0];
  const rawProgress = activeTask.progress > 0
    ? activeTask.progress
    : activeTask.total > 0
      ? activeTask.completed / activeTask.total
      : 0;
  const percent = activeTask.status === 'completed'
    ? 100
    : Math.min(100, Math.max(0, Math.round(rawProgress * 100)));
  const isRunning = activeTask.status === 'downloading' || activeTask.status === 'queued';

  return (
    <div className="safe-dock-bottom pointer-events-none fixed right-3 left-3 z-40 flex flex-col items-end gap-2 sm:right-5 sm:left-auto">
      <div className="pointer-events-auto w-full max-w-xs rounded-xl border border-white/12 bg-[#161922]/95 px-3 py-2.5 shadow-2xl shadow-black/50 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate('/reading?tab=offline')}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            title="查看离线下载队列"
          >
            {activeTask.status === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            ) : activeTask.status === 'completed' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : activeTask.status === 'paused' ? (
              <Pause className="h-4 w-4 shrink-0 text-zinc-400" />
            ) : (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-400" />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-xs font-medium text-zinc-100">
                  {activeTask.bookTitle}
                  {visible.length > 1 ? ` (+${visible.length - 1})` : ''}
                </p>
                <span className="shrink-0 text-[11px] font-semibold tabular-nums text-amber-300">
                  {percent}%
                </span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-zinc-400 tabular-nums">
                {activeTask.label}
              </p>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isRunning ? (
              <button
                type="button"
                onClick={() => readingDownloadQueue.pause(activeTask.owner, activeTask.bookId)}
                title="暂停下载"
                aria-label="暂停下载"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
              >
                <Pause className="h-3.5 w-3.5" />
              </button>
            ) : activeTask.status === 'error' ? (
              <button
                type="button"
                onClick={() => readingDownloadQueue.retry(activeTask.owner, activeTask.bookId)}
                title="重试下载"
                aria-label="重试下载"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-amber-300 transition-colors hover:bg-white/10"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            ) : activeTask.status === 'paused' ? (
              <button
                type="button"
                onClick={() => readingDownloadQueue.resume(activeTask.owner, activeTask.bookId)}
                title="继续下载"
                aria-label="继续下载"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-amber-300 transition-colors hover:bg-white/10"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => readingDownloadQueue.cancel(activeTask.owner, activeTask.bookId)}
              title={activeTask.status === 'completed' ? '关闭提示' : '取消下载'}
              aria-label={activeTask.status === 'completed' ? '关闭提示' : '取消下载'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              activeTask.status === 'error'
                ? 'bg-rose-400'
                : activeTask.status === 'completed'
                  ? 'bg-emerald-400'
                  : isRunning
                    ? 'animate-pulse bg-amber-400'
                    : 'bg-zinc-400'
            }`}
            style={{ width: `${Math.max(activeTask.status === 'completed' ? 100 : isRunning ? 8 : 4, percent)}%` }}
          />
        </div>
      </div>
    </div>
  );
}
