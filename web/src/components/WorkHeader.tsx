import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { CinemaArt } from './CinemaArt';
import { TrailerPreview } from './TrailerPreview';

interface WorkHeaderProps {
  title: string;
  originalTitle?: string;
  backdrop?: string;
  poster?: string;
  logo?: string;
  trailerKey?: string | null;
  overview?: string;
  onBack: () => void;
  tool?: ReactNode;
  facts?: ReactNode;
  ratings?: ReactNode;
  children?: ReactNode;
}

export function WorkHeader({
  title, originalTitle, backdrop, poster, logo, trailerKey, overview, onBack, tool, facts, ratings, children,
}: WorkHeaderProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [loadedLogo, setLoadedLogo] = useState<string>();

  useEffect(() => {
    if (!heading.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      setCollapsed(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    }, { rootMargin: '-54px 0px 0px' });
    observer.observe(heading.current);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <CinemaArt src={backdrop} fallback={poster} />
      {trailerKey && <TrailerPreview key={trailerKey} videoId={trailerKey} title={title} />}
      <div className="pv-work-nav">
        <button type="button" aria-label="返回" onClick={onBack}><ChevronLeft /></button>
        {collapsed && <span className="truncate">{title}</span>}
        {tool}
      </div>
      <div className="pv-work-head">
        <div className="pv-identity">
          <h1 ref={heading} className="pv-work-title">
            {logo && <img key={logo} src={logo} alt="" onLoad={() => setLoadedLogo(logo)} />}
            <span className={logo && loadedLogo === logo ? 'sr-only' : undefined}>{title}</span>
          </h1>
          {originalTitle && originalTitle !== title && (
            <p className="pv-original">{logo && loadedLogo === logo ? title + ' · ' : ''}{originalTitle}</p>
          )}
          <div className="pv-facts">{facts}</div>
          {ratings && <div className="pv-ratings">{ratings}</div>}
        </div>
        {children || (
          <div className="pv-work-actions" role="status">
            <span><Loader2 className="animate-spin" size={16} />正在加载影片资料</span>
          </div>
        )}
        {overview && (
          <div className="pv-synopsis">
            <p className="pv-overview" data-expanded={expanded || undefined}>{overview}</p>
            {overview.length > 65 && (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? '收起简介' : '展开全部简介'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
