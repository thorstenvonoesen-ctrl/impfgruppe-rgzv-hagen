begin;
set local lock_timeout='5s';
alter table public.vaccination_dates add column pickup jsonb;
alter table public.participants add column pickup_slot integer;
create index pickup_occupancy on public.participants(club_id,vaccination_date_id,pickup_slot)
  where pickup_slot is not null;
create table public.pickup_changes(
 id uuid primary key default gen_random_uuid(), club_id uuid not null, appointment_id uuid not null,
 participant_id uuid not null, actor uuid not null, changed_at timestamptz default clock_timestamp(),
 previous_slot integer, target_slot integer not null, settings jsonb not null, notified boolean not null
);
alter table public.pickup_changes enable row level security;
revoke all on public.pickup_changes from public,anon,authenticated;

create function public.pickup_admin(c uuid) returns boolean language sql stable security definer
set search_path=pg_catalog,public as $$
 select exists(select from public.club_admin_memberships where user_id=auth.uid() and active
 and (role='superadmin' or (club_id=c and role='clubadmin')))
$$;

-- Public dates retain just an enabled flag. The writable JSON input is
-- normalized before storage, so neither the roster nor the plan is public.
create table public.pickup_settings(
 appointment_id uuid primary key references public.vaccination_dates(id) on delete cascade deferrable initially deferred,
 club_id uuid not null, settings jsonb not null
);
alter table public.pickup_settings enable row level security;
revoke all on public.pickup_settings from public,anon,authenticated;
grant select on public.pickup_settings to authenticated,service_role;
create policy pickup_settings_read on public.pickup_settings for select to authenticated using (
 exists(select from public.club_admin_memberships m where m.user_id=auth.uid() and m.active and
   (m.role='superadmin' or (m.club_id=pickup_settings.club_id and m.role in ('clubadmin','checkin_admin'))))
);

-- The existing registration functions already take FOR SHARE on the appointment.
-- Serialize writers separately to avoid upgrading concurrent shared locks.
create function public.assign_pickup() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare cfg jsonb; cap int; step_minutes bigint; manual boolean:=false; archived_date boolean;
begin
 if tg_op='UPDATE' then
   if old.pickup_slot is not null and (old.club_id,old.vaccination_date_id) is distinct from (new.club_id,new.vaccination_date_id)
     then raise exception 'pickup_scope'; end if;
   if old.pickup_slot is not null and new.registration_status in ('completed','bar_registered')
      and new.pickup_slot is not distinct from old.pickup_slot then return new; end if;
   manual:=old.pickup_slot is not null and new.pickup_slot is distinct from old.pickup_slot;
 end if;
 if coalesce(new.registration_status,'') not in ('completed','bar_registered') then
   new.pickup_slot:=null; return new;
 end if;
 select pickup,archived into cfg,archived_date from public.vaccination_dates
 where id=new.vaccination_date_id and club_id=new.club_id for share;
 if cfg is null then
   if new.pickup_slot is not null or exists(select from public.vaccination_dates where id=new.vaccination_date_id and pickup is not null)
     then raise exception 'pickup_scope'; end if;
   return new;
 end if;
 select settings into strict cfg from public.pickup_settings
 where appointment_id=new.vaccination_date_id and club_id=new.club_id;
 if archived_date then raise exception 'pickup_archived'; end if;
 -- Re-read occupancy after the lock using a fresh READ COMMITTED snapshot.
 if current_setting('transaction_isolation') not in ('read committed','read uncommitted')
   then raise exception 'pickup_isolation'; end if;
 perform pg_advisory_xact_lock(hashtextextended(new.vaccination_date_id::text,42));
 cap:=(cfg->>'capacity')::int;
 step_minutes:=(cfg->>'duration')::bigint+(cfg->>'buffer')::int;
 if manual then
   if not public.pickup_admin(new.club_id) or current_setting('pickup.move',true) is distinct from new.id::text
     then raise insufficient_privilege; end if;
   if new.pickup_slot is null or new.pickup_slot<0 or
     (select count(*) from public.participants where club_id=new.club_id and vaccination_date_id=new.vaccination_date_id
       and pickup_slot=new.pickup_slot)>=cap then raise exception 'pickup_full'; end if;
 else
   with occupied as (select pickup_slot s,count(*) n from public.participants
     where club_id=new.club_id and vaccination_date_id=new.vaccination_date_id and pickup_slot is not null group by pickup_slot)
   select min(i) into new.pickup_slot from generate_series(0,(select count(*)::int from occupied)) i
     left join occupied on s=i where coalesce(n,0)<cap;
 end if;
 if (cfg->>'start')::bigint+step_minutes*new.pickup_slot+(cfg->>'duration')::int > (cfg->>'cutoff')::int
   then raise exception 'pickup_full'; end if;
 return new;
end $$;
create trigger assign_pickup before insert or update of registration_status,pickup_slot,club_id,vaccination_date_id
 on public.participants for each row execute function public.assign_pickup();

create function public.record_pickup() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare event_id uuid; send_notice boolean:=old.pickup_slot is null or current_setting('pickup.notify',true)='yes';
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
create trigger record_pickup after update of pickup_slot on public.participants for each row
 when (new.pickup_slot is not null and old.pickup_slot is distinct from new.pickup_slot)
 execute function public.record_pickup();

create function public.move_pickup(c uuid,d uuid,p uuid,expected int,target int,send_notice boolean)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if not public.pickup_admin(c) then raise insufficient_privilege; end if;
 perform set_config('pickup.move',p::text,true);
 perform set_config('pickup.notify',case when send_notice then 'yes' else 'no' end,true);
 update public.participants set pickup_slot=target where id=p and club_id=c and vaccination_date_id=d
   and pickup_slot=expected and target<>expected and registration_status in ('completed','bar_registered');
 if not found then raise exception 'pickup_stale'; end if;
 perform set_config('pickup.move','',true);
end $$;

create function public.pickup_roster(c uuid,d uuid) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public as $$
begin
 if not public.pickup_admin(c) then raise insufficient_privilege; end if;
 return (select coalesce(jsonb_agg(id order by created_at,id),'[]') from public.participants
 where club_id=c and vaccination_date_id=d and registration_status in ('completed','bar_registered'));
end $$;

create function public.check_pickup_settings() returns trigger language plpgsql security definer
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
   if cfg->'confirmed' is distinct from roster then raise exception 'pickup_stale'; end if;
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
create trigger check_pickup_settings before insert or update of pickup,date,club_id on public.vaccination_dates
 for each row execute function public.check_pickup_settings();

create function public.activate_pickup() returns trigger language plpgsql security definer
set search_path=pg_catalog,public as $$
declare person uuid;
begin
 for person in select id from public.participants where club_id=new.club_id and vaccination_date_id=new.id
   and registration_status in ('completed','bar_registered') order by created_at,id for update loop
   update public.participants set pickup_slot=null where id=person;
 end loop;
 return new;
end $$;
create trigger activate_pickup after update of pickup on public.vaccination_dates for each row
 when (old.pickup is null and new.pickup is not null) execute function public.activate_pickup();

create function public.register_with_pickup(registration jsonb,consent boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 result:=case when consent then public.register_with_future_consent(registration)
   else public.register_with_tariff_confirmation(registration) end;
 return result || (select jsonb_build_object('pickup_slot',p.pickup_slot,'pickup',s.settings)
 from public.participants p left join public.pickup_settings s on s.appointment_id=p.vaccination_date_id and s.club_id=p.club_id
 where p.id=(result->>'id')::uuid);
end $$;
revoke all on function public.register_with_pickup(jsonb,boolean),public.pickup_admin(uuid),
 public.move_pickup(uuid,uuid,uuid,int,int,boolean),public.pickup_roster(uuid,uuid) from public,anon,authenticated;
grant execute on function public.register_with_pickup(jsonb,boolean) to service_role;
grant execute on function public.move_pickup(uuid,uuid,uuid,int,int,boolean),public.pickup_roster(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
