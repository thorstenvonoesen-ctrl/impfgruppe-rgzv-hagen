-- Keep the original key for the first reminder and allow numbered follow-ups.
begin;
create or replace function public.create_mail_batch(batch_key text, target_club uuid, target_appointment uuid, mail_kind text, deliveries jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare inserted_key text; a jsonb;
begin
  if mail_kind not in ('new-appointment','appointment-change')
     or batch_key is null or length(trim(batch_key))=0
     or jsonb_typeof(deliveries) is distinct from 'array'
     or jsonb_array_length(deliveries)=0 then
    raise exception 'Ungültiger Rundversand oder leere Empfängerliste.';
  end if;
  if mail_kind='new-appointment' and (target_appointment is null or batch_key !~ ('^new-appointment:' || target_appointment::text || '(:repeat:[1-9][0-9]*)?$')) then
    raise exception 'Ungültiger Rundversandschlüssel.';
  end if;
  select to_jsonb(d) into a from public.vaccination_dates d where d.id=target_appointment and d.club_id=target_club for share;
  if a is null or coalesce((a->>'archived')::boolean,false) or coalesce((a->>'is_test')::boolean,false)
      or exists(select 1 from jsonb_each_text(a) kv where kv.value ilike '%test%') then raise exception 'Kein Rundversand für diesen Termin.'; end if;
  if mail_kind = 'new-appointment' and not public.mail_appointment_open(a) then raise exception 'Anmeldung geschlossen.'; end if;
  if exists(select 1 from jsonb_array_elements(deliveries) x
    where x->'payload'->'appointment' is distinct from a
      or jsonb_typeof(x->'payload'->'participant') is distinct from 'object'
      or coalesce(trim(x->>'recipient'),'')='') then
    raise exception 'Ungültige Empfängerdaten oder Termindaten geändert. Vorschau neu laden.';
  end if;
  if (select count(*) from jsonb_array_elements(deliveries)) <>
     (select count(distinct lower(trim(x->>'recipient'))) from jsonb_array_elements(deliveries) x) then
    raise exception 'Doppelte Empfänger im Rundversand. Vorschau neu laden.';
  end if;
  insert into public.mail_batches(id,club_id,appointment_id,kind) values(batch_key,target_club,target_appointment,mail_kind)
    on conflict do nothing returning id into inserted_key;
  if inserted_key is null then return false; end if;
  insert into public.mail_deliveries(event_key,club_id,appointment_id,participant_id,kind,recipient,payload)
    select batch_key || ':' || lower(trim(x->>'recipient')), target_club,target_appointment,
      nullif(x->>'participant_id','')::uuid,mail_kind,lower(trim(x->>'recipient')),x->'payload'
    from jsonb_array_elements(deliveries) x;
  return true;
end;
$$;


revoke all on function public.create_mail_batch(text,uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.create_mail_batch(text,uuid,uuid,text,jsonb) to service_role;
commit;
