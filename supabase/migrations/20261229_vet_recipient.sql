create table public.club_vet_recipients (
  club_id uuid primary key references public.clubs(id) on delete cascade,
  email text not null
);

alter table public.club_vet_recipients enable row level security;
revoke all on public.club_vet_recipients from public, anon, authenticated;
grant select, insert, update on public.club_vet_recipients to service_role;
