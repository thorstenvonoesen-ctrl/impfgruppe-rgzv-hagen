-- No backfill. Only an explicit opt-in on a successful new registration writes consent.
create table if not exists public.future_appointment_consents (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id),
  email_normalized text not null check (email_normalized = lower(trim(email_normalized)) and email_normalized <> ''),
  granted boolean not null default true,
  granted_at timestamptz not null default now(),
  text_version text not null,
  revoked_at timestamptz,
  unique (club_id,email_normalized),
  check (granted = (revoked_at is null))
);
alter table public.future_appointment_consents enable row level security;
revoke all on public.future_appointment_consents from public, anon, authenticated;
grant select on public.future_appointment_consents to service_role;

-- Preserve the existing registration transaction, tariff and confirmation outbox.
create or replace function public.register_with_future_consent(registration jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare result jsonb;
begin
  result := public.register_with_tariff_confirmation(registration);
  insert into public.future_appointment_consents(club_id,email_normalized,text_version)
    select p.club_id, lower(trim(p.email)), '2026-12-18-v1'
    from public.participants p where p.id=(result->>'id')::uuid
      and p.club_id=(registration->>'club_id')::uuid
      and lower(trim(p.email))=lower(trim(registration->>'email'))
    on conflict (club_id,email_normalized) do nothing;
  return result;
end;
$$;

create or replace function public.revoke_future_consent(consent_id uuid)
returns void language sql security definer set search_path = pg_catalog, public as $$
  update public.future_appointment_consents set granted=false, revoked_at=clock_timestamp()
  where id=consent_id and granted;
$$;

-- Expand only a recipient's connected addresses and farms. The application
-- narrows farm matches by full name and reuses the preview's exact date rules.
create index if not exists future_mail_contact_idx on public.participants
  (club_id,lower(regexp_replace(email,'^\s+|\s+$','','g')));
create index if not exists future_mail_farm_idx on public.participants
  (club_id,regexp_replace(tsk_number,'^\s+|\s+$','','g'));

create or replace function public.future_mail_contact(target_club uuid, target_date uuid, address text)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with recursive candidates as not materialized (
    select p.id,p.club_id,p.vaccination_date_id,p.email,p.firstname,p.lastname,p.tsk_number,
      p.checked_in,p.registration_status,
      lower(regexp_replace(p.email,'^\s+|\s+$','','g')) as addr,
      regexp_replace(p.tsk_number,'^\s+|\s+$','','g') as farm
    from public.participants p
    where p.club_id=target_club and p.registration_status in ('completed','bar_registered')
      and (p.checked_in or p.vaccination_date_id=target_date)
  ), linked as (
    select * from candidates where addr=address
    union
    select c.* from linked l join candidates c on
      (c.addr=l.addr and l.addr<>'') or (l.farm ~ '^27605[0-9]+$' and c.farm=l.farm)
  )
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from linked l),'[]'),
    'dates',coalesce((select jsonb_agg(to_jsonb(d)) from public.vaccination_dates d
      where d.club_id=target_club and d.id in (select vaccination_date_id from linked)),'[]'),
    'consent',(select id from public.future_appointment_consents
      where club_id=target_club and email_normalized=address and granted and revoked_at is null
        and text_version='2026-12-18-v1')
  )
  where exists (select 1 from public.vaccination_dates where id=target_date and club_id=target_club);
$$;

revoke all on function public.register_with_future_consent(jsonb),
  public.revoke_future_consent(uuid),public.future_mail_contact(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.register_with_future_consent(jsonb),
  public.revoke_future_consent(uuid),public.future_mail_contact(uuid,uuid,text) to service_role;
notify pgrst, 'reload schema';
