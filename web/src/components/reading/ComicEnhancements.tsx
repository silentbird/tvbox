import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { readerId } from '../../lib/readingOffline';
import { shouldSkipBackgroundIdlePrefetch } from '../../lib/routePrefetch';
import { pageQuery } from './readerPreload';

export interface FilmstripThumbSource {
  index: number;
  url?: string;
  directUrl?: string;
  directCors?: boolean;
  blob?: Blob;
  loadImage?: () => Promise<Blob>;
}

/**
 * 本地离线漫画画质增强 SVG 滤镜定义（零网络开销、毫秒级实时渲染）：
 * - #rd-comic-crisp：温和 Unsharp 卷积核，强化扫描件对白字迹与网点墨线边缘
 * - #rd-comic-bleach：降低泛黄纸色饱和度 + 线性色阶提亮灰黄底至净白并压实墨黑
 */
export function ComicFilterDefs() {
  return (
    <svg className="rd-svg-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <filter id="rd-comic-crisp" colorInterpolationFilters="sRGB">
          <feConvolveMatrix
            order="3"
            kernelMatrix="0 -0.42 0 -0.42 2.68 -0.42 0 -0.42 0"
            preserveAlpha="true"
          />
        </filter>
        <filter id="rd-comic-bleach" colorInterpolationFilters="sRGB">
          <feColorMatrix type="saturate" values="0.45" />
          <feComponentTransfer>
            <feFuncR type="linear" slope="1.18" intercept="-0.07" />
            <feFuncG type="linear" slope="1.18" intercept="-0.07" />
            <feFuncB type="linear" slope="1.18" intercept="-0.07" />
          </feComponentTransfer>
        </filter>
      </defs>
    </svg>
  );
}

export function getComicFilterCss(filter: 'none' | 'crisp' | 'bleach' | 'ink'): string | undefined {
  switch (filter) {
    case 'none':
      return undefined;
    case 'crisp':
      return 'url(#rd-comic-crisp) contrast(1.06)';
    case 'bleach':
      return 'url(#rd-comic-bleach) contrast(1.08) brightness(1.03)';
    case 'ink':
      return 'grayscale(1) contrast(1.32) brightness(1.04)';
  }
}

/**
 * 双页跨页中缝订口层：
 * - seamless：真跨页连图零缝贴合（不渲染遮罩）
 * - book：还原漫糯实体单行本书脊「のど」双侧纸张弧面暗影 + 1px 订口线
 * - crease：双屏硬件折痕避让槽
 */
export function BookSpineOverlay({
  spine,
  creaseWidth = 0,
  visible,
}: {
  spine: 'book' | 'seamless' | 'crease';
  creaseWidth?: number;
  visible: boolean;
}) {
  if (!visible || spine === 'seamless') return null;
  if (spine === 'crease') {
    return (
      <div
        className="rd-crease-gutter"
        style={{ width: `${Math.max(10, creaseWidth)}px` }}
        aria-hidden="true"
      />
    );
  }
  return <div className="rd-book-spine" aria-hidden="true" />;
}

function FilmstripThumb({
  item,
  active,
  loadVisible,
  queue,
  pairRole,
  isPrimaryActive,
  rootRef,
  onSelect,
  onPrimaryMount,
}: {
  item: FilmstripThumbSource;
  active: boolean;
  loadVisible: boolean;
  queue: RefObject<Promise<void>>;
  pairRole?: 'start' | 'end';
  isPrimaryActive: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  onSelect: (pageIndex: number) => void;
  onPrimaryMount: (el: HTMLButtonElement | null) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (isPrimaryActive) {
      onPrimaryMount(buttonRef.current);
    }
  }, [isPrimaryActive, onPrimaryMount]);

  useEffect(() => {
    const el = buttonRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(!item.url);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { root: rootRef.current, rootMargin: item.url ? '0px' : '160px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [item.url, rootRef]);

  const pageNum = item.index + 1;
  return (
    <button
      ref={buttonRef}
      type="button"
      className="rd-filmstrip-item"
      data-index={item.index}
      data-active={active ? 'true' : undefined}
      data-pair={pairRole}
      aria-label={`第 ${pageNum} 页`}
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(item.index)}
    >
      {(visible || active) && <FilmstripImage item={item} queue={queue} loadVisible={loadVisible && !active} />}
      <span className="rd-filmstrip-num" dir="ltr">
        {pageNum}
      </span>
    </button>
  );
}

function FilmstripImage({ item, queue, loadVisible }: {
  item: FilmstripThumbSource;
  queue: RefObject<Promise<void>>;
  loadVisible: boolean;
}) {
  const client = useQueryClient();
  const owner = readerId();
  const { url, directUrl, directCors } = item;
  const [directFailed, setDirectFailed] = useState(false);
  const useImgDirect = Boolean(directUrl && !directCors && !directFailed);
  const fetchUrl = directUrl && directCors && !directFailed ? directUrl : url;
  const isDirectFetch = Boolean(directUrl && directCors && !directFailed && fetchUrl === directUrl);
  const remote = useQuery({ ...pageQuery(owner, fetchUrl || '', false, isDirectFetch), enabled: false });
  const blob = item.blob || remote.data;
  const [objectSrc, setObjectSrc] = useState('');
  const [failed, setFailed] = useState(false);

  // 先复用正片和预读缓存。非 CORS 直连图直接由浏览器拉取（0 VPS 流量）。
  useEffect(() => {
    if (useImgDirect || !fetchUrl || blob || !loadVisible || shouldSkipBackgroundIdlePrefetch()) return;
    let disposed = false;
    queue.current = queue.current.then(async () => {
      if (disposed || document.hidden || !navigator.onLine) return;
      try {
        await client.prefetchQuery(pageQuery(owner, fetchUrl, true, isDirectFetch));
      } catch {
        if (!disposed && isDirectFetch) setDirectFailed(true);
      }
    });
    return () => { disposed = true; };
  }, [useImgDirect, fetchUrl, isDirectFetch, blob, loadVisible, queue, owner, client]);

  useEffect(() => {
    setFailed(false);
    setObjectSrc('');
    if (useImgDirect || (!blob && !item.loadImage)) return;
    let cancelled = false;
    let createdUrl = '';
    const source = blob ? Promise.resolve(blob) : item.loadImage!();
    source
      .then(b => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(b);
        setObjectSrc(createdUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [useImgDirect, blob, item.loadImage]);

  if (useImgDirect && directUrl && !failed) {
    return <img loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" src={directUrl}
      alt={`第 ${item.index + 1} 页`} onError={() => setDirectFailed(true)} />;
  }
  if (!objectSrc || failed) return null;
  return <img loading="lazy" decoding="async" draggable={false} src={objectSrc}
    alt={`第 ${item.index + 1} 页`} onError={() => setFailed(true)} />;
}

/**
 * 漫糯标志性底部胶卷缩略图导览条（支持日漫 RTL 从右向左自然排布与跨页配对连框高亮）
 */
export function ComicFilmstrip({
  items,
  startPage,
  endPage,
  loadVisible,
  rtl,
  onSelect,
}: {
  items: FilmstripThumbSource[];
  startPage: number;
  endPage: number;
  loadVisible: boolean;
  rtl: boolean;
  onSelect: (pageIndex: number) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const queue = useRef(Promise.resolve());
  const primaryActiveRef = useRef<HTMLButtonElement | null>(null);
  const low = Math.min(startPage, endPage);
  const high = Math.max(startPage, endPage);
  const isPaired = high > low;

  useEffect(() => {
    const el = primaryActiveRef.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const reduceMotion = el.closest('.rd-reader[data-theme=eink]') || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({
      behavior: reduceMotion ? 'instant' : 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [low, high, rtl, items.length]);

  if (!items.length) return null;

  return (
    <div
      ref={stripRef}
      className="rd-filmstrip"
      dir={rtl ? 'rtl' : 'ltr'}
      role="navigation"
      aria-label="漫画页码胶卷预览"
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => {
        const el = stripRef.current;
        if (!el) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
          e.stopPropagation();
          el.scrollLeft += (rtl ? -1 : 1) * e.deltaY;
        }
      }}
    >
      {items.map(item => {
        const active = item.index >= low && item.index <= high;
        const pairRole =
          active && isPaired
            ? item.index === low
              ? 'start'
              : item.index === high
                ? 'end'
                : undefined
            : undefined;
        return (
          <FilmstripThumb
            key={item.index}
            item={item}
            active={active}
            loadVisible={loadVisible}
            queue={queue}
            pairRole={pairRole}
            isPrimaryActive={item.index === low}
            rootRef={stripRef}
            onSelect={onSelect}
            onPrimaryMount={el => {
              primaryActiveRef.current = el;
            }}
          />
        );
      })}
    </div>
  );
}
