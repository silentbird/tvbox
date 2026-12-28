import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { subscribeSiteSearch, type SiteSearchTier } from './api';
import { isPreview } from './preview';
import { containsKeyword } from './tmdbMatcher';
import type { MovieItem } from './types';

interface Scan {
  siteItems: MovieItem[];
  finishedSites: number;
  totalSites: number;
  searchTier: SiteSearchTier;
  remainingSites: number;
  skippedCooldownSites: number;
  siteSearchDone: boolean;
  interrupted: boolean;
}

const empty: Scan = {
  siteItems: [], finishedSites: 0, totalSites: 0, searchTier: 'full',
  remainingSites: 0, skippedCooldownSites: 0, siteSearchDone: false, interrupted: false,
};

// SearchPage 按搜索词重新挂载。只复用已完成的扫描，未完成或中断的扫描从头开始。
export function useSiteSearch(keyword: string) {
  const client = useQueryClient();
  const [initial] = useState(() => {
    if (!isPreview) return empty;
    const cached = client.getQueryState<Scan>(['search', 'sites', keyword]);
    return cached?.data && Date.now() - cached.dataUpdatedAt < 60_000 ? cached.data : empty;
  });
  const [scan, setScan] = useState(initial);
  const [request, setRequest] = useState<{ base?: Scan } | null>(initial.siteSearchDone ? null : {});

  useEffect(() => {
    if (!keyword || !request) return;
    const rest = request.base;
    const previousCount = rest?.finishedSites ?? 0;
    let progress: Scan = rest
      ? {
          ...empty, siteItems: rest.siteItems, searchTier: 'rest',
          finishedSites: previousCount, totalSites: previousCount + rest.remainingSites,
        }
      : empty;
    setScan(progress);
    let cancelled = false;
    let frame = 0;
    let pending: MovieItem[] = [];

    // 多站同时返回时每帧最多合并一次，结束事件立即提交最后一批。
    function flush() {
      frame = 0;
      if (pending.length) {
        progress = { ...progress, siteItems: progress.siteItems.concat(pending) };
        pending = [];
      }
      setScan(progress);
    }
    function finish(interrupted: boolean) {
      if (cancelled) return;
      cancelAnimationFrame(frame);
      progress = { ...progress, siteSearchDone: true, interrupted };
      flush();
      if (isPreview && !interrupted) client.setQueryData(['search', 'sites', keyword], progress);
      if (!rest) void client.invalidateQueries({ queryKey: ['search', 'history'] });
    }

    const unsubscribe = subscribeSiteSearch(keyword, event => {
      if (cancelled) return;
      if (event.type === 'site') {
        for (const item of event.items) {
          if (containsKeyword(item.vod_name, keyword)) pending.push(item);
        }
      } else {
        progress = {
          ...progress,
          searchTier: event.tier ?? progress.searchTier,
          remainingSites: rest ? 0 : event.remainingCount ?? progress.remainingSites,
          skippedCooldownSites: event.skippedCooldownCount ?? progress.skippedCooldownSites,
        };
      }
      progress = {
        ...progress,
        totalSites: previousCount + event.total,
        finishedSites: previousCount + (event.type === 'start' ? 0 : event.finished),
      };
      if (event.type === 'done') finish(false);
      else if (!frame) frame = requestAnimationFrame(flush);
    }, () => finish(true), { tier: rest ? 'rest' : undefined, compact: isPreview });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      unsubscribe();
    };
  }, [client, keyword, request]);

  return {
    ...scan,
    handleExpandRestSites: () => setRequest({ base: scan }),
    retrySites: () => setRequest({ ...request }),
  };
}
