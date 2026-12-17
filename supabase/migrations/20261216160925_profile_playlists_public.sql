-- Visible JACos profile playlists. All rows are account-scoped library data;
-- only a public profile with its Playlists section enabled may expose them.
-- The response is deliberately allow-listed so editor keys and signed stream
-- data can never leave the account's private library.

create or replace function public.jacos_profile_playlists(p_username text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_mine boolean;
  v_rows jsonb;
begin
  select * into v_profile
    from public.jacos_profiles
   where username = lower(p_username);
  if v_profile.user_id is null then return '[]'::jsonb; end if;

  v_mine := auth.uid() is not distinct from v_profile.user_id;
  if (not v_profile.is_public or coalesce(v_profile.is_banned, false)) and not v_mine then
    return '[]'::jsonb;
  end if;
  if coalesce(v_profile.hide_playlists, false) and not v_mine then
    return '[]'::jsonb;
  end if;

  select * into v_library
    from public.jacos_libraries
   where user_id = v_profile.user_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p->>'id',
        'name', coalesce(nullif(p->>'name', ''), 'Untitled playlist'),
        'createdAt', case
          when p->>'createdAt' ~ '^[0-9]+$' then to_jsonb((p->>'createdAt')::bigint)
          else to_jsonb(0::bigint)
        end,
        'updatedAt', case
          when p->>'updatedAt' ~ '^[0-9]+$' then to_jsonb((p->>'updatedAt')::bigint)
          else to_jsonb(0::bigint)
        end,
        'track_count', case
          when jsonb_typeof(p->'tracks') = 'array' then jsonb_array_length(p->'tracks')
          else 0
        end,
        'artwork_url', case
          when jsonb_typeof(p->'tracks') = 'array' then p->'tracks'->0->'artwork_url'
          else null
        end
      )
      order by
        case when p->>'updatedAt' ~ '^[0-9]+$' then (p->>'updatedAt')::numeric else 0 end desc,
        playlist_rows.ordinal
    ),
    '[]'::jsonb
  ) into v_rows
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_library.payload->'playlists') = 'array' then v_library.payload->'playlists'
      else '[]'::jsonb
    end
  ) with ordinality as playlist_rows(p, ordinal)
  where v_mine or lower(coalesce(playlist_rows.p->>'visibility', 'private')) = 'public';

  return v_rows;
end;
$fn$;

grant execute on function public.jacos_profile_playlists(text) to anon, authenticated;

create or replace function public.jacos_profile_playlist(p_username text, p_playlist_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_profile public.jacos_profiles;
  v_library public.jacos_libraries;
  v_mine boolean;
  v_playlist jsonb;
  v_tracks jsonb;
begin
  select * into v_profile
    from public.jacos_profiles
   where username = lower(p_username);
  if v_profile.user_id is null then return null; end if;

  v_mine := auth.uid() is not distinct from v_profile.user_id;
  if (not v_profile.is_public or coalesce(v_profile.is_banned, false)) and not v_mine then
    return null;
  end if;
  if coalesce(v_profile.hide_playlists, false) and not v_mine then
    return null;
  end if;

  select * into v_library
    from public.jacos_libraries
   where user_id = v_profile.user_id;

  select playlist_rows.p into v_playlist
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_library.payload->'playlists') = 'array' then v_library.payload->'playlists'
        else '[]'::jsonb
      end
    ) as playlist_rows(p)
   where playlist_rows.p->>'id' = p_playlist_id
   limit 1;
  if v_playlist is null then return null; end if;
  if not v_mine and lower(coalesce(v_playlist->>'visibility', 'private')) <> 'public' then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', case
          when track_rows.track->>'id' ~ '^-?[0-9]+$' then to_jsonb((track_rows.track->>'id')::bigint)
          else null
        end,
        'title', coalesce(nullif(track_rows.track->>'title', ''), 'Untitled track'),
        'duration', case
          when track_rows.track->>'duration' ~ '^[0-9]+([.][0-9]+)?$' then to_jsonb((track_rows.track->>'duration')::numeric)
          else to_jsonb(0::numeric)
        end,
        'artwork_url', track_rows.track->'artwork_url',
        'permalink_url', track_rows.track->'permalink_url',
        'permalink', track_rows.track->'permalink',
        'username', coalesce(
          nullif(track_rows.track#>>'{user,username}', ''),
          nullif(track_rows.track->>'username', ''),
          'Unknown artist'
        ),
        'user_permalink', coalesce(
          nullif(track_rows.track#>>'{user,permalink}', ''),
          nullif(track_rows.track->>'user_permalink', '')
        )
      )
      order by track_rows.ordinal
    ),
    '[]'::jsonb
  ) into v_tracks
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_playlist->'tracks') = 'array' then v_playlist->'tracks'
      else '[]'::jsonb
    end
  ) with ordinality as track_rows(track, ordinal)
  where track_rows.track->>'id' ~ '^-?[0-9]+$';

  return jsonb_build_object(
    'id', v_playlist->>'id',
    'name', coalesce(nullif(v_playlist->>'name', ''), 'Untitled playlist'),
    'createdAt', case
      when v_playlist->>'createdAt' ~ '^[0-9]+$' then to_jsonb((v_playlist->>'createdAt')::bigint)
      else to_jsonb(0::bigint)
    end,
    'updatedAt', case
      when v_playlist->>'updatedAt' ~ '^[0-9]+$' then to_jsonb((v_playlist->>'updatedAt')::bigint)
      else to_jsonb(0::bigint)
    end,
    'track_count', jsonb_array_length(v_tracks),
    'artwork_url', v_tracks->0->'artwork_url',
    'tracks', v_tracks
  );
end;
$fn$;

grant execute on function public.jacos_profile_playlist(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
