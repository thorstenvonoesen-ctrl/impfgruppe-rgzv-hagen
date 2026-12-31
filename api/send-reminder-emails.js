import { contactSummary } from '../server/contact.js'
import { vetRecipient, validVetEmail } from '../server/vet-recipient.js'
import { authorizeMailAdmin, handleMailCampaign, isCronRequest, runReminderCron } from '../server/mail-workflows.js'
import { sendTestMail, testRecipient } from '../server/mail-test.js'
import { drainMail } from '../server/mail-delivery.js'
import { createAdminSupabase, getBearerToken } from '../server/_supabase-admin.js'
import { mailFailure, mailError } from '../server/mail-errors.js'
import { reconcileRegistrationConfirmations } from '../server/registration-confirmation.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const normalizeEmail = value => String(value || '').trim().toLowerCase()
const escapeHtml = value => String(value || '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
})[character])

function isTestAppointment(appointment) {
  return Object.values(appointment || {}).some(
    value => typeof value === 'string' && value.toLowerCase().includes('test')
  )
}

function isMissingArchiveColumn(error) {
  const detail = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`.toLowerCase()
  return detail.includes('archived') && (detail.includes('column') || detail.includes('schema cache') || detail.includes('42703'))
}

async function loadActiveAppointments(supabase, clubId) {
  let result = await supabase.from('vaccination_dates').select('*').eq('club_id', clubId).or('archived.eq.false,archived.is.null').order('date', { ascending: true })
  if (result.error && isMissingArchiveColumn(result.error)) {
    result = await supabase.from('vaccination_dates').select('*').eq('club_id', clubId).order('date', { ascending: true })
  }
  return result
}

async function authenticateAdmin(req, supabase, clubId) {
  const accessToken = getBearerToken(req)
  if (!accessToken) return null
  const { data: userResult, error } = await supabase.auth.getUser(accessToken)
  if (error || !userResult.user) return null
  const { data: memberships } = await supabase
    .from('club_admin_memberships')
    .select('club_id, role')
    .eq('user_id', userResult.user.id)
    .eq('active', true)
  const authorized = (memberships || []).some(
    membership => membership.role === 'superadmin' || String(membership.club_id) === String(clubId)
  )
  return authorized ? { canReadContacts: memberships.some(m=>m.role==='superadmin'||(m.role==='clubadmin' && m.club_id===clubId)) } : null
}

async function handleSmartAssistant(req, res, supabase) {
  const { clubId } = req.body || {}
  if (!clubId) return res.status(400).json({ error: 'Verein fehlt.' })
  const user = await authenticateAdmin(req, supabase, clubId)
  if (!user) return res.status(403).json({ error: 'Keine Berechtigung für diesen Verein.' })

  const [
    { data: club, error: clubError },
    { data: participants, error: participantsError },
    { data: appointments, error: appointmentsError },
    recipient
  ] = await Promise.all([
    supabase.from('clubs').select('*').eq('id', clubId).single(),
    supabase.from('participants').select('id, firstname, lastname, email, phone, animal_type, animal_count, vaccine, payment_status, payment_method, registration_status, vaccination_date_id').eq('club_id', clubId),
    loadActiveAppointments(supabase, clubId),
    vetRecipient(supabase, clubId)
  ])
  if (clubError || participantsError || appointmentsError) {
    throw clubError || participantsError || appointmentsError
  }

  const tasks = []
  const addTask = (priority, id, title, detail, action, actionLabel) => {
    tasks.push({ priority, id, title, detail, action, actionLabel })
  }
  const now = new Date()
  const todayKey = now.toISOString().slice(0, 10)
  const regularAppointments = (appointments || []).filter(appointment => !isTestAppointment(appointment))
  const futureAppointments = regularAppointments.filter(appointment => appointment.date >= todayKey)
  const nextAppointment = futureAppointments[0] || null
  const activeYear = nextAppointment
    ? Number(String(nextAppointment.date).slice(0, 4))
    : now.getFullYear()
  const appointmentById = new Map(regularAppointments.map(appointment => [String(appointment.id), appointment]))
  const activeParticipants = (participants || []).filter(participant => {
    const appointment = appointmentById.get(String(participant.vaccination_date_id))
    return appointment &&
      ['completed', 'bar_registered'].includes(participant.registration_status) &&
      Number(String(appointment.date).slice(0, 4)) === activeYear
  })

  const openPayments = activeParticipants.filter(participant => participant.payment_status !== 'bezahlt')
  if (openPayments.length) {
    addTask('yellow', 'open-payments', `${openPayments.length} Zahlung${openPayments.length === 1 ? '' : 'en'} offen`, 'Zahlungsstatus der aktuellen Termine prüfen.', 'participants', 'Teilnehmer anzeigen')
  }
  const missingEmail = activeParticipants.filter(participant => !EMAIL_PATTERN.test(normalizeEmail(participant.email)))
  if (missingEmail.length) {
    addTask('yellow', 'missing-email', `${missingEmail.length} Teilnehmer ohne gültige E-Mail-Adresse`, 'Kontaktdaten vervollständigen.', 'participants', 'Teilnehmer anzeigen')
  }
  const missingPhone = activeParticipants.filter(participant => !String(participant.phone || '').trim())
  if (missingPhone.length) {
    addTask('yellow', 'missing-phone', `${missingPhone.length} Teilnehmer ohne Telefonnummer`, 'Eine Telefonnummer erleichtert kurzfristige Rückfragen.', 'participants', 'Teilnehmer anzeigen')
  }
  const incomplete = activeParticipants.filter(participant =>
    !participant.firstname || !participant.lastname || !participant.animal_type ||
    Number(participant.animal_count || 0) < 1 || !participant.vaccine || !participant.vaccination_date_id
  )
  if (incomplete.length) {
    addTask('yellow', 'incomplete-participants', `${incomplete.length} unvollständige Teilnehmerdatensätze`, 'Pflichtangaben der Anmeldung kontrollieren.', 'participants', 'Datensätze prüfen')
  }
  const duplicateKeys = new Map()
  for (const participant of activeParticipants) {
    const email = normalizeEmail(participant.email)
    if (!EMAIL_PATTERN.test(email)) continue
    const key = `${participant.vaccination_date_id}|${email}`
    duplicateKeys.set(key, (duplicateKeys.get(key) || 0) + 1)
  }
  const duplicateCount = [...duplicateKeys.values()].filter(count => count > 1).length
  if (duplicateCount) {
    addTask('yellow', 'duplicate-participants', `${duplicateCount} mögliche Doppelanmeldung${duplicateCount === 1 ? '' : 'en'}`, 'Gleiche E-Mail-Adresse ist für denselben Termin mehrfach vorhanden.', 'participants', 'Doppelungen prüfen')
  }

  if (!nextAppointment) {
    addTask('red', 'no-future-appointment', 'Kein zukünftiger Impftermin vorhanden', 'Bitte einen regulären Impftermin anlegen.', 'appointments', 'Impftermin anlegen')
  } else {
    const appointmentMoment = new Date(`${nextAppointment.date}T23:59:59`)
    const hoursUntilAppointment = (appointmentMoment.getTime() - now.getTime()) / 3600000
    const nextParticipants = activeParticipants.filter(
      participant => String(participant.vaccination_date_id) === String(nextAppointment.id)
    )
    if (!nextParticipants.length) {
      addTask('red', 'appointment-without-participants', 'Nächster Termin hat noch keine Teilnehmer', `${nextAppointment.title || 'Impftermin'} am ${nextAppointment.date}.`, 'participants', 'Teilnehmer anzeigen')
    }
    if (hoursUntilAppointment <= 168 && hoursUntilAppointment > 48) {
      addTask('yellow', 'appointment-soon', 'Impftermin in weniger als 7 Tagen', 'Organisation und Unterlagen jetzt abschließend prüfen.', 'appointments', 'Termin öffnen')
    }
    if (hoursUntilAppointment <= 168 && !nextAppointment.vet_certificate_generated_at) {
      addTask(hoursUntilAppointment <= 48 ? 'red' : 'yellow', 'vet-certificate-missing', 'Sammelimpfbescheinigung noch nicht erstellt', 'Die Tierarztunterlagen für den nächsten Termin fehlen.', 'vet', 'Tierarztfunktion öffnen')
    } else if (hoursUntilAppointment <= 168 && !nextAppointment.vet_certificate_sent_at) {
      addTask(hoursUntilAppointment <= 48 ? 'red' : 'yellow', 'vet-certificate-unsent', 'Tierarzt-PDF noch nicht versendet', 'Die erstellten Unterlagen müssen noch an den Tierarzt gesendet werden.', 'vet', 'Tierarztfunktion öffnen')
  }
}
  const missingClubFields = ['name', 'slug'].filter(field => !String(club?.[field] || '').trim())
  if (missingClubFields.length) {
    addTask('red', 'club-data-missing', 'Kritische Vereinsdaten fehlen', 'Vereinsname oder Vereinskennung ist nicht vollständig hinterlegt.', 'club', 'Vereinsdaten öffnen')
  }
  if (!validVetEmail(recipient.email)) {
    addTask('yellow', 'vet-email-missing', 'Tierarzt-E-Mail nicht konfiguriert', 'Bitte unter Tierarztpraxis eine gültige E-Mail-Adresse für diesen Verein hinterlegen.', 'vet-settings', 'Konfiguration prüfen')
  }
  const paypalConfigured = Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_SECRET)
  const stripeConfigured = Boolean(process.env.STRIPE_SECRET_KEY)
  if (!paypalConfigured && !stripeConfigured) {
    addTask('red', 'payment-missing', 'Keine Zahlungsart vollständig konfiguriert', 'PayPal oder Stripe muss serverseitig eingerichtet sein.', 'system', 'Konfiguration prüfen')
  }

  let contactCount=0
  if(user.canReadContacts && club?.slug==='rgzv-hagen'){
    try {
      const summary=await contactSummary(supabase,clubId)
      contactCount=summary.count
      if(contactCount) addTask(summary.overdue?'red':'yellow','contact-open',
        contactCount===1?'Eine offene Kontaktanfrage':contactCount+' offene Kontaktanfragen',
        summary.overdue?'Mindestens eine Anfrage wartet seit über 48 Stunden.':'Bitte prüfen Sie den Posteingang.',
        'contact','Anfragen bearbeiten')
    } catch {
      addTask('yellow','contact-error','Posteingang nicht erreichbar','Kontaktanfragen konnten nicht geprüft werden.','contact','Posteingang öffnen')
    }
  }
  const priorityOrder = { red: 0, yellow: 1 }
  tasks.sort((first, second) => priorityOrder[first.priority] - priorityOrder[second.priority])
  const status = tasks.some(task => task.priority === 'red')
    ? 'red'
    : tasks.length
      ? 'yellow'
      : 'green'
  return res.status(200).json({
    status,
    contactCount,
    taskCount: tasks.length,
    tasks,
    checkedAt: new Date().toISOString()
  })
}

export const config = { maxDuration: 60 }
export function createMailHandler({ createDb = createAdminSupabase, transport, validateConfig } = {}) {
return async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  try {
    let supabase
    try { supabase = createDb() } catch {
      throw mailError('SUPABASE_CONFIG', 'Die Supabase-Serverkonfiguration fehlt oder ist ungültig. SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY in Vercel prüfen.')
    }
    if (req.method === 'GET') {
      if (!isCronRequest(req)) return res.status(401).json({ error: 'Nicht autorisiert.' })
      return res.status(200).json(await runReminderCron(supabase, { transport }))
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const { action, clubId } = req.body || {}
    if (action === 'smart-assistant') return await handleSmartAssistant(req, res, supabase)
    if (['preview-campaign','send-campaign'].includes(action)) return await handleMailCampaign(req, res, supabase, { transport, validateConfig })
    if (!clubId || !await authorizeMailAdmin(req, supabase, clubId)) return res.status(403).json({ error: 'Keine Berechtigung.' })
    if (action === 'test-config') return res.status(200).json({ recipient: testRecipient() })
    if (action === 'test-mail') return res.status(200).json(await sendTestMail(req.body.kind, transport))
    if (action === 'send-due-reminders') {
      const appointmentDate = String(req.body.appointmentDate || '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate)) return res.status(400).json({ error: 'Bitte ein gültiges Impftermin-Datum angeben.' })
      const { data: dates, error: dateError } = await supabase.from('vaccination_dates').select('id,title,date,archived').eq('club_id', clubId).eq('date', appointmentDate)
      if (dateError) throw dateError
      const appointments = (dates || []).filter(item => !item.archived && !isTestAppointment(item))
      if (appointments.length !== 1) return res.status(404).json({ error: 'Für dieses Datum wurde nicht genau ein aktiver Impftermin gefunden. Es wurde nichts versendet.' })
      const berlinToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
      if (appointmentDate <= berlinToday) return res.status(400).json({ error: 'Manuell können nur Erinnerungen für einen zukünftigen Impftermin ausgelöst werden.' })
      const { error: queueError } = await supabase.rpc('queue_due_reminders')
      if (queueError) throw queueError
      const result = await drainMail({ clubId, appointmentId: appointments[0].id, kinds: ['reminder-7d', 'reminder-24h'], limit: 1000, concurrency: 5, budgetMs: 40000, db: supabase, transport })
      return res.status(200).json({ appointmentTitle: appointments[0].title, appointmentDate, ...result })
    }
    if (action === 'retry-pending') return res.status(200).json({ ...await reconcileRegistrationConfirmations(supabase,{clubId}),...await drainMail({ clubId, db: supabase, transport }) })
    if (action === 'recover-confirmation') {
      const { data: job, error } = await supabase.rpc('ensure_registration_confirmation', { target_club: clubId, target_participant: req.body.participantId })
      if (error) throw error
      if (['sent','uncertain','sending','skipped'].includes(job.status)) return res.status(200).json({ status: job.status, sent: 0, unchanged: true })
      return res.status(200).json({ status: job.status, ...await drainMail({ clubId, deliveryId: job.id, kind: 'registration', limit: 1, db: supabase, transport }) })
    }
    if (action === 'retry-delivery') {
      const { data: retry, error } = await supabase.rpc('retry_failed_mail_delivery', { target_club: clubId, delivery_id: req.body.deliveryId })
      if (error) throw error
      if (!retry) return res.status(409).json({ error: 'Diese Nachricht ist nicht mehr fehlgeschlagen. Versandstatus neu laden. Erfolgreiche oder unklare Zustellungen werden nicht erneut gesendet.' })
      return res.status(200).json(await drainMail({ clubId, participantId: retry.participant_id || undefined, appointmentId: retry.appointment_id || undefined, kind: retry.kind, limit: 1, db: supabase, transport, deliveryId: req.body.deliveryId }))
    }
    if (action === 'mail-status') {
      const { data, error } = await supabase.from('mail_deliveries')
        .select('id,participant_id,appointment_id,kind,recipient,status,attempts,created_at,sent_at,error_code,archived_appointment:vaccination_dates()')
        .eq('club_id', clubId)
        .eq('archived_appointment.archived', true)
        .is('archived_appointment', null)
        .order('created_at', { ascending: false }).limit(100)
      if (error) throw error
      const participantIds = [...new Set((data || []).map(row => row.participant_id).filter(Boolean))]
      const appointmentIds = [...new Set((data || []).map(row => row.appointment_id).filter(Boolean))]
      const [people, dates] = await Promise.all([
        participantIds.length ? supabase.from('participants').select('id,firstname,lastname').eq('club_id',clubId).in('id',participantIds) : {data:[]},
        appointmentIds.length ? supabase.from('vaccination_dates').select('id,title,date').eq('club_id',clubId).in('id',appointmentIds) : {data:[]}
      ])
      const participants = new Map((people.data || []).map(person => [person.id,person]))
      if (people.error || dates.error) throw people.error || dates.error
      const appointments = new Map((dates.data || []).map(date => [date.id,date]))
      const pending=await supabase.from('participants').select('id,confirmation_error_code').eq('club_id',clubId).eq('confirmation_job_state','pending').limit(100)
      return res.status(200).json({
        pendingConfirmations:pending.data?.length||0,
        confirmationQueueWarning:pending.error?'Bestätigungs-Vormerkungen konnten nicht geprüft werden. Vollständiges Anmelde-Reparaturpaket und Serverkonfiguration prüfen.':null,
        deliveries: (data || []).map(row => ({ ...row,
          participantName: [participants.get(row.participant_id)?.firstname,participants.get(row.participant_id)?.lastname].filter(Boolean).join(' '),
          appointmentTitle: appointments.get(row.appointment_id)?.title || '', appointmentDate: appointments.get(row.appointment_id)?.date || '',
          error_code: row.error_code ? mailFailure({ code: row.error_code }).code : null, error: row.error_code ? mailFailure({ code: row.error_code }).error : null }))
      })
    }
    return res.status(400).json({ error: 'Ungültige Versandaktion.' })
  } catch (error) {
    const failure = mailFailure(error)
    console.error('MAIL_REQUEST_FAILED', { code: failure.code })
    return res.status(500).json(failure)
  }
}
}

export default createMailHandler()
