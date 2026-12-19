/* ==========================================================================
   JACo's — songs, moderation, notifications, hype, fame  (v0.4.0)
   --------------------------------------------------------------------------
   Run once in the SQL editor (or as a migration). Idempotent: safe to re-run.
   Mirrored from the live project; this file is the source of truth.

   What lives here
     jacos_uploads      a user's own audio file, pending/approved/denied
     jacos_unblocks     "this blocked SoundCloud song has my copy"
     jacos_notifications  per-user inbox (accepts, denies, hype, mod actions)
     jacos_hypes        a follow, basically: "tell me when they upload"
     jacos_mod_actions  the audit trail for bans (account / ip / device)
     jacos_bans         banned identities — checked by a trigger on signup
     jacos_storage      RLS for the `jacos-audio` bucket path convention
   ========================================================================== */

create extension if not exists pgcrypto;

/* ------------------------------------------------------------------ profile
   Fame, moderation flags and a custom profile picture live on the profile row.
   `pfp_track` is a JSON snapshot of the liked track the person picked.          */

alter table public.jacos_profiles add column if not exists fame integer not null default 0;
alter table public.jacos_profiles add column if not exists pfp_track jsonb;
alter table public.jacos_profiles add column if not exists is_banned boolean not null default false;
alter table public.jacos_profiles add column if not exists ban_reason text;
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

/* Usernames drop the fancy punctuation: letters, digits and `_` only.
   Existing rows are rewritten in place (dots, dashes, ? and ! become `_`). */
update public.jacos_profiles
   set username = regexp_replace(lower(username), '[^a-z0-9]+', '_', 'g')
 where username ~ '[^a-z0-9_]';

alter table public.jacos_profiles drop constraint if exists jacos_username_shape;
alter table public.jacos_profiles
  add constraint jacos_username_shape check (username ~ '^[a-z0-9][a-z0-9_]{1,23}$');

/* --------------------------------------------------------------- moderation */

create table if not exists public.jacos_bans (
  id          bigserial primary key,
  kind        text not null check (kind in ('account', 'ip', 'device')),
  /** username for account bans, dotted quad for ip bans, hash for device bans */
  value       text not null,
  reason      text,
  /** who handed out the ban (always the owner in practice) */
  by_username text,
  created_at  timestamptz not null default now(),
  unique (kind, value)
);

alter table public.jacos_bans enable row level security;
drop policy if exists "bans are private" on public.jacos_bans;
create policy "bans are private" on public.jacos_bans for select using (false);

create table if not exists public.jacos_mod_actions (
  id          bigserial primary key,
  actor       text not null,
  target      text not null,
  action      text not null,          -- ban | unban | approve | deny | remove_unblock_request
  kind        text,                   -- account | ip | device (bans only)
  detail      text,
  created_at  timestamptz not null default now()
);

alter table public.jacos_mod_actions enable row level security;
drop policy if exists "mod log is private" on public.jacos_mod_actions;
create policy "mod log is private" on public.jacos_mod_actions for select using (false);

/* --------------------------------------------------------------- notifications */

create table if not exists public.jacos_notifications (
  id         bigserial primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null,           -- upload_accepted | upload_denied | hype | new_song | mod
  title      text not null,
  body       text,
  icon_url   text,
  link       text,                    -- in-app path
  actor      text,                    -- who caused it, by username
  read       boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists jacos_notifications_user_idx
  on public.jacos_notifications (user_id, created_at desc);

alter table public.jacos_notifications enable row level security;
drop policy if exists "own notifications" on public.jacos_notifications;
create policy "own notifications" on public.jacos_notifications
  for select using (auth.uid() = user_id);
drop policy if exists "own notifications update" on public.jacos_notifications;
create policy "own notifications update" on public.jacos_notifications
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

/* ----------------------------------------------------------------- uploads */

create table if not exists public.jacos_uploads (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  username     text not null,
  title        text not null check (char_length(title) between 1 and 120),
  slug         text not null check (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  description  text,
  /** storage object path inside the `jacos-audio` bucket */
  audio_path   text not null,
  audio_bytes  bigint,
  duration_ms  bigint not null default 0,
  mime         text,
  /** the liked SoundCloud track the uploader chose as artwork */
  artwork_url  text,
  status       text not null default 'pending'
               check (status in ('pending', 'approved', 'denied')),
  review_note  text,
  reviewed_by  text,
  reviewed_at  timestamptz,
  plays        bigint not null default 0,
  created_at   timestamptz not null default now(),
  unique (username, slug)
);

create index if not exists jacos_uploads_status_idx on public.jacos_uploads (status, created_at desc);
create index if not exists jacos_uploads_user_idx on public.jacos_uploads (user_id, created_at desc);

alter table public.jacos_uploads enable row level security;
drop policy if exists "approved uploads are public" on public.jacos_uploads;
create policy "approved uploads are public" on public.jacos_uploads for select using (true);
drop policy if exists "own upload insert" on public.jacos_uploads;
create policy "own upload insert" on public.jacos_uploads
  for insert with check (auth.uid() = user_id);
drop policy if exists "own upload update" on public.jacos_uploads;
create policy "own upload update" on public.jacos_uploads
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

/* ---------------------------------------------------------------- unblocks
   An approved upload can stand in for up to three blocked SoundCloud songs.
   Lookup is by the blocked song's id AND by its "artist - title" key, because a
   blocked track is often only known by its page, not its numeric id.           */

create table if not exists public.jacos_unblocks (
  id           bigserial primary key,
  upload_id    uuid not null references public.jacos_uploads (id) on delete cascade,
  sc_track_id  bigint,                -- the blocked song's SoundCloud id
  sc_title     text not null,         -- and its title/artist, for matching
  sc_artist    text,
  /** lowercased "artist - title" for a forgiving match */
  match_key    text not null,
  created_at   timestamptz not null default now()
);

create index if not exists jacos_unblocks_track_idx on public.jacos_unblocks (sc_track_id);
create index if not exists jacos_unblocks_key_idx on public.jacos_unblocks (match_key);

alter table public.jacos_unblocks enable row level security;
drop policy if exists "unblocks are public" on public.jacos_unblocks;
create policy "unblocks are public" on public.jacos_unblocks for select using (true);
drop policy if exists "own unblock insert" on public.jacos_unblocks;
create policy "own unblock insert" on public.jacos_unblocks
  for insert with check (
    exists (select 1 from public.jacos_uploads u where u.id = upload_id and u.user_id = auth.uid())
  );

/* -------------------------------------------------------------------- hype */

create table if not exists public.jacos_hypes (
  id          bigserial primary key,
  from_id     uuid not null references auth.users (id) on delete cascade,
  to_id       uuid not null references auth.users (id) on delete cascade,
  from_name   text not null,
  created_at  timestamptz not null default now(),
  unique (from_id, to_id)
);

alter table public.jacos_hypes enable row level security;
drop policy if exists "hypes are public" on public.jacos_hypes;
create policy "hypes are public" on public.jacos_hypes for select using (true);

/* --------------------------------------------------------------- helper(s) */

create or replace function public.jacos_is_owner()
returns boolean
language sql stable security definer
set search_path = public
as $fn$
  select exists (
    select 1 from public.jacos_profiles
     where user_id = auth.uid() and username = 'buffer'
  )
$fn$;

create or replace function public.jacos_match_key(p_title text, p_artist text)
returns text
language sql immutable
as $fn$
  select trim(both ' ' from regexp_replace(
           lower(coalesce(p_artist, '') || ' - ' || coalesce(p_title, '')),
           '[^a-z0-9]+', ' ', 'g'))
$fn$;

create or replace function public.jacos_notify(
  p_user uuid, p_kind text, p_title text, p_body text,
  p_icon text default null, p_link text default null, p_actor text default null
) returns void
language sql security definer
set search_path = public
as $fn$
  insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
  values (p_user, p_kind, p_title, p_body, p_icon, p_link, p_actor)
$fn$;

/* ------------------------------------------------------------------- RPCs */

/* Uploads waiting for the owner. Owner-only; everyone else sees nothing. */
create or replace function public.jacos_pending_uploads()
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
begin
  if not public.jacos_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', u.id,
             'username', u.username,
             'title', u.title,
             'slug', u.slug,
             'description', u.description,
             'audio_path', u.audio_path,
             'duration_ms', u.duration_ms,
             'artwork_url', u.artwork_url,
             'created_at', u.created_at,
             'unblocks', coalesce((
                select jsonb_agg(jsonb_build_object(
                         'sc_track_id', x.sc_track_id,
                         'title', x.sc_title,
                         'artist', x.sc_artist))
                  from public.jacos_unblocks x where x.upload_id = u.id), '[]'::jsonb)
           ) order by u.created_at)
      from public.jacos_uploads u
     where u.status = 'pending'
  ), '[]'::jsonb);
end;
$fn$;
grant execute on function public.jacos_pending_uploads() to authenticated;

/* Approve or deny one upload. Approval pays fame and files the unblocks. */
create or replace function public.jacos_review_upload(
  p_id uuid, p_accept boolean, p_note text default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor  text;
  v_upload public.jacos_uploads;
  v_fame   integer;
  v_unblocks integer;
begin
  select username into v_actor from public.jacos_profiles where user_id = auth.uid();
  if v_actor is null or v_actor <> 'buffer' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into v_upload from public.jacos_uploads where id = p_id;
  if v_upload.id is null then raise exception 'no such upload'; end if;

  select count(*) into v_unblocks from public.jacos_unblocks where upload_id = p_id;

  update public.jacos_uploads
     set status = case when p_accept then 'approved' else 'denied' end,
         review_note = p_note,
         reviewed_by = v_actor,
         reviewed_at = now()
   where id = p_id;

  if p_accept then
    -- An unblock earns +10 fame total; ordinary uploads earn +1.
    v_fame := case when v_unblocks > 0 then 10 else 1 end;
    update public.jacos_profiles set fame = fame + v_fame, updated_at = now()
     where user_id = v_upload.user_id;

    perform public.jacos_notify(
      v_upload.user_id, 'upload_accepted',
      'Your song was accepted',
      v_upload.title || ' is live at /' || v_upload.username || '/' || v_upload.slug
        || ' — +' || v_fame || ' fame'
        || case when v_unblocks > 0 then ' (unblock bonus)' else '' end,
      v_upload.artwork_url,
      '/' || v_upload.username || '/' || v_upload.slug,
      v_actor);

    -- everyone who hyped the uploader hears about it
    insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
    select h.from_id, 'new_song',
           v_upload.username || ' uploaded a new song',
           v_upload.title, v_upload.artwork_url,
           '/' || v_upload.username || '/' || v_upload.slug, v_upload.username
      from public.jacos_hypes h where h.to_id = v_upload.user_id;
  else
    perform public.jacos_notify(
      v_upload.user_id, 'upload_denied',
      'Your song was not accepted',
      coalesce(p_note, 'No reason given.') || ' — ' || v_upload.title,
      v_upload.artwork_url, null, v_actor);
  end if;

  insert into public.jacos_mod_actions (actor, target, action, detail)
  values (v_actor, v_upload.username,
          case when p_accept then 'approve' else 'deny' end,
          v_upload.title);

  return jsonb_build_object('ok', true, 'fame_awarded', case when p_accept then v_fame else 0 end);
end;
$fn$;
grant execute on function public.jacos_review_upload(uuid, boolean, text) to authenticated;

/* Upload + unblock in one call, so the unblock rows can never be orphaned. */
create or replace function public.jacos_submit_upload(p_upload jsonb, p_unblocks jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_id uuid;
  v_item jsonb;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select username into v_name from public.jacos_profiles where user_id = v_uid;
  if v_name is null then raise exception 'no profile'; end if;
  if jsonb_array_length(coalesce(p_unblocks, '[]'::jsonb)) > 3 then
    raise exception 'An upload can unblock at most three songs.';
  end if;

  insert into public.jacos_uploads (
    user_id, username, title, slug, description, audio_path, audio_bytes,
    duration_ms, mime, artwork_url
  ) values (
    v_uid, v_name,
    left(coalesce(p_upload->>'title', ''), 120),
    lower(p_upload->>'slug'),
    left(coalesce(p_upload->>'description', ''), 600),
    p_upload->>'audio_path',
    coalesce((p_upload->>'audio_bytes')::bigint, 0),
    coalesce((p_upload->>'duration_ms')::bigint, 0),
    p_upload->>'mime',
    p_upload->>'artwork_url'
  ) returning id into v_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_unblocks, '[]'::jsonb))
  loop
    insert into public.jacos_unblocks (upload_id, sc_track_id, sc_title, sc_artist, match_key)
    values (v_id,
            nullif(v_item->>'sc_track_id', '')::bigint,
            coalesce(v_item->>'title', ''),
            v_item->>'artist',
            public.jacos_match_key(v_item->>'title', v_item->>'artist'));
  end loop;

  -- tell the owner there is something to review
  perform public.jacos_notify(
    (select user_id from public.jacos_profiles where username = 'buffer'),
    'mod', 'New song waiting for review',
    v_name || ' uploaded “' || (p_upload->>'title') || '”',
    p_upload->>'artwork_url', '/notifications', v_name);

  return jsonb_build_object('id', v_id, 'status', 'pending');
end;
$fn$;
grant execute on function public.jacos_submit_upload(jsonb, jsonb) to authenticated;

/* One approved song, addressed the way the app links to it. */
create or replace function public.jacos_song(p_username text, p_slug text)
returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select jsonb_build_object(
           'id', u.id,
           'username', u.username,
           'title', u.title,
           'slug', u.slug,
           'description', u.description,
           'audio_path', u.audio_path,
           'duration_ms', u.duration_ms,
           'artwork_url', u.artwork_url,
           'plays', u.plays,
           'created_at', u.created_at)
    from public.jacos_uploads u
   where u.username = lower(p_username) and u.slug = lower(p_slug) and u.status = 'approved'
$fn$;
grant execute on function public.jacos_song(text, text) to anon, authenticated;

/* Every approved song on a profile. */
create or replace function public.jacos_songs_by(p_username text)
returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'username', u.username, 'title', u.title, 'slug', u.slug,
           'description', u.description, 'audio_path', u.audio_path,
           'duration_ms', u.duration_ms, 'artwork_url', u.artwork_url,
           'plays', u.plays, 'created_at', u.created_at)
         order by u.created_at desc), '[]'::jsonb)
    from public.jacos_uploads u
   where u.username = lower(p_username) and u.status = 'approved'
$fn$;
grant execute on function public.jacos_songs_by(text) to anon, authenticated;

/* My own uploads, in any state (so the uploader can watch the queue). */
create or replace function public.jacos_my_uploads()
returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'title', u.title, 'slug', u.slug, 'status', u.status,
           'review_note', u.review_note, 'created_at', u.created_at,
           'artwork_url', u.artwork_url)
         order by u.created_at desc), '[]'::jsonb)
    from public.jacos_uploads u
   where u.user_id = auth.uid()
$fn$;
grant execute on function public.jacos_my_uploads() to authenticated;

/* The unblocked copies of a blocked song — by SoundCloud id, or by title+artist
   when the page is only known by its name. */
create or replace function public.jacos_unblocked_versions(
  p_track_id bigint, p_title text, p_artist text
) returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'upload_id', u.id, 'title', u.title, 'slug', u.slug,
           'username', u.username, 'audio_path', u.audio_path,
           'duration_ms', u.duration_ms, 'artwork_url', u.artwork_url,
           'plays', u.plays)
         order by u.created_at), '[]'::jsonb)
    from public.jacos_unblocks x
    join public.jacos_uploads u on u.id = x.upload_id
   where u.status = 'approved'
     and (
       (p_track_id is not null and x.sc_track_id = p_track_id)
       or x.match_key = public.jacos_match_key(p_title, p_artist)
     )
$fn$;
grant execute on function public.jacos_unblocked_versions(bigint, text, text) to anon, authenticated;

/* -------------------------------------------------------------- self-service */

/* Everything of mine, gone. The account stays and starts empty. */
create or replace function public.jacos_reset_my_data()
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;

  update public.jacos_libraries set payload = '{}'::jsonb, updated_at = now() where user_id = v_uid;
  update public.jacos_profiles
     set plays = 0, track_plays = '{}'::jsonb, top_tracks = '[]'::jsonb,
         fame = 0, pfp_track = null, display_name = null, bio = null,
         updated_at = now()
   where user_id = v_uid;

  delete from public.jacos_uploads where user_id = v_uid;
  delete from public.jacos_hypes where from_id = v_uid or to_id = v_uid;
  delete from public.jacos_notifications where user_id = v_uid;

  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_reset_my_data() to authenticated;

/* Delete the account itself: profile, library, uploads, then the auth row. */
create or replace function public.jacos_delete_my_account()
returns void
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  delete from public.jacos_libraries where user_id = v_uid;
  delete from public.jacos_profiles where user_id = v_uid;
  delete from public.jacos_uploads where user_id = v_uid;
  delete from public.jacos_hypes where from_id = v_uid or to_id = v_uid;
  delete from public.jacos_notifications where user_id = v_uid;
  delete from auth.users where id = v_uid;   -- definer rights: cascades the rest
end;
$fn$;
grant execute on function public.jacos_delete_my_account() to authenticated;

/* ------------------------------------------------------------ profile bits */

create or replace function public.jacos_set_pfp(p_track jsonb)
returns void
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  update public.jacos_profiles set pfp_track = p_track, updated_at = now() where user_id = v_uid;
end;
$fn$;
grant execute on function public.jacos_set_pfp(jsonb) to authenticated;

/* Public profile — counts and the visitor's view of every privacy section. */
create or replace function public.jacos_public_profile(p_username text)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes   integer;
  v_mine    boolean;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;
  v_mine := auth.uid() is not distinct from v_profile.user_id;
  select * into v_library from public.jacos_libraries where user_id = v_profile.user_id;
  select count(*) into v_hypes from public.jacos_hypes where to_id = v_profile.user_id;

  if v_profile.is_banned and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', true,
      'pfp_track', v_profile.pfp_track,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', 0, 'song_count', 0, 'created_at', v_profile.created_at,
      'hide_plays', true, 'hide_most_played', true, 'hide_likes', true,
      'hide_playlists', true, 'hide_fame', true, 'hide_songs', true);
  end if;

  if not v_profile.is_public and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username, 'is_public', false, 'is_banned', v_profile.is_banned,
      'pfp_track', v_profile.pfp_track, 'display_name', v_profile.display_name,
      'plays', 0, 'top_tracks', '[]'::jsonb, 'track_count', 0, 'playlist_count', 0,
      'fame', 0, 'hypes', v_hypes, 'song_count', 0, 'created_at', v_profile.created_at,
      'hide_plays', true, 'hide_most_played', true, 'hide_likes', true,
      'hide_playlists', true, 'hide_fame', true, 'hide_songs', true);
  end if;

  return jsonb_build_object(
    'username', v_profile.username, 'display_name', v_profile.display_name,
    'bio', v_profile.bio, 'is_public', v_profile.is_public, 'is_banned', v_profile.is_banned,
    'pfp_track', v_profile.pfp_track,
    'plays', case when v_profile.hide_plays and not v_mine then 0 else v_profile.plays end,
    'top_tracks', case when v_profile.hide_most_played and not v_mine then '[]'::jsonb else v_profile.top_tracks end,
    'track_count', case when v_profile.hide_likes and not v_mine then 0
                        else coalesce(jsonb_array_length(coalesce(v_library.payload->'likes', '[]'::jsonb)), 0) end,
    'playlist_count', case when v_profile.hide_playlists and not v_mine then 0
                           else coalesce(jsonb_array_length(coalesce(v_library.payload->'playlists', '[]'::jsonb)), 0) end,
    'fame', case when v_profile.hide_fame and not v_mine then 0 else v_profile.fame end,
    'hypes', v_hypes,
    'song_count', case when v_profile.hide_songs and not v_mine then 0 else
                    (select count(*) from public.jacos_uploads u
                      where u.user_id = v_profile.user_id and u.status = 'approved') end,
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
    'my_hide_songs', case when v_mine then v_profile.hide_songs else null end);
end;
$fn$;
grant execute on function public.jacos_public_profile(text) to anon, authenticated;

/* ------------------------------------------------------------------ hype */

create or replace function public.jacos_hype(p_username text)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_target uuid;
  v_from text;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select user_id into v_target from public.jacos_profiles where username = lower(p_username);
  if v_target is null then raise exception 'no such profile'; end if;
  if v_target = v_uid then raise exception 'You cannot hype yourself.'; end if;
  select username into v_from from public.jacos_profiles where user_id = v_uid;

  insert into public.jacos_hypes (from_id, to_id, from_name)
  values (v_uid, v_target, v_from) on conflict do nothing;

  perform public.jacos_notify(v_target, 'hype', v_from || ' hyped your profile',
    'You will hear about their next upload.', null, '/' || p_username, v_from);
  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_hype(text) to authenticated;

create or replace function public.jacos_unhype(p_username text)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  delete from public.jacos_hypes h
   using public.jacos_profiles p
   where p.user_id = h.to_id and p.username = lower(p_username) and h.from_id = v_uid;
  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_unhype(text) to authenticated;

create or replace function public.jacos_my_hypes()
returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(p.username order by h.created_at desc), '[]'::jsonb)
    from public.jacos_hypes h
    join public.jacos_profiles p on p.user_id = h.to_id
   where h.from_id = auth.uid()
$fn$;
grant execute on function public.jacos_my_hypes() to authenticated;

/* ------------------------------------------------------------ notifications */

create or replace function public.jacos_my_notifications()
returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body,
           'icon_url', n.icon_url, 'link', n.link, 'actor', n.actor,
           'read', n.read, 'created_at', n.created_at)
         order by n.created_at desc), '[]'::jsonb)
    from public.jacos_notifications n
   where n.user_id = auth.uid()
$fn$;
grant execute on function public.jacos_my_notifications() to authenticated;

create or replace function public.jacos_mark_notifications_read()
returns void
language sql security definer
set search_path = public
as $fn$
  update public.jacos_notifications set read = true
   where user_id = auth.uid() and read = false
$fn$;
grant execute on function public.jacos_mark_notifications_read() to authenticated;

/* ---------------------------------------------------------------- moderation */

create or replace function public.jacos_mod_ban(
  p_username text, p_kind text, p_value text, p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor text;
begin
  select username into v_actor from public.jacos_profiles where user_id = auth.uid();
  if v_actor is null or v_actor <> 'buffer' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if lower(p_username) = 'buffer' then raise exception 'You cannot ban yourself.'; end if;

  insert into public.jacos_bans (kind, value, reason, by_username)
  values (p_kind, lower(p_value), p_reason, v_actor)
  on conflict (kind, value) do update set reason = excluded.reason;

  if p_kind = 'account' then
    update public.jacos_profiles
       set is_banned = true, ban_reason = p_reason, updated_at = now()
     where username = lower(p_username);
  end if;

  insert into public.jacos_mod_actions (actor, target, action, kind, detail)
  values (v_actor, lower(p_username), 'ban', p_kind, p_reason);

  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_mod_ban(text, text, text, text) to authenticated;

create or replace function public.jacos_mod_unban(p_username text, p_kind text default 'account')
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor text;
begin
  select username into v_actor from public.jacos_profiles where user_id = auth.uid();
  if v_actor is null or v_actor <> 'buffer' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_kind = 'account' then
    update public.jacos_profiles set is_banned = false, ban_reason = null, updated_at = now()
     where username = lower(p_username);
    delete from public.jacos_bans where kind = 'account' and value = lower(p_username);
  end if;
  insert into public.jacos_mod_actions (actor, target, action, kind)
  values (v_actor, lower(p_username), 'unban', p_kind);
  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_mod_unban(text, text) to authenticated;

/* A banned account must not be able to come back with the same name. */
create or replace function public.jacos_claim_username(p_username text)
returns boolean
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_taken boolean;
  v_banned boolean;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if p_username !~ '^[a-z0-9][a-z0-9_]{1,23}$' then
    raise exception 'Use lowercase letters, digits and _ only.' using errcode = '22023';
  end if;

  select exists (select 1 from public.jacos_profiles
                  where username = lower(p_username) and user_id <> v_uid) into v_taken;
  if v_taken then raise exception 'That username is taken.' using errcode = '23505'; end if;

  select exists (select 1 from public.jacos_bans
                  where kind = 'account' and value = lower(p_username)) into v_banned;
  if v_banned then raise exception 'That name is banned.' using errcode = '42501'; end if;

  insert into public.jacos_profiles (user_id, username) values (v_uid, lower(p_username))
  on conflict (user_id) do update set username = lower(p_username), updated_at = now();
  insert into public.jacos_libraries (user_id) values (v_uid) on conflict (user_id) do nothing;
  return true;
end;
$fn$;
grant execute on function public.jacos_claim_username(text) to authenticated;

/* ------------------------------------------------------------------ storage
   One public bucket for song files. The app uploads to
   `<user_id>/<uuid>.<ext>`; that convention is what the policies check.        */

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('jacos-audio', 'jacos-audio', true, 52428800,
        array['audio/mpeg','audio/mp4','audio/aac','audio/ogg','audio/wav','audio/x-wav','audio/flac','audio/webm'])
on conflict (id) do update
  set public = true,
      file_size_limit = 52428800,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "anyone hears jacos audio" on storage.objects;
create policy "anyone hears jacos audio" on storage.objects
  for select using (bucket_id = 'jacos-audio');

drop policy if exists "uploaders write jacos audio" on storage.objects;
create policy "uploaders write jacos audio" on storage.objects
  for insert with check (
    bucket_id = 'jacos-audio'
    and auth.uid() is not null
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "uploaders replace jacos audio" on storage.objects;
create policy "uploaders replace jacos audio" on storage.objects
  for update using (
    bucket_id = 'jacos-audio' and (storage.foldername(name))[1] = auth.uid()::text
  );

/* ==========================================================================
   Live updates (v0.4.6)
   --------------------------------------------------------------------------
   Opening two tabs and hyping someone in one of them used to leave the other
   tab showing the old number until a reload: every page fetched once on mount
   and never again. The fix is one append-only table, published over realtime,
   that anything meaningful writes a row to. Pages subscribe to it and refetch
   the numbers they show.

   Pings are written by *triggers* on the tables that matter, plus explicitly
   where a change would otherwise be invisible (a hype, a cleaned-up queue).
   ========================================================================== */

create table if not exists public.jacos_pings (
  seq     bigint generated always as identity,
  id      uuid not null default gen_random_uuid(),
  kind    text not null,
  payload jsonb not null default '{}'::jsonb,
  at      timestamptz not null default now(),
  primary key (id, at)
) partition by range (at);

create table if not exists public.jacos_pings_now partition of public.jacos_pings
  for values from ('2020-01-01') to ('2100-01-01');

alter table public.jacos_pings enable row level security;
drop policy if exists "pings are readable" on public.jacos_pings;
create policy "pings are readable" on public.jacos_pings for select using (true);
grant select on public.jacos_pings to anon, authenticated;
alter publication supabase_realtime add table public.jacos_pings;

create or replace function public.jacos_ping(p_kind text, p_payload jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public
as $fn$
  insert into public.jacos_pings (kind, payload) values (p_kind, coalesce(p_payload, '{}'::jsonb))
$fn$;

create or replace function public.jacos_ping_trigger()
returns trigger language plpgsql security definer set search_path = public
as $fn$
begin
  insert into public.jacos_pings (kind, payload)
  values (tg_argv[0], jsonb_build_object('table', tg_table_name, 'op', tg_op));
  return null;
end;
$fn$;

drop trigger if exists jacos_ping_uploads on public.jacos_uploads;
create trigger jacos_ping_uploads after insert or update or delete on public.jacos_uploads
  for each statement execute function public.jacos_ping_trigger('uploads');
drop trigger if exists jacos_ping_notifs on public.jacos_notifications;
create trigger jacos_ping_notifs after insert or update or delete on public.jacos_notifications
  for each statement execute function public.jacos_ping_trigger('notifs');
drop trigger if exists jacos_ping_profiles on public.jacos_profiles;
create trigger jacos_ping_profiles after update on public.jacos_profiles
  for each statement execute function public.jacos_ping_trigger('profiles');
drop trigger if exists jacos_ping_hypes on public.jacos_hypes;
create trigger jacos_ping_hypes after insert or delete on public.jacos_hypes
  for each statement execute function public.jacos_ping_trigger('hypes');

/* Everyone who has hyped this profile — the list behind the Hypes number. */
create or replace function public.jacos_hypes_of(p_username text)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'username', p.username, 'name', p.display_name,
           'avatar_url', p.pfp_track->>'artwork_url', 'at', h.created_at)
         order by h.created_at desc), '[]'::jsonb)
    from public.jacos_hypes h
    join public.jacos_profiles p on p.user_id = h.from_id
   where h.to_id = (select user_id from public.jacos_profiles where username = lower(p_username))
$fn$;
grant execute on function public.jacos_hypes_of(text) to anon, authenticated;

/* ==========================================================================
   Profile themes (v0.4.7)
   --------------------------------------------------------------------------
   An accent colour saved on the account and applied only while someone is on
   `/<user>` — the client paints it and takes it back off on navigation, so a
   visitor's own theme is never overwritten beyond that page.
   ========================================================================== */

alter table public.jacos_profiles add column if not exists theme text not null default 'default';

create or replace function public.jacos_set_profile_theme(p_theme text)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_theme text := lower(coalesce(p_theme, 'default'));
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if v_theme not in ('default','orange','sunset','violet','ocean','forest','rose','mono') then
    raise exception 'unknown theme' using errcode = '22023';
  end if;
  update public.jacos_profiles set theme = v_theme, updated_at = now() where user_id = v_uid;
  return jsonb_build_object('ok', true, 'theme', v_theme);
end;
$fn$;
grant execute on function public.jacos_set_profile_theme(text) to authenticated;

/* unblocks: the uploader's own picture, and a real `id` for every row */
create or replace function public.jacos_unblocked_versions(
  p_track_id bigint, p_title text, p_artist text
) returns jsonb
language sql stable security definer
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'upload_id', u.id, 'title', u.title, 'slug', u.slug,
           'username', u.username, 'audio_path', u.audio_path,
           'duration_ms', u.duration_ms, 'artwork_url', u.artwork_url,
           'avatar_url', p.pfp_track->>'artwork_url',
           'plays', u.plays)
         order by u.created_at), '[]'::jsonb)
    from public.jacos_unblocks x
    join public.jacos_uploads u on u.id = x.upload_id
    left join public.jacos_profiles p on p.user_id = u.user_id and p.username = u.username
   where u.status = 'approved'
     and (
       (p_track_id is not null and x.sc_track_id = p_track_id)
       or x.match_key = public.jacos_match_key(p_title, p_artist)
     )
$fn$;
grant execute on function public.jacos_unblocked_versions(bigint, text, text) to anon, authenticated;

/* ====================================================================== 0.4.9
 * Unblock requests, fame history, likes, the song catalogue, custom themes.
 * ---------------------------------------------------------------------- */

/* Each unblock knows the page it stands in for, so the owner can look at the
 * blocked song before accepting and the request can name it. */
alter table public.jacos_unblocks add column if not exists sc_link text;
alter table public.jacos_unblock_requests add column if not exists sc_link text;

/* A profile colour picked from a wheel. */
alter table public.jacos_profiles add column if not exists theme_custom text;

/* A request is one row per blocked song; everyone but the asker is notified. */
create table if not exists public.jacos_unblock_requests (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references auth.users(id) on delete cascade,
  requester_name text,
  sc_track_id bigint,
  title text not null,
  artist text,
  link text,
  sc_link text,
  status text not null default 'open' check (status in ('open', 'claimed', 'fulfilled')),
  fulfilled_by text,
  fulfilled_upload uuid,
  created_at timestamptz not null default now()
);

/* Everybody's likes on a JACo's song (separate from your private likes list). */
create table if not exists public.jacos_song_likes (
  upload_id uuid not null references public.jacos_uploads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (upload_id, user_id)
);

/* Fame is a ledger, not a number: every award keeps its reason and time. */
create table if not exists public.jacos_fame_log (
  id bigint generated by default as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount integer not null,
  reason text not null,
  detail text,
  created_at timestamptz not null default now()
);

create or replace function public.jacos_fame_of(p_username text)
returns jsonb language plpgsql stable security definer set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_mine boolean;
begin
  select * into v_profile
    from public.jacos_profiles
   where username = lower(p_username);
  if v_profile.user_id is null then return '[]'::jsonb; end if;

  v_mine := auth.uid() is not distinct from v_profile.user_id;
  if (v_profile.is_banned or not v_profile.is_public or v_profile.hide_fame) and not v_mine then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'amount', f.amount, 'reason', f.reason, 'detail', f.detail, 'at', f.created_at)
           order by f.created_at desc, f.id desc)
      from public.jacos_fame_log f
     where f.user_id = v_profile.user_id
  ), '[]'::jsonb);
end;
$fn$;
grant execute on function public.jacos_fame_of(text) to anon, authenticated;

/*
 * Reads used by the client
 *   jacos_fame_of(username)        → [{amount, reason, detail, at}]
 *   jacos_all_songs(limit)         → the /songs catalogue
 *   jacos_unblock_requests()       → open + recent requests
 *   jacos_toggle_song_like(u, s)   → {liked, likes}
 *   jacos_request_unblock(track)   → {ok, id, already?}
 *   jacos_set_profile_theme(t, c)  → {ok, theme, custom}
 * Bodies live in Supabase; the definitions above are mirrored there on apply.
 */

/*
 * The /songs catalogue: every accepted upload, with the audio path a play needs.
 * Omitting `audio_path` here was the "Cannot read properties of undefined
 * (reading 'split')" crash — a card built a track from a row that had no file.
 */
create or replace function public.jacos_all_songs(p_limit integer default 200)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.upload_id, 'upload_id', s.upload_id,
           'title', s.title, 'slug', s.slug, 'username', s.username,
           'description', s.description, 'audio_path', s.audio_path,
           'duration_ms', s.duration_ms, 'artwork_url', s.artwork_url,
           'created_at', s.created_at, 'plays', s.plays,
           'is_unblock', s.is_unblock, 'unblocks_link', s.unblocks_link,
           'likes', (select count(*) from public.jacos_song_likes l where l.upload_id = s.upload_id),
           'avatar_url', p.pfp_track->>'artwork_url')
         order by s.created_at desc), '[]'::jsonb)
    from (
      select u.id as upload_id, u.title, u.slug, u.username, u.description,
             u.audio_path, u.duration_ms, u.artwork_url, u.created_at, u.plays, u.user_id,
             exists (select 1 from public.jacos_unblocks x where x.upload_id = u.id) as is_unblock,
             (select x.sc_link from public.jacos_unblocks x where x.upload_id = u.id limit 1) as unblocks_link
        from public.jacos_uploads u
       where u.status = 'approved'
       order by u.created_at desc
       limit greatest(1, least(500, coalesce(p_limit, 200)))
    ) s
    left join public.jacos_profiles p on p.user_id = s.user_id
$fn$;
grant execute on function public.jacos_all_songs(integer) to anon, authenticated;

/* The review queue needs the blocked page, not just the title. */
create or replace function public.jacos_pending_uploads()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'username', u.username, 'title', u.title, 'slug', u.slug,
           'description', u.description, 'audio_path', u.audio_path, 'duration_ms', u.duration_ms,
           'artwork_url', u.artwork_url, 'status', u.status, 'created_at', u.created_at,
           'unblocks', coalesce((
             select jsonb_agg(jsonb_build_object(
               'sc_track_id', x.sc_track_id, 'title', x.sc_title, 'artist', x.sc_artist,
               'link', x.sc_link, 'match_key', x.match_key))
               from public.jacos_unblocks x where x.upload_id = u.id), '[]'::jsonb))
         order by u.created_at), '[]'::jsonb)
    from public.jacos_uploads u
   where u.status = 'pending'
     and exists (select 1 from public.jacos_profiles p where p.user_id = auth.uid() and p.username = 'buffer')
$fn$;
grant execute on function public.jacos_pending_uploads() to authenticated;

/* Who wants to hear when a request lands. Saying yes is the same as caring:
   you get notified, and you hype whoever delivered the file. */
create table if not exists public.jacos_unblock_watches (
  request_id uuid not null references public.jacos_unblock_requests(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (request_id, user_id)
);

/*
 * THE BUG this fixed: tables created by a migration without their grants make
 * the SECURITY DEFINER functions that touch them fail halfway through. Asking
 * for an unblock committed the request row, then died writing the
 * notifications — so the asker saw "sent" and nobody was ever told. Every new
 * table now grants explicitly, and default privileges cover the next ones.
 */
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on all tables in schema public to anon;
grant usage, select, update on all sequences in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant select on tables to anon;
alter default privileges in schema public grant usage, select on sequences to authenticated;

/* Reads/writes for the blocked-song loop:
 *   jacos_unblock_state(track)        → {status, you_requested, watching, requester}
 *   jacos_watch_unblock(track, bool)  → {ok, watching}
 * Bodies live in Supabase; mirrored on apply.
 */

/* ---------------------------------------------------------------- 0.5.0 --- */

/* Every app version, so "what's new" is one row per version, not per reload. */
create table if not exists public.jacos_releases (
  version text primary key,
  released_at timestamptz not null default now()
);
grant select on public.jacos_releases to anon, authenticated;

/*
 * Called on every load with the running version. The first load of a version
 * inserts the row and notifies everyone once; every later load is a no-op, so a
 * refresh never re-pings. The link carries the release anchor, so the
 * "view changelog" button lands on that exact entry.
 */
create or replace function public.jacos_announce_release(p_version text, p_headline text default null)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_new boolean := false;
begin
  if coalesce(p_version, '') = '' then return jsonb_build_object('ok', false); end if;

  insert into public.jacos_releases (version) values (p_version)
  on conflict (version) do nothing;
  v_new := found;

  if v_new then
    insert into public.jacos_notifications (user_id, kind, title, body, link, actor)
    select p.user_id, 'release',
           'JACo''s updated to v' || p_version,
           'To see what changed, please view the changelog!',
           '/changelog#v' || p_version, null
      from public.jacos_profiles p
     where coalesce(p.is_banned, false) = false;
    perform public.jacos_ping('release', jsonb_build_object('version', p_version));
  end if;

  return jsonb_build_object('ok', true, 'new', v_new, 'version', p_version);
end;
$fn$;
grant execute on function public.jacos_announce_release(text, text) to anon, authenticated;

/* ---------------------------------------------------------------- 0.5.1 --- */

/*
 * Someone's most played.
 *
 * Play counts are a listening history, so this is the one place that decides
 * who may read it: the owner, and anyone when the profile is public and keeps
 * Most played visible. A private/banned profile, or a public profile that hides
 * Most played, answers `private: true` with no tracks.
 */
create or replace function public.jacos_most_played(p_username text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_mine boolean;
begin
  select * into v_profile from public.jacos_profiles where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;
  v_mine := auth.uid() is not distinct from v_profile.user_id;

  if (not v_profile.is_public or coalesce(v_profile.is_banned, false)) and not v_mine then
    return jsonb_build_object('username', v_profile.username, 'private', true, 'plays', 0, 'tracks', '[]'::jsonb);
  end if;

  -- Hiding Most played must also protect this RPC, not only the profile payload.
  -- Plays has its own switch, so its public count may remain visible while the
  -- track-by-track list is withheld.
  if v_profile.hide_most_played and not v_mine then
    return jsonb_build_object(
      'username', v_profile.username,
      'private', true,
      'plays', case when v_profile.hide_plays then 0 else v_profile.plays end,
      'tracks', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'username', v_profile.username,
    'private', false,
    'plays', case when v_profile.hide_plays and not v_mine then 0 else v_profile.plays end,
    'tracks', coalesce(v_profile.top_tracks, '[]'::jsonb));
end;
$fn$;
grant execute on function public.jacos_most_played(text) to anon, authenticated;

/* ---------------------------------------------------------------- 0.6.0 --- */

/*
 * An unblock request is a page.
 *
 * The request notification used to link to '/songs', so "someone asked for this
 * song" landed you on every song on the site. Each request now has `/request/<id>`
 * with the song, the asker, and a way to submit a file.
 */
create or replace function public.jacos_unblock_request(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $fn$
declare r public.jacos_unblock_requests;
begin
  select * into r from public.jacos_unblock_requests where id = p_id;
  if r.id is null then return null; end if;
  return jsonb_build_object(
    'id', r.id, 'requester', r.requester_name, 'title', r.title, 'artist', r.artist,
    'link', r.link, 'sc_link', r.sc_link, 'sc_track_id', r.sc_track_id,
    'status', r.status, 'fulfilled_by', r.fulfilled_by, 'at', r.created_at);
end;
$fn$;
grant execute on function public.jacos_unblock_request(uuid) to anon, authenticated;

/* `jacos_request_unblock` now links the notification to `/request/<id>` instead
   of `/songs`; see the function body in Supabase (unchanged otherwise). */

/*
 * Fame adds up.
 *
 * An accepted unblock was awarding `1 + 10` because the song's +1 was added to
 * the unblock's +10. It is 10, in total. The review function in Supabase carries
 * this fix (`v_fame := case when v_unblocks > 0 then 10 else 1 end`).
 */

/* ==========================================================================
   0.7.0
   -------------------------------------------------------------------------- */

/*
 * The song card a shared link builds needs the id of the blocked track it
 * stands in for, so the preview can show that song's real cover.
 */
create or replace function public.jacos_song(p_username text, p_slug text)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select jsonb_build_object(
    'id', u.id, 'username', u.username, 'title', u.title, 'slug', u.slug,
    'description', u.description, 'audio_path', u.audio_path,
    'duration_ms', u.duration_ms, 'artwork_url', u.artwork_url,
    'plays', u.plays, 'created_at', u.created_at,
    'likes', (select count(*) from public.jacos_song_likes l where l.upload_id = u.id),
    'is_unblock', exists (select 1 from public.jacos_unblocks x where x.upload_id = u.id),
    'unblock_track_id', (select x.sc_track_id from public.jacos_unblocks x
                          where x.upload_id = u.id and x.sc_track_id is not null limit 1))
    from public.jacos_uploads u
   where u.username = lower(p_username) and u.slug = lower(p_slug) and u.status = 'approved'
$fn$;

/*
 * Notifications: reading one, or all of them.
 *
 * The one-argument form is the one the app calls now (p_id null means "all");
 * the zero-argument form is kept because 0.6.0 clients call it.
 */
create or replace function public.jacos_mark_notifications_read(p_id bigint default null)
returns void language sql security definer set search_path = public
as $fn$
  update public.jacos_notifications set read = true
   where user_id = auth.uid() and read = false
     and (p_id is null or id = p_id)
$fn$;
grant execute on function public.jacos_mark_notifications_read(bigint) to authenticated;

drop function if exists public.jacos_mark_notifications_read();
create function public.jacos_mark_notifications_read()
returns void language sql security definer set search_path = public
as $fn$
  update public.jacos_notifications set read = true
   where user_id = auth.uid() and read = false
$fn$;
grant execute on function public.jacos_mark_notifications_read() to authenticated;

/*
 * Liking a song from a profile.
 *
 * Two bugs lived here. `jacos_toggle_song_like` flipped whatever the server
 * thought, so a quick second press (or a retry after a slow response) landed
 * back where it started. And `jacos_song_likes_of` only returned songs that
 * somebody had liked, so a song with no likes came back with no entry at all and
 * the heart's count fell back to zero on every refresh. Both are fixed: the
 * toggle is told the state the press wants, and the tallies are asked for the
 * exact slugs on screen.
 */
create or replace function public.jacos_toggle_song_like(
  p_username text, p_slug text, p_liked boolean default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_liked boolean;
  v_count integer;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select id into v_id from public.jacos_uploads
   where username = lower(p_username) and slug = lower(p_slug) and status = 'approved';
  if v_id is null then raise exception 'no such song'; end if;

  v_liked := coalesce(p_liked, not exists (
    select 1 from public.jacos_song_likes where upload_id = v_id and user_id = v_uid));

  if v_liked then
    insert into public.jacos_song_likes (upload_id, user_id) values (v_id, v_uid)
      on conflict do nothing;
  else
    delete from public.jacos_song_likes where upload_id = v_id and user_id = v_uid;
  end if;

  select count(*) into v_count from public.jacos_song_likes where upload_id = v_id;
  return jsonb_build_object('liked', v_liked, 'likes', v_count);
end;
$fn$;
grant execute on function public.jacos_toggle_song_like(text, text, boolean) to authenticated;

create or replace function public.jacos_song_likes_of(p_username text, p_slugs text[] default null)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select jsonb_build_object(
    'likes', coalesce((
      select jsonb_object_agg(x.slug, x.n)
        from (select u.slug, count(l.user_id) as n
                from public.jacos_uploads u
                left join public.jacos_song_likes l on l.upload_id = u.id
               where u.username = lower(p_username) and u.status = 'approved'
                 and (p_slugs is null or u.slug = any (p_slugs))
               group by u.slug) x), '{}'::jsonb),
    'liked', coalesce((
      select jsonb_agg(u.slug)
        from public.jacos_uploads u
        join public.jacos_song_likes l on l.upload_id = u.id
       where u.username = lower(p_username) and u.status = 'approved'
         and l.user_id = auth.uid()), '[]'::jsonb))
$fn$;
grant execute on function public.jacos_song_likes_of(text, text[]) to anon, authenticated;

/*
 * A fulfilled unblock request leaves the inbox.
 *
 * Once the song is live, the "someone asked for this to be unblocked"
 * notification points at a page that is already finished, and they piled up.
 * Rows whose link is a request that is now fulfilled are dropped from the feed;
 * nothing is deleted, and every other kind is untouched.
 */
create or replace function public.jacos_my_notifications()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body,
        'icon_url', n.icon_url, 'link', n.link, 'actor', n.actor,
        'read', n.read, 'created_at', n.created_at)
      order by n.created_at desc),
    '[]'::jsonb)
    from public.jacos_notifications n
   where n.user_id = auth.uid()
     and not (
       n.kind in ('unblock_fulfilled', 'unblock_taken', 'unblock_request')
       and exists (
         select 1 from public.jacos_unblock_requests r
          where r.status = 'fulfilled'
            and n.link = '/request/' || r.id::text))
$fn$;
grant execute on function public.jacos_my_notifications() to authenticated;

/* ==========================================================================
   0.8.0
   -------------------------------------------------------------------------- */

/*
 * Identity.
 *
 *  - every account gets a JACo's ID: a prime number, minted once and never
 *    reused, shown only in App settings;
 *  - the owner is a flag on the profile, not a username, so renaming the account
 *    does not hand the mod panel to whoever takes the old name;
 *  - usernames are 3 to 20 characters and can be changed once every ten
 *    minutes, with the old name freed immediately.
 */
alter table public.jacos_profiles add column if not exists jaco_id bigint unique;
alter table public.jacos_profiles add column if not exists username_changed_at timestamptz;
alter table public.jacos_profiles add column if not exists is_site_owner boolean not null default false;
create sequence if not exists public.jacos_prime_seq start 1009 increment 1;

create or replace function public.jacos_is_prime(n bigint)
returns boolean language plpgsql immutable as $fn$
declare i bigint;
begin
  if n is null or n < 2 then return false; end if;
  if n < 4 then return true; end if;
  if n % 2 = 0 then return false; end if;
  i := 3;
  while i * i <= n loop
    if n % i = 0 then return false; end if;
    i := i + 2;
  end loop;
  return true;
end;
$fn$;

create or replace function public.jacos_next_prime()
returns bigint language plpgsql as $fn$
declare v bigint;
begin
  loop
    v := nextval('public.jacos_prime_seq');
    if public.jacos_is_prime(v) then return v; end if;
  end loop;
end;
$fn$;

alter table public.jacos_profiles alter column jaco_id set default public.jacos_next_prime();

/* ownership by flag, everywhere the old code compared a username */
create or replace function public.jacos_is_owner()
returns boolean language sql stable security definer set search_path = public
as $fn$
  select exists (select 1 from public.jacos_profiles where user_id = auth.uid() and is_site_owner)
$fn$;

create or replace function public.jacos_me()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select jsonb_build_object(
           'username', p.username, 'display_name', p.display_name,
           'jaco_id', p.jaco_id, 'is_site_owner', p.is_site_owner,
           'username_changed_at', p.username_changed_at,
           'can_change_username_in', coalesce(greatest(0, ceil(extract(epoch from (
              coalesce(p.username_changed_at, to_timestamp(0)) + interval '10 minutes' - now())))::int, 0)))
    from public.jacos_profiles p where p.user_id = auth.uid()
$fn$;
grant execute on function public.jacos_me() to authenticated;

create or replace function public.jacos_change_username(p_username text)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_old text;
  v_new text := lower(trim(p_username));
  v_last timestamptz;
  v_wait integer;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select username, username_changed_at into v_old, v_last
    from public.jacos_profiles where user_id = v_uid;
  if v_old is null then raise exception 'no profile'; end if;
  if v_new = v_old then return jsonb_build_object('ok', true, 'username', v_old); end if;

  if v_last is not null and v_last > now() - interval '10 minutes' then
    v_wait := ceil(extract(epoch from (v_last + interval '10 minutes' - now())))::int;
    raise exception 'You can change your username again in % seconds.', v_wait using errcode = '22023';
  end if;

  if v_new !~ '^[a-z0-9][a-z0-9_]{1,19}$' then
    raise exception 'Usernames are 3 to 20 characters: letters, digits and _ only.' using errcode = '22023';
  end if;
  if exists (select 1 from public.jacos_profiles where username = v_new and user_id <> v_uid) then
    raise exception 'That username is taken.' using errcode = '23505';
  end if;

  update public.jacos_profiles
     set username = v_new, username_changed_at = now(), updated_at = now()
   where user_id = v_uid;

  update public.jacos_uploads set username = v_new where user_id = v_uid;
  update public.jacos_bans set value = v_new where kind = 'account' and value = v_old;

  update public.jacos_notifications
     set link = '/' || v_new || substr(link, length(v_old) + 2)
   where link like '/' || v_old || '/%';

  return jsonb_build_object('ok', true, 'username', v_new, 'previous', v_old);
end;
$fn$;
grant execute on function public.jacos_change_username(text) to authenticated;

create or replace function public.jacos_username_change_wait()
returns integer language plpgsql stable security definer set search_path = public
as $fn$
declare
  v_last timestamptz;
  v_seconds integer;
begin
  select username_changed_at into v_last from public.jacos_profiles where user_id = auth.uid();
  if v_last is null then return 0; end if;
  v_seconds := ceil(extract(epoch from (v_last + interval '10 minutes' - now())))::int;
  if v_seconds < 0 then return 0; end if;
  return v_seconds;
end;
$fn$;
grant execute on function public.jacos_username_change_wait() to authenticated;

/* names are 3-20 characters of lowercase letters, digits and _ */
create or replace function public.jacos_claim_username(p_username text)
returns boolean language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_name text := lower(trim(p_username));
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if v_name !~ '^[a-z0-9][a-z0-9_]{1,19}$' then
    raise exception 'Usernames are 3 to 20 characters: letters, digits and _ only.' using errcode = '22023';
  end if;
  if exists (select 1 from public.jacos_profiles where username = v_name and user_id <> v_uid) then
    raise exception 'That username is taken.' using errcode = '23505';
  end if;

  insert into public.jacos_profiles (user_id, username) values (v_uid, v_name)
  on conflict (user_id) do update set username = v_name, updated_at = now();
  insert into public.jacos_libraries (user_id) values (v_uid) on conflict (user_id) do nothing;
  return true;
end;
$fn$;
grant execute on function public.jacos_claim_username(text) to authenticated;

/*
 * Leaderboard: three boards, twenty places, one call. Private profiles are not
 * ranked — somebody who hid their numbers should not have them compared.
 */
create or replace function public.jacos_leaderboard(p_limit integer default 20)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  with people as (
    select p.user_id, p.username, p.display_name, p.plays, p.fame,
           p.pfp_track->>'artwork_url' as avatar_url,
           (select count(*) from public.jacos_hypes h where h.to_id = p.user_id) as hypes
      from public.jacos_profiles p
     where p.is_public and not p.is_banned
  )
  select jsonb_build_object(
    'plays', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url,
               'value', plays) order by plays desc, username asc)
             from (select * from people where plays > 0 order by plays desc, username asc limit p_limit) x), '[]'::jsonb),
    'fame', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url,
               'value', fame) order by fame desc, username asc)
             from (select * from people where fame > 0 order by fame desc, username asc limit p_limit) y), '[]'::jsonb),
    'hypes', coalesce((select jsonb_agg(jsonb_build_object(
               'username', username, 'display_name', display_name, 'avatar_url', avatar_url,
               'value', hypes) order by hypes desc, username asc)
             from (select * from people where hypes > 0 order by hypes desc, username asc limit p_limit) z), '[]'::jsonb))
$fn$;
grant execute on function public.jacos_leaderboard(integer) to anon, authenticated;

/* Following: everyone a profile hyped. Hypes (the other side) is jacos_hypes_of. */
create or replace function public.jacos_hype_people_of(p_username text, p_limit integer default 200)
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'username', x.username, 'name', x.display_name,
           'avatar_url', x.avatar_url, 'fame', x.fame, 'at', x.at)
         order by x.at desc), '[]'::jsonb)
    from (
      select p.username, p.display_name, p.pfp_track->>'artwork_url' as avatar_url,
             p.fame, h.created_at as at
        from public.jacos_hypes h
        join public.jacos_profiles p on p.user_id = h.to_id
       where h.from_id = (select user_id from public.jacos_profiles where username = lower(p_username))
       order by h.created_at desc
       limit greatest(1, least(500, coalesce(p_limit, 200)))) x
$fn$;
grant execute on function public.jacos_hype_people_of(text, integer) to anon, authenticated;

/*
 * Uploads: the review notification and the review link belong to whoever holds
 * the owner flag. Both used to be hard-wired to @buffer and to a /buffer/…
 * URL, which broke the moment the owner renamed the account — and pointed a
 * stranger who took the name at a notification that was not theirs.
 */
create or replace function public.jacos_submit_upload(p_upload jsonb, p_unblocks jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_owner uuid;
  v_id uuid;
  v_item jsonb;
  v_link text;
  v_req  public.jacos_unblock_requests;
  v_key  text;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select username into v_name from public.jacos_profiles where user_id = v_uid;
  if v_name is null then raise exception 'no profile'; end if;
  if jsonb_array_length(coalesce(p_unblocks, '[]'::jsonb)) > 3 then
    raise exception 'An upload can unblock at most three songs.';
  end if;

  select user_id into v_owner from public.jacos_profiles where is_site_owner order by created_at limit 1;

  insert into public.jacos_uploads (
    user_id, username, title, slug, description, audio_path, audio_bytes,
    duration_ms, mime, artwork_url
  ) values (
    v_uid, v_name,
    left(coalesce(p_upload->>'title', ''), 120),
    lower(p_upload->>'slug'),
    left(coalesce(p_upload->>'description', ''), 600),
    p_upload->>'audio_path',
    coalesce((p_upload->>'audio_bytes')::bigint, 0),
    coalesce((p_upload->>'duration_ms')::bigint, 0),
    p_upload->>'mime',
    p_upload->>'artwork_url'
  ) returning id into v_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_unblocks, '[]'::jsonb))
  loop
    v_key := public.jacos_match_key(v_item->>'title', v_item->>'artist');
    v_link := nullif(v_item->>'link', '');
    if v_link is null then
      v_link := '/soundcloud/' || coalesce(nullif(v_item->>'artist', ''), 'unknown') || '/' ||
                regexp_replace(lower(coalesce(v_item->>'title', '')), '[^a-z0-9]+', '-', 'g');
    end if;

    insert into public.jacos_unblocks (upload_id, sc_track_id, sc_title, sc_artist, match_key, sc_link)
    values (v_id,
            nullif(v_item->>'sc_track_id', '')::bigint,
            coalesce(v_item->>'title', ''),
            v_item->>'artist',
            v_key,
            v_link);

    if v_key is not null then
      select r.* into v_req from public.jacos_unblock_requests r
       where r.status = 'open'
         and (r.link = v_link
              or public.jacos_match_key(r.title, coalesce(r.artist, '')) = v_key)
       order by r.created_at asc limit 1;
      if v_req.id is not null then
        update public.jacos_unblock_requests
           set status = 'claimed', fulfilled_by = v_name, fulfilled_upload = v_id
         where id = v_req.id;
        perform public.jacos_notify(
          v_req.requester, 'unblock_claimed',
          'Someone is already on it',
          v_name || ' sent an unblock of “' || v_req.title || '” — it goes live once the site owner accepts it.',
          null, '/notifications', v_name);
        perform public.jacos_ping('unblock_requests', jsonb_build_object('claimed', v_req.id));
      elsif exists (
        select 1 from public.jacos_unblock_requests r
         where r.status in ('claimed', 'fulfilled')
           and (r.link = v_link
                or public.jacos_match_key(r.title, coalesce(r.artist, '')) = v_key)
      ) then
        perform public.jacos_notify(
          v_uid, 'unblock_taken',
          'Request already fulfilled',
          'Somebody already sent an unblock for “' || coalesce(v_item->>'title', '') || '”. Yours will still be reviewed.',
          null, '/songs', null);
      end if;
    end if;
  end loop;

  if v_owner is not null then
    perform public.jacos_notify(
      v_owner,
      'mod', 'New song waiting for review',
      v_name || ' uploaded “' || (p_upload->>'title') || '”'
        || case when jsonb_array_length(coalesce(p_unblocks, '[]'::jsonb)) > 0
                then ' as an unblock' else '' end,
      p_upload->>'artwork_url', '/notifications', v_name);
  end if;

  perform public.jacos_ping('uploads', jsonb_build_object('id', v_id));
  return jsonb_build_object('id', v_id, 'status', 'pending');
end;
$fn$;

/* the table constraint enforces the same shape as the functions above */
alter table public.jacos_profiles drop constraint if exists jacos_profiles_username_shape;
alter table public.jacos_profiles add constraint jacos_profiles_username_shape
  check (username ~ '^[a-z0-9][a-z0-9_]{1,19}$');

/* ==========================================================================
   0.9.0
   ========================================================================== */

/*
 * Badges, and a second owner.
 *
 * `is_site_owner` is the permission; `badge` is the label. Keeping them apart
 * is what lets the personal account hold the same powers without being
 * introduced to visitors as *the* site owner.
 *
 * Applied once, by hand, to the live project:
 *   update public.jacos_profiles
 *      set is_site_owner = true,
 *          badge = 'Buffer''s Personal Account'
 *    where jaco_id = 1031;
 */
alter table public.jacos_profiles add column if not exists badge text;
alter table public.jacos_profiles drop constraint if exists jacos_profiles_badge_len;
alter table public.jacos_profiles add constraint jacos_profiles_badge_len
  check (badge is null or length(badge) between 2 and 32);

/* Section privacy flags were created with the other profile columns above. */

/*
 * Hypes and Following are never private. There is deliberately no hide_hypes
 * column: the pair is the public record of who wants to hear what, and a
 * "hide who hyped me" switch would make the site's own history unreadable.
 */

drop function if exists public.jacos_update_profile(text, text, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean);

create or replace function public.jacos_update_profile(
  p_display_name text, p_bio text, p_is_public boolean,
  p_hide_plays boolean, p_hide_likes boolean, p_hide_playlists boolean,
  p_hide_fame boolean, p_hide_songs boolean default null,
  -- Keep the new setting optional so already-open 0.9.6 tabs can still save.
  p_hide_most_played boolean default null)
returns void language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  update public.jacos_profiles
     set display_name     = coalesce(p_display_name, display_name),
         bio              = coalesce(p_bio, bio),
         is_public        = coalesce(p_is_public, is_public),
         hide_plays       = coalesce(p_hide_plays, hide_plays),
         hide_most_played = coalesce(p_hide_most_played, hide_most_played),
         hide_likes       = coalesce(p_hide_likes, hide_likes),
         hide_playlists   = coalesce(p_hide_playlists, hide_playlists),
         hide_fame        = coalesce(p_hide_fame, hide_fame),
         hide_songs       = coalesce(p_hide_songs, hide_songs),
         updated_at       = now()
   where user_id = v_uid;
end;
$fn$;
grant execute on function public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;

/*
 * Forgetting a play.
 *
 * The profile's play counter and Most played list live on the server; the
 * browser keeps its own copy for offline use. Removing a row only cleared the
 * browser, so the song stayed on the profile — "I removed it and it is still
 * there". These two are the server half.
 */
create or replace function public.jacos_forget_play(p_track_id text)
returns integer language plpgsql security definer set search_path = public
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
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if v_id is null or v_id = '' then return 0; end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb) on conflict (user_id) do nothing;
  select payload into v_payload from public.jacos_libraries where user_id = v_uid for update;
  select coalesce(track_plays, '{}'::jsonb), coalesce(top_tracks, '[]'::jsonb)
    into v_counts, v_top from public.jacos_profiles where user_id = v_uid for update;
  if not found then return 0; end if;

  v_gone := case when coalesce(v_counts->>v_id, '') ~ '^[0-9]+$' then (v_counts->>v_id)::bigint else 0 end;
  v_counts := v_counts - v_id;
  v_top := coalesce((
    select jsonb_agg(card order by (card->>'plays')::bigint desc, card->>'id' asc)
      from jsonb_array_elements(case when jsonb_typeof(v_top) = 'array' then v_top else '[]'::jsonb end) as cards(card)
     where (card->>'id') is distinct from v_id
  ), '[]'::jsonb);
  v_payload := jsonb_set(
    v_payload, '{play_counts}',
    (case when jsonb_typeof(v_payload->'play_counts') = 'object' then v_payload->'play_counts' else '{}'::jsonb end) - v_id,
    true
  );
  update public.jacos_libraries set payload = v_payload, updated_at = now() where user_id = v_uid;

  select coalesce(sum(value::bigint), 0) into v_total
    from jsonb_each_text(v_counts) as counts(key, value) where value ~ '^[0-9]+$';
  update public.jacos_profiles
     set plays = v_total, track_plays = v_counts, top_tracks = v_top, updated_at = now()
   where user_id = v_uid;
  return v_gone::integer;
end;
$fn$;
revoke all on function public.jacos_forget_play(text) from public, anon;
grant execute on function public.jacos_forget_play(text) to authenticated;

create or replace function public.jacos_clear_plays()
returns void language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_payload jsonb;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;

  insert into public.jacos_libraries (user_id, payload)
  values (v_uid, '{}'::jsonb) on conflict (user_id) do nothing;
  select payload into v_payload from public.jacos_libraries where user_id = v_uid for update;
  v_payload := jsonb_set(v_payload, '{play_counts}', '{}'::jsonb, true);
  v_payload := jsonb_set(v_payload, '{recent}', '[]'::jsonb, true);
  update public.jacos_libraries set payload = v_payload, updated_at = now() where user_id = v_uid;
  update public.jacos_profiles
     set plays = 0, track_plays = '{}'::jsonb, top_tracks = '[]'::jsonb, updated_at = now()
   where user_id = v_uid;
end;
$fn$;
revoke all on function public.jacos_clear_plays() from public, anon;
grant execute on function public.jacos_clear_plays() to authenticated;

/* --------------------------------------------------------------------------
   0.9.2: a hype notification is about a person, so it opens that person
   -------------------------------------------------------------------------- */
create or replace function public.jacos_hype(p_username text)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_target uuid;
  v_from text;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select user_id into v_target from public.jacos_profiles where username = lower(p_username);
  if v_target is null then raise exception 'no such profile'; end if;
  if v_target = v_uid then raise exception 'You cannot hype yourself.'; end if;
  select username into v_from from public.jacos_profiles where user_id = v_uid;

  insert into public.jacos_hypes (from_id, to_id, from_name)
  values (v_uid, v_target, v_from) on conflict do nothing;

  /* the notification points at the person who hyped you, not at your own page:
     pressing "X hyped your profile" should open X */
  perform public.jacos_notify(v_target, 'hype', v_from || ' hyped your profile',
    'You will hear about their next upload.', null, '/' || v_from, v_from);
  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_hype(text) to authenticated;

/* ==========================================================================
   0.9.5
   -------------------------------------------------------------------------- */

/*
 * The unblock hunt, made honest.
 *
 *   1. A request that has been fulfilled is finished, so it leaves the list.
 *      It used to stay for a fortnight next to the one genuinely open ask,
 *      which made the hunt look like a pile of done work.
 *   2. The list now names the upload that answered a request, so the client can
 *      play it and link it instead of guessing.
 *   3. A review that turns a claimed unblock DOWN hands the request back: the
 *      uploader was denied (not banned), so somebody else may have a go. Only a
 *      fulfilled request is ever closed, and only an accepted upload closes it.
 *   4. `/upload?request=<id>` lets the request page hand over the request id
 *      without a sessionStorage round trip, and the upload remembers it, so a
 *      denied upload releases exactly the request it claimed.
 */
alter table public.jacos_uploads add column if not exists unblock_request_id uuid
  references public.jacos_unblock_requests(id) on delete set null;

create or replace function public.jacos_unblock_requests()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'requester', r.requester_name, 'title', r.title, 'artist', r.artist,
           'link', r.link, 'status', r.status, 'fulfilled_by', r.fulfilled_by,
           'fulfilled_upload', r.fulfilled_upload, 'at', r.created_at)
         order by r.created_at desc), '[]'::jsonb)
    from public.jacos_unblock_requests r
   where r.status in ('open', 'claimed')
$fn$;
grant execute on function public.jacos_unblock_requests() to anon, authenticated;

/* The open/claimed list is what the hunt is for; fulfilled ones are gone. */
create index if not exists jacos_unblock_requests_open_idx
  on public.jacos_unblock_requests (status, created_at desc);

/* ---------------------------------------------------------------------------
   Submitting an unblock: claim the request the page names, refuse to stack a
   second submission on the same request while one is still claimed.
   --------------------------------------------------------------------------- */
create or replace function public.jacos_submit_upload(p_upload jsonb, p_unblocks jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_owner uuid;
  v_id uuid;
  v_item jsonb;
  v_link text;
  v_req  public.jacos_unblock_requests;
  v_key  text;
  v_given uuid := nullif(p_upload->>'unblock_request_id', '')::uuid;
  v_claimed uuid;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select username into v_name from public.jacos_profiles where user_id = v_uid;
  if v_name is null then raise exception 'no profile'; end if;
  if jsonb_array_length(coalesce(p_unblocks, '[]'::jsonb)) > 3 then
    raise exception 'An upload can unblock at most three songs.';
  end if;

  /* one upload may answer one named request */
  if v_given is not null then
    select * into v_req from public.jacos_unblock_requests where id = v_given;
    if v_req.id is null then
      raise exception 'That unblock request no longer exists.';
    end if;
    if v_req.status = 'fulfilled' then
      raise exception 'That song has already been unblocked.';
    end if;
    if v_req.fulfilled_by is not null and v_req.fulfilled_by <> v_name then
      /* somebody else is waiting on review: do not let two copies race */
      v_claimed := v_req.fulfilled_upload;
      if v_claimed is not null then
        raise exception 'Somebody has already sent a copy of “%” — it is waiting for review. If it is turned down, the request opens again.', v_req.title;
      end if;
    end if;
  end if;

  /* the review queue belongs to whoever holds the owner flag, not to @buffer */
  select user_id into v_owner from public.jacos_profiles where is_site_owner order by created_at limit 1;

  insert into public.jacos_uploads (
    user_id, username, title, slug, description, audio_path, audio_bytes,
    duration_ms, mime, artwork_url, unblock_request_id
  ) values (
    v_uid, v_name,
    left(coalesce(p_upload->>'title', ''), 120),
    lower(p_upload->>'slug'),
    left(coalesce(p_upload->>'description', ''), 600),
    p_upload->>'audio_path',
    coalesce((p_upload->>'audio_bytes')::bigint, 0),
    coalesce((p_upload->>'duration_ms')::bigint, 0),
    p_upload->>'mime',
    p_upload->>'artwork_url',
    v_given
  ) returning id into v_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_unblocks, '[]'::jsonb))
  loop
    v_key := public.jacos_match_key(v_item->>'title', v_item->>'artist');
    v_link := nullif(v_item->>'link', '');
    if v_link is null then
      v_link := '/soundcloud/' || coalesce(nullif(v_item->>'artist', ''), 'unknown') || '/' ||
                regexp_replace(lower(coalesce(v_item->>'title', '')), '[^a-z0-9]+', '-', 'g');
    end if;

    insert into public.jacos_unblocks (upload_id, sc_track_id, sc_title, sc_artist, match_key, sc_link)
    values (v_id,
            nullif(v_item->>'sc_track_id', '')::bigint,
            coalesce(v_item->>'title', ''),
            v_item->>'artist',
            v_key,
            v_link);

    if v_key is not null then
      /* the named request wins; otherwise the oldest open one that matches */
      v_req := null;
      if v_given is not null then
        select * into v_req from public.jacos_unblock_requests where id = v_given;
      end if;
      if v_req.id is null then
        select r.* into v_req from public.jacos_unblock_requests r
         where r.status = 'open'
           and (r.link = v_link
                or public.jacos_match_key(r.title, coalesce(r.artist, '')) = v_key)
         order by r.created_at asc limit 1;
      end if;
      if v_req.id is not null then
        update public.jacos_unblock_requests
           set status = 'claimed', fulfilled_by = v_name, fulfilled_upload = v_id
         where id = v_req.id;
        update public.jacos_uploads set unblock_request_id = v_req.id where id = v_id;
        perform public.jacos_notify(
          v_req.requester, 'unblock_claimed',
          'Someone is already on it',
          v_name || ' sent an unblock of “' || v_req.title || '” — it goes live once the site owner accepts it.',
          null, '/notifications/unblock?id=' || v_req.id::text, v_name);
        perform public.jacos_ping('unblock_requests', jsonb_build_object('claimed', v_req.id));
      elsif exists (
        select 1 from public.jacos_unblock_requests r
         where r.status in ('claimed', 'fulfilled')
           and (r.link = v_link
                or public.jacos_match_key(r.title, coalesce(r.artist, '')) = v_key)
      ) then
        perform public.jacos_notify(
          v_uid, 'unblock_taken',
          'Request already fulfilled',
          'Somebody already sent an unblock for “' || coalesce(v_item->>'title', '') || '”. Yours will still be reviewed.',
          null, '/songs', null);
      end if;
    end if;
  end loop;

  if v_owner is not null then
    perform public.jacos_notify(
      v_owner,
      'mod', 'New song waiting for review',
      v_name || ' uploaded “' || (p_upload->>'title') || '”'
        || case when jsonb_array_length(coalesce(p_unblocks, '[]'::jsonb)) > 0
                then ' as an unblock' else '' end,
      p_upload->>'artwork_url', '/notifications/inbox', v_name);
  end if;

  perform public.jacos_ping('uploads', jsonb_build_object('id', v_id));
  return jsonb_build_object('id', v_id, 'status', 'pending');
end;
$fn$;
grant execute on function public.jacos_submit_upload(jsonb, jsonb) to authenticated;

/* ---------------------------------------------------------------------------
   Reviewing it: an accepted unblock completes the request; a denied one gives
   it back, so somebody else can answer it.
   --------------------------------------------------------------------------- */
create or replace function public.jacos_review_upload(p_id uuid, p_accept boolean, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor  text;
  v_upload public.jacos_uploads;
  v_fame   integer;
  v_unblocks integer;
  v_owner  uuid;
  v_req    public.jacos_unblock_requests;
  v_link   text;
begin
  select username into v_actor from public.jacos_profiles where user_id = auth.uid();
  if v_actor is null or not public.jacos_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into v_upload from public.jacos_uploads where id = p_id;
  if v_upload.id is null then raise exception 'no such upload'; end if;
  select count(*) into v_unblocks from public.jacos_unblocks where upload_id = p_id;

  update public.jacos_uploads
     set status = case when p_accept then 'approved' else 'denied' end,
         review_note = p_note, reviewed_by = v_actor, reviewed_at = now()
   where id = p_id;

  /* the copy that lands is the page the request points at */
  select x.sc_link into v_link from public.jacos_unblocks x where x.upload_id = p_id limit 1;

  v_req := null;
  if v_upload.unblock_request_id is not null then
    select * into v_req from public.jacos_unblock_requests where id = v_upload.unblock_request_id;
  elsif v_link is not null then
    select * into v_req from public.jacos_unblock_requests r
     where r.status = 'claimed' and r.fulfilled_upload = p_id
     limit 1;
  end if;

  if p_accept then
    v_fame := case when v_unblocks > 0 then 10 else 1 end;
    update public.jacos_profiles set fame = fame + v_fame, updated_at = now()
     where user_id = v_upload.user_id;

    perform public.jacos_notify(
      v_upload.user_id, 'upload_accepted',
      'Your song was accepted',
      v_upload.title || ' is live at /' || v_upload.username || '/' || v_upload.slug
        || ' - +' || v_fame || ' fame'
        || case when v_unblocks > 0 then ' (unblock bonus)' else '' end,
      v_upload.artwork_url,
      '/' || v_upload.username || '/' || v_upload.slug,
      v_actor);

    insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
    select h.from_id, 'new_song',
           v_upload.username || ' uploaded a new song',
           v_upload.title, v_upload.artwork_url,
           '/' || v_upload.username || '/' || v_upload.slug, v_upload.username
      from public.jacos_hypes h where h.to_id = v_upload.user_id;

    /* the request is answered: it leaves the hunt, and everyone who asked
       about it hears that it is playable */
    if v_req.id is not null and v_req.status <> 'fulfilled' then
      update public.jacos_unblock_requests
         set status = 'fulfilled', fulfilled_by = v_upload.username, fulfilled_upload = p_id
       where id = v_req.id;

      insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
      select w.user_id, 'unblock_fulfilled',
             'Unblocked: ' || v_req.title,
             'Playable now at /' || v_upload.username || '/' || v_upload.slug
               || ' — @' || v_upload.username || ' gets the hype.',
             v_upload.artwork_url,
             '/' || v_upload.username || '/' || v_upload.slug, v_upload.username
        from public.jacos_unblock_watches w
       where w.request_id = v_req.id;

      /* the asker is always told, even if they never said they were watching */
      if not exists (
        select 1 from public.jacos_unblock_watches w
         where w.request_id = v_req.id and w.user_id = v_req.requester
      ) then
        perform public.jacos_notify(
          v_req.requester, 'unblock_fulfilled',
          'Unblocked: ' || v_req.title,
          'Playable now at /' || v_upload.username || '/' || v_upload.slug,
          v_upload.artwork_url,
          '/' || v_upload.username || '/' || v_upload.slug, v_upload.username);
      end if;

      perform public.jacos_ping('unblock_requests', jsonb_build_object('fulfilled', v_req.id));
    end if;
  else
    perform public.jacos_notify(
      v_upload.user_id, 'upload_denied',
      'Your song was not accepted',
      coalesce(p_note, 'No reason given.') || ' - ' || v_upload.title,
      v_upload.artwork_url, null, v_actor);

    /* denied is not banned: the request opens again for somebody else */
    if v_req.id is not null and v_req.status = 'claimed' and v_req.fulfilled_upload = p_id then
      update public.jacos_unblock_requests
         set status = 'open', fulfilled_by = null, fulfilled_upload = null
       where id = v_req.id;
      perform public.jacos_notify(
        v_req.requester, 'unblock_cleared',
        'The unblock fell through',
        'The copy of “' || v_req.title || '” that was sent was not accepted, so it is open again — anyone with the file can answer it.',
        null, '/notifications/unblock?id=' || v_req.id::text, v_actor);
      perform public.jacos_ping('unblock_requests', jsonb_build_object('reopened', v_req.id));
    end if;
  end if;

  insert into public.jacos_mod_actions (actor, target, action, detail)
  values (v_actor, v_upload.username, case when p_accept then 'accept' else 'deny' end,
          v_upload.title || coalesce(' - ' || p_note, ''));

  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_review_upload(uuid, boolean, text) to authenticated;

/* Reading one list without reading the other: the hunt and the inbox are two
   pages now, so opening one must not clear the dots on the other. */
create or replace function public.jacos_mark_notifications_read_kind(p_scope text)
returns void
language plpgsql security definer
set search_path = public
as $fn$
begin
  if auth.uid() is null then return; end if;
  if p_scope = 'unblock' then
    update public.jacos_notifications set read = true
     where user_id = auth.uid() and read = false
       and kind in ('unblock_fulfilled', 'unblock_taken', 'unblock_request', 'unblock_cleared', 'unblock_claimed');
  elsif p_scope = 'inbox' then
    update public.jacos_notifications set read = true
     where user_id = auth.uid() and read = false
       and kind not in ('unblock_fulfilled', 'unblock_taken', 'unblock_request', 'unblock_cleared', 'unblock_claimed');
  else
    update public.jacos_notifications set read = true
     where user_id = auth.uid() and read = false;
  end if;
end;
$fn$;
grant execute on function public.jacos_mark_notifications_read_kind(text) to authenticated;

/* ====================================================================== 0.9.6
 * A fulfilled unblock is a fact about the song, not a flag somebody had to set.
 * ---------------------------------------------------------------------- */

/*
 * The hunt listed Harvey after the copy had already been accepted and was
 * playing on the site. An approved upload for a request is the answer to that
 * request; whether the request row says `fulfilled` is bookkeeping, and
 * bookkeeping drifts (an acceptance can land through any path, a row can be
 * edited by hand in the table editor). So stop trusting the flag as the
 * source of truth: compute it.
 */
create or replace function public.jacos_unblock_requests()
returns jsonb language sql stable security definer set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'requester', r.requester_name, 'title', r.title, 'artist', r.artist,
           'link', r.link, 'status', r.status, 'fulfilled_by', r.fulfilled_by,
           'fulfilled_upload', r.fulfilled_upload, 'at', r.created_at)
         order by r.created_at desc), '[]'::jsonb)
    from public.jacos_unblock_requests r
   where r.status in ('open', 'claimed')
     /* a live copy answers it, whatever the row says */
     and not exists (
       select 1 from public.jacos_uploads u
        where u.unblock_request_id = r.id and u.status = 'approved'
     )
$fn$;
grant execute on function public.jacos_unblock_requests() to anon, authenticated;

/*
 * The same rule for `/request/<id>`: the page shows "done" (and the link to the
 * accepted copy) as soon as an approved upload exists, and reports which one.
 */
create or replace function public.jacos_unblock_request(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $fn$
declare
  r public.jacos_unblock_requests;
  v_up public.jacos_uploads;
begin
  select * into r from public.jacos_unblock_requests where id = p_id;
  if r.id is null then return null; end if;

  select u.* into v_up from public.jacos_uploads u
   where u.unblock_request_id = r.id and u.status = 'approved'
   order by u.reviewed_at nulls last, u.created_at
   limit 1;

  return jsonb_build_object(
    'id', r.id, 'requester', r.requester_name, 'title', r.title, 'artist', r.artist,
    'link', r.link, 'sc_link', r.sc_link, 'sc_track_id', r.sc_track_id,
    'status', case when v_up.id is null then r.status else 'fulfilled' end,
    'fulfilled_by', coalesce(v_up.username, r.fulfilled_by),
    'fulfilled_upload', coalesce(v_up.id, r.fulfilled_upload),
    'fulfilled_slug', v_up.slug,
    'fulfilled_artwork', v_up.artwork_url,
    'at', r.created_at);
end;
$fn$;
grant execute on function public.jacos_unblock_request(uuid) to anon, authenticated;

/*
 * And repair the rows that already drifted — Harvey is in there now: accepted,
 * live, still listed as claimed. `fulfilled_by` is the uploader's name, which is
 * who gets the credit.
 */
update public.jacos_unblock_requests r
   set status = 'fulfilled',
       fulfilled_by = u.username,
       fulfilled_upload = u.id
  from public.jacos_uploads u
 where u.unblock_request_id = r.id
   and u.status = 'approved'
   and (r.status <> 'fulfilled'
        or r.fulfilled_upload is distinct from u.id
        or r.fulfilled_by is distinct from u.username);

/*
 * A request carries the blocked song's picture.
 *
 * The unblock upload page shows the blocked song as a tile, and it read the
 * picture from the request — which never stored one, so the tile was an empty
 * outlined square. The picture comes from the blocked SoundCloud track at ask
 * time; if the asker's client did not send one, the picture of an earlier ask
 * for the same song stands in. The app calls the jsonb form, so that is the one
 * that stores it (a six-argument variant was added during the fix and dropped
 * again: two overloads only invite a caller to pick the wrong one).
 */
alter table public.jacos_unblock_requests add column if not exists artwork_url text;

create or replace function public.jacos_request_unblock(p_track jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $function$
declare
  v_uid uuid := auth.uid();
  v_from text;
  v_id uuid;
  v_title text := coalesce(nullif(trim(p_track->>'title'), ''), 'Unknown song');
  v_artist text := nullif(trim(p_track->>'artist'), '');
  v_link text := nullif(trim(p_track->>'link'), '');
  v_track bigint := nullif(p_track->>'sc_track_id', '')::bigint;
  v_art text := nullif(trim(coalesce(p_track->>'artwork_url', '')), '');
  v_key text := public.jacos_match_key(v_title, coalesce(v_artist, ''));
  v_body text;
begin
  if v_uid is null then raise exception 'Sign in to request an unblock.' using errcode = '42501'; end if;
  select username into v_from from public.jacos_profiles where user_id = v_uid;

  select id into v_id from public.jacos_unblock_requests
   where status in ('open', 'claimed')
     and ((v_link is not null and link = v_link)
          or (v_track is not null and sc_track_id = v_track)
          or (v_link is null and v_track is null
              and public.jacos_match_key(title, coalesce(artist, '')) = v_key))
   limit 1;
  if v_id is not null then
    insert into public.jacos_unblock_watches (request_id, user_id) values (v_id, v_uid)
    on conflict do nothing;
    return jsonb_build_object('ok', true, 'id', v_id, 'already', true);
  end if;

  /* the asker sent no picture: the same song has been asked for before */
  if v_art is null and v_track is not null then
    select artwork_url into v_art from public.jacos_unblock_requests
     where sc_track_id = v_track and artwork_url is not null
     order by created_at desc limit 1;
  end if;
  if v_art is null then
    select artwork_url into v_art from public.jacos_unblock_requests
     where public.jacos_match_key(title, coalesce(artist, '')) = v_key
       and artwork_url is not null
     order by created_at desc limit 1;
  end if;

  insert into public.jacos_unblock_requests
    (requester, requester_name, sc_track_id, title, artist, link, sc_link, artwork_url)
  values (v_uid, coalesce(v_from, 'someone'), v_track, v_title, v_artist, v_link, v_link, v_art)
  returning id into v_id;

  insert into public.jacos_unblock_watches (request_id, user_id) values (v_id, v_uid)
  on conflict do nothing;

  v_body := 'Unblock request made by: ' || coalesce(v_from, 'someone')
            || ' — “' || v_title || '”' || coalesce(' by ' || v_artist, '')
            || '. Fulfilling it gets you +1 hype and +10 fame.';

  insert into public.jacos_notifications (user_id, kind, title, body, link, actor)
  select p.user_id, 'unblock_request',
         'Unblock request: ' || v_title,
         v_body,
         '/request/' || v_id::text, coalesce(v_from, 'someone')
    from public.jacos_profiles p
   where p.user_id <> v_uid
     and coalesce(p.is_banned, false) = false;

  perform public.jacos_ping('unblock_requests', jsonb_build_object('title', v_title));
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

/* the request page needs the picture too, for its own header */
create or replace function public.jacos_unblock_request(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $fn$
declare
  r public.jacos_unblock_requests;
  v_up public.jacos_uploads;
begin
  select * into r from public.jacos_unblock_requests where id = p_id;
  if r.id is null then return null; end if;

  select u.* into v_up from public.jacos_uploads u
   where u.unblock_request_id = r.id and u.status = 'approved'
   order by u.reviewed_at nulls last, u.created_at
   limit 1;

  return jsonb_build_object(
    'id', r.id, 'requester', r.requester_name, 'title', r.title, 'artist', r.artist,
    'link', r.link, 'sc_link', r.sc_link, 'sc_track_id', r.sc_track_id,
    'artwork_url', coalesce(r.artwork_url, v_up.artwork_url),
    'status', case when v_up.id is null then r.status else 'fulfilled' end,
    'fulfilled_by', coalesce(v_up.username, r.fulfilled_by),
    'fulfilled_upload', coalesce(v_up.id, r.fulfilled_upload),
    'fulfilled_slug', v_up.slug,
    'fulfilled_artwork', v_up.artwork_url,
    'at', r.created_at);
end;
$fn$;
grant execute on function public.jacos_unblock_request(uuid) to anon, authenticated;

/*
 * Removing a request is a moderation action, not a client-side list edit.
 * The helper is callable only by authenticated users and checks the owner flag
 * again inside the security-definer function before deleting an active row.
 */
create or replace function public.jacos_remove_unblock_request(p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor text;
  v_request public.jacos_unblock_requests;
begin
  if auth.uid() is null or not public.jacos_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select username into v_actor from public.jacos_profiles where user_id = auth.uid();

  delete from public.jacos_unblock_requests
   where id = p_id and status in ('open', 'claimed')
   returning * into v_request;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Request no longer exists or is not active.');
  end if;

  insert into public.jacos_mod_actions (actor, target, action, detail)
  values (v_actor, coalesce(v_request.requester_name, 'unknown'), 'remove_unblock_request',
          v_request.title || ' (' || v_request.id::text || ')');

  perform public.jacos_ping('unblock_requests', jsonb_build_object('removed', v_request.id));
  return jsonb_build_object('ok', true, 'id', v_request.id);
end;
$fn$;
revoke all on function public.jacos_remove_unblock_request(uuid) from public, anon;
grant execute on function public.jacos_remove_unblock_request(uuid) to authenticated;
