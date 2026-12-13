import { useEffect, useState } from 'react';

/**
 * The JACo's mark, drawn in one ink colour.
 *
 * When a song has no artwork at all there is nothing to say with initials, so
 * the fallback is the site's own mark instead — monochrome, so it reads as
 * "no picture" rather than as an orange tile competing with real artwork.
 */
function BrandMark({ size }: { size: number }) {
  return (
    <svg
      className="artwork-brand"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="square">
        <path d="M7 9.5h5.5v29H7z" />
        <path d="M7 9.5h9.5M7 38.5h9.5" />
        <path d="M40.5 9.5H35v29h5.5z" />
        <path d="M31.5 9.5h9M31.5 38.5h9" />
        <path d="M18 8.5 30 39.5" />
      </g>
    </svg>
  );
}

/** Artwork image with a deterministic fallback when missing/broken. */
export default function Artwork({
  src,
  title,
  size = 300,
  fluid = false,
  className = '',
}: {
  src: string | null | undefined;
  title: string;
  size?: number;
  /** fill the parent container (parent must have aspect-ratio or fixed height) */
  fluid?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  if (!src || failed) {
    // No picture at all: the JACo's mark, black and white. (An *broken* image
    // still falls back to initials, because there the title is usually known.)
    const bare = !src;
    const markSize = fluid ? 56 : Math.round(size * 0.5);
    const initials = title
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');
    const style: React.CSSProperties = fluid ? { width: '100%', height: '100%' } : { width: size, height: size };
    return (
      <div className={`artwork artwork-fallback${bare ? ' is-bare' : ''} ${className}`.trim()} style={style} aria-hidden="true">
        {bare ? (
          <BrandMark size={markSize} />
        ) : (
          <span style={{ fontSize: fluid ? 64 : Math.round(size * 0.36) }}>{initials || 'JA'}</span>
        )}
      </div>
    );
  }
  if (fluid) {
    return <img className={`artwork ${className}`} src={src} style={{ width: '100%', height: '100%', objectFit: 'cover' }} alt={title} loading="lazy" onError={() => setFailed(true)} />;
  }
  return (
    <img
      className={`artwork ${className}`}
      src={src}
      width={size}
      height={size}
      alt={title}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
