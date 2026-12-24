import { useEffect, useMemo, useRef, useState } from 'react';
import { jacosProfilePath, useDocumentTitle, navigate } from '../lib/router';
import { getLikedTracks } from '../lib/localLibrary';
import { artwork, getTrackById, searchTracks, type SCTrack } from '../lib/soundcloud';
import { getUnblockRequest } from '../lib/jacosSongs';
import { toast } from '../lib/toast';
import { getSession } from '../lib/supabase';
import { soundcloudPageFor, uploadSong } from '../lib/jacosSongs';
import { SLUG_RE, slugProblem } from '../lib/publicPlaylists';
import { currentUsername } from '../lib/account';

/**
 * Upload a song to JACo's.
 *
 * The file, a title, a slug, a description, and — as the artwork — one of the
 * songs you already liked. Then it goes into @buffer's review queue: approved
 * songs appear on your profile at `/<you>/<slug>` and earn +1 fame — or +10 if
 * the file stands in for a blocked SoundCloud song.
 *
 * SoundCloud ids and JACo's ids share the URL space the same way SoundCloud's
 * own site does: `/soundcloud/<artist>/<track>` vs `/<you>/<song>`.
 */
export default function UploadPage() {
  useDocumentTitle('Upload a song');
  const session = getSession();
  const [file, setFile] = useState<File | null>(null);
  /** set when the form was opened from /request/<id> */
  const [requestId, setRequestId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  /** the song's own address, shown once the upload is accepted */
  const [uploadedHref, setUploadedHref] = useState<string | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [artworkTrack, setArtworkTrack] = useState<SCTrack | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isUnblock, setIsUnblock] = useState(false);
  const [unblockQuery, setUnblockQuery] = useState('');
  const [unblockResults, setUnblockResults] = useState<SCTrack[]>([]);
  const [unblockSearching, setUnblockSearching] = useState(false);
  const [unblockPicks, setUnblockPicks] = useState<SCTrack[]>([]);
  const [durationMs, setDurationMs] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const liked = useMemo(() => getLikedTracks().slice(0, 60), []);

  // Arriving from a blocked track's menu ("Unblock the song…"): start in unblock
  // mode with that song already chosen.
  useEffect(() => {
    type Target = {
      id: number;
      title: string;
      artist: string;
      link?: string;
      slug?: string;
      requestId?: string;
      /** the blocked song's picture, so the upload has one from the start */
      artwork?: string | null;
    };
    let target: Target | null = null;
    try {
      const raw = sessionStorage.getItem('jacos:unblock-target');
      if (raw) target = JSON.parse(raw) as Target;
    } catch {
      target = null;
    }

    /*
     * `/upload?unblock=1&request=<id>` — the request page's own hand-over.
     *
     * It used to go through sessionStorage alone, so a reload lost the request
     * and a denied copy could not be traced back to the ask it answered. The id
     * is in the URL now, and it is written into the upload row so a denied copy
     * reopens exactly that request.
     */
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('request');
    const unblockQuery = params.get('unblock') === '1' || !!fromQuery;
    if (fromQuery) setRequestId(fromQuery);
    if (unblockQuery && !target && fromQuery) {
      // no song carried over: still an unblock, and the request id is enough
      setIsUnblock(true);
      void getUnblockRequest(fromQuery).then(async (req) => {
        if (!req) return;
        setTitle(req.title);
        /*
         * The request stores the blocked song's picture when the asker's client
         * sent one. Old requests (and asks made with `artwork_url: null` on the
         * track) have nothing — the tile was then an empty outlined square. The
         * picture is one id away: ask SoundCloud for the track the request names.
         */
        let art = req.artwork_url ?? null;
        if (!art && req.sc_track_id) {
          art = await getTrackById(req.sc_track_id)
            .then((t) => t?.artwork_url ?? null)
            .catch(() => null);
        }
        setUnblockPicks([
          {
            id: req.sc_track_id ?? 0,
            title: req.title,
            duration: 0,
            artwork_url: art,
            user: { id: 0, username: req.artist ?? '', permalink: req.artist ?? '', permalink_url: '', avatar_url: null },
            unblock_link: req.link ?? req.sc_link ?? undefined,
          } as SCTrack & { unblock_link?: string },
        ]);
      });
      return;
    }

    if (!target) {
      if (unblockQuery) setIsUnblock(true);
      return;
    }
    if (target.requestId) setRequestId(target.requestId);
    setIsUnblock(true);
    setTitle(target.title);
    setUnblockPicks([
      {
        id: target.id,
        title: target.title,
        duration: 0,
        artwork_url: target.artwork ?? null,
        user: { id: 0, username: target.artist, permalink: target.artist, permalink_url: '', avatar_url: null },
        // the exact page being replaced, carried over from the track's menu so
        // the request names it instead of a guessed slug
        unblock_link: target.link,
      } as SCTrack & { unblock_link?: string },
    ]);
    try {
      sessionStorage.removeItem('jacos:unblock-target');
    } catch {
      /* ignore */
    }
  }, []);

  /**
   * An unblock wears the blocked song's own picture unless you say otherwise.
   *
   * The picker defaulted to nothing, so every unblock arrived with a blank
   * square and the reviewer had no idea which song it stood in for. The
   * blocked track's artwork is the sensible default; picking a different one
   * from your likes still wins, and clearing the pick brings the default back.
   */
  const defaultArt = isUnblock ? unblockPicks[0] ?? null : null;
  const effectiveArt = artworkTrack ?? defaultArt;

  // read the duration from the file before it is sent
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.src = url;
    const onMeta = () => {
      if (Number.isFinite(probe.duration)) setDurationMs(Math.round(probe.duration * 1000));
      URL.revokeObjectURL(url);
    };
    probe.addEventListener('loadedmetadata', onMeta);
    return () => {
      probe.removeEventListener('loadedmetadata', onMeta);
      URL.revokeObjectURL(url);
    };
  }, [file]);

  // title → slug, until the person edits the slug themselves
  useEffect(() => {
    if (slugTouched) return;
    setSlug(
      title
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60),
    );
  }, [title, slugTouched]);

  // search SoundCloud for the blocked song(s) this file stands in for
  useEffect(() => {
    if (!isUnblock || unblockQuery.trim().length < 2) {
      setUnblockResults([]);
      return;
    }
    let cancelled = false;
    setUnblockSearching(true);
    const timer = window.setTimeout(() => {
      void searchTracks(unblockQuery.trim())
        .then((result) => {
          if (!cancelled) setUnblockResults(result.items.slice(0, 12));
        })
        .catch(() => {
          if (!cancelled) setUnblockResults([]);
        })
        .finally(() => {
          if (!cancelled) setUnblockSearching(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isUnblock, unblockQuery]);

  if (!session) {
    return (
      <div className="page container">
        <div className="empty-state">
          <h2>Sign in to upload</h2>
          <p>Songs are tied to an account, so your name is on what you upload.</p>
          <button className="btn btn-orange-solid" onClick={() => navigate('/signin')}>
            Sign in
          </button>
        </div>
      </div>
    );
  }

  const slugProblemText = slug.length === 0 ? null : slugProblem(slug);
  const canSubmit =
    !!file && title.trim().length > 0 && SLUG_RE.test(slug) && !slugProblemText && !busy;

  const togglePick = (track: SCTrack) => {
    setUnblockPicks((prev) => {
      if (prev.some((t) => t.id === track.id)) return prev.filter((t) => t.id !== track.id);
      if (prev.length >= 3) {
        toast('Up to three songs per upload.');
        return prev;
      }
      return [...prev, track];
    });
  };

  const submit = async () => {
    if (!file || !canSubmit) return;
    setBusy(true);
    setProgress(0);
    const result = await uploadSong(
      file,
      {
        title,
        slug,
        description,
        artwork_url: effectiveArt?.artwork_url ?? null,
        durationMs,
        requestId,
      },
      // An unblock stands in for a song SoundCloud will not serve. One of
      // JACo's own songs already plays, so linking it as an "unblock" would
      // claim someone else's upload needs a stand-in.
      isUnblock
        ? unblockPicks
            .filter((t) => !(t as SCTrack & { jacos?: boolean }).jacos)
            .map((t) => ({
              sc_track_id: t.id,
              title: t.title,
              artist: t.user?.username ?? '',
              // the exact page this stands in for, so the owner can verify it
              // and the notification can name it without linking there
              link: (t as SCTrack & { unblock_link?: string }).unblock_link ?? soundcloudPageFor(t),
            }))
        : [],
      (fraction) => setProgress(fraction),
    );
    setBusy(false);
    if (!result.ok) {
      toast(result.error);
      return;
    }
    setDone(true);
    setUploadedHref(`/${encodeURIComponent(currentUsername() ?? '')}/${encodeURIComponent(slug)}`);
    toast(
      isUnblock && unblockPicks.length > 0
        ? 'Uploaded — waiting for review. An accepted unblock earns you +10 fame.'
        : 'Uploaded — waiting for review. Accepting it earns you +1 fame.',
    );
  };

  if (done) {
    return (
      <div className="page container narrow">
        <div className="empty-state">
          <h2>Waiting for review</h2>
          <p>
            “{title}” is in @buffer’s queue. Once it is accepted it has its own page at{' '}
            <code>{uploadedHref ?? `/${session.user.username}/${slug}`}</code> — that link then works for anyone, like
            any other song.
          </p>
          <div className="hero-actions">
            {requestId && (
              <a className="btn btn-orange-solid" href={`/request/${encodeURIComponent(requestId)}`}>
                Back to the request
              </a>
            )}
            {uploadedHref && (
              <a className="btn btn-outline" href={uploadedHref}>
                Open its page
              </a>
            )}
            <a className="btn btn-orange-solid" href={jacosProfilePath(session.user.username ?? '', 'songs')}>
              See my songs
            </a>
            <a className="btn btn-outline" href="/">
              Back to Home
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page container narrow upload-page">
      <header className="upload-head">
        <h1>Upload a song</h1>
        <p>
          Your own audio file, on JACo’s. An accepted song earns <strong>+1 fame</strong>; if it stands in for a blocked
          song (an unblock) it earns <strong>+10</strong> instead.
        </p>
      </header>

      {/* ---- file ---- */}
      <label className="upload-label" htmlFor="upload-file">Audio file</label>
      <div
        className={`upload-drop${file ? ' has-file' : ''}`}
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) setFile(dropped);
        }}
      >
        <input
          ref={fileRef}
          id="upload-file"
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        {file ? (
          <>
            <strong>{file.name}</strong>
            <span>{(file.size / 1_048_576).toFixed(1)} MB{durationMs ? ` · ${formatClock(durationMs)}` : ''}</span>
          </>
        ) : (
          <>
            <strong>Choose a file or drop it here</strong>
            <span>mp3, m4a, wav, flac or ogg · up to 50 MB</span>
          </>
        )}
      </div>

      {/* ---- title / slug / description ---- */}
      <label className="upload-label" htmlFor="upload-title">Title</label>
      <input
        id="upload-title"
        className="nlp-input"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={120}
        placeholder="Harvey"
      />

      <label className="upload-label" htmlFor="upload-slug">Link</label>
      <div className="slug-field">
        <span className="slug-prefix">/{session.user.username}/</span>
        <input
          id="upload-slug"
          className="text-input slug-input"
          value={slug}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'));
          }}
          maxLength={60}
          placeholder="harvey"
          spellCheck={false}
        />
      </div>
      <p className={`slug-status${slugProblemText ? ' slug-invalid' : ''}`}>
        {slugProblemText ?? (slug ? `Plays at /${session.user.username}/${slug}` : 'Lowercase letters, digits, hyphens.')}
      </p>

      <label className="upload-label" htmlFor="upload-desc">Description</label>
      <textarea
        id="upload-desc"
        className="nlp-dev-input"
        rows={3}
        maxLength={600}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Where it comes from, who made it, anything worth saying."
      />

      {/* ---- artwork from your likes ---- */}
      <span className="upload-label">Artwork</span>
      {/*
       * A blocked song used to force its own picture onto the upload: the pick
       * was in `unblockPicks`, not in `liked`, so the picker looked empty and
       * whatever the blocked page had won by default. Now its picture is just
       * another tile — chosen if you want it, replaced if you do not.
       */}
      {isUnblock && effectiveArt?.artwork_url && (
        <p className="unblocked-note upload-art-note">
          {artworkTrack
            ? 'Your own pick is the artwork — the blocked song’s picture is still one tap away.'
            : 'The blocked song’s own picture is the artwork. Pick any other song’s if you’d rather.'}
        </p>
      )}
      <button type="button" className="upload-art-pick" onClick={() => setPickerOpen((v) => !v)}>
        {effectiveArt ? (
          <>
            {/*
             * A song with no picture is still the picked song. The old markup
             * always rendered the <img>, so a blocked song without artwork was
             * an empty outlined square next to its own title and nothing said
             * the picture was missing.
             */}
            {effectiveArt.artwork_url ? (
              <img src={artwork(effectiveArt.artwork_url, 't120x120') ?? ''} alt="" />
            ) : (
              <span className="upload-art-empty" aria-hidden="true">♪</span>
            )}
            <span>
              <strong>{effectiveArt.title}</strong>
              <small>
                {[
                  effectiveArt.user?.username,
                  artworkTrack ? null : 'the blocked song',
                  effectiveArt.artwork_url ? null : 'no artwork — pick a song’s below',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </span>
            <span className="upload-art-change">Change</span>
          </>
        ) : (
          <>
            <span className="upload-art-empty" aria-hidden="true">♪</span>
            <span>
              <strong>Pick artwork from your likes</strong>
              <small>No file uploads — choose a song you already liked</small>
            </span>
          </>
        )}
      </button>

      {pickerOpen && (
        <div className="liked-art-picker" role="listbox" aria-label="Artwork choice">
          {isUnblock &&
            unblockPicks
              .filter((p) => p.artwork_url)
              .map((pick) => (
                <button
                  type="button"
                  key={`pick-${pick.id}`}
                  role="option"
                  aria-selected={effectiveArt?.id === pick.id}
                  className={`liked-art-tile is-blocked${effectiveArt?.id === pick.id ? ' is-active' : ''}`}
                  onClick={() => {
                    // the blocked song's own picture IS the default; choosing it
                    // just clears any custom pick rather than pinning it
                    setArtworkTrack(null);
                    setPickerOpen(false);
                  }}
                >
                  <img src={artwork(pick.artwork_url, 't200x200') ?? ''} alt="" />
                  <span>{pick.title}</span>
                  <em className="liked-art-tag">the blocked song</em>
                </button>
              ))}
          {liked.length === 0 && (!isUnblock || !unblockPicks.some((p) => p.artwork_url)) ? (
            <p className="unblocked-note">You have not liked anything yet — like a song first, then come back.</p>
          ) : (
            liked.map((track) => (
              <button
                type="button"
                key={track.id}
                role="option"
                aria-selected={effectiveArt?.id === track.id}
                className={`liked-art-tile${effectiveArt?.id === track.id ? ' is-active' : ''}`}
                onClick={() => {
                  setArtworkTrack(track);
                  setPickerOpen(false);
                }}
              >
                <img src={artwork(track.artwork_url, 't200x200') ?? ''} alt="" />
                <span>{track.title}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* ---- is this an unblock? ---- */}
      <label className="upload-check">
        <input type="checkbox" checked={isUnblock} onChange={(e) => setIsUnblock(e.target.checked)} />
        <span>
          <strong>This is an unblock of a blocked song</strong>
          <small>
            If the song is blocked on SoundCloud, your file plays instead — an accepted unblock earns +10 fame.
          </small>
        </span>
      </label>

      {isUnblock && (
        <div className="unblock-picker">
          <input
            className="nlp-input"
            value={unblockQuery}
            onChange={(e) => setUnblockQuery(e.target.value)}
            placeholder="Search the blocked song — title or artist"
            spellCheck={false}
          />
          {unblockPicks.length > 0 && (
            <div className="unblock-picked">
              {unblockPicks.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  className="unblock-chip"
                  onClick={() => togglePick(track)}
                  title="Remove"
                >
                  {track.title} <span aria-hidden="true">×</span>
                </button>
              ))}
              <span className="unblock-picked-count">{unblockPicks.length}/3</span>
            </div>
          )}
          <div className="unblock-results">
            {unblockSearching && <p className="unblocked-note">Searching…</p>}
            {!unblockSearching && unblockResults.length === 0 && unblockQuery.trim().length >= 2 && (
              <p className="unblocked-note">Nothing found — try the artist name.</p>
            )}
            {unblockResults.map((track) => {
              const picked = unblockPicks.some((t) => t.id === track.id);
              return (
                <div key={track.id} className={`unblock-result${picked ? ' is-picked' : ''}`}>
                  <img src={artwork(track.artwork_url, 't120x120') ?? ''} alt="" />
                  <span className="unblock-result-text">
                    <strong>{track.title}</strong>
                    <small>{track.user?.username}</small>
                  </span>
                  <PreviewButton track={track} />
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => togglePick(track)}>
                    {picked ? 'Remove' : 'Select'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="upload-actions">
        {busy && progress > 0 && progress < 1 && (
          <div className="upload-progress" aria-hidden="true">
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        <button className="btn btn-orange-solid" onClick={() => void submit()} disabled={!canSubmit}>
          {busy ? 'Uploading…' : 'Upload for review'}
        </button>
      </div>
    </div>
  );
}

/** A 15-second listen, so a candidate can be checked before it is chosen. */
function PreviewButton({ track }: { track: SCTrack }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const toggle = async () => {
    if (playing) {
      audioRef.current?.pause();
      setPlaying(false);
      return;
    }
    try {
      const { buildAudioChain } = await import('../lib/mediaSources');
      const chain = await buildAudioChain(track);
      if (chain.length === 0) {
        toast('No preview available for that one.');
        return;
      }
      const url = await chain[0].resolveUrl();
      if (!audioRef.current) audioRef.current = new Audio();
      const el = audioRef.current;
      el.src = url;
      el.currentTime = 0;
      await el.play();
      setPlaying(true);
      window.setTimeout(() => {
        el.pause();
        setPlaying(false);
      }, 15_000);
      el.onended = () => setPlaying(false);
    } catch {
      toast('Could not preview that one.');
    }
  };

  return (
    <button type="button" className="unblocked-play" onClick={() => void toggle()} aria-label={playing ? 'Stop preview' : 'Preview'}>
      {playing ? (
        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
      ) : (
        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10-6.5z" /></svg>
      )}
    </button>
  );
}

function formatClock(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
