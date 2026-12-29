import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { getBearerToken } from './_supabase-admin.js'
import { activeStatuses, canEditRegistration, isTestAppointment, normalizeEmail, validEmail } from './mail-rules.js'
import { drainMail } from './mail-delivery.js'
import { smtpOptions } from './mail-transport.js'
import { mailError, mailFailure } from './mail-errors.js'
import { publicBaseUrl } from './mail-rules.js'
import { reconcileRegistrationConfirmations } from './registration-confirmation.js'

import { allRows, reminderAudience } from './reminder-audience.js'
export { allRows }
export async function authorizeMailAdmin(req, db, clubId) {
  const token = getBearerToken(req)
  if (!token) return false
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user) return false
  const roles = await db.from('club_admin_memberships').select('club_id,role').eq('user_id', data.user.id).eq('active', true)
  return !roles.error && roles.data.some(r => r.role === 'superadmin' || (r.role === 'clubadmin' && (!clubId || r.club_id === clubId)))
}
export function isCronRequest(req) {
  if (!process.env.CRON_SECRET) return false
  const expected = Buffer.from(`Bearer ${process.env.CRON_SECRET}`)
  const actual = Buffer.from(req.headers.authorization || '')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export async function runReminderCron(db, { transport } = {}) {
  const recovery=await reconcileRegistrationConfirmations(db)
  const { data: queued, error } = await db.rpc('queue_due_reminders')
  // Missing reminder setup must not block existing registration confirmations.
  if (error) console.error('REMINDER_QUEUE_FAILED', { code: mailFailure(error).code })
  const drainStarted = Date.now()
  const reminders = await drainMail({ db, transport, kinds: ['reminder-7d', 'reminder-24h'], limit: 1000, concurrency: 5, budgetMs: 40000 })
  const remainingBudget = Math.max(0, 40000 - (Date.now() - drainStarted))
  const other = remainingBudget > 0
    ? await drainMail({ db, transport, limit: 1000, concurrency: 5, budgetMs: remainingBudget })
    : { sent: 0, failed: 0, uncertain: 0, skipped: 0 }
  return {
    ...recovery,
    queued: queued || 0,
    ...(error ? { reminderError: mailFailure(error).error } : {}),
    sent: reminders.sent + other.sent,
    failed: reminders.failed + other.failed,
    uncertain: reminders.uncertain + other.uncertain,
    skipped: reminders.skipped + other.skipped
  }
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function previewSignature(fingerprint, expires) {
  return createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY).update(`${fingerprint}:${expires}`).digest('hex')
}
export function makePreviewToken(fingerprint) {
  const expires = Date.now() + 10 * 60000
  return `${expires}.${previewSignature(fingerprint, expires)}`
}
export function checkPreviewToken(token, fingerprint) {
  const [expires, signature] = String(token || '').split('.')
  if (!signature || !Number.isFinite(Number(expires)) || Number(expires) < Date.now()) return false
  const expected = Buffer.from(previewSignature(fingerprint, expires))
  const actual = Buffer.from(signature)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export async function handleMailCampaign(req, res, db, { transport, validateConfig = () => {
  smtpOptions()
  try { publicBaseUrl() } catch { throw mailError('APP_URL_CONFIG', 'Die öffentliche App-Adresse fehlt oder ist ungültig. APP_URL in Vercel konfigurieren.') }
} } = {}) {
  const { vaccinationDateId, kind, changes = [], previewToken, action } = req.body
  if (!['new-appointment','appointment-change'].includes(kind)) return res.status(400).json({ error: 'Ungültiger Versandtyp.' })
  const result = await db.from('vaccination_dates').select('*').eq('id', vaccinationDateId).maybeSingle()
  if (result.error) throw result.error
  const a = result.data
  if (!a || !await authorizeMailAdmin(req, db, a.club_id)) return res.status(403).json({ error: 'Keine Berechtigung.' })
  if (isTestAppointment(a) || a.archived) return res.status(409).json({ error: 'Für Testtermine und archivierte Termine ist kein Rundversand erlaubt.' })
  if (kind === 'new-appointment' && !canEditRegistration(a)) return res.status(409).json({ error: 'Die Anmeldung zu diesem Termin ist nicht geöffnet.' })
  if (kind === 'appointment-change' && (!changes.length || changes.some(c => !['Datum','Uhrzeit','Treffpunkt'].includes(c)))) return res.status(400).json({ error: 'Bitte die geänderten Angaben auswählen.' })
  const { data: club, error: clubError } = await db.from('clubs').select('slug').eq('id', a.club_id).single()
  if (clubError) throw clubError
  let people, summary
  if (kind === 'new-appointment') {
    const audience = await reminderAudience(db, a)
    people = audience.people
    summary = audience.summary
  } else {
    people = await allRows(() => db.from('participants').select('*').eq('club_id', a.club_id).eq('vaccination_date_id', a.id).in('registration_status', activeStatuses).order('id'))
    people = [...new Map(people.filter(p => validEmail(normalizeEmail(p.email))).map(p => [normalizeEmail(p.email), p])).values()]
  }
  const details = { title: a.title, date: a.date, time: a.time, venue_name: a.venue_name, street: a.street, house_number: a.house_number, postal_code: a.postal_code, city: a.city }
  const baseKey = `${kind}:${a.id}`
  const changeKey = `${baseKey}:${digest(details)}`
  const batches = await allRows(() => {
    const query = db.from('mail_batches').select('id,created_at')
      .eq('club_id', a.club_id).eq('appointment_id', a.id).eq('kind', kind)
    return (summary ? query : query.eq('id', changeKey)).order('created_at', { ascending: false })
  })
  const latest = batches[0]
  // Two previews of the same round must compete for the same unique database key.
  const batchKey = !summary ? changeKey : latest ? `${baseKey}:repeat:${batches.length}` : baseKey
  let previousBatch = null
  if (latest && action === 'preview-campaign') {
    const rows = await allRows(() => db.from('mail_deliveries').select('event_key,status,recipient')
      .eq('club_id', a.club_id).eq('appointment_id', a.id).eq('kind', kind).order('id'))
    const statuses = rows.filter(row => row.event_key === latest.id + ':' + row.recipient).map(row => row.status)
    const counts = {}
    for (const status of statuses) counts[status] = (counts[status] || 0) + 1
    previousBatch = { createdAt: latest.created_at, count: statuses.length, counts }
    if (!summary) return res.status(200).json({ alreadyQueued: true, ...previousBatch })
  }
  // Fail before confirming/creating any new jobs. Never contact SMTP for preview.
  if (!latest || action !== 'preview-campaign') validateConfig()
  const fingerprint = digest({ batchKey, details, changes: [...changes].sort(), recipients: summary ? [a.club_id, people, summary.names] : people.map(p => normalizeEmail(p.email)).sort() })
  if (action === 'preview-campaign') return res.status(200).json({ ...summary, count: people.length, alreadyQueued: false, previousBatch, previewToken: makePreviewToken(fingerprint), appointment: details })
  if (!checkPreviewToken(previewToken, fingerprint)) return res.status(409).json({ error: 'Vorschau abgelaufen oder Empfängerliste/Termin geändert. Bitte erneut prüfen.' })
  if (latest && (!summary || req.body.confirmRepeat !== true)) return res.status(409).json({ error: 'Bitte die Vorschau neu laden und den erneuten Versand bestätigen.' })
  const deliveries = people.map(p => ({ recipient: normalizeEmail(p.email), participant_id: p.id || null, payload: { participant: p, appointment: a, options: { clubSlug: club.slug, changes } } }))
  if (!deliveries.length) return res.status(400).json({ error: 'Keine passenden Empfänger vorhanden.' })
  const queued = await db.rpc('create_mail_batch', { batch_key: batchKey, target_club: a.club_id, target_appointment: a.id, mail_kind: kind, deliveries })
  if (queued.error) throw queued.error
  if (!queued.data) return res.status(409).json({ error: 'Der Auftrag existiert bereits. Bitte die Vorschau neu laden.' })
  try {
    return res.status(200).json({ queued: queued.data ? deliveries.length : 0, alreadyQueued: !queued.data, ...await drainMail({ clubId: a.club_id, appointmentId: a.id, kind, db, transport }) })
  } catch (error) {
    throw mailError('QUEUE_SAVED', `Der Rundversand ist bereits vorgemerkt. Bitte den Versandstatus prüfen und offene Zustellungen dort fortsetzen. ${mailFailure(error).error}`)
  }
}
