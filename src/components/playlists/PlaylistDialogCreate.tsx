import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createLocalPlaylist, markPlaylistPublic, type LocalPlaylist } from '../../lib/localLibrary';
import {
  checkSlugAvailable,
  publishError,
  publishPublicPlaylist,
  slugProblem,
} from '../../lib/publicPlaylists';
import { parseRaw, rawToSCTrack } from '../../lib/rawPlaylist';
import { toast } from '../../lib/toast';
import PlaylistDialog from './PlaylistDialog';

type SlugCheck = 'idle' | 'checking' | 'free' | 'taken' | 'invalid' | 'error';

type Mode = 'private' | 'public' | 'import';

/**
 * Create a playlist (or publish an existing one, or rebuild one from pasted
 * text). Three questions at most, answered in order: what is it called, who can
 * hear it, and — only when it is public — what is the link.
 *
 * The import tab is the same rebuild path the old dev mode used: pasted text is
 * turned back into tracks in the order they were pasted.
 */
export default function PlaylistDialogCreate({
  open,
  onClose,
  onCreated,
  publishOf,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (playlist: LocalPlaylist) => void;
  /** when set, this playlist is published instead of a new one created */
  publishOf?: LocalPlaylist | null;
}) {
  const publishing = !!publishOf;
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<Mode>('private');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugState, setSlugState] = useState<SlugCheck>('idle');
  const [rawText, setRawText] = useState('');
  const [busy, setBusy] = useState(false);

  // every open starts clean
  useEffect(() => {
    if (!open) return;
    setMode(publishing ? 'public' : 'private');
    setName(publishing ? (publishOf?.name ?? '') : '');
    setSlug('');
    setSlugState('idle');
    setRawText('');
    setBusy(false);
    const t = window.setTimeout(() => nameRef.current?.focus(), 60);
    return () => window.clearTimeout(t);
  }, [open, publishing, publishOf]);

  // link availability, debounced — only while a public link matters
  useEffect(() => {
    if (!open || (mode !== 'public' && !publishing)) return;
    const problem = slugProblem(slug);
    if (!slug) {
      setSlugState('idle');
      return;
    }
    if (problem) {
      setSlugState('invalid');
      return;
    }
    setSlugState('checking');
    let alive = true;
    const t = window.setTimeout(() => {
      void checkSlugAvailable(slug).then((r) => {
        if (!alive) return;
        setSlugState(r === 'error' ? 'error' : r === 'available' ? 'free' : 'taken');
      });
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [open, slug, mode, publishing]);

  const imported = useMemo(() => (mode === 'import' ? parseRaw(rawText) : null), [mode, rawText]);
  const wantsLink = publishing || mode === 'public';
  const linkReady = slugState === 'free';

  const canSubmit = (() => {
    if (busy) return false;
    if (publishing) return linkReady;
    if (mode === 'import') {
      if (!imported) return false;
      const hasSomething = imported.tracks.length > 0 || !!imported.name;
      return hasSomething && (!wantsLink || linkReady);
    }
    if (!name.trim()) return false;
    return mode === 'private' ? true : linkReady;
  })();

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      // 1. Publishing an existing playlist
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
        onCreated?.({ ...publishOf, visibility: 'public', slug: res.slug });
        toast(`Live at /playlist/${res.slug}`);
        onClose();
        return;
      }

      // 2. Rebuilding from pasted text
      if (mode === 'import' && imported) {
        const title = (name.trim() || imported.name || 'Pasted playlist').slice(0, 80);
        const tracks = imported.tracks.map(rawToSCTrack);
        const pl = await makePlaylist(title, tracks);
        if (!pl) return;
        toast(`Rebuilt “${pl.name}” — ${tracks.length} track${tracks.length === 1 ? '' : 's'}.`);
        onCreated?.(pl);
        onClose();
        return;
      }

      // 3. A brand-new playlist
      const title = name.trim();
      const pl = await makePlaylist(title, []);
      if (!pl) return;
      toast(mode === 'public' ? `Created “${pl.name}” — live at /playlist/${pl.slug}` : `Created “${pl.name}”.`);
      onCreated?.(pl);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  /** Create locally, publishing first when a link was asked for. */
  async function makePlaylist(title: string, tracks: LocalPlaylist['tracks']): Promise<LocalPlaylist | null> {
    if (mode === 'public' || publishing) {
      const res = await publishPublicPlaylist({ slug, name: title, tracks });
      if (res === 'taken') {
        setSlugState('taken');
        return null;
      }
      if (res === 'error') {
        toast(publishError() ?? 'Could not publish — try again.');
        return null;
      }
      const pl = createLocalPlaylist(title, {
        tracks,
        visibility: 'public',
        slug: res.slug,
        editorKey: res.editorKey,
      });
      if (!pl) {
        toast('Published, but it could not be saved on this device (storage full).');
        return null;
      }
      return pl;
    }
    const pl = createLocalPlaylist(title, { tracks });
    if (!pl) {
      toast('Could not create the playlist (limit reached or storage full).');
      return null;
    }
    return pl;
  }

  const slugMessage = (() => {
    switch (slugState) {
      case 'checking':
        return 'Checking…';
      case 'free':
        return `Free — /playlist/${slug}`;
      case 'taken':
        return 'That link is taken. Try another.';
      case 'invalid':
        return slugProblem(slug) ?? 'Use 3–40 lowercase letters, digits or hyphens.';
      case 'error':
        return 'Could not reach the server.';
      default:
        return `Your link will be /playlist/${slug || 'name-of-list'}`;
    }
  })();

  return (
    <PlaylistDialog
      open={open}
      busy={busy}
      onClose={onClose}
      title={publishing ? 'Publish this playlist' : 'New playlist'}
      subtitle={publishing ? 'Anyone with the link can listen.' : 'Named, saved, ready for tracks.'}
      labelledBy={`pl-dialog-title-${uid}`}
      footer={
        <>
          <button type="button" className="pl-btn pl-btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="pl-btn pl-btn-primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy && <span className="pl-spinner" aria-hidden="true" />}
            {publishing ? 'Publish' : mode === 'import' ? 'Rebuild' : mode === 'public' ? 'Create public' : 'Create'}
          </button>
        </>
      }
    >
      {!publishing && (
        <label className="pl-field">
          <span className="pl-field-label">Name</span>
          <input
            ref={nameRef}
            className="pl-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
            placeholder={mode === 'import' ? 'Leave empty to use the pasted name' : 'Late night drive'}
            maxLength={80}
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
          />
        </label>
      )}

      {!publishing && (
        <fieldset className="pl-choice">
          <legend className="pl-field-label">Who can hear it?</legend>
          {(
            [
              { key: 'private', title: 'Just me', note: 'Stays on this device' },
              { key: 'public', title: 'Anyone with the link', note: 'Published at /playlist/…' },
              { key: 'import', title: 'Paste a track list', note: 'Rebuild someone else’s list' },
            ] as const
          ).map((option) => (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={mode === option.key}
              className={`pl-option${mode === option.key ? ' is-on' : ''}`}
              onClick={() => setMode(option.key)}
              disabled={busy}
            >
              <span className="pl-option-dot" aria-hidden="true" />
              <span className="pl-option-text">
                <span className="pl-option-title">{option.title}</span>
                <span className="pl-option-note">{option.note}</span>
              </span>
            </button>
          ))}
        </fieldset>
      )}

      {wantsLink && (
        <label className="pl-field">
          <span className="pl-field-label">Link</span>
          <span className="pl-link-field">
            <span className="pl-link-prefix">/playlist/</span>
            <input
              className="pl-input pl-input-link"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
              onKeyDown={(e) => e.key === 'Enter' && void submit()}
              placeholder="late-night"
              maxLength={40}
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              disabled={busy}
            />
          </span>
          <span className={`pl-hint pl-hint-${slugState}`} aria-live="polite">
            {slugMessage}
          </span>
        </label>
      )}

      {!publishing && mode === 'import' && (
        <label className="pl-field">
          <span className="pl-field-label">Pasted text</span>
          <textarea
            className="pl-input pl-textarea"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={'# JACoS playlist\n1. Song title — Artist — 3:12 — 1876005432'}
            rows={6}
            spellCheck={false}
            disabled={busy}
          />
          <span className={`pl-hint${imported ? ' pl-hint-free' : rawText.trim() ? ' pl-hint-invalid' : ''}`}>
            {!rawText.trim()
              ? 'Paste the raw text (or JSON) from any playlist page.'
              : imported
                ? `Read ${imported.tracks.length} track${imported.tracks.length === 1 ? '' : 's'}${imported.name ? ` — “${imported.name}”` : ''}.`
                : 'Nothing readable in there yet.'}
          </span>
        </label>
      )}
    </PlaylistDialog>
  );
}
