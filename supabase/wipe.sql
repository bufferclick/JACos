-- Owner-only wipe of JACo's server data.  (Applied to the live project.)
--
-- Identity is proven from the JWT (request.jwt.claim.sub), never from an
-- argument, so only @buffer can run it. Two confirmations live in the UI; the
-- phrase is the second factor here.

create or replace function public.jacos_owner_wipe(p_confirm text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_username text;
  v_libs integer := 0;
  v_profiles integer := 0;
  v_visits integer := 0;
  v_presence integer := 0;
  v_users integer := 0;
begin
  v_uid := nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;

  select lower(coalesce(raw_user_meta_data ->> 'username', split_part(email, '@', 1)))
    into v_username
  from auth.users where id = v_uid;

  if v_username is distinct from 'buffer' then
    raise exception 'Only @buffer can wipe JACo''s database data.' using errcode = '42501';
  end if;

  if p_confirm is distinct from 'WIPE JACOS' then
    raise exception 'Confirmation phrase does not match.' using errcode = '22023';
  end if;

  select count(*) into v_libs from public.jacos_libraries;
  select count(*) into v_profiles from public.jacos_profiles;
  select count(*) into v_visits from public.jacos_visits;
  select count(*) into v_presence from public.jacos_presence;

  delete from public.jacos_libraries;
  delete from public.jacos_profiles;
  delete from public.jacos_visits;
  delete from public.jacos_presence;

  select count(*) into v_users from auth.users where id <> v_uid;
  delete from auth.users where id <> v_uid;

  return jsonb_build_object(
    'libraries', v_libs, 'profiles', v_profiles, 'visits', v_visits,
    'presence', v_presence, 'users', v_users
  );
end;
$$;

grant execute on function public.jacos_owner_wipe(text) to authenticated;

/*
 * 0.8.0: the wipe belongs to the owner's *flag*, not to the handle @buffer.
 * The old body refused a renamed owner and, worse, would have accepted a
 * stranger who took the freed name.
 */
create or replace function public.jacos_owner_wipe(p_confirm text)
returns jsonb language plpgsql security definer set search_path = public, auth
as $fn$
declare
  v_uid uuid;
  v_libs integer := 0;
  v_profiles integer := 0;
begin
  v_uid := nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;

  if not exists (select 1 from public.jacos_profiles where user_id = v_uid and is_site_owner) then
    raise exception 'Only the site owner can wipe JACo''s database data.' using errcode = '42501';
  end if;
  if p_confirm is distinct from 'WIPE JACOS' then
    raise exception 'Type WIPE JACOS to confirm.' using errcode = '22023';
  end if;

  delete from public.jacos_libraries; get diagnostics v_libs = row_count;
  delete from public.jacos_profiles;  get diagnostics v_profiles = row_count;

  return jsonb_build_object('libraries', v_libs, 'profiles', v_profiles);
end;
$fn$;
grant execute on function public.jacos_owner_wipe(text) to authenticated;

/*
 * 0.9.1: the wipe had to clear hype and fame too.
 *
 * Reporting "0 rows" while `jacos_hypes` rows still sat there was the bug the
 * owner hit: the panel said the database was empty and the leaderboards still
 * showed the old numbers. Every table that feeds a public number is now
 * emptied explicitly, and the return value counts the fame/hype/time it threw
 * away so the panel cannot claim it did nothing.
 */
create or replace function public.jacos_owner_wipe(p_confirm text)
returns jsonb language plpgsql security definer set search_path = public, auth
as $fn$
declare
  v_uid uuid;
  n_hypes integer := 0;
  n_fame_log integer := 0;
  n_fame integer := 0;
  n_plays integer := 0;
  n_time bigint := 0;
  n_libs integer := 0;
  n_profiles integer := 0;
  n_uploads integer := 0;
  n_likes integer := 0;
  n_notifs integer := 0;
  n_presence integer := 0;
  n_visits integer := 0;
  n_unblocks integer := 0;
  n_requests integer := 0;
  n_bans integer := 0;
  n_mods integer := 0;
  n_pubpl integer := 0;
begin
  v_uid := nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;

  if not exists (select 1 from public.jacos_profiles where user_id = v_uid and is_site_owner) then
    raise exception 'Only the site owner can wipe JACo''s database data.' using errcode = '42501';
  end if;
  if p_confirm is distinct from 'WIPE JACOS' then
    raise exception 'Type WIPE JACOS to confirm.' using errcode = '22023';
  end if;

  /* fame, hype and listening time are the numbers people care about, so they
     are deleted explicitly instead of surviving on rows nobody looks at */
  select coalesce(sum(fame), 0)::int into n_fame from public.jacos_profiles;
  select coalesce(sum(plays), 0)::int into n_plays from public.jacos_profiles;
  select coalesce(sum(listen_seconds), 0) into n_time from public.jacos_profiles;

  delete from public.jacos_hypes;              get diagnostics n_hypes = row_count;
  delete from public.jacos_fame_log;           get diagnostics n_fame_log = row_count;
  delete from public.jacos_song_likes;         get diagnostics n_likes = row_count;
  delete from public.jacos_notifications;      get diagnostics n_notifs = row_count;
  delete from public.jacos_unblocks;           get diagnostics n_unblocks = row_count;
  delete from public.jacos_unblock_requests;   get diagnostics n_requests = row_count;
  delete from public.jacos_uploads;            get diagnostics n_uploads = row_count;
  delete from public.jacos_libraries;          get diagnostics n_libs = row_count;
  delete from public.jacos_profiles;           get diagnostics n_profiles = row_count;
  delete from public.jacos_bans;               get diagnostics n_bans = row_count;
  delete from public.jacos_mod_actions;        get diagnostics n_mods = row_count;
  delete from public.jacos_visits;             get diagnostics n_visits = row_count;
  delete from public.jacos_presence;           get diagnostics n_presence = row_count;
  delete from public.public_playlists;         get diagnostics n_pubpl = row_count;

  return jsonb_build_object(
    'profiles', n_profiles, 'libraries', n_libs, 'hypes', n_hypes,
    'fame', n_fame, 'fame_log', n_fame_log, 'plays', n_plays, 'listen_seconds', n_time,
    'uploads', n_uploads, 'likes', n_likes, 'notifications', n_notifs,
    'unblocks', n_unblocks, 'requests', n_requests, 'bans', n_bans,
    'mod_actions', n_mods, 'visits', n_visits, 'presence', n_presence,
    'public_playlists', n_pubpl);
end;
$fn$;
grant execute on function public.jacos_owner_wipe(text) to authenticated;
