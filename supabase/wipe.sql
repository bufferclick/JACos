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
