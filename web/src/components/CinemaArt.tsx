import { useLayoutEffect, useRef, useState } from 'react';

// 从剧照下部采样，让标题和第一排影片沿用同一层底色。
function imageTone(image: HTMLImageElement) {
  if (new URL(image.src).origin !== window.location.origin) return;
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(image, 0, image.naturalHeight * .55, image.naturalWidth, image.naturalHeight * .4, 0, 0, 8, 1);
  const pixels = ctx.getImageData(0, 0, 8, 1).data;
  const rgb = [0, 0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    for (let c = 0; c < 3; c++) rgb[c] += pixels[i + c] / 8;
  }
  const scale = Math.min(.75, 92 / Math.max(1, ...rgb));
  return `rgb(${rgb.map(v => Math.round(10 + v * scale)).join(', ')})`;
}

export function CinemaArt({ src, fallback, active = true, posterKey }: {
  src?: string;
  fallback?: string;
  active?: boolean;
  posterKey?: string;
}) {
  const art = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string>();
  const url = failed === src ? fallback : src || fallback;
  const [tone, setTone] = useState<string>();
  useLayoutEffect(() => {
    if (active && tone) {
      art.current?.closest<HTMLElement>('.pv-home, .pv-work')?.style.setProperty('--pv-tone', tone);
    }
  }, [active, tone]);

  return (
    <div ref={art} className="pv-art" data-poster-key={posterKey}>
      <img
        key={url} src={url || '/preview-cinema.webp'} alt="" draggable={false}
        loading={active ? 'eager' : 'lazy'} fetchPriority={active ? 'high' : 'low'}
        onLoad={event => setTone(imageTone(event.currentTarget))}
        onError={event => {
          if (url && url !== fallback && fallback) setFailed(url);
          else if (url && !event.currentTarget.src.endsWith('/preview-cinema.webp')) {
            event.currentTarget.src = '/preview-cinema.webp';
          }
        }}
      />
    </div>
  );
}
