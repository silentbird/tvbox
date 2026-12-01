import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { api } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { Navbar } from './components/Navbar';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { DetailPage } from './pages/DetailPage';
import { TMDBDetailPage } from './pages/TMDBDetailPage';
import { PlayPage } from './pages/PlayPage';
import { HistoryPage } from './pages/HistoryPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { SettingsPage } from './pages/SettingsPage';

export function App() {
  const queryClient = useQueryClient();
  const { data: auth, isLoading } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: api.authStatus,
    staleTime: 60_000,
  });

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0b0c10]">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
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
      <div className="min-h-screen bg-[#0b0c10] text-zinc-100">
        <Navbar />
        <main>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/detail/:siteKey/:vodId" element={<DetailPage />} />
            <Route path="/tmdb/:mediaType/:id" element={<TMDBDetailPage />} />
            <Route path="/play/:siteKey/:vodId" element={<PlayPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
