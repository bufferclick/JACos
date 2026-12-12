import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * One dialog for the whole playlist world: creating, publishing, importing and
 * renaming all ask different questions, but they are the same *kind* of thing —
 * a short form in a sheet that you can dismiss. So they share a shell.
 *
 * Deliberately small: no tabs, no stacked sheets, no scroll-jacking. One column,
 * one primary action, one way out (Escape, the X, or the backdrop).
 */
export default function PlaylistDialog({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  busy = false,
  labelledBy,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  busy?: boolean;
  labelledBy?: string;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (!open) {
      setMounted(false);
      return;
    }
    const id = window.requestAnimationFrame(() => setMounted(true));
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener('keydown', onKey);
      previous?.focus?.({ preventScroll: true });
    };
  }, [open, busy, onClose]);

  if (!open) return null;

  const headingId = labelledBy ?? 'pl-dialog-title';

  return createPortal(
    <div
      className={`pl-scrim${mounted ? ' is-in' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className={`pl-sheet${mounted ? ' is-in' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <header className="pl-sheet-head">
          <div className="pl-sheet-headtext">
            <h2 id={headingId}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="pl-x" onClick={onClose} aria-label="Close" disabled={busy}>
            <svg viewBox="0 0 18 18" width="16" height="16" fill="none" aria-hidden="true">
              <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="pl-sheet-body">{children}</div>

        <footer className="pl-sheet-foot">{footer}</footer>
      </div>
    </div>,
    document.body,
  );
}
