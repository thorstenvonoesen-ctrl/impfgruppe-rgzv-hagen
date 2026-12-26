export const defaultPickup = {start:600, capacity:15, duration:15, buffer:0, cutoff:null}
export const pickupAdvice = 'Bitte erscheinen Sie ausschließlich innerhalb Ihres Zeitfensters und verzichten Sie auf eine vorzeitige Anreise. So vermeiden wir Wartezeiten und entlasten die Parkplätze.'
export async function loadPickupSettings(db, dates) {
  const active=dates.filter(date=>date?.pickup===true)
  if (!active.length) return
  const club=active[0].club_id
  const {data,error}=await db.from('pickup_settings').select('appointment_id,settings')
    .eq('club_id',club).in('appointment_id',active.map(date=>date.id))
  if (error) throw error
  const plans=new Map(data.map(row=>[row.appointment_id,row.settings]))
  for(const date of active) {
    if(date.club_id!==club || !plans.has(date.id)) throw new Error('Zeitfenster konnten nicht geladen werden.')
    date.pickup=plans.get(date.id)
  }
}
export function clock(minutes) {
  if (minutes == null || minutes === '') return ''
  const days = Math.floor(minutes / 1440)
  return [Math.floor(minutes / 60) % 24, minutes % 60].map(n => String(n).padStart(2,'0')).join(':') +
    (days ? ' (+' + days + ' T.)' : '')
}
export function startMinute(cfg, index) {
  return cfg.start + index * (cfg.duration + cfg.buffer)
}
export function pickupWindow(cfg, index) {
  if (!cfg || index == null) return ''
  const start = startMinute(cfg,index)
  return clock(start) + '–' + clock(start + cfg.duration) + ' Uhr'
}
export function pickupTitle(a) {
  return a.pickup ? (a.title || '').replace(/\b(?:um\s+|ab\s+)?\d{1,2}:\d{2}(?:\s*Uhr)?/gi,'').trim() || 'Impftermin' : a.title
}
export function validatePickup(cfg) {
  if (![cfg.start,cfg.duration,cfg.capacity,cfg.buffer,cfg.cutoff ?? 0].every(n=>Number.isSafeInteger(n) && n>=0 && n<=2147483647)
    || !cfg.capacity || !cfg.duration || cfg.start>=1440 || cfg.cutoff>=1440 ||
    (cfg.cutoff!=null && cfg.start+cfg.duration>cfg.cutoff)) throw new Error('Bitte prüfen Sie Beginn, Dauer, Puffer, Kapazität und späteste Abholzeit.')
}
export async function confirmPickup(db, clubId, date) {
  if (!date.pickup) return date
  const cfg = date.pickup
  validatePickup(cfg)
  if (date.date==='2027-01-10') throw new Error('Dieser Impftermin ist geschützt.')
  if (!date.id || date.originalPickup) return date
  const {data:ids,error} = await db.rpc('pickup_roster',{c:clubId,d:date.id})
  if (error || !ids) throw new Error('Vorschau konnte nicht geladen werden.')
  if (!ids.length) return date
  const last = Math.floor((ids.length-1)/cfg.capacity)
  const end = startMinute(cfg,last)+cfg.duration
  if (cfg.cutoff!=null && end>cfg.cutoff) throw new Error('Die Anmeldungen passen nicht bis zur spätesten Abholzeit.')
  const lines=Array.from({length:last+1},(_,i)=>pickupWindow(cfg,i)+' · '+Math.min(cfg.capacity,ids.length-i*cfg.capacity)+' Personen')
  const notify = date.notifyExisting === true
  const question = notify
    ? 'Jetzt verbindlich zuteilen und zusätzliche E-Mails einreihen?'
    : 'Jetzt verbindlich zuteilen, ohne zusätzliche E-Mails zu versenden?'
  if (!window.confirm([
    ids.length+' Anmeldungen · '+(notify ? ids.length : 0)+' zusätzliche E-Mails',
    ...lines,'Voraussichtliches Ende '+clock(end)+' Uhr',question
  ].join('\n'))) return null
  // An old database accepts only a bare array and would always queue mail.
  return {...date,pickup:{...cfg,confirmed:{ids,notify}}}
}
