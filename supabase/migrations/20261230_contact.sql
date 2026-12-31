begin;
create table public.contact_settings (
 club_id uuid primary key references public.clubs(id),
 email text not null, cc text[] not null default '{}'
);
create table public.contact_requests (
 id uuid primary key default gen_random_uuid(),
 club_id uuid not null references public.clubs(id),
 created_at timestamptz not null default now(),
 name text not null, email text not null, phone text, topic text not null, appointment date,
 message text not null, reply text, answered_at timestamptz,
 status text not null default 'new' check(status in ('new','processing','sending','done')),
 notified boolean not null default false, confirmed boolean not null default false
);
create index contact_open on public.contact_requests(club_id,status,created_at);
create table public.contact_limits (key text primary key, hits int not null, expires timestamptz not null);
alter table public.contact_requests enable row level security;
alter table public.contact_settings enable row level security;
alter table public.contact_limits enable row level security;
revoke all on public.contact_requests,public.contact_settings,public.contact_limits from public,anon,authenticated;
grant select,insert,update on public.contact_settings,public.contact_requests to service_role;
grant select,insert,update,delete on public.contact_limits to service_role;
create function public.contact_allow(ip_key text, email_key text) returns boolean language plpgsql
set search_path = public, pg_temp as $$
declare n int;
begin
 delete from contact_limits where expires <= now();
 insert into contact_limits values(ip_key,1,now()+interval '1 hour')
 on conflict(key) do update set hits=contact_limits.hits+1 returning hits into n;
 if n>12 then return false; end if;
 insert into contact_limits values(email_key,1,now()+interval '1 hour')
 on conflict(key) do update set hits=contact_limits.hits+1 returning hits into n;
 return n<=3;
end $$;
revoke all on function public.contact_allow(text,text) from public,anon,authenticated;
grant execute on function public.contact_allow(text,text) to service_role;
commit;
