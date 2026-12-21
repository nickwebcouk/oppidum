export function BrandMark({ size = 34 }: { size?: number }) {
  return <img className="brand-mark" src="/icons/icon.svg" alt="" width={size} height={size} style={{ width: size, height: size }} />;
}

export function SunArt() {
  return (
    <svg className="today-sun" viewBox="0 0 220 220" aria-hidden="true">
      <circle cx="150" cy="108" r="78" fill="var(--tangerine)" opacity="0.95" />
      <circle cx="150" cy="108" r="56" fill="var(--accent)" />
      <g stroke="var(--accent-deep)" strokeWidth="7" strokeLinecap="round" fill="none">
        <path d="M150 20v16" />
        <path d="M86 42l11 12" />
        <path d="M214 42l-11 12" />
        <path d="M62 108h14" />
        <path d="M224 108h-14" />
      </g>
      <g fill="var(--teal)" opacity="0.9">
        <rect x="82" y="158" width="30" height="30" rx="7" />
        <rect x="118" y="158" width="30" height="30" rx="7" />
        <rect x="154" y="158" width="30" height="30" rx="7" />
      </g>
    </svg>
  );
}
