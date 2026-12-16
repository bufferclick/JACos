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
