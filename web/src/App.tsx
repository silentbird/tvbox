import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { api } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { BackgroundScanDock } from './components/BackgroundScanDock';
import { MobileBottomNav, Navbar } from './components/Navbar';
import { HomePage } from './pages/HomePage';

const SearchPage = lazy(() => import('./pages/SearchPage').then(m => ({ default: m.SearchPage })));
const DetailPage = lazy(() => import('./pages/DetailPage').then(m => ({ default: m.DetailPage })));
const TMDBDetailPage = lazy(() =>
  import('./pages/TMDBDetailPage').then(m => ({ default: m.TMDBDetailPage })),
);
const PlayPage = lazy(() => import('./pages/PlayPage').then(m => ({ default: m.PlayPage })));
const HistoryPage = lazy(() => import('./pages/HistoryPage').then(m => ({ default: m.HistoryPage })));
const FavoritesPage = lazy(() =>
  import('./pages/FavoritesPage').then(m => ({ default: m.FavoritesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })),
);
const LiveLobbyPage = lazy(() =>
  import('./pages/LiveLobbyPage').then(m => ({ default: m.LiveLobbyPage })),
);
const LiveWatchPage = lazy(() =>
  import('./pages/LiveWatchPage').then(m => ({ default: m.LiveWatchPage })),
);
const LiveDualStudioPage = lazy(() =>
  import('./pages/LiveDualStudioPage').then(m => ({ default: m.LiveDualStudioPage })),
);
const LiveMultiPage = lazy(() =>
  import('./pages/LiveMultiPage').then(m => ({ default: m.LiveMultiPage })),
);
const LiveIptvPlaceholderPage = lazy(() =>
  import('./pages/LiveIptvPlaceholderPage').then(m => ({ default: m.LiveIptvPlaceholderPage })),
);

function RouteFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
    </div>
  );
}

function AppShell() {
  const { pathname } = useLocation();
  const isPlayRoute =
    pathname.startsWith('/play/') ||
    pathname.startsWith('/live/watch/') ||
    pathname.startsWith('/live/studio');

  return (
    <div className="cinebox-app-shell min-h-[100dvh] bg-[#0b0c10] text-zinc-100">
      <Navbar />
      <main className={isPlayRoute ? 'safe-bottom' : 'pb-mobile-nav'}>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/detail/:siteKey/:vodId" element={<DetailPage />} />
            <Route path="/tmdb/:mediaType/:id" element={<TMDBDetailPage />} />
            <Route path="/play/:siteKey/:vodId" element={<PlayPage />} />
            <Route path="/live" element={<LiveLobbyPage />} />
            <Route path="/live/watch/:platform/:roomId" element={<LiveWatchPage />} />
            <Route path="/live/studio" element={<LiveDualStudioPage />} />
            <Route path="/live/multi" element={<LiveMultiPage />} />
            <Route path="/live/iptv" element={<LiveIptvPlaceholderPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
      <BackgroundScanDock />
      {!isPlayRoute && <MobileBottomNav />}
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const { data: auth, isLoading } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: api.authStatus,
    staleTime: 60_000,
  });

  if (isLoading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#0b0c10]">
        <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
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
      <AppShell />
    </BrowserRouter>
  );
}
