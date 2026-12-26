import test from 'node:test'
import assert from 'node:assert/strict'
import {confirmPickup,defaultPickup,pickupWindow,validatePickup} from '../pickup.js'
import {buildParticipantMail} from '../server/participant-mail.js'
import {checkedInParticipantsForVaccinationDate,dashboardStats} from '../appointment-participants.js'
import {vaccinationDatePayload} from '../vaccination-date-save.js'

const date={id:'d',club_id:'c',title:'Winter ab 10:00 Uhr',date:'2035-02-01',time:'10:00'}
const active={...date,pickup:defaultPickup}
test('slot arithmetic, next day, buffer and configuration',()=>{
  assert.equal(pickupWindow(defaultPickup,0),'10:00–10:15 Uhr')
  assert.equal(pickupWindow({...defaultPickup,buffer:5},2),'10:40–10:55 Uhr')
  assert.equal(pickupWindow(defaultPickup,56),'00:00 (+1 T.)–00:15 (+1 T.) Uhr')
  for(const change of [{duration:0},{capacity:1.5},{buffer:-1},{cutoff:614},{start:''}]){
    assert.throws(()=>validatePickup({...defaultPickup,...change}))
  }
  assert.ok(!('pickup' in vaccinationDatePayload(date)))
  assert.equal(vaccinationDatePayload({...date,originalPickup:defaultPickup,pickup:null}).pickup,null)
})
test('late activation preview is explicit, scoped and cancelable',async()=>{
  const ids=Array.from({length:16},(_,i)=>String(i))
  const db={rpc:async(name,args)=>{
    assert.equal(name,'pickup_roster')
    assert.deepEqual(args,{c:'c',d:'d'})
    return {data:ids}
  }}
  const previous=globalThis.window
  try {
    globalThis.window={confirm:text=>{
      assert.match(text,/16 Anmeldungen · 0 zusätzliche E-Mails/)
      assert.match(text,/ohne zusätzliche E-Mails/)
      assert.match(text,/10:15–10:30 Uhr · 1 Person/)
      assert.match(text,/Ende 10:30/)
      return false
    }}
    assert.equal(await confirmPickup(db,'c',active),null)
    globalThis.window.confirm=()=>true
    assert.deepEqual((await confirmPickup(db,'c',active)).pickup.confirmed,{ids,notify:false})
    globalThis.window.confirm=text=>{assert.match(text,/16 zusätzliche E-Mails/);return true}
    assert.deepEqual((await confirmPickup(db,'c',{...active,notifyExisting:true})).pickup.confirmed,{ids,notify:true})
    await assert.rejects(confirmPickup(db,'c',{...active,date:'2027-01-10'}))
    await assert.rejects(confirmPickup(db,'c',{...active,pickup:{...defaultPickup,cutoff:615}}))
  } finally {globalThis.window=previous}
})
test('personal mail, unregistered audience and disabled template',async()=>{
  const person={pickup_slot:2,email:'person@example.invalid'}
  const mail=(kind,a)=>buildParticipantMail(kind,person,a,{test:true})
  const old=await mail('registration',date)
  assert.equal((await mail('registration',{...date,pickup:null})).html,old.html)
  assert.match(old.html,/Uhrzeit:<\/strong> 10:00/)
  for(const kind of ['registration','changed','reminder-7d','reminder-24h','appointment-change']){
    const result=await mail(kind,active)
    assert.match(result.html,/10:30–10:45 Uhr/)
    assert.doesNotMatch(result.html,/10:00/)
    assert.deepEqual(result.attachments[0].content,old.attachments[0].content)
  }
  const invitation=await mail('new-appointment',active)
  assert.doesNotMatch(invitation.html,/10:30|10:00/)
  assert.match(invitation.html,/bei der Anmeldung vergeben/)
})
test('membership and revenue remain per appointment across windows',()=>{
  const rows=[0,1,2].map(i=>({id:i,club_id:'c',vaccination_date_id:'d',registration_status:'completed',pickup_slot:i,is_member:i===0,payment_amount:i===0?5:10}))
  const stats=dashboardStats(rows,'c','d')
  assert.equal(stats.total,3)
  assert.equal(stats.revenue,25)
  const checked=rows.map((p,i)=>({...p,checked_in:i!==1}))
  const list=checkedInParticipantsForVaccinationDate([...checked,
    {...checked[0],club_id:'other'},{...checked[0],vaccination_date_id:'other'},
    {...checked[0],registration_status:'cancelled'}],date)
  assert.deepEqual(list.map(p=>p.pickup_slot),[0,2])
})
