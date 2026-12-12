import { useEffect, useState } from 'react';
import { currentUsername } from '../lib/account';
import { getPublicProfile, updateProfile } from '../lib/supabase';
import { toast } from '../lib/toast';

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
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [username]);

  if (!username) {
    return <p className="modal-help">Sign in to edit a public profile.</p>;
  }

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
        Your page is <code>jac-os.pages.dev/{username}</code>. Public by default: it shows your likes,
        playlists, play count and the four tracks you have played most, arranged as the artwork.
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
        <a className="btn btn-ghost btn-sm" href={`/${encodeURIComponent(username)}`}>View profile</a>
      </div>
    </>
  );
}
