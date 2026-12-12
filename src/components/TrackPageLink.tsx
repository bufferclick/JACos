import type { ReactNode } from 'react';

/**
 * A track title that navigates to the track's own page instead of playing.
 *
 * It is deliberately a real `<a href>`: middle-click and ⌘-click open a new tab
 * the way they should, the router interceptor handles the plain click, and
 * hovering shows the destination.
 */
export default function TrackPageLink({
  href,
  title,
  className = 'track-title',
  children,
}: {
  href: string;
  title: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      title={`${title} — open track page`}
      onClick={(e) => {
        // Keep this click away from the row's play handler.
        e.stopPropagation();
      }}
    >
      {children ?? title}
    </a>
  );
}
