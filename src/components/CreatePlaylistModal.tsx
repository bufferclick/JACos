import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createLocalPlaylist, hydrateLocalPlaylist, markPlaylistPublic, type LocalPlaylist } from '../lib/localLibrary';
import {
  checkSlugAvailable,
  publishError,
  publishPublicPlaylist,
  slugProblem,
} from '../lib/publicPlaylists';
import { toast } from '../lib/toast';
import { isSignedIn } from '../lib/account';
import { parseRaw, resolveRawTracks } from '../lib/rawPlaylist';
import { resolveUrl } from '../lib/soundcloud';

/**
 * New playlist — a plain, flat list.
 *
 * This deliberately is *not* a card layout, a wizard, or a titled panel: when
 * you press "Create playlist" you get a name box, the choice of who can hear
 * it, and (only if it is public) a link box. Everything is a row, one under the
 * other, so the whole form fits on a phone screen without scrolling and nothing
 * looks like it is waiting for a second tap.
 *
 * Pasting a raw track list still works, as a fourth row — same file format the
 * playlist pages export.
 */
type Visibility = 'private' | 'public' | 'paste';
type SlugState = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'error';

export default function CreatePlaylistModal({
  open,
  onClose,
  onCreated,
  publishOf,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (playlist: LocalPlaylist) => void;
  /** when set, only a link is asked for and this playlist is published */
  publishOf?: LocalPlaylist | null;
}) {
  const publishing = !!publishOf;
  const signedIn = isSignedIn();
  const nameRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [slug, setSlug] = useState('');
  const [slugState, setSlugState] = useState<SlugState>('idle');
  const [rawText, setRawText] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(publishing ? (publishOf?.name ?? '') : '');
    setVisibility(publishing ? 'public' : 'private');
    setSlug('');
    setSlugState('idle');
    setRawText('');
    setBusy(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => nameRef.current?.focus(), 50);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const wantsLink = publishing || visibility === 'public';

  // availability, only while a link matters
  useEffect(() => {
    if (!open || !wantsLink) return;
    if (!slug) {
      setSlugState('idle');
      return;
    }
    const problem = slugProblem(slug);
    if (problem) {
      setSlugState('invalid');
      return;
    }
    setSlugState('checking');
    let alive = true;
    const t = window.setTimeout(() => {
      void checkSlugAvailable(slug).then((r) => {
        if (alive) setSlugState(r === 'error' ? 'error' : r === 'available' ? 'available' : 'taken');
      });
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [open, slug, wantsLink]);

  const parsed = visibility === 'paste' && !publishing ? parseRaw(rawText) : null;

  const canSubmit = (() => {
    if (busy) return false;
    if (publishing) return slugState === 'available';
    if (visibility === 'paste') return !!parsed && (parsed.tracks.length > 0 || !!parsed.name);
    if (!name.trim()) return false;
    return visibility === 'private' || slugState === 'available';
  })();

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (publishing && publishOf) {
        const res = await publishPublicPlaylist({ slug, name: publishOf.name, tracks: publishOf.tracks });
        if (res === 'taken') {
          setSlugState('taken');
          return;
        }
        if (res === 'error') {
          toast(publishError() ?? 'Could not publish — try again.');
          return;
        }
        markPlaylistPublic(publishOf.id, res.slug, res.editorKey);
        toast(`Live at /playlist/${res.slug}`);
        onCreated?.({ ...publishOf, visibility: 'public', slug: res.slug });
        onClose();
        return;
      }

      if (visibility === 'paste' && parsed) {
        const title = (name.trim() || parsed.name || 'Pasted playlist').slice(0, 80);
        // Resolve pasted permalinks first: a list of soundcloud.com links should
        // end up with icons, working artist links and durations, exactly as if
        // each song had been added from a row.
        const resolved = await resolveRawTracks(parsed.tracks, async (url) => {
          const r = await resolveUrl(url).catch(() => null);
          return r && r.kind === 'track' ? r.track : null;
        });
        const pl = createLocalPlaylist(title, { tracks: resolved });
        if (!pl) {
          toast('Could not create it — the playlist limit may have been reached.');
          return;
        }
        // Fill in artwork, artist links and durations in the background so the
        // pasted list behaves exactly like one built by hand.
        void hydrateLocalPlaylist(pl.id);
        toast(`Rebuilt “${pl.name}” — ${pl.tracks.length} track${pl.tracks.length === 1 ? '' : 's'}.`);
        onCreated?.(pl);
        onClose();
        return;
      }

      const title = name.trim();
      if (visibility === 'private') {
        const pl = createLocalPlaylist(title);
        if (!pl) {
          toast('Could not create it — the playlist limit may have been reached.');
          return;
        }
        toast(`Created “${pl.name}”.`);
        onCreated?.(pl);
        onClose();
        return;
      }

      const res = await publishPublicPlaylist({ slug, name: title, tracks: [] });
      if (res === 'taken') {
        setSlugState('taken');
        return;
      }
      if (res === 'error') {
        toast(publishError() ?? 'Could not publish — try again.');
        return;
      }
      const pl = createLocalPlaylist(title, { visibility: 'public', slug: res.slug, editorKey: res.editorKey });
      if (!pl) {
        toast("Published, but it could not be added to this session's library.");
        return;
      }
      toast(`Created “${pl.name}” — live at /playlist/${res.slug}`);
      onCreated?.(pl);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const hint = (() => {
    switch (slugState) {
      case 'checking':
        return 'Checking…';
      case 'available':
        return `Free: /playlist/${slug}`;
      case 'taken':
        return 'Taken — try another.';
      case 'invalid':
        return slugProblem(slug) ?? 'Lowercase letters, digits and hyphens.';
      case 'error':
        return 'Could not reach the server.';
      default:
        return `e.g. /playlist/${slug || 'my-playlist'}`;
    }
  })();

  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal modal-sm cpl" role="dialog" aria-modal="true" aria-label={publishing ? 'Publish playlist' : 'New playlist'}>
        <div className="cpl-head">
          <h2>{publishing ? 'Publish this playlist' : 'New playlist'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>
            <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="cpl-body">
          {!publishing && (
            <div className="cpl-row">
              <label className="cpl-label" htmlFor="cpl-name">Name</label>
              <input
                ref={nameRef}
                id="cpl-name"
                className="text-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submit()}
                placeholder={visibility === 'paste' ? 'Optional — use the pasted name' : 'Playlist name'}
                maxLength={80}
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
              />
            </div>
          )}

          {!publishing && (
            <div className="cpl-row">
              <span className="cpl-label">Who can hear it</span>
              <div className="cpl-choices" role="radiogroup" aria-label="Who can hear it">
                {(
                  [
                    ['private', 'Just me', signedIn ? 'Saved to your account' : 'This session only'],
                    ['public', 'Public', 'Share a link'],
                    ['paste', 'Paste a list', 'Rebuild it'],
                  ] as [Visibility, string, string][]
                ).map(([id, title, note]) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={visibility === id}
                    className={`cpl-choice${visibility === id ? ' is-on' : ''}`}
                    onClick={() => setVisibility(id)}
                    disabled={busy}
                  >
                    <span className="cpl-choice-title">{title}</span>
                    <span className="cpl-choice-note">{note}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {wantsLink && (
            <div className="cpl-row">
              <label className="cpl-label" htmlFor="cpl-slug">Link</label>
              <div className="cpl-link">
                <span aria-hidden="true">/playlist/</span>
                <input
                  id="cpl-slug"
                  className="text-input"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
                  onKeyDown={(e) => e.key === 'Enter' && void submit()}
                  placeholder="my-playlist"
                  maxLength={40}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  disabled={busy}
                />
              </div>
              <p className={`cpl-hint cpl-hint-${slugState}`} aria-live="polite">{hint}</p>
            </div>
          )}

          {visibility === 'paste' && !publishing && (
            <div className="cpl-row">
              <label className="cpl-label" htmlFor="cpl-raw">Pasted tracks</label>
              <textarea
                id="cpl-raw"
                className="text-input cpl-textarea"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={'# JACoS playlist\n1. Song — Artist — 3:12 — 1876005432'}
                rows={5}
                spellCheck={false}
                disabled={busy}
              />
              <p className="cpl-hint" aria-live="polite">
                {!rawText.trim()
                  ? 'Raw text or JSON from any playlist page.'
                  : parsed
                    ? `Read ${parsed.tracks.length} track${parsed.tracks.length === 1 ? '' : 's'}.`
                    : 'Nothing readable in there yet.'}
              </p>
            </div>
          )}
        </div>

        <div className="cpl-foot">
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-orange-solid btn-sm" onClick={() => void submit()} disabled={!canSubmit}>
            {busy && <span className="btn-spinner" aria-hidden="true" />}
            {publishing ? 'Publish' : visibility === 'public' ? 'Create public' : visibility === 'paste' ? 'Rebuild' : 'Create'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
