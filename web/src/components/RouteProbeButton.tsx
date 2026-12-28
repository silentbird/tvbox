import { memo, useEffect, useRef, useState } from 'react';
import { Gauge, Loader2 } from 'lucide-react';
import { canProbeRoute, probeRouteInBrowser } from '../lib/clientMediaProbe';
import type { SourceRankMeta } from '../lib/sourceRanking';

export const RouteProbeButton = memo(function RouteProbeButton({ siteKey, rank, onMeasured }: {
  siteKey: string;
  rank: SourceRankMeta;
  onMeasured: () => void;
}) {
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const routes = rank.rankedFlags.filter(r => !r.pan && !r.isDead && canProbeRoute(r.source.episodes[0]?.url?.trim() ?? ''));
  const urls = [...new Set(routes.map(r => r.source.episodes[0].url.trim()))].slice(0, 10);
  const key = siteKey + '\0' + urls.join('\0');
  useEffect(() => {
    setBusy(false);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [key]);

  if (!urls.length || rank.isNonVideo) return null;
  const measured = routes.filter(r => r.probe?.ok).length;
  const restricted = routes.some(r => r.probe && !r.probe.ok);
  const label = busy ? '测速中' : restricted ? (measured ? '部分受限' : '无法直测')
    : measured === routes.length ? '已实测' : '本机测速';

  async function run() {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    try {
      for (let i = 0; i < urls.length && !request.signal.aborted; i += 2) {
        await Promise.all(urls.slice(i, i + 2).map(url => probeRouteInBrowser(url, request.signal)));
      }
      if (!request.signal.aborted) onMeasured();
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      title={restricted ? '浏览器无法直测部分线路，仍可尝试播放' : `仅用本机网络测试本站的 ${urls.length} 条直链，近期结果会复用`}
      onClick={() => void run()}
      className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200 disabled:opacity-60"
    >
      {busy ? <Loader2 size={13} className="animate-spin" /> : <Gauge size={13} />}
      {label}
    </button>
  );
});
