import { registrationTariff } from './membership-tariff.js'
import { normalizeEmail, validEmail } from './mail-rules.js'

export async function correctAdminMemberTariff(db, { userId, participantId, clubId, appointmentId }) {
  const reject = (status, error) => ({ status, body: { error } })
  if (![participantId, clubId, appointmentId].every(value => typeof value === 'string' && value)) {
    return reject(400, 'Teilnehmer, Verein oder Impftermin fehlt.')
  }
  const { data: memberships, error: membershipError } = await db.from('club_admin_memberships')
    .select('club_id, role').eq('user_id', userId).eq('active', true)
  if (membershipError) throw membershipError
  if (!memberships?.some(row => row.role === 'superadmin' || (row.role === 'clubadmin' && row.club_id === clubId))) {
    return reject(403, 'Keine Berechtigung für diese Tarifkorrektur.')
  }

  const { data: participant, error: participantError } = await db.from('participants')
    .select('email, is_member, payment_amount, payment_status, payment_method, payment_id, registration_status, checked_in')
    .eq('id', participantId).eq('club_id', clubId).eq('vaccination_date_id', appointmentId).maybeSingle()
  if (participantError) throw participantError
  if (!participant) return reject(404, 'Anmeldung für diesen Impftermin nicht gefunden.')
  const { data: appointment, error: dateError } = await db.from('vaccination_dates')
    .select('archived').eq('id', appointmentId).eq('club_id', clubId).maybeSingle()
  if (dateError) throw dateError
  if (!appointment || appointment.archived || participant.checked_in || participant.registration_status !== 'bar_registered' ||
      participant.payment_method !== 'bar' || participant.payment_status !== 'offen' || participant.payment_id != null) {
    return reject(409, 'Nur offene Baranmeldungen ohne Check-in an einem nicht archivierten Termin können korrigiert werden.')
  }
  const email = normalizeEmail(participant.email)
  if (!validEmail(email)) return reject(409, 'Die Anmeldung benötigt eine gültige E-Mail-Adresse.')

  const tariff = await registrationTariff(db, { clubId, appointmentId, email })
  if (!tariff.isMember) return reject(409, 'Für die E-Mail-Adresse der Anmeldung wurde keine aktive Mitgliedschaft gefunden.')
  if (participant.is_member) {
    return { status: 200, body: { alreadyCorrected: true, paymentAmount: participant.payment_amount } }
  }
  if (participant.payment_amount == null || tariff.amount > Number(participant.payment_amount)) {
    return reject(409, 'Der aktuelle Zahlungsbetrag muss manuell geprüft werden.')
  }

  let update = db.from('participants')
    .update({
      is_member: true, payment_amount: tariff.amount, tariff_source: tariff.source,
      tariff_verified_email: tariff.verifiedEmail, tariff_review_required: false
    })
    .eq('id', participantId).eq('club_id', clubId).eq('vaccination_date_id', appointmentId)
    .eq('email', participant.email).eq('payment_amount', participant.payment_amount)
    .eq('payment_status', 'offen').eq('payment_method', 'bar').is('payment_id', null)
    .eq('registration_status', 'bar_registered')
  update = participant.checked_in == null ? update.is('checked_in', null) : update.eq('checked_in', false)
  update = participant.is_member == null ? update.is('is_member', null) : update.eq('is_member', false)
  const { data: updated, error: updateError } = await update.select('payment_amount').maybeSingle()
  if (updateError) throw updateError
  if (!updated) return reject(409, 'Die Anmeldung hat sich geändert. Bitte Liste aktualisieren und erneut prüfen.')
  console.info('ADMIN_MEMBER_TARIFF_CORRECTED', { userId, participantId, clubId, previousAmount: participant.payment_amount, paymentAmount: updated.payment_amount })
  return { status: 200, body: { paymentAmount: updated.payment_amount } }
}
