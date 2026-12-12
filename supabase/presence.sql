-- Live "online" counter.  (Applied to the live project.)
--
-- Every open tab calls jacos_heartbeat() every ~20s from any URL on the site.
-- A session is counted as active if it was seen in the last 70 seconds. The id
-- lives in sessionStorage, so it is per tab and disappears when the tab closes.
-- Guests count; no account is involved.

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
    select count(*) into v_active from public.jacos_presence where last_seen > now() - interval '70 seconds';
    return coalesce(v_active, 0);
  end if;

  insert into public.jacos_presence (session_id, last_seen)
  values (p_session, now())
  on conflict (session_id) do update set last_seen = now();

  delete from public.jacos_presence where last_seen < now() - interval '1 day';

  select count(*) into v_active from public.jacos_presence where last_seen > now() - interval '70 seconds';
  return coalesce(v_active, 0);
end;
$$;

grant execute on function public.jacos_heartbeat(text) to anon, authenticated;
