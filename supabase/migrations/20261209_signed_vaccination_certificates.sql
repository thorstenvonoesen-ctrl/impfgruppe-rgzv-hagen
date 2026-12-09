create table public.signed_vaccination_certificates (
  vaccination_date_id uuid primary key references public.vaccination_dates(id) on delete cascade,
  pdf_base64 text not null check (length(pdf_base64) between 1 and 4194304),
  uploaded_at timestamptz not null default now()
);

create table public.signed_vaccination_certificate_deliveries (
  vaccination_date_id uuid not null references public.signed_vaccination_certificates(vaccination_date_id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  status text not null check (status in ('pending_confirmation', 'sent', 'rejected')),
  sent_at timestamptz,
  primary key (vaccination_date_id, participant_id)
);

alter table public.signed_vaccination_certificates enable row level security;
alter table public.signed_vaccination_certificate_deliveries enable row level security;
revoke all on public.signed_vaccination_certificates, public.signed_vaccination_certificate_deliveries from public, anon, authenticated;
grant select, insert on public.signed_vaccination_certificates to service_role;
grant select, insert, update on public.signed_vaccination_certificate_deliveries to service_role;
