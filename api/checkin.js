import {loadPickupSettings,pickupWindow} from '../pickup.js'
import { createAdminSupabase, getBearerToken } from '../server/_supabase-admin.js'
import { ensurePaymentReceipt } from '../server/payment/payment-receipt.js'
import { parseCheckinToken } from '../checkin-links.js'
import { waitUntil } from '@vercel/functions'
import { drainMail } from '../server/mail-delivery.js'

const SEARCH_FIELDS = ['firstname', 'lastname', 'email', 'phone', 'tsk_number']

function cleanSearchTerm(value) {
  return String(value || '')
    .trim()
    .replace(/[\\()",%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 100)
}

function normalizeSearchValue(value) {
  return String(value || '').trim().toLocaleLowerCase('de-DE')
}

function maskEmail(value) {
  const [localPart = '', domain = ''] = String(value || '').split('@')
  if (!domain) return ''
  const visible = localPart.slice(0, Math.min(2, localPart.length))
  return `${visible}${localPart.length > visible.length ? '***' : ''}@${domain}`
}

function phoneSuffix(value) {
  const digits = String(value || '').replace(/\D/g, '')
  return digits ? digits.slice(-4) : ''
}

function formatSearchResult(participant, appointments, selectedVaccinationDateId) {
  const appointment = appointments.get(String(participant.vaccination_date_id))
  return {
    id: participant.id,
    ...(appointment?.pickup ? {pickupWindow:pickupWindow(appointment.pickup,participant.pickup_slot)} : {}),
    firstname: participant.firstname,
    lastname: participant.lastname,
    city: participant.city || '',
    email_masked: maskEmail(participant.email),
    phone_suffix: phoneSuffix(participant.phone),
    animal_count: participant.animal_count,
    payment_status: participant.payment_status,
    payment_method: participant.payment_method,
    payment_date: participant.payment_date,
    checked_in: participant.checked_in,
    checked_in_at: participant.checked_in_at,
    vaccination_date_id: participant.vaccination_date_id,
    vaccination_date: appointment?.date || '',
    vaccination_title: appointment?.title || 'Impftermin',
    other_appointment: String(participant.vaccination_date_id) !== String(selectedVaccinationDateId)
  }
}

function formatQrParticipant(participant, appointment) {
  return {
    id: participant.id,
    ...(appointment?.pickup ? {pickupWindow:pickupWindow(appointment.pickup,participant.pickup_slot)} : {}),
    firstname: participant.firstname,
    lastname: participant.lastname,
    payment_status: participant.payment_status,
    payment_method: participant.payment_method,
    payment_amount: Number(participant.payment_amount || 0),
    checked_in: participant.checked_in,
    checked_in_at: participant.checked_in_at,
    vaccination_date_id: participant.vaccination_date_id,
    vaccination_date: appointment.date,
    vaccination_title: appointment.title || 'Impftermin'
  }
}

async function authenticateAdmin(req, supabase) {
  const accessToken = getBearerToken(req)
  if (!accessToken) return { error: 'Authentifizierung erforderlich.', status: 401 }
  const { data: userResult, error: userError } = await supabase.auth.getUser(accessToken)
  if (userError || !userResult.user) return { error: 'Ungültige Anmeldung.', status: 401 }
  const { data: memberships, error: membershipError } = await supabase
    .from('club_admin_memberships')
    .select('club_id, role, active')
    .eq('user_id', userResult.user.id)
    .eq('active', true)
  if (membershipError) throw membershipError
  return { user: userResult.user, memberships: memberships || [] }
}

function canManageClub(memberships, clubId) {
  return memberships.some(member => member.role === 'superadmin' || (['clubadmin','checkin_admin'].includes(member.role)&&member.club_id === clubId))
}

function canManagePayments(memberships, clubId) {
  return memberships.some(member =>
    member.role === 'superadmin' || (member.role === 'clubadmin' && member.club_id === clubId)
  )
}

async function getAuthorizedAppointment(supabase, memberships, vaccinationDateId) {
  const { data: appointment, error } = await supabase
    .from('vaccination_dates')
    .select('*')
    .eq('id', vaccinationDateId)
    .single()
  if (error || !appointment) return { error: 'Impftermin nicht gefunden.', status: 404 }
  if (!canManageClub(memberships, appointment.club_id)) {
    return { error: 'Keine Berechtigung für diesen Verein.', status: 403 }
  }
  if (appointment.archived) {
    return { error: 'Dieser Impftermin wurde archiviert. Der Check-in ist nicht mehr verfügbar.', status: 409 }
  }
  await loadPickupSettings(supabase,[appointment])
  return { appointment }
}

function participantFields(appointment, fields) {
  return appointment.pickup ? fields + ',pickup_slot' : fields
}

async function searchParticipants(supabase, clubId, selectedVaccinationDateId, rawQuery, appointment) {
  const query = cleanSearchTerm(rawQuery)
  if (query.length < 2) return []

  const terms = [...new Set([query, ...query.split(' ').filter(term => term.length >= 2)])]
  const responses = await Promise.all(terms.map(term => {
    const pattern = `*${term}*`
    const filters = SEARCH_FIELDS.map(field => `${field}.ilike.${pattern}`).join(',')
    return supabase
      .from('participants')
      .select(participantFields(appointment, 'id, firstname, lastname, city, email, phone, tsk_number, animal_count, payment_status, payment_method, payment_date, checked_in, checked_in_at, vaccination_date_id'))
      .eq('club_id', clubId)
      .eq('vaccination_date_id', selectedVaccinationDateId)
      .in('registration_status', ['completed', 'bar_registered'])
      .or(filters)
      .limit(75)
  }))
  const queryError = responses.find(response => response.error)?.error
  if (queryError) throw queryError

  const uniqueParticipants = new Map()
  responses.forEach(({ data }) => (data || []).forEach(participant => uniqueParticipants.set(participant.id, participant)))
  const normalizedQuery = normalizeSearchValue(query)
  const normalizedTerms = normalizedQuery.split(' ').filter(Boolean)
  const matches = [...uniqueParticipants.values()].filter(participant => {
    const searchable = normalizeSearchValue([
      participant.firstname,
      participant.lastname,
      `${participant.firstname || ''} ${participant.lastname || ''}`,
      participant.email,
      participant.phone,
      participant.tsk_number
    ].join(' '))
    return searchable.includes(normalizedQuery) || normalizedTerms.every(term => searchable.includes(term))
  })

  const appointmentIds = [...new Set(matches.map(participant => participant.vaccination_date_id).filter(Boolean))]
  let appointments = new Map()
  if (appointmentIds.length) {
    const { data, error } = await supabase
      .from('vaccination_dates')
      .select('*')
      .eq('club_id', clubId)
      .in('id', appointmentIds)
    if (error) throw error
    appointments = new Map((data || []).map(row => [String(row.id), {...row,pickup:appointment.pickup}]))
  }

  return matches
    .map(participant => formatSearchResult(participant, appointments, selectedVaccinationDateId))
    .sort((left, right) => {
      if (left.other_appointment !== right.other_appointment) return left.other_appointment ? 1 : -1
      return `${left.lastname} ${left.firstname}`.localeCompare(`${right.lastname} ${right.firstname}`, 'de')
    })
    .slice(0, 50)
}

export function createCheckinHandler({createDb=createAdminSupabase,issueReceipt=ensurePaymentReceipt,scheduleReceipt=()=>{}}={}) {
async function prepareReceipt(participantId) {
  try {
    const { receipt, queued } = await issueReceipt(participantId, { deferDelivery: true })
    if (queued) scheduleReceipt(participantId)
    return { issued: true, number: receipt.receipt_number, emailSent: Boolean(receipt.receipt_email_sent_at), queued: Boolean(queued) }
  } catch {
    console.error('CHECKIN_RECEIPT_QUEUE_FAILED')
    return { issued: false, emailSent: false, warning: 'Der Check-in wurde gespeichert. Die Quittung konnte nicht eingeplant werden.' }
  }
}
return async function handler(req, res) {
  res.setHeader('Cache-Control','no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try {
    const supabase = createDb()
    const authentication = await authenticateAdmin(req, supabase)
    if (authentication.error) {
      if (authentication.status === 401) res.setHeader('X-Checkin-Auth', 'rejected')
      return res.status(authentication.status).json({ error: authentication.error })
    }
    const { user, memberships } = authentication
    const { action = 'qr-checkin' } = req.body || {}

    if (action === 'participant-status') {
      const { participantId, vaccinationDateId } = req.body
      if (!participantId || !vaccinationDateId) return res.status(400).json({ error: 'Teilnehmer oder Impftermin fehlt.' })
      const authorization = await getAuthorizedAppointment(supabase, memberships, vaccinationDateId)
      if (authorization.error) return res.status(authorization.status).json({ error: authorization.error })
      const { appointment } = authorization
      const { data, error } = await supabase.from('participants')
        .select(participantFields(appointment, 'id, firstname, lastname, vaccination_date_id, payment_status, payment_method, payment_amount, payment_date, checked_in, checked_in_at'))
        .eq('id', participantId).eq('club_id', appointment.club_id).eq('vaccination_date_id', appointment.id)
        .in('registration_status', ['completed', 'bar_registered']).maybeSingle()
      if (error) throw error
      if (!data) return res.status(404).json({ error: 'Teilnehmer nicht gefunden.' })
      return res.status(200).json({ participant: {...formatQrParticipant(data, appointment), payment_date: data.payment_date} })
    }

    if(action==='qr-resolve') {
      const token=parseCheckinToken(req.body?.token)
      if(!token)return res.status(400).json({error:'Ungültiger Check-in-QR-Code.'})
      const {data:participant,error}=await supabase.from('participants')
        .select('id,firstname,lastname,club_id,vaccination_date_id,payment_status,payment_method,payment_amount,checked_in,checked_in_at')
        .eq('checkin_token',token).in('registration_status',['completed','bar_registered']).maybeSingle()
      if(error)throw error
      if(!participant || !canManageClub(memberships,participant.club_id))return res.status(404).json({error:'QR-Code nicht gefunden oder keine Berechtigung für diesen Verein.'})
      const authorization=await getAuthorizedAppointment(supabase,memberships,participant.vaccination_date_id)
      if(authorization.error)return res.status(authorization.status).json({error:authorization.error})
      if(authorization.appointment.club_id!==participant.club_id)return res.status(403).json({error:'QR-Code und Impftermin sind nicht demselben Verein zugeordnet.'})
      if (authorization.appointment.pickup) {
        const slot = await supabase.from('participants').select('pickup_slot').eq('id',participant.id)
          .eq('club_id',participant.club_id).eq('vaccination_date_id',participant.vaccination_date_id).single()
        if (slot.error) throw slot.error
        participant.pickup_slot = slot.data.pickup_slot
      }
      return res.status(200).json({
        participant: formatQrParticipant(participant, authorization.appointment),
        canRecordPayment: canManagePayments(memberships, participant.club_id)
      })
    }

    if (action === 'qr-preview') {
      const { vaccinationDateId } = req.body || {}
      const token=parseCheckinToken(req.body?.token)
      if (!token || !vaccinationDateId) {
        return res.status(400).json({ error: 'Die Teilnehmerdaten konnten nicht geladen werden.' })
      }
      const authorization = await getAuthorizedAppointment(supabase, memberships, vaccinationDateId)
      if (authorization.error) return res.status(authorization.status).json({ error: authorization.error })
      const { appointment } = authorization
      const { data: participant, error: participantError } = await supabase
        .from('participants')
        .select(participantFields(appointment, 'id, firstname, lastname, club_id, vaccination_date_id, payment_status, payment_method, payment_amount, checked_in, checked_in_at'))
        .eq('checkin_token', token)
        .in('registration_status', ['completed', 'bar_registered'])
        .maybeSingle()
      if (participantError) {
        return res.status(500).json({ error: 'Die Teilnehmerdaten konnten nicht geladen werden.' })
      }
      if (!participant) return res.status(404).json({ error: 'Der Teilnehmer wurde nicht gefunden.' })
      if (participant.club_id !== appointment.club_id) {
        return res.status(403).json({ error: 'Keine Berechtigung für diesen Check-in.' })
      }
      if (participant.vaccination_date_id !== appointment.id) {
        return res.status(403).json({
          code: 'QR_APPOINTMENT_MISMATCH',
          error: 'Der Teilnehmer gehört nicht zu diesem Impftermin.',
          appointmentId: participant.vaccination_date_id
        })
      }
      return res.status(200).json({
        participant: formatQrParticipant(participant, appointment)
      })
    }

    if (action === 'search-participants') {
      const { vaccinationDateId, query } = req.body || {}
      if (!vaccinationDateId || cleanSearchTerm(query).length < 2) {
        return res.status(400).json({ error: 'Bitte mindestens zwei Zeichen eingeben.' })
      }
      const authorization = await getAuthorizedAppointment(supabase, memberships, vaccinationDateId)
      if (authorization.error) return res.status(authorization.status).json({ error: authorization.error })
      const participants = await searchParticipants(
        supabase,
        authorization.appointment.club_id,
        vaccinationDateId,
        query,
        authorization.appointment
      )
      return res.status(200).json({ participants })
    }

    if (action === 'manual-update') {
      const { participantId, vaccinationDateId, markPaid = false, checkIn = false } = req.body || {}
      if (!participantId || !vaccinationDateId || (!markPaid && !checkIn)) {
        return res.status(400).json({ error: 'Ungültige manuelle Aktion.' })
      }
      const authorization = await getAuthorizedAppointment(supabase, memberships, vaccinationDateId)
      if (authorization.error) return res.status(authorization.status).json({ error: authorization.error })
      const { data: participant, error: participantError } = await supabase
        .from('participants')
        .select(participantFields(authorization.appointment, 'id, firstname, lastname, club_id, vaccination_date_id, checked_in, checked_in_at, payment_status, payment_method, payment_amount, email'))
        .eq('id', participantId)
        .in('registration_status', ['completed', 'bar_registered'])
        .single()
      if (participantError || !participant) return res.status(404).json({ error: 'Teilnehmer nicht gefunden.' })
      if (participant.club_id !== authorization.appointment.club_id) {
        return res.status(403).json({ error: 'Teilnehmer gehört nicht zum ausgewählten Verein.' })
      }
      if (String(participant.vaccination_date_id) !== String(authorization.appointment.id)) {
        return res.status(403).json({ error: 'Teilnehmer gehört nicht zum ausgewählten Impftermin.' })
      }
      if (markPaid && !canManagePayments(memberships, participant.club_id)) {
        return res.status(403).json({ error: 'Keine Berechtigung zum Ändern des Zahlungsstatus.' })
      }
      if (markPaid && participant.payment_status === 'bezahlt') {
        return res.status(409).json({
          error: 'Diese Zahlung wurde bereits verbucht.',
          participant: formatQrParticipant(participant, authorization.appointment)
        })
      }
      if (checkIn && participant.checked_in) {
        return res.status(409).json({
          error: 'Dieser Teilnehmer wurde bereits eingecheckt.',
          participant: formatQrParticipant(participant, authorization.appointment)
        })
      }
      if (checkIn && !markPaid && participant.payment_status !== 'bezahlt') {
        return res.status(409).json({ error: 'Eine offene Zahlung muss vor dem Check-in verbucht werden.' })
      }

      const update = {}
      const now = new Date().toISOString()
      if (markPaid && participant.payment_status !== 'bezahlt') {
        update.payment_status = 'bezahlt'
        update.payment_method = 'bar'
        update.payment_date = now
      }
      if (checkIn) {
        update.checked_in = true
        update.checked_in_at = now
        update.checked_in_by = user.id
        update.checkin_method = 'manual'
      }
      let updateQuery = supabase
        .from('participants')
        .update(update)
        .eq('id', participant.id)
        .eq('club_id', participant.club_id)
        .eq('vaccination_date_id', authorization.appointment.id)
      if (markPaid) updateQuery = updateQuery.eq('payment_status', 'offen')
      if (checkIn) updateQuery = updateQuery.eq('checked_in', false)
      const { data: updated, error: updateError } = await updateQuery
        .select('id, payment_status, payment_method, payment_date, checked_in, checked_in_at')
        .maybeSingle()
      if (updateError) throw updateError
      if (!updated) {
        const { data: currentParticipant } = await supabase
          .from('participants')
          .select('id, firstname, lastname, vaccination_date_id, payment_status, payment_method, payment_amount, checked_in, checked_in_at')
          .eq('id', participant.id)
          .eq('club_id', participant.club_id)
          .eq('vaccination_date_id', authorization.appointment.id)
          .maybeSingle()
        return res.status(409).json({
          error: 'Die Aktion wurde bereits ausgeführt. Bitte Status aktualisieren.',
          participant: currentParticipant
            ? formatQrParticipant(currentParticipant, authorization.appointment)
            : undefined
        })
      }

      let receipt = null
      if (updated.checked_in && updated.payment_status === 'bezahlt') {
        receipt = await prepareReceipt(participant.id)
      }
      return res.status(200).json({ success: true, participant: updated, receipt, warning: receipt?.warning })
    }

    if(action!=='qr-checkin')return res.status(400).json({error:'Ungültige Check-in-Aktion.'})
    const { vaccinationDateId, checkedIn = true, allowOpenPayment = false } = req.body || {}
    const token=parseCheckinToken(req.body?.token)
    if (!token || !vaccinationDateId || typeof checkedIn !== 'boolean' || typeof allowOpenPayment !== 'boolean') {
      return res.status(400).json({ error: 'Ungültige Check-in-Anfrage.' })
    }

    const authorization = await getAuthorizedAppointment(supabase, memberships, vaccinationDateId)
    if (authorization.error) return res.status(authorization.status).json({ error: authorization.error })
    const { appointment } = authorization

    const { data: participant, error: participantError } = await supabase
      .from('participants')
      .select(participantFields(appointment, 'id, club_id, vaccination_date_id, checked_in, checked_in_at, payment_status, payment_method, payment_amount'))
      .eq('checkin_token', token)
      .in('registration_status', ['completed', 'bar_registered'])
      .single()
    if (participantError || !participant) return res.status(404).json({ error: 'QR-Code nicht gefunden.' })
    if (participant.club_id !== appointment.club_id || participant.vaccination_date_id !== appointment.id) {
      return res.status(403).json({ error: 'QR-Code gehört nicht zu diesem Impftermin.' })
    }
    if (checkedIn && participant.checked_in) {
      return res.status(409).json({
        error: 'Dieser Teilnehmer wurde bereits eingecheckt.',
        participant: formatQrParticipant(participant, appointment)
      })
    }
    if (checkedIn && participant.payment_status !== 'bezahlt' && !allowOpenPayment) {
      return res.status(409).json({
        error: 'Achtung: Die Teilnahmegebühr dieses Teilnehmers ist noch offen.',
        participant: formatQrParticipant(participant, appointment)
      })
    }

    let checkinUpdate = supabase
      .from('participants')
      .update({
        checked_in: checkedIn,
        checked_in_at: checkedIn ? new Date().toISOString() : null,
        checked_in_by: checkedIn ? user.id : null,
        checkin_method: checkedIn ? 'qr' : null
      })
      .eq('id', participant.id)
      .eq('club_id', appointment.club_id)
      .eq('vaccination_date_id', appointment.id)
    if (checkedIn) checkinUpdate = checkinUpdate.eq('checked_in', false)
    const { data: updated, error: updateError } = await checkinUpdate
      .select('id, firstname, lastname, vaccination_date_id, payment_status, payment_method, payment_amount, checked_in, checked_in_at')
      .maybeSingle()
    if (updateError) throw updateError
    if (!updated) return res.status(409).json({ error: 'Dieser Teilnehmer ist bereits eingecheckt.' })
    let receipt = null
    if (checkedIn && updated.payment_status === 'bezahlt') {
      receipt = await prepareReceipt(participant.id)
    }
    return res.status(200).json({
      success: true,
      participant: formatQrParticipant({...participant,...updated}, appointment),
      receipt,
      warning: receipt?.warning
    })
  } catch (error) {
    const code=/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(error?.code||'')?error.code:'CHECKIN_ERROR'
    console.error('CHECKIN_FAILED',{code})
    return res.status(500).json({ error: ['42703','PGRST204'].includes(code)?'Die Datenbank ist für den Check-in nicht vollständig eingerichtet. Bitte die Check-in-Migration anwenden.':'Check-in konnte nicht verarbeitet werden.' })
  }
}
}
export default createCheckinHandler({
  scheduleReceipt: participantId => waitUntil(drainMail({ participantId, kind: 'receipt', limit: 1 }).catch(() => {
    console.error('CHECKIN_RECEIPT_BACKGROUND_FAILED')
  }))
})
