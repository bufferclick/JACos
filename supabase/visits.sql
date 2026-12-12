-- Visit counter for JACo's.  (Already applied to the live project.)
--
-- A "visit" is one browser opening the app, counted at most once per visitor
-- per 6 hours. The visitor id is a SHA-256 of ip + user-agent + date, so the raw
-- IP is never stored and cannot be recovered from the table.
--
-- New accounts count as new visits: the caller passes p_force = true after a
-- successful sign-up, which records the visit even if this browser already
-- counted in the current window.

create extension if not exists pgcrypto;

create table if not exists public.jacos_visits (
  id bigserial primary key,
  visitor_hash text not null,
  bucket date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists jacos_visits_created_idx on public.jacos_visits (created_at desc);

alter table public.jacos_visits enable row level security;
-- no policies: the table is only reachable through the SECURITY DEFINER functions

create or replace function public.jacos_visit(p_force boolean default false)
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_total bigint;
  v_headers json;
begin
  v_headers := nullif(current_setting('request.headers', true), '')::json;

  v_hash := encode(
    extensions.digest(
      coalesce(v_headers ->> 'cf-connecting-ip', v_headers ->> 'x-forwarded-for', 'unknown')
      || '|' || coalesce(v_headers ->> 'user-agent', 'unknown')
      || '|' || to_char(now(), 'YYYY-MM-DD'),
      'sha256'
    ),
    'hex'
  );

  -- p_force (a sign-up) records the visit even inside the 6h window
  if p_force or not exists (
    select 1 from public.jacos_visits
    where visitor_hash = v_hash
      and created_at > now() - interval '6 hours'
  ) then
    insert into public.jacos_visits (visitor_hash) values (v_hash);
  end if;

  select count(*) into v_total from public.jacos_visits;
  return v_total;
end;
$$;

grant execute on function public.jacos_visit(boolean) to anon, authenticated;
