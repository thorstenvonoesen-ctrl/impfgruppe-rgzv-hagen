import React, {useState} from 'react'
import {clock,defaultPickup,pickupAdvice,pickupWindow,startMinute} from './pickup.js'
import {isBindingRegistration} from './appointment-participants.js'

export function PickupSettings({value,onChange,date}) {
  const cfg=value.pickup
  const change=pickup=>onChange({...value,pickup})
  const field=(key,label,time=false)=><label>{label}
    <input type={time?'time':'number'} min={time?undefined:key==='buffer'?0:1}
      value={time?clock(cfg[key]):cfg[key]} required={key!=='cutoff'}
      onChange={event=>{
        const v=event.target.value
        const n=time ? Number(v.slice(0,2))*60+Number(v.slice(3)) : Number(v)
        change({...cfg,[key]:v ? n : key==='cutoff'?null:''})
      }}/>
  </label>
  return <section className="vaccination-address-fields pickup-settings">
    <label><input type="checkbox" checked={!!cfg} disabled={date==='2027-01-10'}
      onChange={event=>onChange({...value,pickup:event.target.checked?defaultPickup:null,notifyExisting:false})}/> Automatische Zeitfenstervergabe</label>
    {cfg && <>
      <div className="two">{field('start','Beginn der Impfstoffausgabe',true)}{field('capacity','Teilnehmer pro Zeitfenster')}</div>
      <div className="two">{field('duration','Dauer in Minuten')}{field('buffer','Puffer in Minuten')}</div>
      {field('cutoff','Späteste Abholzeit (optional)',true)}
      {value.id && !value.originalPickup && <>
        <label><input type="checkbox" checked={value.notifyExisting===true}
          onChange={event=>onChange({...value,notifyExisting:event.target.checked})}/>
          Bestehende Teilnehmer zusätzlich per E-Mail benachrichtigen</label>
        <small>Die regulären Erinnerungen enthalten das zugeteilte Zeitfenster auch ohne zusätzliche E-Mail.</small>
      </>}
      <small>Der Puffer entzerrt die Anreise. Bei bestehenden Anmeldungen folgt vor der ersten Zuteilung eine Vorschau. Danach sind die Einstellungen bei belegten Zeitfenstern gesperrt.</small>
    </>}
  </section>
}

export function PickupNotice({windowLabel}) {
  return windowLabel ? <p role="status"><strong>Ihr persönliches Abholzeitfenster: {windowLabel}</strong><br/>{pickupAdvice}</p>
    : <p>Wir vergeben automatisch persönliche Abholzeitfenster, um Wartezeiten zu vermeiden und die Parkplätze zu entlasten. Ihr Zeitfenster erhalten Sie nach der Anmeldung.</p>
}

export function PickupSummary({date,rows,filter,onFilter}) {
  const cfg=date.pickup
  const groups=new Map()
  let total=0,checked=0,last=-1
  for (const p of rows) {
    if (!isBindingRegistration(p) || p.pickup_slot==null) continue
    const i=p.pickup_slot
    const group=groups.get(i)||{count:0,checked:0}
    total++
    group.count++
    if (p.checked_in) { checked++; group.checked++ }
    groups.set(i,group)
    last=Math.max(last,i)
  }
  const slots=[...groups.keys()].sort((a,b)=>a-b)
  return <section className="card pickup-summary">
    <h3>Abholzeitfenster</h3>
    <p>{total} angemeldet · {checked} eingecheckt · {groups.size} belegte Zeitfenster
      {last>=0 && ' · Ende gegen '+clock(startMinute(cfg,last)+cfg.duration)+' Uhr'}</p>
    <label>Teilnehmer nach Zeitfenster filtern
      <select value={filter} onChange={e=>onFilter(e.target.value)}>
        <option value="">Alle Zeitfenster</option>
        {slots.map(i=><option key={i} value={i}>{pickupWindow(cfg,i)}</option>)}
      </select>
    </label>
    <div className="pickup-groups">{slots.map(i=>{
      const {count,checked}=groups.get(i)||{count:0,checked:0}
      return <div key={i}>
        <strong>{i+1} · {pickupWindow(cfg,i)}</strong>
        <progress aria-label={pickupWindow(cfg,i)} value={count} max={cfg.capacity}/>
        <small>{count} angemeldet · {cfg.capacity-count} frei<br/>{checked} eingecheckt · {count-checked} ausstehend</small>
      </div>
    })}</div>
  </section>
}

export function PickupMove({date,person,db,onSaved}) {
  const [target,setTarget]=useState('')
  const [notify,setNotify]=useState(true)
  const [busy,setBusy]=useState(false)
  const cfg=date.pickup
  const index=Number(target)-1
  const valid=Number.isInteger(index) && index>=0 && index!==person.pickup_slot &&
    (cfg.cutoff==null || startMinute(cfg,index)+cfg.duration<=cfg.cutoff)
  async function move() {
    if (!valid || !window.confirm(person.firstname+' '+person.lastname+' auf '+pickupWindow(cfg,index)+' umbuchen?'+(notify?' Eine Bestätigung wird eingereiht.':''))) return
    setBusy(true)
    try {
      const {error}=await db.rpc('move_pickup',{c:date.club_id,d:date.id,p:person.id,expected:person.pickup_slot,target:index,send_notice:notify})
      if (error) throw error
      onSaved()
    } catch (error) {
      window.alert(error.message==='pickup_sending' ? 'Der E-Mail-Versand läuft bereits. Bitte danach erneut versuchen.' : 'Umbuchung fehlgeschlagen. Bitte Belegung, Berechtigung und aktuellen Stand prüfen.')
    } finally {setBusy(false)}
  }
  return <details>
    <summary>Umbuchen · Fenster {person.pickup_slot+1}</summary>
    <label>Neue Fensternummer<input type="number" min="1" value={target} onChange={e=>setTarget(e.target.value)}/></label>
    <p>{valid?pickupWindow(cfg,index):'Bitte anderes gültiges Zeitfenster eingeben.'}</p>
    <label><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/> Bestätigung senden</label>
    <button type="button" className="small" disabled={!valid||busy} onClick={move}>Umbuchen</button>
  </details>
}
