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
