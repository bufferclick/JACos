-- JACos accounts (v0.2.3)
--
-- Everyone gets a profile at jacos/<username> showing their top 4 most-played
-- tracks, likes and playlists. Auth itself is Supabase Auth (email-shaped
-- accounts derived from the username: <username>@users.jacos.local).
--
-- Apply with:  supabase db push   (or paste into the SQL editor)
-- Re-runnable: every object is CREATE OR REPLACE / IF NOT EXISTS.

/* --------------------------------------- username claim + availability ----- */
--
-- The profile row IS the username. A signup that created an auth user but no
-- profile row used to produce an account whose own page said "no such user" and
-- whose name the availability check offered as free. Both now go through these
-- two functions.

create or replace function public.jacos_claim_username(p_username text)
returns boolean
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_taken boolean;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if p_username !~ '^[a-z0-9][a-z0-9._!?-]{1,23}$' then
    raise exception 'Use lowercase letters, digits and . _ - ? ! only.' using errcode = '22023';
  end if;
  select exists (
    select 1 from public.jacos_profiles
     where username = lower(p_username) and user_id <> v_uid
  ) into v_taken;
  if v_taken then raise exception 'That username is taken.' using errcode = '23505'; end if;

  insert into public.jacos_profiles (user_id, username) values (v_uid, lower(p_username))
  on conflict (user_id) do update set username = lower(p_username), updated_at = now();
  insert into public.jacos_libraries (user_id) values (v_uid) on conflict (user_id) do nothing;
  return true;
end;
$fn$;
grant execute on function public.jacos_claim_username(text) to authenticated;

create or replace function public.jacos_username_taken(p_username text)
returns boolean
language sql stable security definer
set search_path = public
as $fn$
  select exists (select 1 from public.jacos_profiles where username = lower(p_username))
$fn$;
grant execute on function public.jacos_username_taken(text) to anon, authenticated;

/* ------------------------------------------------------------------ tables */

create table if not exists public.jacos_profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  username     text unique not null,
  display_name text,
  bio          text,
  is_public    boolean not null default true,
  hide_plays   boolean not null default false,
  hide_most_played boolean not null default false,
  hide_likes   boolean not null default false,
  hide_playlists boolean not null default false,
  hide_fame    boolean not null default false,
  hide_songs   boolean not null default false,
  plays        bigint not null default 0,
  track_plays  jsonb not null default '{}'::jsonb,   -- { "<trackId>": count }
  top_tracks   jsonb not null default '[]'::jsonb,   -- snapshot cards, max 4
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint jacos_username_shape check (username ~ '^[a-z0-9][a-z0-9._!?-]{1,23}$')
);

alter table public.jacos_profiles add column if not exists hide_plays boolean not null default false;
do $migration$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'jacos_profiles' and column_name = 'hide_most_played'
  ) then
    alter table public.jacos_profiles add column hide_most_played boolean not null default false;
    update public.jacos_profiles set hide_most_played = hide_plays;
  end if;
end;
$migration$;
alter table public.jacos_profiles add column if not exists hide_likes boolean not null default false;
alter table public.jacos_profiles add column if not exists hide_playlists boolean not null default false;
alter table public.jacos_profiles add column if not exists hide_fame boolean not null default false;
alter table public.jacos_profiles add column if not exists hide_songs boolean not null default false;

create table if not exists public.jacos_libraries (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  payload      jsonb not null default '{}'::jsonb,   -- account library and per-track play-count metadata
  updated_at   timestamptz not null default now()
);

create index if not exists jacos_profiles_username_idx on public.jacos_profiles (lower(username));

/* --------------------------------------------------------------------- RLS */

alter table public.jacos_profiles enable row level security;
alter table public.jacos_libraries enable row level security;

drop policy if exists "profiles are public" on public.jacos_profiles;
create policy "profiles are public" on public.jacos_profiles
  for select using (true);

drop policy if exists "own profile insert" on public.jacos_profiles;
create policy "own profile insert" on public.jacos_profiles
  for insert with check (auth.uid() = user_id);

drop policy if exists "own profile update" on public.jacos_profiles;
create policy "own profile update" on public.jacos_profiles
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- A profile is readable by anyone only while it is public; private profiles are
-- still readable by their owner (needed for the owner's own settings screen).
drop policy if exists "libraries stay private" on public.jacos_libraries;
create policy "libraries stay private" on public.jacos_libraries
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

/* --------------------------------------------------------------------- RPCs */

-- Create (or refresh the username of) the caller's profile.
create or replace function public.jacos_ensure_profile(p_username text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;

  insert into public.jacos_profiles (user_id, username)
  values (v_uid, lower(p_username))
  on conflict (user_id) do update
    set username = excluded.username,
        updated_at = now();

  insert into public.jacos_libraries (user_id)
  values (v_uid)
  on conflict (user_id) do nothing;
end;
$$;

-- A public profile: top tracks, counters, and the sizes of the library.
create or replace function public.jacos_public_profile(p_username text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then
    return null;
  end if;

  -- private profiles are invisible to everyone but their owner
  if not v_profile.is_public and auth.uid() is distinct from v_profile.user_id then
    return null;
  end if;

  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;

  return jsonb_build_object(
    'username', v_profile.username,
    'display_name', v_profile.display_name,
    'bio', v_profile.bio,
    'is_public', v_profile.is_public,
    'plays', v_profile.plays,
    'top_tracks', v_profile.top_tracks,
    'track_count', coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0),
    'playlist_count', coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0),
    'created_at', v_profile.created_at
  );
end;
$$;

-- Keep one named-argument signature: older overloads make PostgREST RPC calls ambiguous.
drop function if exists public.jacos_update_profile(text, text, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean);

-- Profile edits (display name, bio, visibility and per-section privacy). Null means "leave as is".
create or replace function public.jacos_update_profile(
  p_display_name text,
  p_bio text,
  p_is_public boolean,
  p_hide_plays boolean,
  p_hide_likes boolean,
  p_hide_playlists boolean,
  p_hide_fame boolean,
  p_hide_songs boolean default null,
  -- Keep the new setting optional so already-open 0.9.6 tabs can still save.
  p_hide_most_played boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.jacos_profiles
     set display_name    = coalesce(p_display_name, display_name),
         bio             = coalesce(p_bio, bio),
         is_public       = coalesce(p_is_public, is_public),
         hide_plays      = coalesce(p_hide_plays, hide_plays),
         hide_most_played = coalesce(p_hide_most_played, hide_most_played),
         hide_likes      = coalesce(p_hide_likes, hide_likes),
         hide_playlists  = coalesce(p_hide_playlists, hide_playlists),
         hide_fame       = coalesce(p_hide_fame, hide_fame),
         hide_songs      = coalesce(p_hide_songs, hide_songs),
         updated_at      = now()
   where user_id = v_uid;
end;
$$;

-- Legacy push definition. The server-authoritative save RPC at the end of this file supersedes it; account-library data is never a persistent browser working copy.
create or replace function public.jacos_push_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;
  insert into public.jacos_libraries (user_id, payload, updated_at)
  values (v_uid, coalesce(p_payload, '{}'::jsonb), now())
  on conflict (user_id) do update
    set payload = excluded.payload,
        updated_at = now();
end;
$$;

create or replace function public.jacos_pull_library()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_payload jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;
  select payload into v_payload from public.jacos_libraries where user_id = v_uid;
  return coalesce(v_payload, '{}'::jsonb);
end;
$$;

-- One finished track: bump the public counter and keep the top-4 grid fresh.
create or replace function public.jacos_record_play(p_track jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_id     text := p_track->>'id';
  v_counts jsonb;
  v_top    jsonb;
  v_card   jsonb;
begin
  if v_uid is null or v_id is null then
    return;
  end if;

  select coalesce(track_plays, '{}'::jsonb), coalesce(top_tracks, '[]'::jsonb)
    into v_counts, v_top
    from public.jacos_profiles
   where user_id = v_uid;

  v_counts := v_counts || jsonb_build_object(
    v_id, coalesce((v_counts->>v_id)::bigint, 0) + 1
  );

  v_card := jsonb_build_object(
    'id',          v_id,
    'title',       p_track->>'title',
    'artwork_url', p_track->>'artwork_url',
    'username',    p_track->>'username',
    'permalink_url', p_track->>'permalink_url',
    'plays',       (v_counts->>v_id)::bigint
  );

  -- replace this track's card, then keep the four most-played cards
  v_top := (
    select coalesce(jsonb_agg(card), '[]'::jsonb)
      from (
        select card
          from (
            select c as card
              from jsonb_array_elements(v_top) c
             where (c->>'id') is distinct from v_id
            union all
            select v_card as card
          ) merged
         order by (card->>'plays')::bigint desc, (card->>'id') asc
         limit 4
      ) top4
  );

  update public.jacos_profiles
     set plays       = plays + 1,
         track_plays = v_counts,
         top_tracks  = v_top,
         updated_at  = now()
   where user_id = v_uid;
end;
$$;

grant execute on function public.jacos_ensure_profile(text) to authenticated;
grant execute on function public.jacos_public_profile(text) to anon, authenticated;
grant execute on function public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.jacos_push_library(jsonb) to authenticated;
grant execute on function public.jacos_pull_library() to authenticated;
grant execute on function public.jacos_record_play(jsonb) to authenticated;

/* ==========================================================================
   0.8.0
   -------------------------------------------------------------------------- */

/*
 * The public profile now carries the two halves of the hype pair — `hypes`
 * (who hyped them) and `hypes_of` (who they hyped) — and the owner flag, so the
 * badge does not depend on a database round trip of its own.
 *
 * The flag is deliberately returned even to a signed-out reader: it says who
 * runs the site, not who is looking, and a private profile should still be
 * recognisable as the owner's.
 */
create or replace function public.jacos_public_profile(p_username text)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes   integer;
  v_hypes_of integer;
  v_mine    boolean;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;
  v_mine := auth.uid() is not distinct from v_profile.user_id;
  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;
  select count(*) into v_hypes from public.jacos_hypes where to_id = v_profile.user_id;
  select count(*) into v_hypes_of from public.jacos_hypes where from_id = v_profile.user_id;

  if v_profile.is_banned and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', true,
      'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', 0, 'hypes_of', 0, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner);
  end if;

  if not v_profile.is_public and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', v_profile.is_banned,
      'pfp_track', v_profile.pfp_track, 'display_name', v_profile.display_name,
      'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', 0, 'hypes_of', 0, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner,
      'hide_plays', true, 'hide_likes', true, 'hide_playlists', true, 'hide_fame', true);
  end if;

  return jsonb_build_object(
    'username', v_profile.username, 'display_name', v_profile.display_name,
    'bio', v_profile.bio, 'is_public', v_profile.is_public, 'is_banned', v_profile.is_banned,
    'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
    'plays', case when v_profile.hide_plays and not v_mine then 0 else v_profile.plays end,
    'top_tracks', case when v_profile.hide_most_played and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
    'track_count', case when v_profile.hide_likes and not v_mine then 0
                        else coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0) end,
    'playlist_count', case when v_profile.hide_playlists and not v_mine then 0
                           else coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0) end,
    'fame', case when v_profile.hide_fame and not v_mine then 0 else v_profile.fame end,
    'hypes', v_hypes, 'hypes_of', v_hypes_of,
    'is_site_owner', v_profile.is_site_owner,
    'song_count', (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved'),
    'created_at', v_profile.created_at,
    'hide_plays', v_profile.hide_plays and not v_mine,
    'hide_most_played', v_profile.hide_most_played and not v_mine,
    'hide_likes', v_profile.hide_likes and not v_mine,
    'hide_playlists', v_profile.hide_playlists and not v_mine,
    'hide_fame', v_profile.hide_fame and not v_mine);
end;
$fn$;
grant execute on function public.jacos_public_profile(text) to anon, authenticated;

/* ==========================================================================
   0.9.0
   -------------------------------------------------------------------------- */

/*
 * The public profile returns the badge, whether the song shelf is hidden, and
 * the raw upload count — and it returns hypes and hypes_of in *every* branch,
 * because those two can never be private.
 */
create or replace function public.jacos_public_profile(p_username text)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes integer;
  v_hypes_of integer;
  v_mine boolean;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;
  v_mine := auth.uid() is not distinct from v_profile.user_id;
  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;
  select count(*) into v_hypes from public.jacos_hypes where to_id = v_profile.user_id;
  select count(*) into v_hypes_of from public.jacos_hypes where from_id = v_profile.user_id;

  if v_profile.is_banned and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', true,
      'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'hide_hypes', false);
  end if;

  if not v_profile.is_public and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', v_profile.is_banned,
      'pfp_track', v_profile.pfp_track, 'display_name', v_profile.display_name,
      'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'hide_plays', true, 'hide_likes', true, 'hide_playlists', true, 'hide_fame', true, 'hide_songs', true,
      'hide_hypes', false);
  end if;

  return jsonb_build_object(
    'username', v_profile.username, 'display_name', v_profile.display_name,
    'bio', v_profile.bio, 'is_public', v_profile.is_public, 'is_banned', v_profile.is_banned,
    'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
    'plays', case when v_profile.hide_plays and not v_mine then 0 else v_profile.plays end,
    'top_tracks', case when v_profile.hide_most_played and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
    'track_count', case when v_profile.hide_likes and not v_mine then 0
                        else coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0) end,
    'playlist_count', case when v_profile.hide_playlists and not v_mine then 0
                           else coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0) end,
    'fame', case when v_profile.hide_fame and not v_mine then 0 else v_profile.fame end,
    'hypes', v_hypes, 'hypes_of', v_hypes_of,
    'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
    'song_count', case when v_profile.hide_songs and not v_mine then 0 else
                    (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved') end,
    'upload_count', (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved'),
    'created_at', v_profile.created_at,
    'hide_plays', v_profile.hide_plays and not v_mine,
    'hide_most_played', v_profile.hide_most_played and not v_mine,
    'hide_likes', v_profile.hide_likes and not v_mine,
    'hide_playlists', v_profile.hide_playlists and not v_mine,
    'hide_fame', v_profile.hide_fame and not v_mine,
    'hide_songs', v_profile.hide_songs and not v_mine,
    'hide_hypes', false);
end;
$fn$;
grant execute on function public.jacos_public_profile(text) to anon, authenticated;

/* `jacos_me()` also reports the badge, so the menu can print it everywhere */
create or replace function public.jacos_me()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select jsonb_build_object(
           'username', p.username, 'display_name', p.display_name,
           'jaco_id', p.jaco_id, 'is_site_owner', p.is_site_owner, 'badge', p.badge,
           'username_changed_at', p.username_changed_at,
           'can_change_username_in', coalesce(greatest(0, ceil(extract(epoch from (
              coalesce(p.username_changed_at, to_timestamp(0)) + interval '10 minutes' - now())))::int, 0)))
    from public.jacos_profiles p where p.user_id = auth.uid()
$fn$;
grant execute on function public.jacos_me() to authenticated;

/* ==========================================================================
   0.9.2
   ========================================================================== */

/*
 * `jacos_update_profile` is normalized near the start of this file to one
 * nine-argument signature. Do not add another overload here: PostgREST named
 * argument calls become ambiguous when old signatures survive.
 */

/* listening time is per account and starts at zero — this reset is the 0.9.2
   baseline, because the old fallback made the first figure meaningless */
update public.jacos_profiles set listen_seconds = 0 where listen_seconds <> 0;

/*
 * Every song this account has played, with the fields needed to open it.
 *
 * `top_tracks` keeps four *thumbnail* cards (title, cover, a link) — enough to
 * draw the artwork grid, not enough to address a JACo's upload, which needs the
 * artist permalink and the slug. Most played therefore guessed, and a JACo's
 * song opened a SoundCloud URL made out of its numeric id. These are the raw
 * stored cards, which carry both.
 */
create or replace function public.jacos_my_track_plays()
returns jsonb language sql stable security definer set search_path = 'public'
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', key,
           'plays', value,
           'title', coalesce(t.card->>'title', 'Untitled'),
           'artwork_url', t.card->>'artwork_url',
           'username', t.card->>'username',
           'permalink_url', t.card->>'permalink_url',
           'jacos_slug', t.card->>'jacos_slug')), '[]'::jsonb)
    from public.jacos_profiles p
    cross join lateral jsonb_each(coalesce(p.track_plays, '{}'::jsonb)) as e(key, value)
    left join lateral (
      select c as card from jsonb_array_elements(coalesce(p.top_tracks, '[]'::jsonb)) c
       where c->>'id' = e.key
       limit 1
    ) t on true
   where p.user_id = auth.uid()
$fn$;
grant execute on function public.jacos_my_track_plays() to authenticated;

/*
 * The leaderboard shows a face where it used to show a letter: the profile
 * picture if one was chosen, otherwise the most-played cover, plus up to four
 * covers so the client can draw the same mosaic a profile does.
 */
create or replace function public.jacos_leaderboard(p_limit integer default 20)
returns jsonb language sql stable security definer set search_path = 'public'
as $fn$
  with people as (
    select p.user_id, p.username, p.display_name, p.plays, p.fame, p.listen_seconds,
           coalesce(p.pfp_track->>'artwork_url', p.top_tracks->0->>'artwork_url') as avatar_url,
           (select coalesce(jsonb_agg(t->>'artwork_url'), '[]'::jsonb)
              from jsonb_array_elements(coalesce(p.top_tracks, '[]'::jsonb)) with ordinality as x(t, n)
             where n <= 4 and (t->>'artwork_url') is not null) as art,
           (select count(*) from public.jacos_hypes h where h.to_id = p.user_id) as hypes
      from public.jacos_profiles p
     where p.is_public and not p.is_banned
  )
  select jsonb_build_object(
    'listening', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url, 'art', art,
               'value', listen_seconds) order by listen_seconds desc, username asc)
             from (select * from people where listen_seconds > 0 order by listen_seconds desc, username asc limit p_limit) x), '[]'::jsonb),
    'plays', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url, 'art', art,
               'value', plays) order by plays desc, username asc)
             from (select * from people where plays > 0 order by plays desc, username asc limit p_limit) y), '[]'::jsonb),
    'fame', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url, 'art', art,
               'value', fame) order by fame desc, username asc)
             from (select * from people where fame > 0 order by fame desc, username asc limit p_limit) z), '[]'::jsonb),
    'hypes', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url, 'art', art,
               'value', hypes) order by hypes desc, username asc)
             from (select * from people where hypes > 0 order by hypes desc, username asc limit p_limit) w), '[]'::jsonb))
$fn$;
grant execute on function public.jacos_leaderboard(integer) to anon, authenticated;

/* ==========================================================================
   0.9.5
   -------------------------------------------------------------------------- */

/*
 * Previewing your own profile as a visitor.
 *
 * Every privacy switch in `jacos_public_profile` keys off `not v_mine`, and that
 * is correct for the page you edit: you must be able to see what you are
 * configuring. It also means the switches are invisible from the inside — turn
 * Likes off and your own page still shows them, which is precisely what a
 * person wanted to check.
 *
 * `/<you>/preview` fetches the same body with that one flag forced, guarded by a
 * per-account key nobody else can read. The key is never sent to a stranger's
 * browser: it is fetched by the owner, used in one RPC, and thrown away.
 */
alter table public.jacos_profiles add column if not exists preview_key uuid not null default gen_random_uuid();

create or replace function public.jacos_preview_profile(p_username text, p_key text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes integer;
  v_hypes_of integer;
  v_owner boolean;
  v_key uuid := nullif(p_key, '')::uuid;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;

  v_owner := v_uid = v_profile.user_id and v_key is not null and v_key = v_profile.preview_key;
  if not v_owner then return null; end if;

  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;
  select count(*) into v_hypes from public.jacos_hypes where to_id = v_profile.user_id;
  select count(*) into v_hypes_of from public.jacos_hypes where from_id = v_profile.user_id;

  if v_profile.is_banned then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', true,
      'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'listen_seconds', 0, 'following_count', v_profile.following_count, 'hide_hypes', false);
  end if;

  if not v_profile.is_public then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', v_profile.is_banned,
      'pfp_track', v_profile.pfp_track, 'display_name', v_profile.display_name,
      'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'listen_seconds', 0, 'following_count', v_profile.following_count,
      'hide_plays', true, 'hide_most_played', true, 'hide_likes', true, 'hide_playlists', true, 'hide_fame', true, 'hide_songs', true,
      'hide_hypes', false);
  end if;

  return jsonb_build_object(
    'username', v_profile.username, 'display_name', v_profile.display_name,
    'bio', v_profile.bio, 'is_public', v_profile.is_public, 'is_banned', v_profile.is_banned,
    'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
    'plays', case when v_profile.hide_plays then 0 else v_profile.plays end,
    'top_tracks', case when v_profile.hide_most_played then '[]'::jsonb else v_profile.top_tracks end,
    'track_count', case when v_profile.hide_likes then 0
                        else coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0) end,
    'playlist_count', case when v_profile.hide_playlists then 0
                           else coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0) end,
    'fame', case when v_profile.hide_fame then 0 else v_profile.fame end,
    'hypes', v_hypes, 'hypes_of', v_hypes_of,
    'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
    'listen_seconds', case when v_profile.hide_plays then 0 else v_profile.listen_seconds end,
    'following_count', v_profile.following_count,
    'song_count', case when v_profile.hide_songs then 0 else
                    (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved') end,
    'upload_count', (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved'),
    'created_at', v_profile.created_at,
    'hide_plays', v_profile.hide_plays,
    'hide_most_played', v_profile.hide_most_played,
    'hide_likes', v_profile.hide_likes,
    'hide_playlists', v_profile.hide_playlists,
    'hide_fame', v_profile.hide_fame,
    'hide_songs', v_profile.hide_songs,
    'hide_hypes', false);
end;
$fn$;
grant execute on function public.jacos_preview_profile(text, text) to authenticated;

/* the key itself: readable only by its owner, which is what makes it a secret */
create or replace function public.jacos_preview_key()
returns text
language sql stable security definer
set search_path = public
as $fn$
  select preview_key::text from public.jacos_profiles where user_id = auth.uid()
$fn$;
grant execute on function public.jacos_preview_key() to authenticated;

/*
 * The owner's own switches, told truthfully.
 *
 * `hide_likes` in this payload is "is Likes hidden from *this caller*", which is
 * right for rendering a page and wrong for the two editors (the profile's
 * inline panel and Settings → Profile): both seed their switches from those
 * flags, so for the owner every switch read as ON after a reload no matter what
 * had been saved. `hide_*` stays the visitor's answer; `my_hide_*` is the stored
 * preference, sent only to the owner.
 */
create or replace function public.jacos_public_profile(p_username text)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes integer;
  v_hypes_of integer;
  v_mine boolean;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;
  v_mine := auth.uid() is not distinct from v_profile.user_id;
  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;
  select count(*) into v_hypes from public.jacos_hypes where to_id = v_profile.user_id;
  select count(*) into v_hypes_of from public.jacos_hypes where from_id = v_profile.user_id;

  if v_profile.is_banned and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', true,
      'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'listen_seconds', 0, 'following_count', v_profile.following_count, 'hide_hypes', false);
  end if;

  if not v_profile.is_public and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', v_profile.is_banned,
      'pfp_track', v_profile.pfp_track, 'display_name', v_profile.display_name,
      'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'hypes_of', v_hypes_of, 'song_count', 0, 'created_at', v_profile.created_at,
      'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
      'listen_seconds', 0, 'following_count', v_profile.following_count,
      'hide_plays', true, 'hide_most_played', true, 'hide_likes', true, 'hide_playlists', true, 'hide_fame', true, 'hide_songs', true,
      'hide_hypes', false);
  end if;

  return jsonb_build_object(
    'username', v_profile.username, 'display_name', v_profile.display_name,
    'bio', v_profile.bio, 'is_public', v_profile.is_public, 'is_banned', v_profile.is_banned,
    'pfp_track', v_profile.pfp_track, 'theme', v_profile.theme, 'theme_custom', v_profile.theme_custom,
    'plays', case when v_profile.hide_plays and not v_mine then 0 else v_profile.plays end,
    'top_tracks', case when v_profile.hide_most_played and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
    'track_count', case when v_profile.hide_likes and not v_mine then 0
                        else coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0) end,
    'playlist_count', case when v_profile.hide_playlists and not v_mine then 0
                           else (select count(*) from jsonb_array_elements(
                             case when jsonb_typeof(v_library.payload->'playlists') = 'array' then v_library.payload->'playlists' else '[]'::jsonb end
                           ) as playlist_rows(p)
                           where v_mine or lower(coalesce(playlist_rows.p->>'visibility', 'private')) = 'public') end,
    'fame', case when v_profile.hide_fame and not v_mine then 0 else v_profile.fame end,
    'hypes', v_hypes, 'hypes_of', v_hypes_of,
    'is_site_owner', v_profile.is_site_owner, 'badge', v_profile.badge,
    'listen_seconds', case when v_profile.hide_plays and not v_mine then 0 else v_profile.listen_seconds end,
    'following_count', v_profile.following_count,
    'song_count', case when v_profile.hide_songs and not v_mine then 0 else
                    (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved') end,
    'upload_count', (select count(*) from public.jacos_uploads u where u.user_id = v_profile.user_id and u.status = 'approved'),
    'created_at', v_profile.created_at,
    'hide_plays', v_profile.hide_plays and not v_mine,
    'hide_most_played', v_profile.hide_most_played and not v_mine,
    'hide_likes', v_profile.hide_likes and not v_mine,
    'hide_playlists', v_profile.hide_playlists and not v_mine,
    'hide_fame', v_profile.hide_fame and not v_mine,
    'hide_songs', v_profile.hide_songs and not v_mine,
    'my_hide_plays', case when v_mine then v_profile.hide_plays else null end,
    'my_hide_most_played', case when v_mine then v_profile.hide_most_played else null end,
    'my_hide_likes', case when v_mine then v_profile.hide_likes else null end,
    'my_hide_playlists', case when v_mine then v_profile.hide_playlists else null end,
    'my_hide_fame', case when v_mine then v_profile.hide_fame else null end,
    'my_hide_songs', case when v_mine then v_profile.hide_songs else null end,
    'hide_hypes', false);
end;
$fn$;
grant execute on function public.jacos_public_profile(text) to anon, authenticated;

-- Atomic, non-destructive library merge. Serializing each account's writes
-- prevents two devices from overwriting one another's additions.
create or replace function public.jacos_merge_library_payload(p_current jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $fn$
declare
  v_current jsonb := case when jsonb_typeof(p_current) = 'object' then p_current else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_likes jsonb;
  v_playlists jsonb;
  v_recent jsonb;
  v_result jsonb;
begin
  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'likes') = 'array' then v_current->'likes' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'likes') = 'array' then v_incoming->'likes' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by is_incoming desc, ord
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_likes
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 500
    ) as unique_likes;

  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'playlists') = 'array' then v_current->'playlists' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'playlists') = 'array' then v_incoming->'playlists' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by
               case
                 when item->>'updatedAt' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'updatedAt')::numeric
                 else 0::numeric
               end desc,
               is_incoming desc,
               ord desc
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_playlists
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 100
    ) as unique_playlists;

  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'recent') = 'array' then v_current->'recent' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'recent') = 'array' then v_incoming->'recent' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by is_incoming desc, ord
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_recent
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 100
    ) as unique_recent;

  v_result := v_current || v_incoming;
  v_result := jsonb_set(v_result, '{likes}', v_likes, true);
  v_result := jsonb_set(v_result, '{playlists}', v_playlists, true);
  v_result := jsonb_set(v_result, '{recent}', v_recent, true);
  return v_result;
end;
$fn$;

revoke all on function public.jacos_merge_library_payload(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.jacos_push_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_current jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;

  select payload into v_current
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  update public.jacos_libraries
     set payload = public.jacos_merge_library_payload(v_current, p_payload),
         updated_at = now()
   where user_id = v_uid;
end;
$fn$;

grant execute on function public.jacos_push_library(jsonb) to authenticated;
notify pgrst, 'reload schema';

-- Account-library durability: keep this block aligned with the atomic merge migration.
-- Merge signed-in library edits while holding the per-account row lock. A
-- client-side pull-then-replace has a lost-update race: two devices can pull
-- the same old snapshot, make unrelated edits, then overwrite each other.
-- Likes, playlists and recent tracks are unioned; per-track play counts use the
-- greater observed count so repeated syncs never manufacture plays.

create or replace function public.jacos_merge_play_count_payload(p_current jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $fn$
declare
  v_current jsonb := case when jsonb_typeof(p_current) = 'object' then p_current else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_result jsonb := '{}'::jsonb;
  v_key text;
  v_old jsonb;
  v_new jsonb;
  v_old_track jsonb;
  v_new_track jsonb;
  v_track jsonb;
  v_old_count bigint;
  v_new_count bigint;
  v_old_at bigint;
  v_new_at bigint;
  v_old_score integer;
  v_new_score integer;
begin
  for v_key in
    select keys.track_id
      from (
        select key as track_id from jsonb_each(v_current)
        union
        select key as track_id from jsonb_each(v_incoming)
      ) as keys
     order by keys.track_id
  loop
    v_old := case when jsonb_typeof(v_current->v_key) = 'object' then v_current->v_key else '{}'::jsonb end;
    v_new := case when jsonb_typeof(v_incoming->v_key) = 'object' then v_incoming->v_key else '{}'::jsonb end;
    v_old_count := case when coalesce(v_old->>'count', '') ~ '^[0-9]+$' then (v_old->>'count')::bigint else 0 end;
    v_new_count := case when coalesce(v_new->>'count', '') ~ '^[0-9]+$' then (v_new->>'count')::bigint else 0 end;
    if greatest(v_old_count, v_new_count) <= 0 then
      continue;
    end if;
    v_old_at := case when coalesce(v_old->>'lastAt', '') ~ '^[0-9]+$' then (v_old->>'lastAt')::bigint else 0 end;
    v_new_at := case when coalesce(v_new->>'lastAt', '') ~ '^[0-9]+$' then (v_new->>'lastAt')::bigint else 0 end;
    v_old_track := case when jsonb_typeof(v_old->'track') = 'object' then v_old->'track' else '{}'::jsonb end;
    v_new_track := case when jsonb_typeof(v_new->'track') = 'object' then v_new->'track' else '{}'::jsonb end;

    v_old_score :=
      (case when nullif(v_old_track->>'title', '') is not null
                  and lower(v_old_track->>'title') <> 'unknown track'
                  and v_old_track->>'title' !~* '^track [0-9]+$' then 2 else 0 end)
      + (case when nullif(v_old_track->>'artwork_url', '') is not null then 1 else 0 end)
      + (case when nullif(v_old_track->>'permalink_url', '') is not null then 1 else 0 end)
      + (case when coalesce(nullif(v_old_track#>>'{user,username}', ''), nullif(v_old_track->>'username', '')) is not null then 1 else 0 end);
    v_new_score :=
      (case when nullif(v_new_track->>'title', '') is not null
                  and lower(v_new_track->>'title') <> 'unknown track'
                  and v_new_track->>'title' !~* '^track [0-9]+$' then 2 else 0 end)
      + (case when nullif(v_new_track->>'artwork_url', '') is not null then 1 else 0 end)
      + (case when nullif(v_new_track->>'permalink_url', '') is not null then 1 else 0 end)
      + (case when coalesce(nullif(v_new_track#>>'{user,username}', ''), nullif(v_new_track->>'username', '')) is not null then 1 else 0 end);

    if v_new_score >= v_old_score then
      v_track := jsonb_strip_nulls(v_old_track) || jsonb_strip_nulls(v_new_track);
    else
      v_track := jsonb_strip_nulls(v_new_track) || jsonb_strip_nulls(v_old_track);
    end if;
    if v_track = '{}'::jsonb then
      v_track := jsonb_build_object(
        'title', 'Unknown track',
        'id', case when v_key ~ '^-?[0-9]+$' then to_jsonb(v_key::bigint) else to_jsonb(v_key) end
      );
    else
      v_track := jsonb_set(
        v_track,
        '{id}',
        case when v_key ~ '^-?[0-9]+$' then to_jsonb(v_key::bigint) else to_jsonb(v_key) end,
        true
      );
    end if;

    v_result := jsonb_set(
      v_result,
      array[v_key],
      jsonb_build_object(
        'count', greatest(v_old_count, v_new_count),
        'lastAt', greatest(v_old_at, v_new_at),
        'track', v_track
      ),
      true
    );
  end loop;
  return v_result;
end;
$fn$;

revoke all on function public.jacos_merge_play_count_payload(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.jacos_merge_library_payload(p_current jsonb, p_incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $fn$
declare
  v_current jsonb := case when jsonb_typeof(p_current) = 'object' then p_current else '{}'::jsonb end;
  v_incoming jsonb := case when jsonb_typeof(p_incoming) = 'object' then p_incoming else '{}'::jsonb end;
  v_likes jsonb;
  v_playlists jsonb;
  v_recent jsonb;
  v_play_counts jsonb;
  v_result jsonb;
begin
  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'likes') = 'array' then v_current->'likes' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'likes') = 'array' then v_incoming->'likes' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by is_incoming desc, ord
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_likes
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 500
    ) as unique_likes;

  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'playlists') = 'array' then v_current->'playlists' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'playlists') = 'array' then v_incoming->'playlists' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by
               case
                 when item->>'updatedAt' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'updatedAt')::numeric
                 else 0::numeric
               end desc,
               is_incoming desc,
               ord desc
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_playlists
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 100
    ) as unique_playlists;

  with candidates as (
    select item, false as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_current->'recent') = 'array' then v_current->'recent' else '[]'::jsonb end
      ) with ordinality as old_rows(item, ord)
    union all
    select item, true as is_incoming, ord
      from jsonb_array_elements(
        case when jsonb_typeof(v_incoming->'recent') = 'array' then v_incoming->'recent' else '[]'::jsonb end
      ) with ordinality as new_rows(item, ord)
  ), ranked as (
    select item, is_incoming, ord,
           row_number() over (
             partition by item->>'id'
             order by is_incoming desc, ord
           ) as rank
      from candidates
     where jsonb_typeof(item) = 'object'
       and nullif(item->>'id', '') is not null
  )
  select coalesce(jsonb_agg(item order by is_incoming desc, ord), '[]'::jsonb)
    into v_recent
    from (
      select item, is_incoming, ord
        from ranked
       where rank = 1
       order by is_incoming desc, ord
       limit 100
    ) as unique_recent;

  v_play_counts := public.jacos_merge_play_count_payload(v_current->'play_counts', v_incoming->'play_counts');
  -- Keep other forward-compatible fields, then replace the synced collections
  -- with their deduplicated merge. Additions from either device are retained.
  v_result := v_current || v_incoming;
  v_result := jsonb_set(v_result, '{likes}', v_likes, true);
  v_result := jsonb_set(v_result, '{playlists}', v_playlists, true);
  v_result := jsonb_set(v_result, '{recent}', v_recent, true);
  v_result := jsonb_set(v_result, '{play_counts}', v_play_counts, true);
  return v_result;
end;
$fn$;

revoke all on function public.jacos_merge_library_payload(jsonb, jsonb) from public, anon, authenticated;

-- Rebuild the profile's public top-four/total from the account's durable
-- per-track table, retaining greater existing counts and all card metadata.
-- This helper is private; only the SECURITY DEFINER account RPCs call it.
create or replace function public.jacos_sync_profile_play_stats(p_user_id uuid, p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_counts jsonb;
  v_old_top jsonb;
  v_top jsonb;
  v_play_counts jsonb := case
    when jsonb_typeof(p_payload->'play_counts') = 'object' then p_payload->'play_counts'
    else '{}'::jsonb
  end;
  v_key text;
  v_entry jsonb;
  v_incoming_count bigint;
  v_current_count bigint;
  v_total bigint;
begin
  select coalesce(track_plays, '{}'::jsonb), coalesce(top_tracks, '[]'::jsonb)
    into v_counts, v_old_top
    from public.jacos_profiles
   where user_id = p_user_id
   for update;
  if not found then return; end if;

  for v_key, v_entry in
    select item.key, item.value from jsonb_each(v_play_counts) as item
  loop
    if jsonb_typeof(v_entry) <> 'object' or coalesce(v_entry->>'count', '') !~ '^[0-9]+$' then
      continue;
    end if;
    v_incoming_count := (v_entry->>'count')::bigint;
    v_current_count := case when coalesce(v_counts->>v_key, '') ~ '^[0-9]+$' then (v_counts->>v_key)::bigint else 0 end;
    if v_incoming_count > v_current_count then
      v_counts := jsonb_set(v_counts, array[v_key], to_jsonb(v_incoming_count), true);
    end if;
  end loop;

  with payload_cards as (
    select p.key as track_id,
           jsonb_strip_nulls(jsonb_build_object(
             'id', coalesce(
               nullif(p.value#>'{track,id}', 'null'::jsonb),
               case when p.key ~ '^-?[0-9]+$' then to_jsonb(p.key::bigint) else to_jsonb(p.key) end
             ),
             'title', coalesce(nullif(p.value#>>'{track,title}', ''), 'Unknown track'),
             'artwork_url', p.value#>'{track,artwork_url}',
             'username', coalesce(nullif(p.value#>>'{track,user,username}', ''), nullif(p.value#>>'{track,username}', '')),
             'permalink_url', p.value#>'{track,permalink_url}',
             'jacos_slug', p.value#>'{track,jacos_slug}',
             'plays', case when coalesce(v_counts->>p.key, '') ~ '^[0-9]+$' then (v_counts->>p.key)::bigint else 0 end
           )) as card
      from jsonb_each(v_play_counts) as p
     where jsonb_typeof(p.value) = 'object'
       and coalesce(p.value->>'count', '') ~ '^[0-9]+$'
       and (p.value->>'count')::bigint > 0
  ), old_cards as (
    select jsonb_set(
             old.card,
             '{plays}',
             to_jsonb(case
               when coalesce(v_counts->>(old.card->>'id'), '') ~ '^[0-9]+$' then (v_counts->>(old.card->>'id'))::bigint
               when coalesce(old.card->>'plays', '') ~ '^[0-9]+$' then (old.card->>'plays')::bigint
               else 0::bigint
             end),
             true
           ) as card
      from jsonb_array_elements(case when jsonb_typeof(v_old_top) = 'array' then v_old_top else '[]'::jsonb end) as old(card)
     where not exists (
       select 1 from payload_cards p where p.card->>'id' = old.card->>'id'
     )
  ), candidates as (
    select card from payload_cards
    union all
    select card from old_cards
  ), ranked as (
    select card,
           row_number() over (
             partition by card->>'id'
             order by case when coalesce(card->>'plays', '') ~ '^[0-9]+$' then (card->>'plays')::bigint else 0 end desc
           ) as rank
      from candidates
     where nullif(card->>'id', '') is not null
  )
  select coalesce(jsonb_agg(card order by (card->>'plays')::bigint desc, card->>'id' asc), '[]'::jsonb)
    into v_top
    from (
      select card
        from ranked
       where rank = 1
       order by (card->>'plays')::bigint desc, card->>'id' asc
       limit 4
    ) as top_four;

  select coalesce(sum(value::bigint), 0)
    into v_total
    from jsonb_each_text(v_counts) as counts(key, value)
   where value ~ '^[0-9]+$';

  update public.jacos_profiles
     set plays = v_total,
         track_plays = v_counts,
         top_tracks = v_top,
         updated_at = now()
   where user_id = p_user_id;
end;
$fn$;
revoke all on function public.jacos_sync_profile_play_stats(uuid, jsonb) from public, anon, authenticated;

-- Legacy profiles already have per-track counts, but the full Most played page
-- used to read only localStorage. Seed those counts into each private account
-- library without replacing any likes, playlists, history or metadata.
create or replace function public.jacos_legacy_play_counts_payload(p_track_plays jsonb, p_top_tracks jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $fn$
  select coalesce(jsonb_object_agg(
    counts.key,
    jsonb_build_object(
      'count', (counts.value #>> '{}')::bigint,
      'lastAt', 0,
      'track', jsonb_strip_nulls(jsonb_build_object(
        'id', to_jsonb(counts.key::bigint),
        'title', coalesce(nullif(cards.card->>'title', ''), 'Unknown track'),
        'artwork_url', cards.card->'artwork_url',
        'duration', 0,
        'permalink_url', cards.card->'permalink_url',
        'user', case
          when coalesce(nullif(cards.card->>'username', ''), nullif(cards.card#>>'{user,username}', '')) is not null
            then jsonb_build_object('username', coalesce(nullif(cards.card->>'username', ''), nullif(cards.card#>>'{user,username}', '')))
          else null
        end,
        'jacos_slug', cards.card->'jacos_slug',
        'jacos', nullif(cards.card->>'jacos_slug', '') is not null
      ))
    )
  ), '{}'::jsonb)
    from jsonb_each(case when jsonb_typeof(p_track_plays) = 'object' then p_track_plays else '{}'::jsonb end) as counts
    left join lateral (
      select item.card
        from jsonb_array_elements(case when jsonb_typeof(p_top_tracks) = 'array' then p_top_tracks else '[]'::jsonb end) as item(card)
       where item.card->>'id' = counts.key
       limit 1
    ) as cards on true
   where counts.key ~ '^-?[0-9]+$'
     and (counts.value #>> '{}') ~ '^[0-9]+$'
     and (counts.value #>> '{}')::bigint > 0;
$fn$;
revoke all on function public.jacos_legacy_play_counts_payload(jsonb, jsonb) from public, anon, authenticated;

update public.jacos_libraries as libraries
   set payload = public.jacos_merge_library_payload(
     libraries.payload,
     jsonb_build_object('play_counts', public.jacos_legacy_play_counts_payload(profiles.track_plays, profiles.top_tracks))
   )
  from public.jacos_profiles as profiles
 where profiles.user_id = libraries.user_id;

-- The caller's row is locked before the profile is touched. This order is also
-- used by record/forget/clear, avoiding deadlocks with the library merge RPC.
create or replace function public.jacos_push_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_current jsonb;
  v_merged jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;

  select payload into v_current
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  v_merged := public.jacos_merge_library_payload(v_current, p_payload);
  update public.jacos_libraries
     set payload = v_merged,
         updated_at = now()
   where user_id = v_uid;

  perform public.jacos_sync_profile_play_stats(v_uid, v_merged);
end;
$fn$;
revoke all on function public.jacos_push_library(jsonb) from public, anon;
grant execute on function public.jacos_push_library(jsonb) to authenticated;

create or replace function public.jacos_pull_library()
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_payload jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select payload into v_payload from public.jacos_libraries where user_id = v_uid;
  return coalesce(v_payload, '{}'::jsonb);
end;
$fn$;
revoke all on function public.jacos_pull_library() from public, anon;
grant execute on function public.jacos_pull_library() to authenticated;

-- Qualifying listens are account writes, not best-effort anonymous counters.
-- Store the count and its card in the same private library row as likes and
-- playlists, then refresh the public profile's aggregate in the same transaction.
drop function if exists public.jacos_record_play(jsonb);
create or replace function public.jacos_record_play(p_track jsonb, p_seconds integer default 0)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(trim(p_track->>'id'), '');
  v_payload jsonb;
  v_play_counts jsonb;
  v_profile_counts jsonb;
  v_old_library_count bigint;
  v_old_profile_count bigint;
  v_new_count bigint;
  v_played_at bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_old_track jsonb;
  v_track jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if v_id is null or v_id !~ '^-?[0-9]+$' then
    raise exception 'invalid track id' using errcode = '22023';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;
  select payload into v_payload
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  select coalesce(track_plays, '{}'::jsonb)
    into v_profile_counts
    from public.jacos_profiles
   where user_id = v_uid
   for update;
  if not found then
    raise exception 'account profile is missing; play was not saved' using errcode = 'P0002';
  end if;

  v_play_counts := case when jsonb_typeof(v_payload->'play_counts') = 'object' then v_payload->'play_counts' else '{}'::jsonb end;
  v_old_library_count := case
    when coalesce(v_play_counts->v_id->>'count', '') ~ '^[0-9]+$' then (v_play_counts->v_id->>'count')::bigint
    else 0
  end;
  v_old_profile_count := case
    when coalesce(v_profile_counts->>v_id, '') ~ '^[0-9]+$' then (v_profile_counts->>v_id)::bigint
    else 0
  end;
  v_new_count := greatest(v_old_library_count, v_old_profile_count) + 1;

  v_old_track := case
    when jsonb_typeof(v_play_counts->v_id->'track') = 'object' then v_play_counts->v_id->'track'
    else '{}'::jsonb
  end;
  v_track := jsonb_strip_nulls(jsonb_build_object(
    'id', v_id::bigint,
    'title', p_track->'title',
    'artwork_url', p_track->'artwork_url',
    'permalink_url', p_track->'permalink_url',
    'duration', p_track->'duration',
    'user', case when nullif(p_track->>'username', '') is not null then jsonb_build_object('username', p_track->>'username') else null end,
    'jacos_slug', p_track->'jacos_slug',
    'jacos', nullif(p_track->>'jacos_slug', '') is not null
  ));
  v_track := jsonb_strip_nulls(v_old_track) || v_track;
  if jsonb_typeof(v_old_track->'user') = 'object' and jsonb_typeof(v_track->'user') = 'object' then
    v_track := jsonb_set(v_track, '{user}', jsonb_strip_nulls(v_old_track->'user') || jsonb_strip_nulls(v_track->'user'), true);
  end if;

  v_play_counts := jsonb_set(
    v_play_counts,
    array[v_id],
    jsonb_build_object(
      'count', v_new_count,
      'lastAt', v_played_at,
      'track', v_track
    ),
    true
  );
  v_payload := jsonb_set(v_payload, '{play_counts}', v_play_counts, true);
  update public.jacos_libraries
     set payload = v_payload,
         updated_at = now()
   where user_id = v_uid;

  perform public.jacos_sync_profile_play_stats(v_uid, v_payload);
  update public.jacos_profiles
     set listen_seconds = listen_seconds + greatest(0, least(7200, coalesce(p_seconds, 0))),
         updated_at = now()
   where user_id = v_uid;
end;
$fn$;
revoke all on function public.jacos_record_play(jsonb, integer) from public, anon;
grant execute on function public.jacos_record_play(jsonb, integer) to authenticated;

create or replace function public.jacos_forget_play(p_track_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id text := trim(p_track_id);
  v_payload jsonb;
  v_counts jsonb;
  v_top jsonb;
  v_gone bigint := 0;
  v_total bigint := 0;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if v_id is null or v_id = '' then
    return 0;
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;
  select payload into v_payload
    from public.jacos_libraries
   where user_id = v_uid
   for update;
  select coalesce(track_plays, '{}'::jsonb), coalesce(top_tracks, '[]'::jsonb)
    into v_counts, v_top
    from public.jacos_profiles
   where user_id = v_uid
   for update;
  if not found then return 0; end if;

  v_gone := case when coalesce(v_counts->>v_id, '') ~ '^[0-9]+$' then (v_counts->>v_id)::bigint else 0 end;
  v_counts := v_counts - v_id;
  v_top := coalesce((
    select jsonb_agg(card order by (card->>'plays')::bigint desc, card->>'id' asc)
      from jsonb_array_elements(case when jsonb_typeof(v_top) = 'array' then v_top else '[]'::jsonb end) as cards(card)
     where (card->>'id') is distinct from v_id
  ), '[]'::jsonb);
  v_payload := jsonb_set(
    v_payload,
    '{play_counts}',
    (case when jsonb_typeof(v_payload->'play_counts') = 'object' then v_payload->'play_counts' else '{}'::jsonb end) - v_id,
    true
  );
  update public.jacos_libraries set payload = v_payload, updated_at = now() where user_id = v_uid;

  select coalesce(sum(value::bigint), 0)
    into v_total
    from jsonb_each_text(v_counts) as counts(key, value)
   where value ~ '^[0-9]+$';
  update public.jacos_profiles
     set plays = v_total,
         track_plays = v_counts,
         top_tracks = v_top,
         updated_at = now()
   where user_id = v_uid;
  return v_gone::integer;
end;
$fn$;
revoke all on function public.jacos_forget_play(text) from public, anon;
grant execute on function public.jacos_forget_play(text) to authenticated;

create or replace function public.jacos_clear_plays()
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_payload jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;
  select payload into v_payload
    from public.jacos_libraries
   where user_id = v_uid
   for update;
  v_payload := jsonb_set(v_payload, '{play_counts}', '{}'::jsonb, true);
  v_payload := jsonb_set(v_payload, '{recent}', '[]'::jsonb, true);
  update public.jacos_libraries set payload = v_payload, updated_at = now() where user_id = v_uid;

  update public.jacos_profiles
     set plays = 0,
         track_plays = '{}'::jsonb,
         top_tracks = '[]'::jsonb,
         updated_at = now()
   where user_id = v_uid;
end;
$fn$;
revoke all on function public.jacos_clear_plays() from public, anon;
grant execute on function public.jacos_clear_plays() to authenticated;

notify pgrst, 'reload schema';
-- Signed-in library edits are authoritative server writes. The browser may
-- hold a temporary in-memory view for rendering, but likes, playlists and
-- recent history are replaced from that view instead of merged with a
-- persistent localStorage copy. Play counts remain on the atomic record /
-- forget / clear RPC path and are merged monotonically here to avoid races.
create or replace function public.jacos_replace_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_current jsonb;
  v_incoming jsonb := case when jsonb_typeof(p_payload) = 'object' then p_payload else '{}'::jsonb end;
  v_result jsonb;
  v_likes jsonb;
  v_playlists jsonb;
  v_recent jsonb;
  v_play_counts jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;

  select payload into v_current
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  if jsonb_typeof(v_incoming->'likes') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord) as rank
        from jsonb_array_elements(v_incoming->'likes') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
    )
    select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
      into v_likes
      from (select item, ord from candidates where rank = 1 order by ord limit 500) as unique_likes;
  else
    v_likes := '[]'::jsonb;
  end if;

  if jsonb_typeof(v_incoming->'playlists') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord desc) as rank
        from jsonb_array_elements(v_incoming->'playlists') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
         and jsonb_typeof(item->'tracks') = 'array'
    )
    select coalesce(jsonb_agg(item order by ord desc), '[]'::jsonb)
      into v_playlists
      from (select item, ord from candidates where rank = 1 order by ord desc limit 100) as unique_playlists;
  else
    v_playlists := '[]'::jsonb;
  end if;

  if jsonb_typeof(v_incoming->'recent') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord) as rank
        from jsonb_array_elements(v_incoming->'recent') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
    )
    select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
      into v_recent
      from (select item, ord from candidates where rank = 1 order by ord limit 100) as unique_recent;
  else
    v_recent := '[]'::jsonb;
  end if;

  -- Plays have their own atomic RPCs. Preserve the greatest observed count so
  -- an in-flight library save cannot undo a record/forget/clear operation.
  v_play_counts := public.jacos_merge_play_count_payload(v_current->'play_counts', v_incoming->'play_counts');
  v_result := v_current || v_incoming;
  v_result := jsonb_set(v_result, '{likes}', v_likes, true);
  v_result := jsonb_set(v_result, '{playlists}', v_playlists, true);
  v_result := jsonb_set(v_result, '{recent}', v_recent, true);
  v_result := jsonb_set(v_result, '{play_counts}', v_play_counts, true);

  update public.jacos_libraries
     set payload = v_result,
         updated_at = now()
   where user_id = v_uid;

  perform public.jacos_sync_profile_play_stats(v_uid, v_result);
end;
$fn$;

revoke all on function public.jacos_replace_library(jsonb) from public, anon;
grant execute on function public.jacos_replace_library(jsonb) to authenticated;

drop function if exists public.jacos_record_play(jsonb, integer);
create or replace function public.jacos_record_play(p_track jsonb, p_seconds integer default 0)
returns bigint
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id text := nullif(trim(p_track->>'id'), '');
  v_payload jsonb;
  v_play_counts jsonb;
  v_profile_counts jsonb;
  v_old_library_count bigint;
  v_old_profile_count bigint;
  v_new_count bigint;
  v_played_at bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_old_track jsonb;
  v_track jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if v_id is null or v_id !~ '^-?[0-9]+$' then
    raise exception 'invalid track id' using errcode = '22023';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;
  select payload into v_payload
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  select coalesce(track_plays, '{}'::jsonb)
    into v_profile_counts
    from public.jacos_profiles
   where user_id = v_uid
   for update;
  if not found then
    raise exception 'account profile is missing; play was not saved' using errcode = 'P0002';
  end if;

  v_play_counts := case when jsonb_typeof(v_payload->'play_counts') = 'object' then v_payload->'play_counts' else '{}'::jsonb end;
  v_old_library_count := case
    when coalesce(v_play_counts->v_id->>'count', '') ~ '^[0-9]+$' then (v_play_counts->v_id->>'count')::bigint
    else 0
  end;
  v_old_profile_count := case
    when coalesce(v_profile_counts->>v_id, '') ~ '^[0-9]+$' then (v_profile_counts->>v_id)::bigint
    else 0
  end;
  v_new_count := greatest(v_old_library_count, v_old_profile_count) + 1;

  v_old_track := case
    when jsonb_typeof(v_play_counts->v_id->'track') = 'object' then v_play_counts->v_id->'track'
    else '{}'::jsonb
  end;
  v_track := jsonb_strip_nulls(jsonb_build_object(
    'id', v_id::bigint,
    'title', p_track->'title',
    'artwork_url', p_track->'artwork_url',
    'permalink_url', p_track->'permalink_url',
    'duration', p_track->'duration',
    'user', case when nullif(p_track->>'username', '') is not null then jsonb_build_object('username', p_track->>'username') else null end,
    'jacos_slug', p_track->'jacos_slug',
    'jacos', nullif(p_track->>'jacos_slug', '') is not null
  ));
  v_track := jsonb_strip_nulls(v_old_track) || v_track;
  if jsonb_typeof(v_old_track->'user') = 'object' and jsonb_typeof(v_track->'user') = 'object' then
    v_track := jsonb_set(v_track, '{user}', jsonb_strip_nulls(v_old_track->'user') || jsonb_strip_nulls(v_track->'user'), true);
  end if;

  v_play_counts := jsonb_set(
    v_play_counts,
    array[v_id],
    jsonb_build_object(
      'count', v_new_count,
      'lastAt', v_played_at,
      'track', v_track
    ),
    true
  );
  v_payload := jsonb_set(v_payload, '{play_counts}', v_play_counts, true);
  update public.jacos_libraries
     set payload = v_payload,
         updated_at = now()
   where user_id = v_uid;

  perform public.jacos_sync_profile_play_stats(v_uid, v_payload);
  update public.jacos_profiles
     set listen_seconds = listen_seconds + greatest(0, least(7200, coalesce(p_seconds, 0))),
         updated_at = now()
   where user_id = v_uid;
  return v_new_count;
end;
$fn$;
revoke all on function public.jacos_record_play(jsonb, integer) from public, anon;
grant execute on function public.jacos_record_play(jsonb, integer) to authenticated;
notify pgrst, 'reload schema';
-- Ordinary library saves must never import a browser's stale play-count view.
-- Counts change only through record/forget/clear RPCs, or this explicit import
-- used while the person knowingly merges a guest/legacy session into an account.
create or replace function public.jacos_save_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_current jsonb;
  v_incoming jsonb := case when jsonb_typeof(p_payload) = 'object' then p_payload else '{}'::jsonb end;
  v_result jsonb;
  v_likes jsonb;
  v_playlists jsonb;
  v_recent jsonb;
  v_play_counts jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;

  select payload into v_current
    from public.jacos_libraries
   where user_id = v_uid
   for update;

  if jsonb_typeof(v_incoming->'likes') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord) as rank
        from jsonb_array_elements(v_incoming->'likes') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
    )
    select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
      into v_likes
      from (select item, ord from candidates where rank = 1 order by ord limit 500) as unique_likes;
  else
    v_likes := '[]'::jsonb;
  end if;

  if jsonb_typeof(v_incoming->'playlists') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord desc) as rank
        from jsonb_array_elements(v_incoming->'playlists') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
         and jsonb_typeof(item->'tracks') = 'array'
    )
    select coalesce(jsonb_agg(item order by ord desc), '[]'::jsonb)
      into v_playlists
      from (select item, ord from candidates where rank = 1 order by ord desc limit 100) as unique_playlists;
  else
    v_playlists := '[]'::jsonb;
  end if;

  if jsonb_typeof(v_incoming->'recent') = 'array' then
    with candidates as (
      select item, ord,
             row_number() over (partition by item->>'id' order by ord) as rank
        from jsonb_array_elements(v_incoming->'recent') with ordinality as rows(item, ord)
       where jsonb_typeof(item) = 'object'
         and nullif(item->>'id', '') is not null
    )
    select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
      into v_recent
      from (select item, ord from candidates where rank = 1 order by ord limit 100) as unique_recent;
  else
    v_recent := '[]'::jsonb;
  end if;

  -- Counts are server-authoritative: ordinary list saves never import the
  -- browser's in-memory counter snapshot or resurrect a forgotten play.
  v_play_counts := case when jsonb_typeof(v_current->'play_counts') = 'object' then v_current->'play_counts' else '{}'::jsonb end;
  v_result := v_current || v_incoming;
  v_result := jsonb_set(v_result, '{likes}', v_likes, true);
  v_result := jsonb_set(v_result, '{playlists}', v_playlists, true);
  v_result := jsonb_set(v_result, '{recent}', v_recent, true);
  v_result := jsonb_set(v_result, '{play_counts}', v_play_counts, true);

  update public.jacos_libraries
     set payload = v_result,
         updated_at = now()
   where user_id = v_uid;

  perform public.jacos_sync_profile_play_stats(v_uid, v_result);
end;
$fn$;

revoke all on function public.jacos_save_library(jsonb) from public, anon;
grant execute on function public.jacos_save_library(jsonb) to authenticated;


create or replace function public.jacos_replace_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform public.jacos_save_library(p_payload);
end;
$fn$;
revoke all on function public.jacos_replace_library(jsonb) from public, anon;
grant execute on function public.jacos_replace_library(jsonb) to authenticated;

-- Keep the old RPC name compatible with already-open clients, but route it
-- through the same server-authoritative list replacement and count-preserving path.
create or replace function public.jacos_push_library(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform public.jacos_save_library(p_payload);
end;
$fn$;
revoke all on function public.jacos_push_library(jsonb) from public, anon;
grant execute on function public.jacos_push_library(jsonb) to authenticated;

create or replace function public.jacos_import_play_counts(p_play_counts jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_payload jsonb;
  v_counts jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb)
  on conflict (user_id) do nothing;
  select payload into v_payload
    from public.jacos_libraries
   where user_id = v_uid
   for update;
  v_counts := public.jacos_merge_play_count_payload(v_payload->'play_counts', p_play_counts);
  v_payload := jsonb_set(v_payload, '{play_counts}', v_counts, true);
  update public.jacos_libraries
     set payload = v_payload,
         updated_at = now()
   where user_id = v_uid;
  perform public.jacos_sync_profile_play_stats(v_uid, v_payload);
end;
$fn$;
revoke all on function public.jacos_import_play_counts(jsonb) from public, anon;
grant execute on function public.jacos_import_play_counts(jsonb) to authenticated;

notify pgrst, 'reload schema';
