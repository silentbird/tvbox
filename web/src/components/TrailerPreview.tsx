import { useEffect, useRef, useState } from 'react';
import { Clapperboard, ExternalLink, Loader2, X } from 'lucide-react';

interface Player {
  mute(): void;
  playVideo(): void;
  destroy(): void;
  getIframe(): HTMLIFrameElement;
}

interface PlayerApi {
  Player: new (element: HTMLElement, options: {
    videoId: string;
    host: string;
    width: string;
    height: string;
    playerVars: Record<string, string | number>;
    events: {
      onReady(event: { target: Player }): void;
      onStateChange(event: { data: number }): void;
      onAutoplayBlocked(): void;
      onError(): void;
    };
  }) => Player;
}

let loading: Promise<PlayerApi> | undefined;

function loadPlayer() {
  const host = window as Window & { YT?: PlayerApi; onYouTubeIframeAPIReady?: () => void };
  if (host.YT?.Player) return Promise.resolve(host.YT);
  if (loading) return loading;
  loading = new Promise<PlayerApi>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = undefined;
      reject(new Error('预告片播放器加载失败'));
    };
    const timer = window.setTimeout(fail, 8500);
    host.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      if (host.YT?.Player) resolve(host.YT);
      else fail();
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

export function TrailerPreview({ videoId, title }: { videoId: string; title: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'auto' | 'manual' | 'off' | 'failed'>('auto');
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready'>('idle');

  useEffect(() => {
    const area = slot.current!;
    if (!window.IntersectionObserver) {
      setMode('failed');
      return;
    }
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    let onScreen = false;
    const update = () => setVisible(onScreen && !document.hidden &&
      (mode === 'manual' || (mode === 'auto' && !motion.matches && !connection?.saveData)));
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.intersectionRatio >= .98 && entry.boundingClientRect.height >= 200 && entry.boundingClientRect.width >= 200;
      update();
    }, { rootMargin: '-52px 0px 0px', threshold: [.98] });
    observer.observe(area);
    document.addEventListener('visibilitychange', update);
    motion.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', update);
    };
  }, [mode]);

  useEffect(() => {
    setPhase('idle');
    if (!visible || mode === 'off' || mode === 'failed') return;
    const area = slot.current!;
    let disposed = false;
    let player: Player | undefined;
    let timeout: number;
    const failed = () => { if (!disposed) setMode('failed'); };
    const delay = window.setTimeout(async () => {
      setPhase('loading');
      try {
        const api = await loadPlayer();
        if (disposed) return;
        timeout = window.setTimeout(failed, 10000);
        player = new api.Player(area.appendChild(document.createElement('div')), {
          videoId, host: 'https://www.youtube-nocookie.com', width: '100%', height: '100%',
          playerVars: { origin: location.origin, playsinline: 1, controls: 1, rel: 0, mute: 1 },
          events: {
            onReady({ target }) {
              if (disposed) return;
              target.getIframe().title = `${title} · 预告片`;
              target.mute();
              setPhase('ready');
              requestAnimationFrame(() => { if (!disposed && !document.hidden) target.playVideo(); });
            },
            onStateChange({ data }) {
              if (disposed) return;
              if (data === 1 || data === 2) clearTimeout(timeout);
              if (data === 0) setMode('off');
            },
            onAutoplayBlocked() {
              clearTimeout(timeout);
              if (!disposed && mode === 'auto') setMode('off');
            },
            onError: failed,
          },
        });
      } catch { failed(); }
    }, mode === 'manual' ? 0 : 1900);
    return () => {
      disposed = true;
      clearTimeout(delay);
      clearTimeout(timeout);
      player?.destroy();
      area.replaceChildren();
    };
  }, [visible, mode, videoId, title]);

  const active = phase !== 'idle';
  return (
    <>
      <div className="pv-trailer-slot" ref={slot} data-ready={phase === 'ready' || undefined} />
      {mode === 'failed' ? (
        <a className="pv-trailer-toggle" href={`https://www.youtube.com/watch?v=${videoId}`}
          target="_blank" rel="noopener noreferrer" aria-label="在 YouTube 查看预告片">
          <ExternalLink size={17} /><span>预告片</span>
        </a>
      ) : (
        <button type="button" className="pv-trailer-toggle" aria-label={active ? '关闭预告片' : '播放预告片'}
          onClick={() => {
            if (!active) slot.current?.closest('.pv-work, .pv-hero')?.scrollIntoView({ block: 'start', behavior: 'instant' });
            setMode(active ? 'off' : 'manual');
          }}>
          {phase === 'loading' ? <Loader2 size={17} className="animate-spin" /> :
            active ? <X size={17} /> : <Clapperboard size={17} />}
          <span>{active ? '关闭预告' : '预告片'}</span>
        </button>
      )}
    </>
  );
}
