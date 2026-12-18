-- Read-only. Run with authorized access, scoped to one club via its slug.
with history as (
  select p.id, p.vaccination_date_id, p.checked_in, p.checked_in_at, p.checkin_method,
    p.payment_status, p.receipt_issued_at, lower(trim(p.email)) as address,
    exists (select 1 from public.signed_vaccination_certificate_deliveries s
      where s.participant_id=p.id and s.vaccination_date_id=d.id and s.status='sent') as certificate
  from public.participants p
  join public.clubs c on c.id=p.club_id
  join public.vaccination_dates d on d.club_id=c.id and d.id=p.vaccination_date_id
  where c.slug='rgzv-hagen' and d.date < (now() at time zone 'Europe/Berlin')::date
    and not exists (select 1 from jsonb_each_text(to_jsonb(d)) f where f.value ilike '%test%')
    and p.registration_status in ('completed','bar_registered')
)
select count(*) as registrations_without_checkin,
  count(distinct nullif(address,'')) as distinct_addresses,
  count(distinct vaccination_date_id) as affected_dates,
  count(*) filter(where checked_in_at is not null) as checkin_timestamp,
  count(*) filter(where checkin_method is not null) as checkin_method,
  count(*) filter(where receipt_issued_at is not null) as receipt,
  count(*) filter(where certificate) as certificate_sent,
  count(*) filter(where payment_status='bezahlt') as paid
from history where checked_in is not true;
