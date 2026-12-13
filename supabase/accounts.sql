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
  plays        bigint not null default 0,
  track_plays  jsonb not null default '{}'::jsonb,   -- { "<trackId>": count }
  top_tracks   jsonb not null default '[]'::jsonb,   -- snapshot cards, max 4
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint jacos_username_shape check (username ~ '^[a-z0-9][a-z0-9._!?-]{1,23}$')
);

create table if not exists public.jacos_libraries (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  payload      jsonb not null default '{}'::jsonb,   -- likes, playlists, recent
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

-- Profile edits (display name, bio, visibility). Null means "leave as is".
create or replace function public.jacos_update_profile(
  p_display_name text,
  p_bio text,
  p_is_public boolean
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
    raise exception 'not signed in';
  end if;
  update public.jacos_profiles
     set display_name = coalesce(p_display_name, display_name),
         bio          = coalesce(p_bio, bio),
         is_public    = coalesce(p_is_public, is_public),
         updated_at   = now()
   where user_id = v_uid;
end;
$$;

-- Whole-library sync: the browser owns the data, the account is a mirror.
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
grant execute on function public.jacos_update_profile(text, text, boolean) to authenticated;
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
    'top_tracks', case when v_profile.hide_plays and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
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
    'top_tracks', case when v_profile.hide_plays and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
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
