import { activeStatuses, appointmentTime, berlinInstant, isTestAppointment, normalizeEmail, validEmail } from './mail-rules.js'

export async function allRows(makeQuery) {
  const rows = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await makeQuery().range(offset, offset + 499)
    if (error) throw error
    rows.push(...data)
    if (data.length < 500) return rows
  }
}

const clean = value => String(value || '').trim().replace(/\s+/g, ' ')
const fields = 'club_id,firstname,lastname,email,tsk_number,checked_in,registration_status,vaccination_date_id'

export async function reminderAudience(db, target) {
  const scoped = table => db.from(table).select(table === 'participants' ? fields : '*').eq('club_id', target.club_id)
  const dates = await allRows(() => scoped('vaccination_dates').lte('date', target.date).order('id'))
  const past = await allRows(() => scoped('participants').eq('checked_in', true).in('registration_status', activeStatuses).order('id'))
  const current = await allRows(() => scoped('participants').eq('vaccination_date_id', target.id).in('registration_status', activeStatuses).order('id'))
  const permissions = await allRows(() => db.from('future_appointment_consents')
    .select('id,email_normalized').eq('club_id', target.club_id).eq('granted', true)
    .eq('text_version', '2026-12-18-v1').order('id'))
  return selectAudience(past, dates, current, target, new Map(permissions.map(c => [c.email_normalized,c.id])))
}

export async function confirmedRecipient(db, target, address) {
  const { data, error } = await db.rpc('future_mail_contact', {
    target_club: target.club_id, target_date: target.id, address
  })
  if (error) throw error
  if (!data?.consent) return null
  const current = data.rows.filter(p => p.vaccination_date_id === target.id)
  const permissions = new Map([[address, data.consent]])
  return selectAudience(data.rows, data.dates, current, target, permissions).people.find(p => p.email === address) ?? null
}

export function selectAudience(past, dates, current, target, permissions = new Map(), now = Date.now()) {
  const eligible = new Map()
  for (const date of dates) {
    if (date.club_id !== target.club_id || date.id === target.id || isTestAppointment(date)) continue
    const time = appointmentTime(date)
    const start = berlinInstant(date.date, time || '23:59') + (time ? 0 : 60000)
    if (start < now) eligible.set(date.id, start)
  }
  const active = p => p.club_id === target.club_id && activeStatuses.includes(p.registration_status)
  const rows = past.filter(p => active(p) && p.checked_in && eligible.has(p.vaccination_date_id))
    .sort((a,b) => eligible.get(b.vaccination_date_id) - eligible.get(a.vaccination_date_id))

  // Registration IDs are per appointment. Link changed addresses only with
  // a complete name AND a farm number. Shared addresses get one neutral mail.
  const groups = new Set()
  const byKey = new Map()
  function add(p, registered) {
    const email = normalizeEmail(p.email)
    const first = clean(p.firstname), last = clean(p.lastname), farm = clean(p.tsk_number)
    const keys = []
    if (validEmail(email)) keys.push('email:' + email)
    if (first && last && /^27605[0-9]+$/.test(farm)) keys.push(JSON.stringify([farm,first,last]).toLowerCase())
    const matches = new Set(keys.map(key => byKey.get(key)).filter(Boolean))
    const group = { keys: new Set(keys), rows: [], registered }
    for (const match of matches) {
      groups.delete(match)
      for (const key of match.keys) group.keys.add(key)
      group.rows.push(...match.rows)
      group.registered ||= match.registered
    }
    if (!registered) group.rows.push(p)
    for (const key of group.keys) byKey.set(key, group)
    groups.add(group)
  }
  for (const p of rows) add(p, false)
  for (const p of current) if (active(p) && p.vaccination_date_id === target.id) add(p, true)

  const people = []
  const summary = { previous: 0, registered: 0, duplicates: 0, withoutConsent: 0, names: [] }
  for (const group of groups) {
    if (!group.rows.length) continue
    summary.previous++
    summary.duplicates += group.rows.length - 1
    if (group.registered) { summary.registered++; continue }
    const contacts = group.rows.filter(p => validEmail(normalizeEmail(p.email)))
      .sort((a,b) => eligible.get(b.vaccination_date_id) - eligible.get(a.vaccination_date_id))
    if (!contacts.length) continue
    const p = contacts[0]
    const email = normalizeEmail(p.email)
    const consentId = permissions.get(email)
    if (!consentId) { summary.withoutConsent++; continue }
    const names = new Set(contacts.filter(c => normalizeEmail(c.email) === email)
      .map(c => clean(clean(c.firstname) + ' ' + clean(c.lastname)) || 'Ohne Namen'))
    const name = [...names].sort().join(' / ')
    summary.names.push(name)
    people.push({ email, consentId, firstname: names.size === 1 ? clean(p.firstname) : '', lastname: names.size === 1 ? clean(p.lastname) : '' })
  }
  summary.names.sort((a,b) => a.localeCompare(b,'de'))
  return { people: people.sort((a,b) => a.email.localeCompare(b.email)), summary }
}
