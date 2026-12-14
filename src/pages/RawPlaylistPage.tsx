import { useEffect, useState } from 'react';
import { getLocalPlaylist, playlistSlug } from '../lib/localLibrary';
import { getPublicPlaylist } from '../lib/publicPlaylists';
import { getTracksByIds } from '../lib/soundcloud';
import { formatDuration, toJSON, toRaw, scTrackToRaw, type RawTrack } from '../lib/rawPlaylist';
import { navigate } from '../lib/router';
import { toast } from '../lib/toast';

/**
 * `/playlist/<slug>/raw` — the playlist as plain text.
 *
 * This is the answer to "is the page being rebuilt from nothing?": a playlist
 * page is a lookup, and this is the lookup's source. Select it, copy it, paste
 * it into New playlist → Dev mode, and the same tracks come back **in the same
 * order** on any device, after any update, after a full wipe. It holds ids and
 * names only — no expiring stream URLs, no tokens.
 */
export default function RawPlaylistPage({ slug }: { slug: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [name, setName] = useState('');
  const [tracks, setTracks] = useState<RawTrack[]>([]);
  const [format, setFormat] = useState<'text' | 'json'>('text');

  useEffect(() => {
    let alive = true;
    setState('loading');
    (async () => {
      const local = getLocalPlaylist(slug);
      if (local) {
        if (!alive) return;
        setName(local.name);
        setTracks(local.tracks.map(scTrackToRaw));
        setState('ready');
        return;
      }
      const published = await getPublicPlaylist(slug).catch(() => null);
      if (!alive) return;
      if (!published) {
        setState('missing');
        return;
      }
      // fall back to the snapshot rows, then fill gaps from SoundCloud
      let rows: RawTrack[] = published.tracks.map((t) => ({
        id: t.id,
        title: t.title,
        duration: t.duration,
        artist: t.username,
        artwork_url: t.artwork_url,
        permalink_url: t.permalink_url,
      }));
      if (rows.some((r) => !r.title || r.title.startsWith('Track '))) {
        const hydrated = await getTracksByIds(rows.map((r) => r.id)).catch(() => []);
        const byId = new Map(hydrated.map((t) => [t.id, scTrackToRaw(t)]));
        rows = rows.map((r) => byId.get(r.id) ?? r);
      }
      if (!alive) return;
      setName(published.name);
      setTracks(rows);
      setState('ready');
    })();
    return () => {
      alive = false;
    };
  }, [slug]);

  const body = format === 'text' ? toRaw(name, tracks, { slug }) : toJSON(name, tracks, { slug });

  const copy = async () => {
    // Clipboard API needs a secure context and permission; a plain <textarea>
    // selection + execCommand still works everywhere, so try both.
    try {
      await navigator.clipboard.writeText(body);
      toast('Raw playlist copied — paste it into New playlist → Dev mode.');
      return;
    } catch {
      /* fall through */
    }
    const box = document.querySelector<HTMLTextAreaElement>('.raw-box');
    if (box) {
      box.focus();
      box.select();
      box.setSelectionRange(0, body.length);
      try {
        if (document.execCommand('copy')) {
          toast('Raw playlist copied — paste it into New playlist → Dev mode.');
          return;
        }
      } catch {
        /* fall through */
      }
    }
    toast('Select all in the box and copy (Ctrl/⌘ + C) — that text is the playlist.', { ttl: 7000 });
  };

  if (state === 'loading') {
    return (
      <div className="page container raw-page" aria-busy="true">
        <div className="skel" style={{ width: 240, height: 26, marginBottom: 14 }} />
        <div className="skel" style={{ width: '100%', height: 260, borderRadius: 10 }} />
      </div>
    );
  }

  if (state === 'missing') {
    return (
      <div className="page container raw-page">
        <header className="page-head">
          <div>
            <h1 className="page-title">No playlist “{slug}” to export</h1>
            <p className="page-sub">A raw snapshot exists for any playlist that does — on this device or published.</p>
          </div>
        </header>
        <div className="empty-panel">
          <h2>Nothing at /playlist/{slug}</h2>
          <p>Open the playlist first, then come back to its <code>/raw</code> view.</p>
          <a className="btn btn-orange-solid btn-sm" href="/playlists">Your playlists</a>
        </div>
      </div>
    );
  }

  /**
   * The same snapshot as a file. JSON keeps the ids and the order, so Dev mode
   * rebuilds from it exactly like the pasted text — it is just easier to keep.
   */
  const downloadJson = () => {
    const payload = {
      format: 'jacos.playlist',
      version: 1,
      name,
      slug,
      exported_at: new Date().toISOString(),
      track_count: tracks.length,
      tracks: tracks.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        permalink_url: t.permalink_url ?? null,
        duration_ms: t.duration ?? 0,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug || 'playlist'}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`Saved “${name}” as JSON.`);
  };

  const total = tracks.reduce((sum, t) => sum + (t.duration || 0), 0);

  return (
    <div className="page container raw-page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Raw playlist · plain text</p>
          <h1 className="page-title">{name}</h1>
          <p className="page-sub">
            {tracks.length} track{tracks.length === 1 ? '' : 's'} · {formatDuration(total)} · ids and order only, no
            expiring links — this is the whole playlist.
          </p>
        </div>
        <div className="likes-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => setFormat(format === 'text' ? 'json' : 'text')}>
            {format === 'text' ? 'Show JSON' : 'Show text'}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => downloadJson()}>Download JSON</button>
          <button className="btn btn-orange-solid btn-sm" onClick={() => void copy()}>Copy raw</button>
        </div>
      </header>

      <textarea
        className="raw-box"
        readOnly
        value={body}
        spellCheck={false}
        aria-label="Raw playlist text"
        rows={Math.min(30, tracks.length + 8)}
      />

      <div className="raw-actions">
        <button className="btn btn-outline btn-sm" onClick={() => navigate(`/playlist/${encodeURIComponent(slug)}`)}>
          Open the playlist
        </button>
        <button
          className="btn btn-outline btn-sm"
          onClick={() => {
            const p = getLocalPlaylist(slug);
            if (!p) {
              toast('That playlist is not on this device — use Dev mode to paste the raw text instead.');
              return;
            }
            navigate(`/playlist/${encodeURIComponent(playlistSlug(p))}`);
          }}
        >
          Where is this playlist from?
        </button>
      </div>

      <p className="list-note">
        Pasting this into <strong>New playlist → Dev mode</strong> rebuilds an identical copy: same tracks, same order.
        Nothing in it expires, so a copy taken today still rebuilds after a data wipe.
      </p>
    </div>
  );
}
