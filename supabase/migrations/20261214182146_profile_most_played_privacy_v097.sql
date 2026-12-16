-- 0.9.7 profile privacy split: keep Plays and Most played independent.
-- Backfill the new setting from the old combined Plays setting so existing
-- profiles retain the same visibility until their owner changes it.
do $migration$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jacos_profiles'
       and column_name = 'hide_most_played'
  ) then
    alter table public.jacos_profiles
      add column hide_most_played boolean not null default false;
    update public.jacos_profiles set hide_most_played = hide_plays;
  end if;
end;
$migration$;

drop function if exists public.jacos_update_profile(text, text, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean);
drop function if exists public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean);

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
grant execute on function public.jacos_update_profile(text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;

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

notify pgrst, 'reload schema';
