import { Activity, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useMatch, useNavigationType } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HardDrive, Loader2, RefreshCw, Server, WifiOff } from 'lucide-react';
import { api } from './lib/api';
import { currentAccount, listenForAccountChange, offlineAccount } from './lib/accountSession';
import { lazyWithRetry } from './lib/chunkReload';
import { playbackParams, prefetchPlayFromHistory, preloadRouteChunk, routeLoaders } from './lib/routePrefetch';
import { isTouchPrimaryDevice, useOnlineStatus } from './lib/mobile';
import {
  getIosShell,
  hasLegacyIosFloatingButton,
  isNativeShell,
  notifyNativeWebReady,
  openNativeServerSettings,
} from './lib/nativeShellBridge';
import { routerBase } from './lib/preview';
import { enterTvPage, isTvShell } from './lib/tvRemote';
import { onRouteCommit } from './lib/viewTransition';
import { AuthGate } from './components/AuthGate';
import { BackgroundScanDock } from './components/BackgroundScanDock';
import { ReadingDownloadDock } from './components/ReadingDownloadDock';
import { MobileBottomNav } from './components/Navbar';
import PreviewHeader from './components/PreviewHeader';
import { MusicPlayerProvider, useMusicPlayer } from './lib/musicPlayerContext';
import { HomePage } from './pages/HomePage';

const AppUpdateManager = lazyWithRetry(() =>
  import('./components/AppUpdateModal').then(m => ({ default: m.AppUpdateManager })),
);
const MusicPlayerBar = lazyWithRetry(() =>
  import('./components/music/MusicPlayerBar').then(m => ({ default: m.MusicPlayerBar })),
);
const MusicNowPlayingOverlay = lazyWithRetry(() =>
  import('./components/music/MusicNowPlayingOverlay').then(m => ({ default: m.MusicNowPlayingOverlay })),
);
const MusicSoundPanel = lazyWithRetry(() =>
  import('./components/music/MusicSoundPanel').then(m => ({ default: m.MusicSoundPanel })),
);

function MusicControls() {
  const { currentTrack, soundPanelOpen } = useMusicPlayer();
  if (!currentTrack && !soundPanelOpen) return null;
  return (
    <Suspense fallback={null}>
      {currentTrack && <MusicPlayerBar />}
      {currentTrack && <MusicNowPlayingOverlay />}
      {soundPanelOpen && <MusicSoundPanel />}
    </Suspense>
  );
}

const SearchPage = lazyWithRetry(routeLoaders.search);
const DetailPage = lazyWithRetry(routeLoaders.detail);
const TMDBDetailPage = lazyWithRetry(routeLoaders.tmdbDetail);
const PersonDetailPage = lazyWithRetry(routeLoaders.personDetail);
const PlayPage = lazyWithRetry(routeLoaders.play);
const HistoryPage = lazyWithRetry(routeLoaders.history);
const FavoritesPage = lazyWithRetry(routeLoaders.favorites);
const SettingsPage = lazyWithRetry(routeLoaders.settings);
const AccountPage = lazyWithRetry(() => import('./pages/AccountPage'));
const LiveLobbyPage = lazyWithRetry(routeLoaders.liveLobby);
const LiveWatchPage = lazyWithRetry(routeLoaders.liveWatch);
const LiveDualStudioPage = lazyWithRetry(routeLoaders.liveDual);
const LiveMultiPage = lazyWithRetry(routeLoaders.liveMulti);
const LiveIptvPage = lazyWithRetry(routeLoaders.liveIptv);
const LiveSportsPage = lazyWithRetry(routeLoaders.liveSports);
const LiveSportsWatchPage = lazyWithRetry(routeLoaders.liveSportsWatch);
const ReadingPage = lazyWithRetry(routeLoaders.reading);
const MusicPage = lazyWithRetry(routeLoaders.music);
const OfflineHubPage = lazyWithRetry(routeLoaders.offline);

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
  const location = useLocation();
  const { pathname, state, key } = location;
  const play = useMatch('/play/:siteKey/:vodId');
  // 刷新后路由 state 仍在，但详情页提供的内存进度已经丢失。
  const navigation = useNavigationType();
  useLayoutEffect(() => onRouteCommit(key), [key]);
  useLayoutEffect(() => enterTvPage(key, pathname, navigation), [key, pathname, navigation]);
  const hasPlayContext = navigation !== 'POP' && Boolean(state?.preloadedInfo);
  const client = useQueryClient();
  const isOnline = useOnlineStatus();
  const user = currentAccount();
  // 浏览器前进、后退会还原包含续播信息的路由。禁止新账号接管旧账号的页面快照。
  const foreignState = user && navigation === 'POP' && state && window.history.state?.accountId !== user.id;
  useLayoutEffect(() => {
    if (user && state && navigation !== 'POP') {
      window.history.replaceState({ ...window.history.state, accountId: user.id }, '');
    }
  }, [key, user, state, navigation]);

  // 已通过访问校验的直达入口：在播放页代码下载期间取当前站点的详情和进度。
  useEffect(() => {
    if (foreignState || !play?.params.siteKey || !play.params.vodId || hasPlayContext) return;
    const params = playbackParams(new URLSearchParams(window.location.search));
    const history = params.resume && state?.resumeHistory;
    prefetchPlayFromHistory(client, history || {
      siteKey: decodeURIComponent(play.params.siteKey),
      vodId: decodeURIComponent(play.params.vodId),
      ...params,
    }, 'selected');
  }, [client, play, hasPlayContext, state?.resumeHistory, foreignState]);

  const isHome = pathname === '/';
  const isVideoDetail = pathname.startsWith('/tmdb/') || pathname.startsWith('/detail/');
  // 手机进入影视详情时暂停首页并保留原查询参数，避免 WebKit 返回首帧显示空海报。
  const [savedHome, setSavedHome] = useState(isHome ? location : null);
  const keepHome = isVideoDetail && isTouchPrimaryDevice() && !isTvShell();
  const home = isHome ? location : keepHome ? savedHome : null;
  useLayoutEffect(() => setSavedHome(home), [home]);

  if (foreignState) return <Navigate to="/" replace />;
  const isLiveWatchRoute =
    pathname.startsWith('/live/watch/') || pathname.startsWith('/live/sports/watch/');
  const isPlayRoute =
    pathname.startsWith('/play/') ||
    isLiveWatchRoute ||
    pathname.startsWith('/live/studio');
  const hideMobileNavbar = pathname.startsWith('/play/') || isLiveWatchRoute;
  const isDetail = pathname.startsWith('/reading/read/') || isVideoDetail;

  return (
    <div
      className="cinebox-app-shell min-h-[100dvh] bg-[#0b0c10] text-zinc-100"
      data-ios-shell={getIosShell() ? '' : undefined}
      data-ios-floating-route={hasLegacyIosFloatingButton() ? '' : undefined}
    >
      <div className={`sticky top-0 z-40 ${isDetail ? 'hidden' : hideMobileNavbar ? 'hidden sm:block' : ''}`}>
        <PreviewHeader />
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
      <main className={isLiveWatchRoute ? '' : isPlayRoute || isDetail ? 'safe-bottom' : 'pb-mobile-nav'}>
        <Suspense fallback={<RouteFallback />}>
          {home && (
            <Activity mode={isHome ? 'visible' : 'hidden'}>
              <Routes location={home}>
                <Route path="/" element={<HomePage />} />
              </Routes>
            </Activity>
          )}
          {!isHome && <Routes>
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
            <Route path="/live/sports" element={<LiveSportsPage />} />
            <Route path="/live/sports/watch/:matchId" element={<LiveSportsWatchPage />} />
            <Route path="/reading" element={<ReadingPage />} />
            <Route path="/reading/book/:id" element={<ReadingPage />} />
            <Route path="/reading/read/:id/:chapter" element={<ReadingPage />} />
            <Route path="/music" element={<MusicPage />} />
            <Route path="/offline" element={<OfflineHubPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/account" element={user ? <AccountPage user={user} /> : <Navigate to="/" replace />} />
            <Route path="/settings" element={user?.role === 'member' ? <Navigate to="/account" replace /> : <SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>}
        </Suspense>
      </main>
      <BackgroundScanDock />
      <ReadingDownloadDock />
      {isNativeShell() && <Suspense fallback={null}><AppUpdateManager /></Suspense>}
      <MusicControls />
      {!isPlayRoute && !isDetail && <MobileBottomNav />}
    </div>
  );
}

export function App() {
  const connected = useOnlineStatus();
  const [offlineEntered, setOfflineEntered] = useState(false);
  useEffect(listenForAccountChange, []);
  useEffect(() => {
    notifyNativeWebReady();
  }, []);
  useEffect(() => {
    if (/^\/(?:preview\/)?play\//.test(window.location.pathname)) preloadRouteChunk('play');
    if (/^\/(?:preview\/)?reading(?:\/|$)/.test(window.location.pathname)) preloadRouteChunk('reading');
    if (/^\/(?:preview\/)?offline(?:\/|$)/.test(window.location.pathname)) preloadRouteChunk('offline');
  }, []);

  // 同步 iOS 壳顶部安全区：
  // - 旧版 iOS 壳（pre-c9afdff，无 getSystemBrightness，contentInsetAdjustmentBehavior=.automatic）：
  //   WKWebView 已在原生层把页面整体下移 safeAreaTop，CSS 不应再叠加 env(safe-area-inset-top)，否则顶部栏会出现双倍留白并掉到「线路」按钮下方。
  // - 新版 iOS 壳（contentInsetAdjustmentBehavior=.never）：
  //   页面顶满刘海屏，首次挂载瞬间 env(safe-area-inset-top) 可能短暂为 0，临时给兜底值并在安全区就绪后撤回。
  useEffect(() => {
    let rafId = 0;
    let settleTimer = 0;
    const syncIosSafeTop = () => {
      const root = document.documentElement;
      const iosShell = getIosShell();
      if (!iosShell) {
        root.style.removeProperty('--cb-safe-top');
        root.style.removeProperty('--cb-safe-top-fallback');
        return;
      }
      const isLegacyAutoInsetShell = typeof iosShell.getSystemBrightness !== 'function';
      if (isLegacyAutoInsetShell) {
        root.style.setProperty('--cb-safe-top', '0px');
        root.style.removeProperty('--cb-safe-top-fallback');
        return;
      }
      root.style.removeProperty('--cb-safe-top');
      if (iosShell.isPad || window.innerWidth > window.innerHeight) {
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
    syncIosSafeTop();
    rafId = window.requestAnimationFrame(syncIosSafeTop);
    settleTimer = window.setTimeout(syncIosSafeTop, 450);
    window.addEventListener('resize', syncIosSafeTop, { passive: true });
    window.addEventListener('orientationchange', syncIosSafeTop, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', syncIosSafeTop);
      window.removeEventListener('orientationchange', syncIosSafeTop);
    };
  }, []);
  const {
    data: auth,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: api.authStatus,
    staleTime: 60_000,
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
  });

  const isOfflineRoute =
    /^\/(?:preview\/)?(?:offline|reading)(?:\/|$)/.test(location.pathname) ||
    (/^\/(?:preview\/)?music(?:\/|$)/.test(location.pathname) &&
      new URLSearchParams(location.search).get('view') === 'offline');
  const canUseOfflineShell = Boolean(offlineAccount() || isNativeShell());

  if (!auth && (!connected || isError) && (offlineEntered || (canUseOfflineShell && isOfflineRoute))) {
    return (
      <BrowserRouter basename={routerBase}>
        <MusicPlayerProvider>
          <div className="cinebox-app-shell min-h-[100dvh] bg-[#0b0c10] text-zinc-100 safe-top">
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route
                  path="/offline"
                  element={<OfflineHubPage cold onReconnect={() => void refetch()} />}
                />
                <Route
                  path="/music"
                  element={<OfflineHubPage cold initialTab="music" onReconnect={() => void refetch()} />}
                />
                <Route path="/reading" element={<ReadingPage cold />} />
                <Route path="/reading/book/:id" element={<ReadingPage cold />} />
                <Route path="/reading/read/:id/:chapter" element={<ReadingPage cold />} />
                <Route path="*" element={<Navigate to="/offline" replace />} />
              </Routes>
            </Suspense>
            <MusicControls />
          </div>
        </MusicPlayerProvider>
      </BrowserRouter>
    );
  }

  if (isLoading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#0b0c10]">
        <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
      </div>
    );
  }

  if ((isError || !connected) && !auth) {
    return (
      <div className="safe-top safe-bottom flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[#0b0c10] px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/25 bg-amber-400/10 text-amber-300">
          <WifiOff className="h-6 w-6" />
        </div>
        <div className="max-w-xs space-y-1.5">
          <h1 className="text-base font-semibold text-white">无法连接到 CineBox 服务</h1>
          <p className="text-xs leading-relaxed text-zinc-400">
            请确认手机与服务处于同一网络，或直接进入离线模式使用本机已缓存的音乐与书籍。
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            {isFetching ? '正在重连…' : '重新连接'}
          </button>
          <button
            type="button"
            onClick={() => setOfflineEntered(true)}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/12 px-4 text-sm font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20"
          >
            <HardDrive className="h-4 w-4" />
            进入离线模式
          </button>
          {isNativeShell() && (
            <button
              type="button"
              onClick={() => void openNativeServerSettings()}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-sm font-medium text-zinc-100 transition-colors hover:bg-white/12"
            >
              <Server className="h-4 w-4" />
              切换服务器线路
            </button>
          )}
        </div>
      </div>
    );
  }

  if (auth?.passwordEnabled && !auth.authenticated) {
    return <AuthGate />;
  }

  return (
    <BrowserRouter basename={routerBase}>
      <MusicPlayerProvider>
        <AppShell />
      </MusicPlayerProvider>
    </BrowserRouter>
  );
}
