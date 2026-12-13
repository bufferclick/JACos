import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayer } from '../state/PlayerContext';
import { toast } from '../lib/toast';
import { downloadTrack, saveTrackOffline, removeTrackOffline } from '../lib/download';
import UnblockedVersions from './UnblockedVersions';
import { useUnblockCount } from '../hooks/useUnblockCount';
import { navigate } from '../lib/router';
import { hasCachedAudio } from '../lib/audioCache';
import { jacosTrackUrl, trackPageUrl } from '../lib/mirrors';
import { soundcloudPageFor } from '../lib/jacosSongs';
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
  onUnblock,
}: {
  track: SCTrack;
  size?: 'row' | 'bar';
  align?: 'left' | 'right';
  /** open the upload form pre-filled to unblock this exact song */
  onUnblock?: (track: SCTrack) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const { playNext, addToQueue, playQueue, current, speed } = usePlayer();
  const isJacos = !!(track as SCTrack & { jacos?: boolean }).jacos;
  const rawUnblockCount = useUnblockCount(isJacos ? null : track);
  const unblockCount = Number.isFinite(rawUnblockCount) ? rawUnblockCount : 0;
  /** null = dialog closed; otherwise the choice being made */
  const [askSpeed, setAskSpeed] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  /** where the pop goes relative to the dots — see the `.is-down` rule */
  const [drop, setDrop] = useState<'up' | 'down'>('up');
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

  /**
   * Saving to disk. If a non-normal speed is set, ask first: the file can be
   * rendered *at* that speed (pitch included) or saved as it streams. Asking is
   * better than deciding, because "download this track" and "download this sped
   * up version" are different files.
   */
  const save = async () => {
    // A speed other than 1× makes "download" ambiguous, so ask which file.
    if (speed !== 1) {
      setAskSpeed(true);
      return;
    }
    setOpen(false);
    void runSave(1);
  };

  const runSave = async (atSpeed: number) => {
    setAskSpeed(false);
    setOpen(false);
    setSaving(atSpeed === 1 ? 'Starting…' : `Rendering at ${atSpeed}×…`);
    try {
      const result = await downloadTrack(
        track,
        (label) => setSaving(`Fetching via ${label}…`),
        { speed: atSpeed },
      );
      if (result.ok) {
        if (result.speed && result.speed !== 1) {
          toast(
            result.pitch === false
              ? `Saved “${track.title}” at normal speed — this browser could not re-render a ${atSpeed}× file.`
              : `Saved “${track.title}” at ${result.speed}× with the pitch to match.`,
            { ttl: 6000 },
          );
        } else {
          toast(
            result.fromCache
              ? `Saved “${track.title}” from your offline cache.`
              : `Saved “${track.title}” (${Math.round(result.bytes / 1024)} KB).`,
          );
        }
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
    const url = jacosTrackUrl(track);
    try {
      await navigator.clipboard.writeText(url);
      toast('JACo’s link copied.');
    } catch {
      toast(url);
    }
  };

  /** The SoundCloud page for this song, or nothing for one of our own uploads. */
  const soundcloudHref = isJacos
    ? (track as SCTrack & { original_link?: string | null }).original_link ?? null
    : track.permalink_url ?? null;

  const copySoundCloudLink = async () => {
    setOpen(false);
    if (!soundcloudHref) {
      toast('This one is a JACo’s upload — there is no SoundCloud page for it.');
      return;
    }
    try {
      await navigator.clipboard.writeText(soundcloudHref);
      toast('SoundCloud link copied.');
    } catch {
      toast(soundcloudHref);
    }
  };

  const iconSize = size === 'bar' ? 17 : 15;

  return (
    <div className={`track-menu${align === 'left' ? ' is-left' : ''}${drop === 'down' ? ' is-down' : ''}`} ref={rootRef}>
      <button
        type="button"
        className={`track-action${open ? ' is-open' : ''}`}
        aria-label={`More actions for ${track.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={() => {
          if (!open) {
            // A menu tall enough to reach past the top of the window opens
            // downwards instead of upwards, where it used to be clipped (only
            // "Play next" was visible on a scrolled song page).
            // ~420 px is the full menu; if there is not that much room above
            // the dots, open downwards instead.
            const room = rootRef.current?.getBoundingClientRect().top ?? 0;
            setDrop(room < 430 ? 'down' : 'up');
          }
          setOpen((v) => !v);
        }}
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
            Save as {speed !== 1 ? `${speed}× file` : 'MP3'}
          </button>
          <button role="menuitem" onClick={() => void copySoundCloudLink()}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5 4.2A3.6 3.6 0 0 1 8 2.6c1.7 0 3.1 1.1 3.1 2.5 0 .2 0 .3-.1.5.9.2 1.5.9 1.5 1.8 0 1-.9 1.8-2 1.8H5.2C3.9 9.2 3 8.4 3 7.2c0-1 .7-1.8 1.7-2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            Copy SoundCloud link
          </button>
          <button role="menuitem" onClick={() => void copyLink()}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M7 4.5 8.4 3a2.5 2.5 0 0 1 3.5 3.5L10.5 8" strokeLinecap="round"/><path d="M9 11.5 7.6 13A2.5 2.5 0 0 1 4.1 9.5L5.5 8" strokeLinecap="round"/></svg>
            Copy link
          </button>
          {!isJacos && (
            <a role="menuitem" href={trackPageUrl(track)} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6.5 3.5h-3v9h9v-3M9.5 2.5h4v4M13.5 2.5 7.8 8.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
              Open on SoundCloud
            </a>
          )}
          {/* Unblocking is for songs SoundCloud will not serve. One of ours
              already plays, so the whole group is hidden for a JACo's song —
              it was a menu of dead ends. */}
          {!isJacos && (
            <>
          <span className="track-menu-sep" aria-hidden="true" />
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              // the form reads this so the blocked song is already picked
              try {
                sessionStorage.setItem(
                  'jacos:unblock-target',
                  JSON.stringify({
                    id: track.id,
                    title: track.title,
                    artist: track.user?.username ?? '',
                    link: soundcloudPageFor(track),
                    slug: track.permalink ?? null,
                    // the picture the form offers as artwork for the upload
                    artwork: track.artwork_url ?? null,
                  }),
                );
              } catch {
                /* private mode */
              }
              if (onUnblock) onUnblock(track);
              else navigate('/upload?unblock=1');
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3.2" y="7" width="9.6" height="6.6" rx="1.6" />
              <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0" strokeLinecap="round" />
              <path d="M8 10v1.6" strokeLinecap="round" />
            </svg>
            Unblock the song…
          </button>
          <button role="menuitem" onClick={() => { setOpen(false); setVersionsOpen(true); }} disabled={unblockCount === 0}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2.5 5.2h11M2.5 8h11M2.5 10.8h7" strokeLinecap="round" />
            </svg>
            Unblocks{unblockCount > 0 ? ` (${unblockCount})` : ' — none yet'}
          </button>
            </>
          )}
        </div>
      )}

      {versionsOpen &&
        createPortal(
          <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setVersionsOpen(false)}>
            <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="Unblocked versions">
              <div className="modal-body">
                <div className="dl-head">
                  <h2 className="dl-title">Unblocked versions</h2>
                  <button className="icon-btn" onClick={() => setVersionsOpen(false)} aria-label="Close">
                    <svg width="16" height="16" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                  </button>
                </div>
                <p className="dl-copy">“{track.title}” — copies other people uploaded to JACo’s.</p>
                <UnblockedVersions
                  title={track.title}
                  artist={track.user?.username ?? ''}
                  trackId={track.id}
                  onPick={(picked) => {
                    setVersionsOpen(false);
                    playQueue([picked], 0, { type: 'single', id: picked.id, title: picked.title });
                  }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}

      {askSpeed &&
        createPortal(
          <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setAskSpeed(false)}>
            <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="Download at speed">
              <div className="modal-body">
                <div className="dl-back">
                  <div className="dl-head">
                    <h2 className="dl-title">Download “{track.title.slice(0, 40)}”</h2>
                    <span className="dl-speed-pill">{speed}× set</span>
                  </div>
                  <p className="dl-copy">
                    This song plays at <strong>{speed}×</strong>. Download that version, or the untouched recording?
                  </p>
                  <div className="dl-choices">
                    {speed !== 1 && (
                      <button className="dl-choice is-on" onClick={() => void runSave(speed)}>
                        <span>
                          At {speed}×
                          <small>
                            The version you are hearing, at this rate and with the pitch to match, rendered in your
                            browser. Saved as WAV.
                          </small>
                        </span>
                      </button>
                    )}
                    <button className={`dl-choice${speed === 1 ? ' is-on' : ''}`} onClick={() => void runSave(1)}>
                      <span>
                        Original (1×, untouched)
                        <small>The file exactly as it streams — no speed change.</small>
                      </span>
                    </button>
                  </div>
                  <div className="dl-foot">
                    <button className="btn btn-ghost btn-sm" onClick={() => setAskSpeed(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
