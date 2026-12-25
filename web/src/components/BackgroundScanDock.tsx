import { useEffect, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, Loader2, X } from 'lucide-react';
import { tmdbScanManager, type TmdbScanSnapshot } from '../lib/tmdbScanManager';

function extractCurrentTmdbWorkKey(pathname: string): string | null {
  const m = pathname.match(/^\/tmdb\/(movie|tv)\/(\d+)(?:\/|$)/);
  if (!m) return null;
  return `${m[1]}_${m[2]}`;
}

function formatStatusLine(snap: TmdbScanSnapshot): string {
  if (snap.jarPhase === 'starting') return '后台唤醒 JAR 模拟器…';
  if (snap.jarPhase === 'searching') {
    return `后台 JAR 补搜 ${snap.jarProgress.finished}/${snap.jarProgress.total || '…'}`;
  }
  if (snap.searchingSites) {
    const prefix =
      snap.activeScanMode === 'deep'
        ? '后台深度扩搜'
        : snap.activeScanMode === 'supplement'
          ? '后台增量补搜'
          : snap.searchTier === 'curated'
            ? '后台精选检索'
            : snap.searchTier === 'rest'
              ? '后台扩展检索'
              : '后台检索站点';
    return `${prefix} ${snap.searchProgress.finished}/${snap.searchProgress.total || '…'}`;
  }
  if (snap.loadingDetailBatches > 0) {
    return `后台拉取线路并缓存… (${snap.resolvedCount})`;
  }
  return snap.lastFinishedSummary || '后台检索已完成，已写入缓存';
}

export function BackgroundScanDock() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const snapshots = useSyncExternalStore(
    tmdbScanManager.subscribeAll,
    tmdbScanManager.getAllSnapshots,
  );

  useEffect(() => {
    tmdbScanManager.syncActiveFromServer();
  }, []);

  const isPlayRoute =
    pathname.startsWith('/play/') ||
    pathname.startsWith('/live/watch/') ||
    pathname.startsWith('/live/studio');
  if (isPlayRoute) return null;

  const currentWorkKey = extractCurrentTmdbWorkKey(pathname);
  const visible = snapshots.filter(
    s =>
      s.workKey !== currentWorkKey &&
      (s.isActive || (!s.dismissedToast && s.finishedAt !== null)),
  );

  if (visible.length === 0) return null;

  return (
    <div className="safe-dock-bottom pointer-events-none fixed right-3 left-3 z-40 flex flex-col items-end gap-2 sm:right-5 sm:left-auto">
      {visible.map(snap => {
        const targetUrl =
          snap.mediaType === 'tv' && snap.season > 1
            ? `/tmdb/${snap.mediaType}/${snap.tmdbId}?season=${snap.season}`
            : `/tmdb/${snap.mediaType}/${snap.tmdbId}`;
        const label = snap.title || snap.keyword || '影片';
        return (
          <div
            key={snap.workKey}
            className="pointer-events-auto flex w-full max-w-xs items-center gap-2.5 rounded-xl border border-white/12 bg-[#161922]/95 px-3 py-2.5 shadow-2xl shadow-black/50 backdrop-blur-md"
          >
            <button
              type="button"
              onClick={() => navigate(targetUrl)}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              title="点击返回详情页查看进度"
            >
              {snap.isActive ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-400" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-zinc-100">
                  {label}
                  {snap.mediaType === 'tv' && snap.season > 1 ? ` · 第 ${snap.season} 季` : ''}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-zinc-400 tabular-nums">
                  {formatStatusLine(snap)}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() =>
                snap.isActive
                  ? tmdbScanManager.cancelScan(snap.workKey)
                  : tmdbScanManager.dismissToast(snap.workKey)
              }
              title={snap.isActive ? '停止后台检索' : '关闭提示'}
              aria-label={snap.isActive ? '停止后台检索' : '关闭提示'}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
