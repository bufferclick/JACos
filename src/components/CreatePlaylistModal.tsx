import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import {
  createLocalPlaylist,
  markPlaylistPublic,
  type LocalPlaylist,
} from '../lib/localLibrary';
import {
  checkSlugAvailable,
  publishError,
  publishPublicPlaylist,
  slugProblem,
} from '../lib/publicPlaylists';
import { toast } from '../lib/toast';
import { parseRaw, rawToSCTrack } from '../lib/rawPlaylist';

type SlugState = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'error';

/**
 * Create a playlist. Private (this browser only, the default) or Public
 * (a snapshot published at /playlist/<slug> — anyone with the link can listen;
 * the link follows later edits automatically, and can be made private again
 * from the playlist page).
 *
 * **Dev mode** takes a raw playlist block (from `/playlist/<slug>/raw`, a file,
 * or a chat) and rebuilds it exactly: same tracks, same order. The text holds
 * ids only, so the copy outlives updates and data wipes.
 *
 * Also used in "publish" mode to make an existing local playlist public.
 */
export default function CreatePlaylistModal({
  open,
  onClose,
  onCreated,
  publishOf,
}: {
  open: boolean;
  onClose: () => void;
  /** called with the affected playlist after create/publish */
  onCreated?: (playlist: LocalPlaylist) => void;
  /** when set, the modal only asks for a slug and publishes this playlist */
  publishOf?: LocalPlaylist | null;
}) {
  const isPublish = !!publishOf;
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [slug, setSlug] = useState('');
  const [slugState, setSlugState] = useState<SlugState>('idle');
  const [busy, setBusy] = useState(false);
  const [devMode, setDevMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const publicMode = visibility === 'public' || isPublish;

  useEffect(() => {
    if (!open) return;
    setName(isPublish ? publishOf?.name ?? '' : '');
    setVisibility(isPublish ? 'public' : 'private');
    setSlug('');
    setSlugState('idle');
    setBusy(false);
    setDevMode(false);
    setRawText('');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // debounced availability check
  useEffect(() => {
    if (!open || !publicMode) return;
    const problem = slugProblem(slug);
    if (problem || slug.length === 0) {
      setSlugState(slug.length === 0 ? 'idle' : 'invalid');
      return;
    }
    setSlugState('checking');
    const t = window.setTimeout(() => {
      void checkSlugAvailable(slug).then((r) => setSlugState(r === 'error' ? 'error' : r));
    }, 350);
    return () => window.clearTimeout(t);
  }, [slug, open, publicMode]);

  if (!open) return null;

  const slugReady = slugState === 'available';
  const parsed = devMode && !isPublish ? parseRaw(rawText) : null;
  const parsedCount = parsed?.tracks.length ?? 0;
  const canSubmit = isPublish
    ? slugReady && !busy
    : devMode
      ? !!parsed && (parsed.tracks.length > 0 || !!parsed.name) && !busy && (visibility === 'private' || slugReady)
      : visibility === 'private'
        ? name.trim().length > 0 && !busy
        : name.trim().length > 0 && slugReady && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (isPublish && publishOf) {
        const result = await publishPublicPlaylist({ slug, name: publishOf.name, tracks: publishOf.tracks });
        if (result === 'taken') { setSlugState('taken'); setBusy(false); return; }
        if (result === 'error') {
          toast(publishError() ?? 'Could not publish — try again.');
          setBusy(false);
          return;
        }
        markPlaylistPublic(publishOf.id, result.slug, result.editorKey);
        toast(`Your playlist is live at /playlist/${result.slug}`);
        onCreated?.({ ...publishOf, visibility: 'public', slug: result.slug });
        onClose();
        return;
      }
      // Dev mode: rebuild the pasted playlist (same tracks, same order)
      if (devMode && parsed) {
        const trimmed = (name.trim() || parsed.name || 'Pasted playlist').slice(0, 80);
        const tracks = parsed.tracks.map(rawToSCTrack);
        setBusy(true);
        // Fill in the real titles/durations SoundCloud knows about, and resolve
        // any pasted permalink URLs — always keeping the pasted order.
        const sc = await import('../lib/soundcloud');
        const byUrl = new Map<string, typeof tracks[number]>();
        await Promise.all(
          tracks
            .filter((t) => !t.id && t.permalink_url)
            .map(async (t) => {
              try {
                const target = await sc.resolveUrl(t.permalink_url!);
                if (target.kind === 'track') byUrl.set(t.permalink_url!, target.track);
              } catch {
                /* unreachable link — it stays as the pasted title */
              }
            }),
        );
        const withUrls = tracks.map((t) => (t.permalink_url ? byUrl.get(t.permalink_url) ?? t : t));
        const ids = withUrls.map((t) => t.id).filter((id) => id > 0);
        const hydrated = ids.length ? await sc.getTracksByIds(ids).catch(() => []) : [];
        const byId = new Map(hydrated.map((t) => [t.id, t]));
        const merged = withUrls.map((t) => (t.id ? byId.get(t.id) ?? t : t));
        const pl = createLocalPlaylist(trimmed, { tracks: merged });
        if (!pl) {
          toast('Could not create the playlist (limit reached or storage full).');
          setBusy(false);
          return;
        }
        toast(`Rebuilt “${pl.name}” — ${merged.length} track${merged.length === 1 ? '' : 's'} in the pasted order.`);
        onCreated?.(pl);
        onClose();
        return;
      }

      const trimmed = name.trim();
      if (visibility === 'private') {
        const pl = createLocalPlaylist(trimmed);
        if (!pl) { toast('Could not create the playlist (limit reached or storage full).'); setBusy(false); return; }
        toast(`Created “${pl.name}”.`);
        onCreated?.(pl);
        onClose();
        return;
      }
      const result = await publishPublicPlaylist({ slug, name: trimmed, tracks: [] });
      if (result === 'taken') { setSlugState('taken'); setBusy(false); return; }
      if (result === 'error') {
        toast(publishError() ?? 'Could not publish — try again.');
        setBusy(false);
        return;
      }
      const pl = createLocalPlaylist(trimmed, {
        visibility: 'public',
        slug: result.slug,
        editorKey: result.editorKey,
      });
      if (!pl) { toast('Published, but could not save it locally (storage full).'); setBusy(false); return; }
      toast(`Created “${pl.name}” — live at /playlist/${result.slug}`);
      onCreated?.(pl);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const preview = `/playlist/${slug || 'your-slug'}`;

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal modal-sm nlp" role="dialog" aria-modal="true" aria-label={isPublish ? 'Make playlist public' : 'New playlist'}>
        {/* header: orange mark + title */}
        <div className="nlp-head">
          <span className="nlp-mark" aria-hidden="true">
            {isPublish ? (
              <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="10" cy="10" r="8.2"/><path d="M2.5 10h15M10 1.8a13 13 0 0 1 0 16.4M10 1.8a13 13 0 0 0 0 16.4"/></svg>
            ) : (
              <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="#fff" strokeWidth="1.9" strokeLinecap="round"><path d="M10 4v12M4 10h12"/></svg>
            )}
          </span>
          <div className="nlp-headtext">
            <h2>{isPublish ? 'Make playlist public' : 'New playlist'}</h2>
            <p>{isPublish ? 'Publish a shareable link for this playlist' : 'Choose a name and where it lives'}</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
          </button>
        </div>

        <div className="modal-body nlp-body">
          {!isPublish && (
            <>
              <label className="nlp-label" htmlFor="nlp-name">Name</label>
              <input
                ref={inputRef}
                id="nlp-name"
                className="nlp-input"
                placeholder={devMode ? 'Name from the pasted block, or type one' : 'My mix'}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submit()}
                maxLength={80}
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
              />

              <span className="nlp-label" id="nlp-visibility-label">Who can see it?</span>
              <div className="nlp-choice" role="radiogroup" aria-labelledby="nlp-visibility-label">
                {/* private */}
                <button
                  role="radio"
                  aria-checked={visibility === 'private'}
                  className={`nlp-card${visibility === 'private' ? ' is-on' : ''}`}
                  onClick={() => setVisibility('private')}
                  disabled={busy}
                >
                  <span className="nlp-card-icon" aria-hidden="true">
                    <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="8.5" width="13" height="8" rx="1.8"/><path d="M6.5 8.5V6.4a3.5 3.5 0 0 1 7 0v2.1"/></svg>
                  </span>
                  <span className="nlp-card-text">
                    <span className="nlp-card-title">Private</span>
                    <span className="nlp-card-sub">Only on this device — never uploaded</span>
                  </span>
                  <span className="nlp-check" aria-hidden="true">
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg>
                  </span>
                </button>
                {/* public */}
                <button
                  role="radio"
                  aria-checked={visibility === 'public'}
                  className={`nlp-card${visibility === 'public' ? ' is-on' : ''}`}
                  onClick={() => setVisibility('public')}
                  disabled={busy}
                >
                  <span className="nlp-card-icon" aria-hidden="true">
                    <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="10" cy="10" r="7.6"/><path d="M2.8 10h14.4M10 2.4a11.4 11.4 0 0 1 0 15.2M10 2.4a11.4 11.4 0 0 0 0 15.2"/></svg>
                  </span>
                  <span className="nlp-card-text">
                    <span className="nlp-card-title">Public</span>
                    <span className="nlp-card-sub">Anyone with the link can listen</span>
                  </span>
                  <span className="nlp-check" aria-hidden="true">
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg>
                  </span>
                </button>
              </div>

              <button
                type="button"
                className={`nlp-dev-toggle${devMode ? ' is-on' : ''}`}
                aria-pressed={devMode}
                onClick={() => setDevMode((v) => !v)}
                disabled={busy}
              >
                <span className="nlp-dev-dot" aria-hidden="true" />
                Dev mode — paste raw playlist text
              </button>

              {devMode && (
                <div className="nlp-dev">
                  <p className="nlp-dev-help">
                    Paste the raw block from <code>/playlist/&lt;slug&gt;/raw</code> (or a saved copy of it). The copy is
                    rebuilt exactly — same tracks, same order — and the text never expires, so it still works after an
                    update or a full data wipe.
                  </p>
                  <textarea
                    className="nlp-dev-input"
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder={'# JACoS playlist\nname: Late night\n\n1. el sonata (an interlude for the parasitic) — wifiskeleton — 1:02 — 1876005432'}
                    spellCheck={false}
                    rows={7}
                    disabled={busy}
                  />
                  <p className={`nlp-dev-status${parsed ? ' is-ok' : rawText.trim() ? ' is-bad' : ''}`} aria-live="polite">
                    {rawText.trim().length === 0
                      ? 'Waiting for text…'
                      : parsed
                        ? `Read “${parsed.name || name || 'untitled'}” — ${parsedCount} track${parsedCount === 1 ? '' : 's'}${parsed.id ? ' · local ids recognised' : ''}`
                        : 'Could not read that — expected the raw block, a JSON snapshot, a list of ids, or SoundCloud links.'}
                  </p>
                </div>
              )}

            </>
          )}

          {publicMode && (
            <>
              <label className="nlp-label" htmlFor="nlp-slug">Link</label>
              <div className="slug-field">
                <span className="slug-prefix">/playlist/</span>
                <input
                  ref={isPublish ? inputRef : undefined}
                  id="nlp-slug"
                  className="text-input slug-input"
                  placeholder="your-slug"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
                  onKeyDown={(e) => e.key === 'Enter' && void submit()}
                  maxLength={40}
                  spellCheck={false}
                  autoComplete="off"
                  autoCapitalize="none"
                  disabled={busy}
                />
              </div>
              <div className={`slug-status slug-${slugState}`} aria-live="polite">
                {slugState === 'checking' && 'Checking availability…'}
                {slugState === 'available' && <>Available — <span className="slug-preview">{preview}</span></>}
                {slugState === 'taken' && 'That link is taken.'}
                {slugState === 'invalid' && (slugProblem(slug) ?? 'Slugs: 3–40 chars, lowercase letters, digits, hyphens.')}
                {slugState === 'error' && 'Could not reach the server — check your connection.'}
                {slugState === 'idle' && <>e.g. <span className="slug-preview">/playlist/your-slug</span></>}
              </div>
              <p className="nlp-note">
                The link shows the playlist name and track list only — no account, no password. It updates automatically
                when you edit the playlist, and you can make it private again from the playlist page.
              </p>
            </>
          )}

          <div className="nlp-actions">
            <button className="btn btn-ghost nlp-cancel" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn-orange-solid nlp-submit" onClick={() => void submit()} disabled={!canSubmit}>
              {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
              {isPublish ? 'Publish playlist' : visibility === 'public' ? 'Create public playlist' : 'Create playlist'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
