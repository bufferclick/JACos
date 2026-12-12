import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../state/PlayerContext';
import { toast } from '../lib/toast';
import { downloadTrack, saveTrackOffline, removeTrackOffline } from '../lib/download';
import { hasCachedAudio } from '../lib/audioCache';
import { trackPageUrl } from '../lib/mirrors';
import type { SCTrack } from '../lib/soundcloud';

/**
 * The "…" menu every track gets: play next, add to queue, save as MP3, copy
 * link, open on SoundCloud. Kept in one place so rows, the player bar and any
 * future surface behave identically.
 */
export default function TrackMenu({
  track,
  size = 'row',
  align = 'right',
}: {
  track: SCTrack;
  size?: 'row' | 'bar';
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const { playNext, addToQueue, current } = usePlayer();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void hasCachedAudio(track.id).then((v) => alive && setOffline(v)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [track.id, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const isCurrent = current?.id === track.id;

  const save = async () => {
    setOpen(false);
    setSaving('Starting…');
    try {
      const result = await downloadTrack(track, (label) => setSaving(`Fetching via ${label}…`));
      if (result.ok) {
        toast(
          result.fromCache
            ? `Saved “${track.title}” from your offline cache.`
            : `Saved “${track.title}” (${Math.round(result.bytes / 1024)} KB).`,
        );
      } else {
        toast(result.reason, { ttl: 6000 });
      }
    } finally {
      setSaving(null);
    }
  };

  const toggleOffline = async () => {
    setOpen(false);
    if (offline) {
      await removeTrackOffline(track.id);
      setOffline(false);
      toast(`Removed “${track.title}” from Offline Play.`);
      return;
    }
    setSaving('Saving for offline…');
    try {
      const result = await saveTrackOffline(track, (label) => setSaving(`Saving via ${label}…`));
      if (result.ok) {
        setOffline(true);
        toast(`“${track.title}” is saved for offline play (${Math.round(result.bytes / 1024)} KB).`);
      } else {
        toast(result.reason, { ttl: 7000 });
      }
    } finally {
      setSaving(null);
    }
  };

  const copyLink = async () => {
    setOpen(false);
    const url = trackPageUrl(track);
    try {
      await navigator.clipboard.writeText(url);
      toast('SoundCloud link copied.');
    } catch {
      toast(url);
    }
  };

  const iconSize = size === 'bar' ? 17 : 15;

  return (
    <div className={`track-menu${align === 'left' ? ' is-left' : ''}`} ref={rootRef}>
      <button
        type="button"
        className={`track-action${open ? ' is-open' : ''}`}
        aria-label={`More actions for ${track.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={() => setOpen((v) => !v)}
      >
        {saving ? (
          <span className="track-action-spinner" aria-hidden="true" />
        ) : (
          <svg viewBox="0 0 18 18" width={iconSize} height={iconSize} fill="currentColor" aria-hidden="true">
            <circle cx="4" cy="9" r="1.5" />
            <circle cx="9" cy="9" r="1.5" />
            <circle cx="14" cy="9" r="1.5" />
          </svg>
        )}
      </button>

      {open && (
        <div className="track-menu-pop" role="menu">
          <button role="menuitem" onClick={() => { playNext(track); setOpen(false); }} disabled={isCurrent}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 8h9M8.5 4.5 12 8l-3.5 3.5" strokeLinecap="round" strokeLinejoin="round"/><path d="M14.5 2.5v11" strokeLinecap="round"/></svg>
            Play next
          </button>
          <button role="menuitem" onClick={() => { addToQueue(track); setOpen(false); }}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 4h12M2 8h9M2 12h6" strokeLinecap="round"/><path d="M12.5 9.5v4M10.5 11.5h4" strokeLinecap="round"/></svg>
            Add to queue
          </button>
          <button role="menuitem" onClick={() => void toggleOffline()}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M8 2.2v7.4M4.9 6.5 8 9.6l3.1-3.1" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M3 11.2v1.6c0 .6.5 1.1 1.1 1.1h7.8c.6 0 1.1-.5 1.1-1.1v-1.6" strokeLinecap="round" />
            </svg>
            {offline ? 'Remove from Offline Play' : 'Save to Offline Play'}
          </button>
          <button role="menuitem" onClick={() => void save()}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M8 2v8M4.5 7 8 10.5 11.5 7" strokeLinecap="round" strokeLinejoin="round"/><path d="M2.5 13h11" strokeLinecap="round"/></svg>
            Save as MP3
          </button>
          <button role="menuitem" onClick={() => void copyLink()}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M7 4.5 8.4 3a2.5 2.5 0 0 1 3.5 3.5L10.5 8" strokeLinecap="round"/><path d="M9 11.5 7.6 13A2.5 2.5 0 0 1 4.1 9.5L5.5 8" strokeLinecap="round"/></svg>
            Copy link
          </button>
          <a role="menuitem" href={trackPageUrl(track)} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6.5 3.5h-3v9h9v-3M9.5 2.5h4v4M13.5 2.5 7.8 8.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            Open on SoundCloud
          </a>
        </div>
      )}
    </div>
  );
}
