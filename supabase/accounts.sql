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
                           else coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0) end,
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
