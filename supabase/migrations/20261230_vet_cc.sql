alter table public.club_vet_recipients
  add column if not exists cc text[] not null default '{}';
