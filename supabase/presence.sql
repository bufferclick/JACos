-- Live "N online" counter.  (Applied to the live project.)
--
-- Every open tab calls jacos_heartbeat() every ~20s from any URL on the site.
-- A session counts as active if it was seen in the last 45 seconds: long enough
-- to survive a backgrounded tab, short enough that closing the tab drops the
-- number within one heartbeat instead of leaving a ghost online for a minute.
--
-- Leaving is explicit: sendBeacon calls jacos_leave() when the tab is hidden or
-- closed, so the count falls immediately rather than waiting for the window to
-- expire. The id lives in sessionStorage (one per tab) and is a random string,
-- never linked to an account. Guests count.

create table if not exists public.jacos_presence (
  session_id text primary key,
  last_seen timestamptz not null default now()
);
alter table public.jacos_presence enable row level security;
create index if not exists jacos_presence_seen_idx on public.jacos_presence (last_seen desc);

create or replace function public.jacos_heartbeat(p_session text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active integer;
begin
  if p_session is null or length(p_session) < 6 or length(p_session) > 64 then
    select count(*) into v_active from public.jacos_presence where last_seen > now() - interval '45 seconds';
    return coalesce(v_active, 0);
  end if;

  insert into public.jacos_presence (session_id, last_seen)
  values (p_session, now())
  on conflict (session_id) do update set last_seen = now();

  delete from public.jacos_presence where last_seen < now() - interval '1 hour';

  select count(*) into v_active from public.jacos_presence where last_seen > now() - interval '45 seconds';
  return coalesce(v_active, 0);
end;
$$;

-- "I'm leaving" — called from a pagehide/visibilitychange beacon.
create or replace function public.jacos_leave(p_session text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active integer;
begin
  if p_session is not null and length(p_session) between 6 and 64 then
    delete from public.jacos_presence where session_id = p_session;
  end if;
  select count(*) into v_active from public.jacos_presence where last_seen > now() - interval '45 seconds';
  return coalesce(v_active, 0);
end;
$$;

grant execute on function public.jacos_heartbeat(text) to anon, authenticated;
grant execute on function public.jacos_leave(text) to anon, authenticated;
