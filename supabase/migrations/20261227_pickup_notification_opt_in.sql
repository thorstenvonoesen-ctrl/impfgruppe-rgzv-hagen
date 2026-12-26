-- Requires 20261226_pickup_windows.sql. No backfill or changes to existing jobs.
begin;
set local lock_timeout='5s';

create or replace function public.check_pickup_settings() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare cfg jsonb:=new.pickup; roster jsonb; k text;
begin
 if tg_op='UPDATE' then
   if old.pickup is not null and (old.club_id is distinct from new.club_id or old.date is distinct from new.date) then raise exception 'pickup_locked'; end if;
   if old.pickup is not distinct from cfg then return new; end if;
   if old.pickup is not null and cfg=(select settings from public.pickup_settings where appointment_id=new.id and club_id=new.club_id)
     then new.pickup:=old.pickup; return new; end if;
   if old.date=date '2027-01-10' or old.archived or old.club_id<>new.club_id then raise exception 'pickup_locked'; end if;
 elsif cfg is null then return new;
 end if;
 if not public.pickup_admin(new.club_id) then raise insufficient_privilege; end if;
 if new.date=date '2027-01-10' or new.archived then raise exception 'pickup_locked'; end if;
 roster:=public.pickup_roster(new.club_id,new.id);
 if roster<>'[]' then
   if tg_op='UPDATE' and old.pickup is not null then raise exception 'pickup_locked'; end if;
   -- Reject legacy requests and stale rosters. Only JSON true opts in.
   if cfg#>'{confirmed,ids}' is distinct from roster then raise exception 'pickup_stale'; end if;
   perform set_config('pickup.activation_' || replace(new.id::text,'-',''),
     case when cfg#>'{confirmed,notify}' = 'true'::jsonb then 'yes' else 'no' end, true);
 end if;
 if cfg is null then
   delete from public.pickup_settings where appointment_id=new.id and club_id=new.club_id;
   return new;
 end if;
 foreach k in array array['start','duration','capacity','buffer'] loop
   if coalesce(cfg->>k,'') !~ '^[0-9]+$' or (cfg->>k)::int < (case when k in ('start','buffer') then 0 else 1 end)
     then raise exception 'pickup_invalid'; end if;
 end loop;
 if (cfg->>'start')::int>=1440 or (cfg->>'cutoff')::int>=1440 or
   (cfg->>'start')::bigint+(cfg->>'duration')::int>(cfg->>'cutoff')::int then raise exception 'pickup_invalid'; end if;
 if new.time is null then new.time:=make_time((cfg->>'start')::int/60,(cfg->>'start')::int%60,0); end if;
 cfg:=jsonb_build_object('start',(cfg->>'start')::int,'capacity',(cfg->>'capacity')::int,
   'duration',(cfg->>'duration')::int,'buffer',(cfg->>'buffer')::int,'cutoff',(cfg->>'cutoff')::int);
 if tg_op='UPDATE' and old.pickup is not null then
   update public.pickup_settings set settings=cfg where appointment_id=new.id and club_id=new.club_id;
   if not found then raise exception 'pickup_scope'; end if;
 else
   insert into public.pickup_settings(appointment_id,club_id,settings) values(new.id,new.club_id,cfg);
 end if;
 new.pickup:='true'::jsonb;
 return new;
end $$;

create or replace function public.record_pickup() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare
 event_id uuid;
 send_notice boolean := case when old.pickup_slot is null then
   current_setting('pickup.activation_' || replace(new.vaccination_date_id::text,'-',''),true)
 else current_setting('pickup.notify',true) end is not distinct from 'yes';
begin
 -- The worker commits its claim before reading the participant. Keep a
 -- pending claim behind this transaction or let an in-flight send finish.
 perform 1 from public.mail_deliveries where club_id=new.club_id and appointment_id=new.vaccination_date_id
   and participant_id=new.id and status in ('pending','failed','sending')
   and kind in ('registration','changed','appointment-change','reminder-7d','reminder-24h')
   order by id for update;
 if exists(select from public.mail_deliveries where club_id=new.club_id and appointment_id=new.vaccination_date_id
   and participant_id=new.id and status='sending'
   and kind in ('registration','changed','appointment-change','reminder-7d','reminder-24h'))
   then raise exception 'pickup_sending'; end if;
 insert into public.pickup_changes(club_id,appointment_id,participant_id,actor,previous_slot,target_slot,settings,notified)
 select new.club_id,new.vaccination_date_id,new.id,auth.uid(),old.pickup_slot,new.pickup_slot,settings,send_notice
 from public.pickup_settings where appointment_id=new.vaccination_date_id and club_id=new.club_id returning id into event_id;
 if send_notice then
   insert into public.mail_deliveries(event_key,club_id,appointment_id,participant_id,kind,recipient,payload)
   values('pickup:'||event_id,new.club_id,new.vaccination_date_id,new.id,'changed',lower(trim(new.email)),
     jsonb_build_object('participant',to_jsonb(new),'options',jsonb_build_object('pickupChange',true)));
 end if;
 return new;
end $$;

commit;
