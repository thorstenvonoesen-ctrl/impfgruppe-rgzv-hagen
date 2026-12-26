// Dedicated disposable localhost cluster only. No Supabase credentials or SMTP.
import { createCheckinHandler } from '../api/checkin.js'
import { berlinInstant } from '../server/mail-rules.js'
import { Pool } from '../tmp/slot-tools/node_modules/pg/esm/index.mjs'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { pgMailClient } from './pg-mail-client.mjs'
import { drainMail } from '../server/mail-delivery.js'
import { createRegistrationHandler } from '../api/create-registration.js'
const read = path => readFile(new URL('../'+path,import.meta.url),'utf8')
const options = {host:'127.0.0.1',port:55439,user:'postgres',password:(await read('tmp/slot-tools/pw')).trim(),database:'postgres'}
const root = new Pool(options)
const database = 'fixture_'+randomUUID().replaceAll('-','')
const pg = new Pool({...options,database,max:10})
const scalar = async (sql,args=[])=>Object.values((await pg.query(sql,args)).rows[0])[0]
const c=randomUUID(),other=randomUUID()
const cfg={start:600,duration:15,buffer:0,capacity:15,cutoff:null}
process.env.APP_URL='https://example.invalid'
process.env.SUPABASE_SERVICE_ROLE_KEY='fixture'
try {
 for(const role of ['anon','authenticated','service_role']) {
   if(!(await root.query('select 1 from pg_roles where rolname=$1',[role])).rowCount) await root.query('create role '+role)
 }
 await root.query('create database '+database)
 await pg.query(`create schema auth;grant usage on schema auth to authenticated;create function auth.uid() returns uuid language sql as $$select '${c}'::uuid$$;
 create table clubs(id uuid primary key,slug text,member_code text,member_price numeric default 5,guest_price numeric default 10);
 create table club_admin_memberships(user_id uuid,club_id uuid,role text,active boolean);
 insert into clubs(id,slug) values('${c}','fixture'),('${other}','other');
 insert into club_admin_memberships values('${c}','${c}','clubadmin',true);
 create table vaccination_dates(id uuid primary key default gen_random_uuid(),club_id uuid,title text,date date,archived boolean default false);
 ${(await read('supabase-schema.sql')).split('alter table participants')[0]}
 alter table participants add column club_id uuid,add column vaccination_date_id uuid;`)
 await pg.query(await read('supabase/repair/COMPLETE_REGISTRATION_REPAIR.sql'))
 await pg.query(await read('supabase/migrations/20261218_future_appointment_consent.sql'))
 const date=(day='2035-02-01')=>scalar("insert into vaccination_dates(club_id,title,date,time) values($1,'Winter 10:00 Uhr',$2,'10:00') returning id",[c,day])
 const add=(d,i)=>scalar("insert into participants(firstname,lastname,email,tsk_number,vaccine,animal_count,club_id,vaccination_date_id,registration_status,payment_method) values('Local','Person',$1,'FIXTURE','Newcastle',1,$2,$3,'bar_registered','bar') returning to_jsonb(participants)",[i+'@example.invalid',c,d])
 const old=await date('2027-01-10'), original=await add(old,'old')
 const legacy=await scalar('select to_jsonb(p) from participants p where id=$1',[original.id])
 await pg.query(await read('supabase/migrations/20261226_pickup_windows.sql'))
 const quiet=await date('2035-02-25')
 for(let i=0;i<4;i++) await add(quiet,'quiet'+i)
 const ids=await scalar('select pickup_roster($1,$2)',[c,quiet])
 const plan={...cfg,confirmed:{ids,notify:false}}
 const jobs=()=>scalar('select jsonb_agg(to_jsonb(m) order by id) from mail_deliveries m where appointment_id=$1',[quiet])
 const before=await jobs()
 const activate=pickup=>pg.query('update vaccination_dates set pickup=$1 where id=$2',[pickup,quiet])
 await assert.rejects(activate(plan),/pickup_stale/)
 await pg.query(await read('supabase/migrations/20261227_pickup_notification_opt_in.sql'))
 await assert.rejects(activate({...cfg,confirmed:ids}),/pickup_stale/)
 await activate(plan)
 assert.equal(await scalar('select count(*)::int from participants where vaccination_date_id=$1 and pickup_slot=0',[quiet]),4)
 assert.equal(await scalar('select count(*)::int from pickup_changes where appointment_id=$1 and not notified',[quiet]),4)
 assert.deepEqual(await jobs(),before)
 const policies=await read('supabase/migrations/20260724_secure_qr_checkin_foundation.sql')
 await pg.query(policies.slice(policies.indexOf('create or replace function public.can_manage_club(')))
 const foreign=await scalar("insert into vaccination_dates(club_id,title,date) values($1,'Foreign','2035-02-11') returning id",[other])
 await addForeign()
 async function addForeign(){
   await pg.query("insert into participants(firstname,lastname,email,tsk_number,vaccine,animal_count,club_id,vaccination_date_id,registration_status) values('Local','Foreign','other@example.invalid','FIXTURE','Newcastle',1,$1,$2,'completed')",[other,foreign])
 }
 const client=await pg.connect()
 try {
   await client.query('set role authenticated')
   assert.equal((await client.query('select * from participants where club_id=$1',[other])).rowCount,0)
   assert.equal((await client.query('update vaccination_dates set pickup=$1 where id=$2',[cfg,foreign])).rowCount,0)
   await assert.rejects(client.query('select pickup_roster($1,$2)',[other,foreign]),{code:'42501'})
   await assert.rejects(client.query('select * from pickup_changes'),{code:'42501'})
   await assert.rejects(client.query("select register_with_pickup('{}',false)"),{code:'42501'})
   await client.query('set role anon')
   await assert.rejects(client.query('select pickup_roster($1,$2)',[c,old]),{code:'42501'})
   await assert.rejects(client.query('select * from participants'),{code:'42501'})
 } finally {await client.query('reset role');client.release()}
 const setup=(d,settings)=>pg.query('update vaccination_dates set pickup=$1 where id=$2',[settings,d])
 await assert.rejects(setup(old,cfg),/pickup_locked/)
 assert.deepEqual(await scalar("select to_jsonb(p)-'pickup_slot' from participants p where id=$1",[legacy.id]),legacy)
 const day=await scalar("select ((now()+interval '12 hours') at time zone 'Europe/Berlin')::date::text")
 const d=await date(day)
 const at=await scalar("update vaccination_dates set time=((now()+interval '12 hours') at time zone 'Europe/Berlin')::time where id=$1 returning to_char(time,'HH24:MI')",[d])
 await setup(d,cfg)
 await setup(d,cfg)
 assert.equal(await scalar('select pickup from vaccination_dates where id=$1',[d]),true)
 const access=await pg.connect()
 try {
   await access.query('set role authenticated')
   assert.equal((await access.query('select * from pickup_settings where appointment_id=$1',[d])).rowCount,1)
   const draft=await access.query("insert into vaccination_dates(club_id,title,date,pickup) values($1,'Plan','2035-09-10',$2) returning id",[c,cfg])
   await access.query('update vaccination_dates set pickup=null where id=$1',[draft.rows[0].id])
   assert.equal((await access.query('select * from pickup_settings where appointment_id=$1',[draft.rows[0].id])).rowCount,0)
   await access.query('set role anon')
   await assert.rejects(access.query('select * from pickup_settings'),{code:'42501'})
 } finally {await access.query('reset role');access.release()}
 await assert.rejects(setup(d,{...cfg,capacity:0}),/pickup_invalid/)
 const people=await Promise.all(Array.from({length:500},(_,i)=>add(d,i)))
 const counts=(await pg.query('select pickup_slot,count(*)::int n from participants where vaccination_date_id=$1 group by 1 order by 1',[d])).rows
 assert.deepEqual(counts.map(x=>x.n),[...Array(33).fill(15),5])
 await assert.rejects(setup(d,null),/pickup_locked/)
 const db=pgMailClient(pg,c)
 const sent=[],transport={async sendMail(mail){sent.push(mail);return {messageId:'fake'}}}
 const first=people.find(p=>p.pickup_slot===0)
 const move=(club,target,notify=true)=>scalar('select move_pickup($1,$2,$3,0,$4,$5)',[club,d,first.id,target,notify])
 await assert.rejects(move(other,33),/privilege|42501|permission/i)
 await assert.rejects(move(c,1),/pickup_full/)
 const kinds=['reminder-7d','reminder-24h']
 await pg.query(await read('supabase/migrations/20261122_remove_reminder_queue_cap.sql'))
 await scalar('select queue_due_reminders()')
 assert.equal(await scalar("select count(*)::int from mail_deliveries where appointment_id=$1 and kind like 'reminder-%'",[d]),1000)
 assert.equal(await scalar('select queue_due_reminders()'),0)
 await pg.query("update mail_deliveries set status='sending' where participant_id=$1 and kind='reminder-24h'",[first.id])
 await assert.rejects(move(c,33),/pickup_sending/)
 await pg.query("update mail_deliveries set status='pending' where participant_id=$1 and kind='reminder-24h'",[first.id])
 await move(c,33)
 const now=Date.now
 try {
   for(const kind of kinds) {
     Date.now=()=>berlinInstant(day,at)-(kind==='reminder-7d'?7:1)*86400000
     assert.equal((await drainMail({db,transport,participantId:first.id,kind})).sent,1)
     assert.match(sent.at(-1).html,/18:15–18:30/)
     assert.doesNotMatch(sent.at(-1).html,/10:00/)
   }
 } finally { Date.now=now }
 assert.equal((await drainMail({db,transport,participantId:first.id,kind:'changed'})).sent,1)
 assert.match(sent.at(-1).html,/18:15–18:30/)
 sent.length=0
 assert.equal(await scalar('select count(*)::int from pickup_changes where appointment_id=$1',[d]),1)
 assert.equal(await scalar('select checkin_token from participants where id=$1',[first.id]),first.checkin_token)
 const replacement=await add(d,'replacement')
 assert.equal(replacement.pickup_slot,0)
 await pg.query("update participants set registration_status='cancelled' where id=$1",[replacement.id])
 assert.equal((await add(d,'cancelled-reuse')).pickup_slot,0)
 await pg.query("update participants set registration_status='cancelled' where id=$1",[first.id])
 assert.equal((await add(d,'again')).pickup_slot,33)
 const second=await date('2035-03-05')
 const a=await add(second,'a')
 await assert.rejects(setup(second,{...cfg,confirmed:{ids:[first.id],notify:true}}),/pickup_stale/)
 await assert.rejects(setup(second,cfg),/pickup_stale/)
 const limited={...cfg,capacity:1,buffer:5,cutoff:635,confirmed:{ids:[a.id],notify:true}}
 await setup(second,limited)
 assert.equal(await scalar("select count(*)::int from mail_deliveries where appointment_id=$1 and kind='changed'",[second]),1)

 const handler=createRegistrationHandler({createDb:()=>db,transport})
 const register=async (email,appointment=second,consent=true)=>{
   const res={setHeader(){},status(n){this.code=n;return this},json(body){this.body=body}}
   await handler({method:'POST',headers:{},body:{vaccination_date_id:appointment,firstname:'New',lastname:'Person',email,tsk_number:'276058000001',chicken_count:2,bantam_count:0,turkey_count:0,future_consent:consent}},res)
   return res
 }
 const result=await register('new@example.invalid')
 assert.equal(result.code,201,JSON.stringify(result.body))
 assert.equal(result.body.pickupWindow,'10:20–10:35 Uhr')
 assert.match(sent[0].html,/10:20–10:35/)
 assert.equal((await register('full@example.invalid')).code,409)
 await drainMail({db,transport,participantId:a.id,kind:'changed'})
 assert.match(sent.at(-1).html,/10:00–10:15/)
 const ordinary=await date('2035-05-04')
 const standard=await register('ordinary@example.invalid',ordinary,false)
 assert.equal(standard.code,201)
 assert.equal(standard.body.pickupWindow,undefined)
 assert.doesNotMatch(sent.at(-1).html,/Abholzeitfenster/)
 const api=createCheckinHandler({createDb:()=>db,issueReceipt:async()=>{throw Error('unexpected receipt')}})
 async function check(action,token){
   const res={setHeader(){},status(n){this.code=n;return this},json(body){this.body=body}}
   await api({method:'POST',headers:{authorization:'Bearer fixture-admin'},body:{token,action,vaccinationDateId:second,allowOpenPayment:true}},res)
   return res
 }
 assert.equal((await check('qr-resolve',a.checkin_token)).body.participant.pickupWindow,'10:00–10:15 Uhr')
 const checked=await check('qr-checkin',a.checkin_token)
 assert.equal(checked.code,200)
 assert.equal(checked.body.participant.pickupWindow,'10:00–10:15 Uhr')
 assert.equal((await check('qr-checkin',a.checkin_token)).code,409)
 await pg.query('update vaccination_dates set archived=true where id=$1',[second])
 await assert.rejects(scalar('select move_pickup($1,$2,$3,0,1,false)',[c,second,a.id]),/pickup_archived/)
 assert.equal(await scalar('select count(*)::int from participants where vaccination_date_id=$1',[second]),2)
 console.log('PASS 500 concurrent requests, legacy row, move, reuse, scope, activation, registration, queue, cutoff')
} finally {
 await pg.end()
 await root.query('drop database if exists '+database)
 await root.end()
}
