/**
 * The one place JACos talks to its Supabase project.
 *
 * Two kinds of requests leave this file:
 *  - the publishable (anon) key, for public reads like public playlist links
 *  - the signed-in user's access token, for anything account-scoped
 *
 * Auth is plain GoTrue REST + RPCs — no client library, because JACos ships as
 * a tiny static bundle and `@supabase/supabase-js` is ~120 kB for four calls.
 */

export const SUPABASE_URL = 'https://kxnpxckpgmlzxrotisvo.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_DH5EuZnq-xLg99EmC5l8wg_SFeYWbj3';

const AUTH = `${SUPABASE_URL}/auth/v1`;
const REST = `${SUPABASE_URL}/rest/v1`;
const RPC = `${REST}/rpc`;
const SESSION_KEY = 'jacos_session';

export interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number; // ms
  user: { id: string; email?: string | null; username?: string | null };
}

/* -------------------------------------------------------------------------- */
/* Session storage                                                            */
/* -------------------------------------------------------------------------- */

let session: Session | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function onAuthChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSession(): Session | null {
  return session;
}

export function getAccessToken(): string | null {
  return session?.access_token ?? null;
}

function persist(next: Session | null): void {
  session = next;
  try {
    if (next) localStorage.setItem(`jacos:${SESSION_KEY}`, JSON.stringify(next));
    else localStorage.removeItem(`jacos:${SESSION_KEY}`);
  } catch {
    /* private mode — session lives in memory for this page only */
  }
  emit();
}

export function loadStoredSession(): Session | null {
  try {
    const raw = localStorage.getItem(`jacos:${SESSION_KEY}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (!parsed?.access_token) return null;
    session = parsed;
    return parsed;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Headers                                                                    */
/* -------------------------------------------------------------------------- */

export function authHeaders(): Record<string, string> {
  const token = session?.access_token ?? SUPABASE_KEY;
  return { apikey: SUPABASE_KEY, authorization: `Bearer ${token}` };
}

export const jsonHeaders = (): Record<string, string> => ({
  ...authHeaders(),
  'content-type': 'application/json',
});

/* -------------------------------------------------------------------------- */
/* Auth (GoTrue)                                                              */
/* -------------------------------------------------------------------------- */

function toSession(data: Record<string, unknown>): Session {
  const expiresIn = Number(data.expires_in ?? 3600);
  const user = (data.user ?? {}) as Record<string, unknown>;
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  return {
    access_token: String(data.access_token ?? ''),
    refresh_token: String(data.refresh_token ?? ''),
    expires_at: Date.now() + Math.max(60, expiresIn - 60) * 1000,
    user: {
      id: String(user.id ?? ''),
      email: typeof user.email === 'string' ? user.email : null,
      username: typeof meta.username === 'string' ? meta.username : null,
    },
  };
}

async function authFetch(path: string, body: Record<string, unknown>, token?: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${AUTH}${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { msg: text };
  }
  if (!res.ok) {
    const msg = String(data.error_description ?? data.msg ?? data.message ?? data.error ?? `HTTP ${res.status}`);
    // /signup answers 422 for an existing address; treat it like the words.
    if (res.status === 422 && /already/i.test(msg)) throw new Error('That username is taken.');
    throw new Error(friendlyAuthError(msg));
  }
  return data;
}

function friendlyAuthError(msg: string): string {
  if (/invalid login credentials/i.test(msg)) return 'Wrong username or password.';
  /*
   * The auth layer validates its email field, not our username. A two-character
   * name (``pc``, the hidden `%%xx%%` signup) becomes `pc@users.jacos.local`, and
   * GoTrue answers "Username is too short" — a rule about *its* field that has
   * nothing to do with the account. Signing in used to print it verbatim next to
   * the password box, after it had already worked, which read as nonsense.
   */
  if (/too short|invalid format|should be at least/i.test(msg) && /@users\.jacos\.local/i.test(msg)) {
    return 'That sign-in was rejected by the auth server — check the name and password.';
  }
  if (/too short/i.test(msg)) return 'That password is too short.';
  if (/email not confirmed/i.test(msg)) return 'That account is not confirmed yet — ask the site owner to enable auto-confirm.';
  if (/user already registered|already been registered/i.test(msg)) return 'That username is taken.';
  if (/password.*(6|characters)/i.test(msg)) return 'Passwords need at least 6 characters.';
  if (/rate limit|too many/i.test(msg)) return 'Too many attempts — wait a minute and try again.';
  return msg;
}

/** Usernames are lowercase for addressing; the display name keeps its casing. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Coerce anything into a legal username: `a.b-c!` → `a_b_c`. */
export function sanitizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_{2,}/g, '_')
    .slice(0, 20);
}

/** Letters, digits and `_` only — no dots, dashes, question or exclamation marks. */
const USERNAME_RE = /^[a-z0-9][a-z0-9_]{1,19}$/;

/**
 * A two-character username, but only when asked for in a way nobody stumbles
 * into: `%%hi%%`.
 *
 * The ordinary rule is three to twenty characters. That rule is not written
 * anywhere in the interface; the wrapped form is the only way through it, and it
 * produces the bare two-character name (`hi`, not `%%hi%%`).
 */
export function unwrapShortUsername(raw: string): { username: string; short: boolean } {
  const m = /^%%([a-z0-9_]{2})%%$/i.exec(raw.trim());
  if (m) return { username: m[1].toLowerCase(), short: true };
  return { username: normalizeUsername(raw), short: false };
}

export function usernameProblem(raw: string): string | null {
  const { username: u, short } = unwrapShortUsername(raw);
  if (short) return null;
  if (u.length < 3) return 'That username is too short — try another.';
  if (u.length > 20) return 'Usernames can be at most 20 characters.';
  if (/\s/.test(u)) return 'Usernames can’t contain spaces.';
  if (!USERNAME_RE.test(u)) return 'Use lowercase letters, digits and _ only (no dots, dashes or symbols).';
  return null;
}

export async function signUp(username: string, password: string): Promise<Session | null> {
  // `%%hi%%` is the one way through the three-character rule, and it signs up
  // as plain `hi` — the wrapper never becomes part of the name
  const { username: u } = unwrapShortUsername(username);
  const problem = usernameProblem(username);
  if (problem) throw new Error(problem);
  if (password.length < 6) throw new Error('Passwords need at least 6 characters.');

  // Supabase auth is email-shaped; JACos derives a private, unroutable address.
  const email = `${u}@users.jacos.local`;
  const data = await authFetch('/signup', { email, password, data: { username: u } });

  if (typeof data.access_token === 'string') {
    const next = toSession(data);
    persist(next);
    // Never swallow this: an account without a profile row shows up as "this
    // user does not exist" on its own profile page. If the name turned out to be
    // taken, drop the half-made account rather than leave a ghost behind.
    try {
      await claimUsername(u);
    } catch (err) {
      await signOut().catch(() => undefined);
      throw err;
    }
    return next;
  }

  // No session came back. Either confirmation is on (a project misconfiguration
  // we can name precisely) or the address already exists — and "already exists"
  // is not the same as "someone owns that username": a half-finished signup
  // leaves an auth row with no profile. Try to finish that signup instead of
  // telling the person their own name is taken.
  try {
    const existing = await authFetch('/token?grant_type=password', { email, password });
    if (typeof existing.access_token === 'string') {
      const next = toSession(existing);
      persist(next);
      await claimUsername(u);
      return next;
    }
  } catch {
    /* not their password — fall through to the real explanation */
  }

  // Auto-confirm is off: the account exists but needs an email we never send.
  throw new Error(
    'Account created, but this JACos Supabase project still requires email confirmation. Turn on “Confirm email” → off in Supabase → Authentication, then sign in.',
  );
}

export async function signIn(username: string, password: string): Promise<Session> {
  /*
   * Signing in never applies the username *rules* — only its normalisation.
   *
   * `usernameProblem` is a signup gate (3–20 characters). Running it here meant
   * an existing two-character account (`pc`, or one created with the hidden
   * `%%xx%%` form) authenticated fine and was then told "that username is too
   * short", which threw away the session it had just received. The password
   * decided, so let the password decide.
   */
  const u = unwrapShortUsername(username).username || normalizeUsername(username);
  const email = `${u}@users.jacos.local`;
  const data = await authFetch('/token?grant_type=password', { email, password });
  const next = toSession(data);
  persist(next);
  // Make sure the identity has a profile row. This is idempotent and scoped to
  // the signed-in user, so it can never invent a second identity — and it must
  // not fail the sign-in just because the name predates a rule.
  try {
    await claimUsernameRaw(u);
  } catch {
    /* the session is good; a missing profile row is repaired on the next call */
  }
  return next;
}

export async function signOut(): Promise<void> {
  const token = session?.access_token;
  persist(null);
  if (token) {
    try {
      await fetch(`${AUTH}/logout`, { method: 'POST', headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}` } });
    } catch {
      /* best effort */
    }
  }
}

/** Refresh the access token when it is close to expiring. */
/**
 * Swap the in-memory session for one refreshed from a stored token — how the
 * multi-account switcher changes accounts without asking for a password.
 */
export async function adoptRefreshToken(refreshToken: string): Promise<boolean> {
  if (!refreshToken) return false;
  try {
    const data = await authFetch('/token?grant_type=refresh_token', { refresh_token: refreshToken });
    const next = toSession(data);
    persist(next);
    /*
     * Remember the rotation.
     *
     * A refresh token is single-use: the response above carries a new one, and
     * the one stored for this account is dead from that moment. Without writing
     * the new one back, the *first* switch works and every switch after it fails
     * with "the saved sign-in has expired" — a password in, and then the same
     * message again next time. That is the bug, exactly.
     */
    const who = next.user.username;
    if (who) {
      const { rememberAccount } = await import('./account');
      rememberAccount(who);
    }
    return true;
  } catch {
    return false;
  }
}

/** Refresh unconditionally — for calls that must not use a stale identity. */
export async function forceRefreshSession(expectedUserId?: string): Promise<boolean> {
  const before = session;
  if (!before || (expectedUserId && before.user.id !== expectedUserId)) return false;
  try {
    const data = await authFetch('/token?grant_type=refresh_token', { refresh_token: before.refresh_token });
    // A different account (or a newer refresh) may have replaced this session
    // while the request was in flight. Never overwrite it with the old token;
    // a newer token for the same user is already good enough for the retry.
    if (session !== before) return session?.user.id === before.user.id;
    const next = toSession(data);
    if (next.user.id !== before.user.id) return false;
    persist(next);
    return true;
  } catch {
    // Another concurrent refresh may have rotated the same account's token
    // while this request was refused. Let the caller retry with that token.
    return session !== before && session?.user.id === before.user.id;
  }
}

export async function refreshSession(): Promise<boolean> {
  const before = session;
  if (!before) return false;
  if (before.expires_at > Date.now()) return true;
  try {
    const data = await authFetch('/token?grant_type=refresh_token', { refresh_token: before.refresh_token });
    if (session !== before) return session?.user.id === before.user.id;
    const next = toSession(data);
    if (next.user.id !== before.user.id) return false;
    persist(next);
    return true;
  } catch (err) {
    if (session !== before) return session?.user.id === before.user.id;
    /*
     * Only a *refusal* ends a session.
     *
     * The old code called `persist(null)` on any failure — offline, a timeout, a
     * 5xx during a deploy — so a train tunnel signed you out of an account you
     * were still entitled to. A 4xx from the auth server is the only answer that
     * means "this refresh token is dead"; anything else keeps the session and
     * tries again later.
     */
    const msg = err instanceof Error ? err.message : '';
    const refused = /invalid|expired|revoked|not found|refresh token|unauthori[sz]ed|Wrong|Passwords/i.test(msg);
    if (refused) persist(null);
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Profiles + synced library (RPCs; see supabase/accounts.sql)                */
/* -------------------------------------------------------------------------- */

export interface ProfilePlaylistSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  track_count: number;
  artwork_url: string | null;
}

export interface ProfilePlaylistTrack {
  id: number;
  title: string;
  duration: number;
  artwork_url: string | null;
  permalink_url: string | null;
  permalink: string | null;
  username: string;
  user_permalink: string | null;
}

export interface ProfilePlaylist extends ProfilePlaylistSummary {
  tracks: ProfilePlaylistTrack[];
}

export interface RemoteProfile {
  username: string;
  display_name: string | null;
  bio: string | null;
  is_public: boolean;
  plays: number;
  top_tracks: {
    id: number | string;
    title: string;
    artwork_url: string | null;
    username?: string;
    /** set for a JACo's upload: the page is /<username>/<jacos_slug> */
    jacos_slug?: string | null;
    permalink_url?: string;
    /** play count backing this card's rank */
    plays?: number;
  }[];
  track_count: number;
  playlist_count: number;
  created_at: string;
  /** earned by uploading songs: +1 each, +10 for an accepted unblock */
  fame?: number;
  /** how many people asked to hear this account's next upload */
  hypes?: number;
  /** how many people this account hypes — the other half of the pair */
  hypes_of?: number;
  /** this account runs the site; the badge is the only thing the client uses */
  is_site_owner?: boolean;
  /** a label the owner gave the account, e.g. "Buffer's Personal Account" */
  badge?: string | null;
  /** approved uploads, whether or not the song shelf is hidden */
  upload_count?: number;
  /** legacy: the old separate following count. Hyped is the follow list now. */
  following_count?: number;
  /** total seconds of audio actually played on this account */
  listen_seconds?: number;
  /** the song shelf is hidden from everybody else */
  hide_songs?: boolean;
  /** approved JACo's uploads */
  song_count?: number;
  /** the owner hid these from everybody else; the server already zeroed them */
  hide_plays?: boolean;
  hide_most_played?: boolean;
  hide_likes?: boolean;
  hide_playlists?: boolean;
  hide_fame?: boolean;
  /**
   * The stored preference, sent only to the owner.
   *
   * `hide_*` above is "hidden from *you*", which is false for the owner by
   * design. The two editors need the saved value, or every switch reads as ON
   * after a reload — the bug where a section you switched off came back.
   */
  my_hide_plays?: boolean | null;
  my_hide_most_played?: boolean | null;
  my_hide_likes?: boolean | null;
  my_hide_playlists?: boolean | null;
  my_hide_fame?: boolean | null;
  my_hide_songs?: boolean | null;
  is_banned?: boolean;
  /** the profile's own accent colour, shown only while someone is on /<user> */
  theme?: string | null;
  /** a `#rrggbb` colour when `theme` is `custom` */
  theme_custom?: string | null;
  /** the liked track chosen as the profile picture */
  pfp_track?: {
    id: number | string;
    title: string;
    artwork_url: string | null;
    username?: string | null;
    permalink_url?: string | null;
  } | null;
}

/**
 * Owner-only: wipe JACo's *server* data (profiles, libraries, visits
 * and every other account). The server checks that the caller really is @buffer
 * from the JWT, so this cannot be triggered by anyone else even with the URL.
 */
export async function ownerWipeDatabase(confirm: string): Promise<Record<string, number>> {
  // A wipe is the one call that must not be made with an almost-expired token:
  // the server identifies the owner from the JWT, and a token minted an hour ago
  // in another tab used to come back as "only @buffer can wipe" while @buffer
  // was the one pressing the button.
  if (!session) {
    throw new Error('This tab has no signed-in session, so the server cannot tell who is asking. Sign in as the owner again, then wipe.');
  }
  const fresh = await forceRefreshSession().catch(() => false);
  if (!fresh) {
    throw new Error('Your sign-in expired. Sign in as the owner again, then wipe — nothing was deleted.');
  }
  try {
    return await rpc<Record<string, number>>('jacos_owner_wipe', { p_confirm: confirm });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/only the site owner can wipe|only @buffer can wipe/i.test(msg)) {
      throw new Error(
        `The server did not recognise this session as the site owner (signed in as ${session.user.username || session.user.email || 'unknown'}). ` +
          'Sign out, sign in as @buffer, and wipe again. Nothing was deleted.',
      );
    }
    throw err;
  }
}

/** Exposed for the visit counter; same transport, same auth, same errors. */
export async function visitRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return rpc<T>(name, args);
}

/** Public entry point for the same transport (used by lib/jacosSongs.ts). */
export async function rpcCall<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
  return rpc<T>(name, args);
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  // `keepalive` is a fetch option, not an RPC argument: it lets a beacon
  // outlive the page. Keep the request bound to the identity that started it;
  // an account switch must never retry old data with the next account's token.
  const { keepalive, ...payload } = args as Record<string, unknown> & { keepalive?: boolean };
  const requestUserId = session?.user.id ?? null;
  let res = await fetch(`${RPC}/${name}`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
    ...(keepalive ? { keepalive: true } : {}),
  });
  if (res.status === 401 && requestUserId && session?.user.id === requestUserId) {
    // expired token: refresh once and repeat, instead of reporting the call as
    // "not allowed" when the caller was allowed all along
    const ok = await forceRefreshSession(requestUserId).catch(() => false);
    if (ok && session?.user.id === requestUserId) {
      res = await fetch(`${RPC}/${name}`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(payload),
        ...(keepalive ? { keepalive: true } : {}),
      });
    }
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message: unknown }).message)
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

/** Create/refresh this user's profile row (idempotent). */
/**
 * Create (or repair) this account's profile row.
 *
 * Deliberately *not* best-effort: the profile row is what `/u/<username>` reads
 * and what the username-availability check looks at, so a silently skipped
 * insert produces exactly the bug where a signed-in account "does not exist"
 * and its own name is offered as free. Errors propagate.
 */
export async function claimUsername(username: string): Promise<void> {
  const { username: u, short } = unwrapShortUsername(username);
  // `%%xx%%` is the one way through the three-character rule
  if (!short) {
    const problem = usernameProblem(username);
    if (problem) throw new Error(problem);
  }
  await claimUsernameRaw(u);
}

/**
 * The claim, without the client-side signup rules.
 *
 * Used by sign-in (where the rules are irrelevant — the account already exists)
 * and by the account switcher. The server still enforces the real constraint.
 */
export async function claimUsernameRaw(u: string): Promise<void> {
  await rpc('jacos_claim_username', { p_username: u });
}

/** Kept for older call sites; now the same enforced claim. */
export async function ensureProfile(username: string): Promise<void> {
  if (!session) return;
  await claimUsername(username);
}

export async function getPublicProfile(username: string): Promise<RemoteProfile | null> {
  try {
    return await rpc<RemoteProfile | null>('jacos_public_profile', { p_username: normalizeUsername(username) });
  } catch {
    return null;
  }
}

/** Playlist rows visible on a profile; the server enforces profile privacy. */
export async function getProfilePlaylists(username: string): Promise<ProfilePlaylistSummary[] | null> {
  try {
    const rows = await rpc<ProfilePlaylistSummary[] | null>('jacos_profile_playlists', {
      p_username: normalizeUsername(username),
    });
    return Array.isArray(rows) ? rows : [];
  } catch {
    return null;
  }
}

/** One profile playlist, available only while that profile shares Playlists. */
export async function getProfilePlaylist(username: string, playlistId: string): Promise<ProfilePlaylist | null> {
  try {
    return await rpc<ProfilePlaylist | null>('jacos_profile_playlist', {
      p_username: normalizeUsername(username),
      p_playlist_id: playlistId,
    });
  } catch {
    return null;
  }
}

/**
 * Your own profile, fetched the way a stranger's request fetches it.
 *
 * `/jacos_public_profile` deliberately shows an owner everything (`not v_mine`
 * is false for them), so the privacy switches are invisible from the inside.
 * This asks the server for the visitor's view instead: same switches, forced
 * on, guarded by a key only this account can read.
 */
export async function getPreviewProfile(username: string): Promise<RemoteProfile | null> {
  try {
    const key = await rpc<string | null>('jacos_preview_key', {});
    if (!key) return null;
    return await rpc<RemoteProfile | null>('jacos_preview_profile', {
      p_username: normalizeUsername(username),
      p_key: key,
    });
  } catch {
    return null;
  }
}

/** Save this account's profile accent (see lib/theme.ts). */
export async function setProfileTheme(theme: string, custom?: string | null): Promise<void> {
  await rpc('jacos_set_profile_theme', { p_theme: theme, p_custom: custom ?? null });
  void notifyProfileChange();
}

export async function updateProfile(patch: {
  display_name?: string;
  bio?: string;
  is_public?: boolean;
  /** per-section privacy; omitted means "leave it as it is" */
  hide_plays?: boolean;
  hide_most_played?: boolean;
  hide_likes?: boolean;
  hide_playlists?: boolean;
  hide_fame?: boolean;
  hide_songs?: boolean;
}): Promise<void> {
  await rpc('jacos_update_profile', {
    p_display_name: patch.display_name ?? null,
    p_bio: patch.bio ?? null,
    p_is_public: patch.is_public ?? null,
    p_hide_plays: patch.hide_plays ?? null,
    p_hide_most_played: patch.hide_most_played ?? null,
    p_hide_likes: patch.hide_likes ?? null,
    p_hide_playlists: patch.hide_playlists ?? null,
    p_hide_fame: patch.hide_fame ?? null,
    p_hide_songs: patch.hide_songs ?? null,
  });
  /*
   * Tell the page.
   *
   * The name beside the app's logo was read once, when the menu mounted, so a
   * rename or a new display name left the *old* name at the top right until a
   * full reload — which read as "the save did nothing" while the profile page
   * behind it showed the new name. Every profile-derived surface listens here.
   */
  void notifyProfileChange();
}

/**
 * Tell every profile-derived surface that something changed.
 *
 * Deferred import: publicProfile imports this file. Exported because the
 * settings panel writes a switch and the page behind it has already fetched its
 * payload — without this the page keeps showing the old values until a reload.
 */
export async function notifyProfileChange(): Promise<void> {
  try {
    const { announceProfileChange } = await import('./publicProfile');
    announceProfileChange();
  } catch {
    /* the name simply refreshes on the next navigation */
  }
}

/**
 * Your own row, as the server sees it: the JACo's ID, whether this account is
 * the site owner, and how long until the username can change again.
 */
export interface MeRow {
  username: string;
  display_name: string | null;
  jaco_id: number | null;
  is_site_owner: boolean;
  /** a label the owner gave this account, if any */
  badge?: string | null;
  username_changed_at: string | null;
  can_change_username_in: number;
}

export async function fetchMe(): Promise<MeRow | null> {
  try {
    return await rpc<MeRow | null>('jacos_me', {});
  } catch {
    return null;
  }
}

/**
 * Rename the account. One change every ten minutes, and the old name becomes
 * available to anyone the moment it is released.
 */
export function updateSessionUsername(next: string): void {
  if (!session) return;
  persist({ ...session, user: { ...session.user, username: next } });
}

export async function changeUsername(next: string): Promise<{ username: string; previous: string }> {
  const { username: u } = unwrapShortUsername(next);
  const problem = usernameProblem(next);
  if (problem) throw new Error(problem);
  const res = await rpc<{ ok: boolean; username: string; previous: string }>('jacos_change_username', {
    p_username: u,
  });
  return { username: res.username, previous: res.previous };
}

/** Pull the account's whole library (likes, playlists, plays, top tracks). */
export async function pullLibrary(): Promise<Record<string, unknown> | null> {
  try {
    return await rpc<Record<string, unknown>>('jacos_pull_library', {});
  } catch (error) {
    console.error('[jacos] account library read failed', error);
    return null;
  }
}

/** Persist the in-memory likes/playlists/history, never browser play counts. */
export async function pushLibrary(payload: Record<string, unknown>): Promise<boolean> {
  const accountPayload = {
    likes: Array.isArray(payload.likes) ? payload.likes : [],
    playlists: Array.isArray(payload.playlists) ? payload.playlists : [],
    recent: Array.isArray(payload.recent) ? payload.recent : [],
    ...(Number.isFinite(payload.savedAt) ? { savedAt: payload.savedAt } : {}),
  };
  try {
    await rpc('jacos_save_library', { p_payload: accountPayload });
    return true;
  } catch (error) {
    console.error('[jacos] account library write failed', error);
    return false;
  }
}

/** Import counts only during an explicit guest-to-account or legacy migration. */
export async function importPlayCounts(counts: Record<string, unknown>): Promise<boolean> {
  try {
    await rpc('jacos_import_play_counts', { p_play_counts: counts });
    return true;
  } catch (error) {
    console.error('[jacos] account play-count import failed', error);
    return false;
  }
}

/**
 * Add listened seconds to the account — the number the leaderboard ranks.
 *
 * Called every half minute while audio is actually playing, and once more on
 * pause / tab hide / unload. Failed seconds remain only in the active page's
 * memory and are retried while it stays open; they are never saved locally.
 * Returns the new total (or null when signed out / offline).
 */
export async function addListenTime(seconds: number): Promise<number | null> {
  if (!session || seconds <= 0) return null;
  try {
    const total = await rpc<number>('jacos_add_listen_time', {
      p_seconds: Math.round(seconds),
      p_track_id: null,
      p_track: null,
    });
    return total;
  } catch {
    return null;
  }
}

/** Count one play on the account's public counter. */
export async function recordRemotePlay(track: {
  id: number;
  title: string;
  artwork_url: string | null;
  username?: string;
  permalink_url?: string;
  /** a JACo's upload: the card links to /<username>/<jacos_slug> */
  jacos_slug?: string | null;
}, seconds = 0): Promise<number | null> {
  if (!session) return null;
  try {
    const count = await rpc<number>('jacos_record_play', { p_track: track, p_seconds: Math.round(seconds) });
    return Number.isFinite(count) && count > 0 ? count : null;
  } catch (error) {
    // A failed account write is not cached in localStorage or presented as saved.
    console.error('[jacos] account play write failed', error);
    return null;
  }
}

/**
 * Forget a track's plays from the account. The UI removes it from its
 * in-memory view only after this RPC confirms the account write.
 */
export async function forgetRemotePlay(trackId: number | string): Promise<number | null> {
  if (!session) return null;
  try {
    return await rpc<number>('jacos_forget_play', { p_track_id: String(trackId) });
  } catch {
    return null;
  }
}

/** Wipe the account's recent-history and most-played counters. */
export async function clearRemotePlays(): Promise<boolean> {
  if (!session) return false;
  try {
    await rpc('jacos_clear_plays', {});
    return true;
  } catch (error) {
    console.error('[jacos] account history clear failed', error);
    return false;
  }
}

/**
 * Is this username already taken? Called ~1s after typing stops in the sign-up
 * form, so the answer arrives before the submit button is pressed.
 *
 * `jacos_public_profile` is readable without a session, so this works while
 * signed out. A network failure returns `null` (unknown) rather than a lie.
 */
/**
 * Is this username spoken for?
 *
 * The answer comes from the **profile table**, not from auth — that is the only
 * place a username actually lives. (The old version probed `/auth/v1/signup`
 * with a throwaway password, which both created junk auth rows and answered
 * from an address that may exist without anyone owning the name. That is what
 * made a brand-new name come back "taken".)
 */
export async function usernameTaken(raw: string): Promise<boolean | null> {
  const u = normalizeUsername(raw);
  if (usernameProblem(u)) return null;
  try {
    return await rpc<boolean>('jacos_username_taken', { p_username: u });
  } catch {
    return null;
  }
}
