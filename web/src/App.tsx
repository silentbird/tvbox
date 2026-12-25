import { Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, RefreshCw, WifiOff } from 'lucide-react';
import { api } from './lib/api';
import { readSwrCache, wrapSwrQuery } from './lib/swrCache';
import { lazyWithRetry } from './lib/chunkReload';
import { routeLoaders, scheduleIdleRoutePrefetch } from './lib/routePrefetch';
import { useOnlineStatus } from './lib/mobile';
import { getIosShell } from './lib/nativeShellBridge';
import { AppUpdateManager } from './components/AppUpdateModal';
import { AuthGate } from './components/AuthGate';
import { BackgroundScanDock } from './components/BackgroundScanDock';
import { MobileBottomNav, Navbar } from './components/Navbar';
import { MusicNowPlayingOverlay } from './components/music/MusicNowPlayingOverlay';
import { MusicPlayerBar } from './components/music/MusicPlayerBar';
import { MusicPlayerProvider } from './lib/musicPlayerContext';
import { HomePage } from './pages/HomePage';

const SearchPage = lazyWithRetry(routeLoaders.search);
const DetailPage = lazyWithRetry(routeLoaders.detail);
const TMDBDetailPage = lazyWithRetry(routeLoaders.tmdbDetail);
const PersonDetailPage = lazyWithRetry(routeLoaders.personDetail);
const PlayPage = lazyWithRetry(routeLoaders.play);
const HistoryPage = lazyWithRetry(routeLoaders.history);
const FavoritesPage = lazyWithRetry(routeLoaders.favorites);
const SettingsPage = lazyWithRetry(routeLoaders.settings);
const LiveLobbyPage = lazyWithRetry(routeLoaders.liveLobby);
const LiveWatchPage = lazyWithRetry(routeLoaders.liveWatch);
const LiveDualStudioPage = lazyWithRetry(routeLoaders.liveDual);
const LiveMultiPage = lazyWithRetry(routeLoaders.liveMulti);
const LiveIptvPage = lazyWithRetry(routeLoaders.liveIptv);
const MusicPage = lazyWithRetry(routeLoaders.music);

function RouteFallback() {
  // 延迟 120ms 再显示微弱加载指示，避免已预热/极快切页时出现一闪而过的转圈闪烁
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setVisible(true), 120);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      {visible && <Loader2 className="h-5 w-5 animate-spin text-amber-400/80" />}
    </div>
  );
}

function AppShell() {
  const { pathname } = useLocation();
  const isOnline = useOnlineStatus();
  useEffect(() => {
    scheduleIdleRoutePrefetch();
  }, []);

  // 兼容旧版 iOS 壳（contentInsetAdjustmentBehavior=.automatic 导致 env(safe-area-inset-top) 为 0）
  useEffect(() => {
    const syncIosSafeTopFallback = () => {
      const root = document.documentElement;
      const iosShell = getIosShell();
      if (!iosShell || iosShell.isPad || window.innerWidth > window.innerHeight) {
        root.style.removeProperty('--cb-safe-top-fallback');
        return;
      }
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top)';
      document.body.appendChild(probe);
      const nativeTop = parseFloat(window.getComputedStyle(probe).paddingTop) || 0;
      probe.remove();
      if (nativeTop > 0) {
        root.style.removeProperty('--cb-safe-top-fallback');
      } else {
        const longSide = Math.max(window.screen.height || 0, window.screen.width || 0);
        root.style.setProperty('--cb-safe-top-fallback', longSide >= 812 ? '54px' : '22px');
      }
    };
    syncIosSafeTopFallback();
    window.addEventListener('resize', syncIosSafeTopFallback, { passive: true });
    window.addEventListener('orientationchange', syncIosSafeTopFallback, { passive: true });
    return () => {
      window.removeEventListener('resize', syncIosSafeTopFallback);
      window.removeEventListener('orientationchange', syncIosSafeTopFallback);
    };
  }, []);

  const isLiveWatchRoute = pathname.startsWith('/live/watch/');
  const isPlayRoute =
    pathname.startsWith('/play/') ||
    isLiveWatchRoute ||
    pathname.startsWith('/live/studio');
  const hideMobileNavbar = pathname.startsWith('/play/') || isLiveWatchRoute;

  return (
    <div className="cinebox-app-shell min-h-[100dvh] bg-[#0b0c10] text-zinc-100">
      <div className={hideMobileNavbar ? 'hidden sm:block' : undefined}>
        <Navbar />
      </div>
      {!isOnline && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 border-b border-amber-400/25 bg-amber-500/15 px-4 py-2 text-xs text-amber-200"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>当前网络已断开，恢复连接后将自动继续</span>
        </div>
      )}
      <main className={isLiveWatchRoute ? '' : isPlayRoute ? 'safe-bottom' : 'pb-mobile-nav'}>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/detail/:siteKey/:vodId" element={<DetailPage />} />
            <Route path="/tmdb/:mediaType/:id" element={<TMDBDetailPage />} />
            <Route path="/person/:id" element={<PersonDetailPage />} />
            <Route path="/play/:siteKey/:vodId" element={<PlayPage />} />
            <Route path="/live" element={<LiveLobbyPage />} />
            <Route path="/live/watch/:platform/:roomId" element={<LiveWatchPage />} />
            <Route path="/live/studio" element={<LiveDualStudioPage />} />
            <Route path="/live/multi" element={<LiveMultiPage />} />
            <Route path="/live/iptv" element={<LiveIptvPage />} />
            <Route path="/music" element={<MusicPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
      <BackgroundScanDock />
      <AppUpdateManager />
      <MusicPlayerBar />
      <MusicNowPlayingOverlay />
      {!isPlayRoute && <MobileBottomNav />}
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const cachedAuth = readSwrCache<{
    passwordEnabled: boolean;
    authenticated: boolean;
    siteName: string;
  }>('auth:status', 7 * 24 * 3600_000);
  const {
    data: auth,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: wrapSwrQuery('auth:status', api.authStatus),
    staleTime: 60_000,
    initialData:
      cachedAuth && (!cachedAuth.data.passwordEnabled || cachedAuth.data.authenticated)
        ? cachedAuth.data
        : undefined,
    initialDataUpdatedAt:
      cachedAuth && (!cachedAuth.data.passwordEnabled || cachedAuth.data.authenticated)
        ? cachedAuth.savedAt
        : undefined,
  });

  if (isLoading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#0b0c10]">
        <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
      </div>
    );
  }

  if (isError && !auth) {
    return (
      <div className="safe-top safe-bottom flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[#0b0c10] px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/25 bg-amber-400/10 text-amber-300">
          <WifiOff className="h-6 w-6" />
        </div>
        <div className="max-w-xs space-y-1.5">
          <h1 className="text-base font-semibold text-white">无法连接到 CineBox 服务</h1>
          <p className="text-xs leading-relaxed text-zinc-400">
            请确认手机与服务处于同一网络，或检查服务端是否已启动后重试。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex h-11 items-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          {isFetching ? '正在重连…' : '重新连接'}
        </button>
      </div>
    );
  }

  if (auth?.passwordEnabled && !auth.authenticated) {
    return (
      <AuthGate
        onSuccess={() => {
          void queryClient.invalidateQueries({ queryKey: ['auth', 'status'] });
        }}
      />
    );
  }

  return (
    <BrowserRouter>
      <MusicPlayerProvider>
        <AppShell />
      </MusicPlayerProvider>
    </BrowserRouter>
  );
}
