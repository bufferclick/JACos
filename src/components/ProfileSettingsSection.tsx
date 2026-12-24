import { useEffect, useState } from 'react';
import { currentUsername } from '../lib/account';
import { jacosProfilePath } from '../lib/router';
import { getPublicProfile, notifyProfileChange, setProfileTheme, updateProfile } from '../lib/supabase';
import { toast } from '../lib/toast';
import { getLikedTracks } from '../lib/localLibrary';
import { artwork } from '../lib/soundcloud';
import { setProfilePfp } from '../lib/jacosSongs';
import { PROFILE_THEMES, applyProfileTheme, isProfileTheme, setOwnTheme, type ProfileTheme } from '../lib/theme';
import DangerZone from './DangerZone';

/**
 * Profile settings — display name, bio and the public/private switch. Same
 * fields the profile page edits inline, surfaced where a settings menu expects
 * to find them.
 */
export default function ProfileSettingsSection() {
  const username = currentUsername();
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pfp, setPfp] = useState<{ title: string; artwork_url: string | null } | null>(null);
  const [pfpOpen, setPfpOpen] = useState(false);
  const [likes, setLikes] = useState<ReturnType<typeof getLikedTracks>>([]);
  const [theme, setTheme] = useState<ProfileTheme>('default');
  const [customHex, setCustomHex] = useState('#7c5cff');
  const [themeBusy, setThemeBusy] = useState(false);
  /**
   * What this profile shows and what it keeps to itself.
   *
   * Written the moment a switch moves — the same rule as the edit panel on the
   * profile itself: a switch that needs a Save button is a switch people forget
   * to press. `hypes` and `hypes_of` are deliberately absent: who you hype and
   * who hypes you is the public record of the site, and it is not offered here
   * because it cannot be hidden.
   */
  const [shows, setShows] = useState({
    plays: true,
    most_played: true,
    likes: true,
    playlists: true,
    fame: true,
    songs: true,
  });

  useEffect(() => {
    let alive = true;
    if (!username) {
      setLoading(false);
      return;
    }
    void getPublicProfile(username)
      .then((profile) => {
        if (!alive) return;
        setDisplayName(profile?.display_name ?? '');
        setBio(profile?.bio ?? '');
        setIsPublic(profile?.is_public ?? true);
        setPfp(profile?.pfp_track ? { title: profile.pfp_track.title, artwork_url: profile.pfp_track.artwork_url } : null);
        /*
         * `hide_*` is the visitor's answer and is always false for the owner, so
         * reading it here made every switch spring back to ON after a reload.
         * `my_hide_*` is the stored preference, sent only to the owner.
         */
        const hidden = (key: 'plays' | 'most_played' | 'likes' | 'playlists' | 'fame' | 'songs') => {
          const stored = profile ? profile[`my_hide_${key}` as keyof typeof profile] : undefined;
          return typeof stored === 'boolean' ? stored : !!(profile ? profile[`hide_${key}` as keyof typeof profile] : false);
        };
        setShows({
          plays: !hidden('plays'),
          most_played: !hidden('most_played'),
          likes: !hidden('likes'),
          playlists: !hidden('playlists'),
          fame: !hidden('fame'),
          songs: !hidden('songs'),
        });
        setTheme(isProfileTheme(profile?.theme) ? profile.theme : 'default');
        if (profile?.theme_custom) setCustomHex(profile.theme_custom);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [username]);

  if (!username) {
    return <p className="modal-help">Sign in to edit a public profile.</p>;
  }

  /**
   * Repaint the whole app with the colour just chosen.
   *
   * A theme is the app's, not the section's: picking one used to save and leave
   * the page looking the same until you navigated, which read as "it did not
   * work". This shows it immediately, everywhere.
   */
  const preview = (theme: ProfileTheme, custom?: string | null) => {
    setOwnTheme(theme, custom);
  };

  /** Save a `#rrggbb` as this account's custom profile colour. */
  const saveCustom = async (hex: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) {
      toast('A custom colour looks like #7c5cff.');
      return;
    }
    setThemeBusy(true);
    try {
      await setProfileTheme('custom', hex.toLowerCase());
      setTheme('custom');
      // the app wears your colour: repaint every page, not just this sheet
      preview('custom', hex.toLowerCase());
      toast('Custom profile colour saved.');
    } catch {
      toast('Could not save the colour.');
    } finally {
      setThemeBusy(false);
    }
  };


  /** Flip one section and write it immediately. */
  const setShowsOne = (key: keyof typeof shows, value: boolean) => {
    setShows((prev) => ({ ...prev, [key]: value }));
    void updateProfile({ [`hide_${key}`]: !value })
      .then(() => {
        toast(value ? `${LABELS[key]} shown.` : `${LABELS[key]} hidden — only you see it.`);
        // the page behind this panel caches its payload: make it refetch
        void notifyProfileChange();
      })
      .catch(() => {
        setShows((prev) => ({ ...prev, [key]: !value }));
        toast('Could not save that. Try again.');
      });
  };

  const LABELS = {
    plays: 'Plays and listening',
    most_played: 'Most played',
    likes: 'Likes',
    playlists: 'Playlists',
    fame: 'Fame',
    songs: 'Songs',
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await updateProfile({
        display_name: displayName.trim().slice(0, 40) || '',
        bio: bio.trim().slice(0, 200) || '',
        is_public: isPublic,
      });
      toast(isPublic ? 'Profile saved — it is public.' : 'Profile saved — only you can see it now.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <p className="modal-help">
        Your page is <code>/{username}</code>. Public by default: it shows your play and listening counts,
        Likes and Playlists counts, your four most-played tracks, and songs you have uploaded. Use the switches
        below to hide any section from visitors.
      </p>

      <label className="field-label" htmlFor="profile-display-name">
        Display name
        <span className="field-hint">optional · up to 40 characters</span>
      </label>
      <input
        id="profile-display-name"
        className="text-input"
        value={displayName}
        onChange={(e) => setDisplayName(e.target.value)}
        placeholder={username}
        maxLength={40}
        disabled={loading}
      />

      <label className="field-label" htmlFor="profile-bio">
        Bio
        <span className="field-hint">{200 - bio.length} left</span>
      </label>
      <textarea
        id="profile-bio"
        className="text-input text-area"
        value={bio}
        onChange={(e) => setBio(e.target.value.slice(0, 200))}
        placeholder="What do you listen to?"
        rows={3}
        maxLength={200}
        disabled={loading}
      />

      {/*
        ---- profile theme ----
        Saves to the account and paints `/u/<you>` only: a visitor sees your
        colours on your page and their own everywhere else.
      */}
      <span className="field-label">Profile theme</span>
      <p className="modal-help">
        The accent colour of your profile page. Visitors see it while they are on
        <code> /{username}</code> — the rest of JACo&rsquo;s stays in their own theme.
      </p>
      <div className="profile-theme-grid" role="group" aria-label="Profile theme">
        {PROFILE_THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`profile-theme-option${theme === t.id ? ' is-active' : ''}`}
            aria-pressed={theme === t.id}
            disabled={themeBusy}
            onClick={() => {
              if (t.id === 'custom') {
                // the wheel decides; picking "Custom" just opens it
                setTheme('custom');
                return;
              }
              setTheme(t.id);
              preview(t.id);
              setThemeBusy(true);
              void setProfileTheme(t.id)
                .then(() => toast(t.id === 'default' ? 'Profile theme reset.' : `Profile theme: ${t.label}.`))
                .catch(() => {
                  setTheme(theme);
                  toast('Could not save the theme.');
                })
                .finally(() => setThemeBusy(false));
            }}
          >
            <span
              className="profile-theme-dot"
              style={{
                background:
                  t.id === 'custom'
                    ? `conic-gradient(#ff5500, #ffd400, #3ec98a, #2fa8ff, #9b6bff, #ff5a7a, #ff5500)`
                    : `linear-gradient(135deg, ${t.swatch}, ${t.deep})`,
              }}
              aria-hidden="true"
            />
            {t.label}
          </button>
        ))}
      </div>

      {theme === 'custom' && (
        <div className="theme-wheel">
          <span className="theme-wheel-preview" style={{ background: customHex }} aria-hidden="true" />
          <label className="theme-wheel-control">
            <span>Pick a colour</span>
            {/*
              A native colour input *is* a colour wheel (it is the OS picker on
              every desktop and mobile browser). The hex box beside it is for
              pasting an exact brand colour, and both apply live.
            */}
            <input
              type="color"
              value={customHex}
              aria-label="Custom profile colour"
              onChange={(e) => {
                setCustomHex(e.target.value);
                // live: the page repaints while you drag, before you save
                applyProfileTheme('custom', e.target.value);
              }}
              onBlur={() => void saveCustom(customHex)}
            />
          </label>
          <input
            className="text-input theme-hex"
            value={customHex}
            maxLength={7}
            spellCheck={false}
            aria-label="Custom colour hex"
            onChange={(e) => {
              setCustomHex(e.target.value);
              applyProfileTheme('custom', e.target.value);
            }}
            onBlur={() => void saveCustom(customHex)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void saveCustom(customHex);
            }}
          />
          <button className="btn btn-orange-solid btn-sm" onClick={() => void saveCustom(customHex)} disabled={themeBusy}>
            Use this colour
          </button>
        </div>
      )}

      {/* ---- profile picture: a song from your likes, no file uploads ---- */}
      <span className="field-label">Profile picture</span>
      <div className="pfp-row">
        <span className="pfp-preview">
          {pfp?.artwork_url ? (
            <img src={artwork(pfp.artwork_url, 't200x200') ?? ''} alt="" />
          ) : (
            <span className="pfp-preview-fallback" aria-hidden="true">♪</span>
          )}
        </span>
        <span className="pfp-meta">
          <strong>{pfp ? pfp.title : 'Your most played, as a grid'}</strong>
          <small>
            {pfp
              ? 'Artwork from a song you liked. Remove it to go back to the most-played grid.'
              : 'Pick a song you have liked and its artwork becomes your picture.'}
          </small>
        </span>
        <span className="pfp-actions">
          <button
            className="btn btn-outline btn-sm"
            onClick={() => {
              setLikes(getLikedTracks());
              setPfpOpen((v) => !v);
            }}
          >
            {pfp ? 'Change' : 'Choose'}
          </button>
          {pfp && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                void setProfilePfp(null).then((ok) => {
                  if (!ok) { toast('Could not remove the picture.'); return; }
                  setPfp(null);
                  toast('Profile picture removed — back to your most-played grid.');
                });
              }}
            >
              Remove
            </button>
          )}
        </span>
      </div>

      {pfpOpen && (
        <div className="pfp-picker-wrap">
          <div className="pfp-picker-head">
            <strong>Pick from your likes</strong>
            <button className="linkish" onClick={() => setPfpOpen(false)}>Close</button>
          </div>
          {likes.length === 0 ? (
            <p className="unblocked-note">Like a song first — your picture is chosen from your likes.</p>
          ) : (
            <div className="liked-art-picker is-fresh" role="listbox" aria-label="Profile picture from your likes">
              {likes.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  role="option"
                  aria-selected={pfp?.title === track.title}
                  className={`liked-art-tile${pfp?.title === track.title ? ' is-active' : ''}`}
                  onClick={() => {
                    void setProfilePfp(track).then((ok) => {
                      if (!ok) { toast('Could not set the picture.'); return; }
                      setPfp({ title: track.title, artwork_url: track.artwork_url });
                      setPfpOpen(false);
                      toast('Profile picture set.');
                    });
                  }}
                >
                  {artwork(track.artwork_url, 't200x200') ? (
                    <img src={artwork(track.artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                  ) : (
                    <span className="liked-art-fallback" aria-hidden="true">♪</span>
                  )}
                  <span>{track.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---- what this profile shows ------------------------------------- */}
      <span className="field-label">What your profile shows</span>
      <p className="modal-help">
        Switch something off and that part of your profile disappears for everyone but you. Nothing is deleted.
        Hypes and Hyped are not on the list on purpose: who hyped you and who you hyped is the public record of
        the site, so it always shows.
      </p>
      <div className="privacy-list">
        {(
          [
            ['plays', 'Plays and listening', 'Your total play count and listening time.'],
            ['most_played', 'Most played', 'The four tracks you played most and their artwork grid.'],
            ['likes', 'Likes', 'The number of tracks you have liked.'],
            ['playlists', 'Playlists', 'The number of playlists you have made. Shared playlist links still work.'],
            ['fame', 'Fame', 'Fame earned from uploads, and its history.'],
            ['songs', 'Songs', 'The songs you have uploaded to JACo’s.'],
          ] as const
        ).map(([key, label, blurb]) => (
          <label key={key} className={`privacy-row is-switch${shows[key] ? ' is-on' : ''}`}>
            <span className="privacy-row-text">
              <strong>{label}</strong>
              <small>{blurb}</small>
            </span>
            <span className="switch privacy-switch">
              <input
                type="checkbox"
                checked={shows[key]}
                disabled={loading}
                onChange={(e) => setShowsOne(key, e.target.checked)}
                aria-label={`${label} visible on your profile`}
              />
              <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
            </span>
          </label>
        ))}
        {/* always on, and said so rather than left as a gap */}
        <div className="privacy-row is-locked" aria-disabled="true">
          <span className="privacy-lock" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="3.4" y="7" width="9.2" height="6.4" rx="1.4" />
              <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" strokeLinecap="round" />
            </svg>
          </span>
          <span>
            <strong>Hypes and Hyped</strong>
            <small>Always public, and there is no switch for them. Hypes is who hyped you; Hyped is who <em>you</em> hyped — it is the follow list, and it is how the site knows who wants to hear what.</small>
          </span>
        </div>
      </div>

      <div className="account-visibility">
        <label className="switch">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} disabled={loading} />
          <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          <span>Public profile</span>
        </label>
      </div>
      <p className="modal-help">
        {isPublic
          ? 'Anyone with the link can see your likes, playlists and top-played artwork.'
          : 'Only you can open the page. Public playlist links you shared keep working.'}
      </p>

      {error && <p className="field-error">{error}</p>}

      <div className="field-row" style={{ marginTop: 10 }}>
        <button className="btn btn-orange-solid btn-sm" onClick={() => void save()} disabled={saving || loading}>
          {saving ? 'Saving…' : 'Save profile'}
        </button>
        <a className="btn btn-ghost btn-sm" href={jacosProfilePath(username)}>View profile</a>
      </div>

      <DangerZone username={username} />
    </>
  );
}
