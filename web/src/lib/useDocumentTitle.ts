import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const DEFAULT_SITE_NAME = 'CineBox';

export function useSiteName(): string {
  const { data } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: api.authStatus,
    staleTime: 60_000,
  });
  return data?.siteName?.trim() || DEFAULT_SITE_NAME;
}

export function useDocumentTitle(pageTitle?: string | null): void {
  const siteName = useSiteName();

  useEffect(() => {
    const clean = pageTitle?.trim();
    document.title = clean ? `${clean} - ${siteName}` : siteName;
  }, [pageTitle, siteName]);
}
