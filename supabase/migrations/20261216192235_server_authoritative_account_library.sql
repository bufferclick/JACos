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
