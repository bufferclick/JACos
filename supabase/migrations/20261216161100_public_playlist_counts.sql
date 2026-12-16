-- The profile playlist RPC only lists playlists explicitly marked public.
-- Keep the aggregate count in the public profile payload equally scoped so the
-- number of private playlists is not exposed or shown as the visitor's count.
create or replace function public.jacos_public_profile(p_username text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_hypes integer;
  v_hypes_of integer;
  v_mine boolean;
begin
  select * into v_profile
    from public.jacos_profiles
   where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;

  v_mine := auth.uid() is not distinct from v_profile.user_id;
  select * into v_library
    from public.jacos_libraries
   where user_id = v_profile.user_id;
  select count(*) into v_hypes
    from public.jacos_hypes
   where to_id = v_profile.user_id;
  select count(*) into v_hypes_of
    from public.jacos_hypes
   where from_id = v_profile.user_id;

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
notify pgrst, 'reload schema';
