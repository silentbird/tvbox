export function BrandLogo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cb-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1f2330" />
          <stop offset="100%" stopColor="#0b0c10" />
        </linearGradient>
        <linearGradient id="cb-amber" x1="20" y1="14" x2="48" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="52%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
        <linearGradient id="cb-rim" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.65" />
          <stop offset="50%" stopColor="#f59e0b" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#cb-bg)" />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="14.25" stroke="url(#cb-rim)" strokeWidth="1.5" />
      <rect
        x="11"
        y="13"
        width="42"
        height="38"
        rx="9"
        fill="#ffffff"
        fillOpacity="0.04"
        stroke="#fbbf24"
        strokeOpacity="0.22"
        strokeWidth="1.2"
      />
      <path
        d="M25.5 21.8C25.5 19.6 27.9 18.25 29.8 19.4L44.2 28.1C46 29.2 46 31.8 44.2 32.9L29.8 41.6C27.9 42.75 25.5 41.4 25.5 39.2V21.8Z"
        fill="url(#cb-amber)"
      />
      <rect x="22" y="54.5" width="20" height="2.4" rx="1.2" fill="#f59e0b" fillOpacity="0.55" />
    </svg>
  );
}
