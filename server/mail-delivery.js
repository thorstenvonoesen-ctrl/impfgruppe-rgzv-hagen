import { loadPickupSettings } from '../pickup.js'
import { confirmedRecipient } from './reminder-audience.js'
import { createAdminSupabase } from './_supabase-admin.js'
import { clubMailTransporter, mailFrom } from './mail-transport.js'
import { activeStatuses, isTestAppointment, reminderDue, validEmail } from './mail-rules.js'
import { buildParticipantMail } from './participant-mail.js'
import { mailFailure } from './mail-errors.js'

export function failureStatus(error) {
  // Only explicit rejections / failures before SMTP DATA are safe to retry.
  if (Number(error.responseCode) >= 400 || ['SMTP_CONFIG', 'EAUTH', 'ECONNECTION', 'EDNS', 'EENVELOPE'].includes(error.code) || ['CONN', 'EHLO', 'HELO', 'AUTH', 'MAIL FROM', 'RCPT TO'].includes(error.command)) return 'failed'
  return 'uncertain'
}

export async function enqueueMail(row, db = createAdminSupabase()) {
  const { error } = await db.from('mail_deliveries').upsert(row, { onConflict: 'event_key', ignoreDuplicates: true })
  if (error) throw error
}

export async function deliverMail(id, { db = createAdminSupabase(), transport = clubMailTransporter } = {}) {
  const { data, error } = await db.rpc('claim_mail_delivery', { delivery_id: id })
  if (error) throw error
  const job = data?.[0]
  if (!job) return { sent: false, skipped: true }
  let smtpStarted = false
  let accepted = false
  let stage = 'data'
  try {
    if (job.kind.startsWith('reminder-') && !['reminder-7d', 'reminder-24h'].includes(job.kind)) {
      const result = await db.from('mail_deliveries').update({ status: 'skipped' }).eq('id', id)
      if (result.error) throw result.error
      return { sent: false, skipped: true }
    }
    if (!validEmail(job.recipient)) throw Object.assign(new Error('Invalid recipient'), { code: 'EENVELOPE' })
    let { participant: p, appointment: a } = job.payload
    if (['registration', 'changed', 'reminder-7d', 'reminder-24h', 'appointment-change'].includes(job.kind)) {
      const current = await db.from('participants').select('*').eq('id', job.participant_id).maybeSingle()
      const date = await db.from('vaccination_dates').select('*').eq('id', job.appointment_id).maybeSingle()
      if (current.error || date.error) throw current.error || date.error
      if (!current.data || !date.data || !activeStatuses.includes(current.data.registration_status) || date.data.archived ||
          (['reminder-7d', 'reminder-24h', 'appointment-change'].includes(job.kind) && isTestAppointment(date.data))) {
        const result = await db.from('mail_deliveries').update({ status: 'skipped' }).eq('id', id)
        if (result.error) throw result.error
        return { sent: false, skipped: true }
      }
      // Never send an old personal snapshot to an address replaced by the owner.
      if (current.data.email.trim().toLowerCase() !== job.recipient ||
          (date.data.pickup && (current.data.club_id !== job.club_id || date.data.club_id !== job.club_id ||
            current.data.vaccination_date_id !== job.appointment_id || current.data.pickup_slot == null)) ||
          (job.payload.options?.pickupChange && p.pickup_slot !== current.data.pickup_slot)) {
        const result = await db.from('mail_deliveries').update({ status: 'skipped' }).eq('id', id)
        if (result.error) throw result.error
        return { sent: false, skipped: true }
      }
      await loadPickupSettings(db,[date.data])
      if (job.kind !== 'changed' || job.payload.options?.pickupChange) p = current.data
      else if (date.data.pickup) p = {...p,pickup_slot:current.data.pickup_slot}
      a = date.data
      if (job.kind.startsWith('reminder-') && !reminderDue(a, job.kind)) {
        const result = await db.from('mail_deliveries').update({ status: 'skipped' }).eq('id', id)
        if (result.error) throw result.error
        return { sent: false, skipped: true }
      }
    }
    if (job.kind === 'new-appointment') {
      const date = await db.from('vaccination_dates').select('*').eq('id', job.appointment_id).maybeSingle()
      if (date.error) throw date.error
      const { canEditRegistration } = await import('./mail-rules.js')
      const target = date.data
      const open = target && target.club_id === job.club_id && !isTestAppointment(target) && canEditRegistration(target)
      const recipient = open && await confirmedRecipient(db, target, job.recipient)
      if (!recipient || recipient.consentId !== p.consentId || recipient.firstname !== p.firstname || recipient.lastname !== p.lastname) {
        const skipped = await db.from('mail_deliveries').update({ status: 'skipped' }).eq('id', id)
        if (skipped.error) throw skipped.error
        return { sent: false, skipped: true }
      }
      a = date.data
    }
    stage = 'build'
    let mail
    if (job.kind === 'receipt') {
      const { buildPaymentReceiptEmailHtml, buildPaymentReceiptPdf } = await import('./payment/payment-receipt.js')
      const receipt = job.payload.receipt
      mail = { subject: `Ihre Quittung ${receipt.receipt_number} über die Teilnahmegebühr`, html: buildPaymentReceiptEmailHtml(receipt), attachments: [{ filename: `${receipt.receipt_number}.pdf`, content: buildPaymentReceiptPdf(receipt), contentType: 'application/pdf' }] }
    } else {
      mail = await buildParticipantMail(job.kind, p, a, job.payload.options)
    }
    smtpStarted = true
    stage = 'smtp'
    const info = await transport.sendMail({ ...mail, from: mailFrom(), to: job.recipient })
    if (!info?.messageId || info.rejected?.length) throw new Error('SMTP-Ergebnis nicht eindeutig.')
    accepted = true
    stage = 'confirmation'
    const result = await db.from('mail_deliveries').update({ status: 'sent', sent_at: new Date().toISOString(), error_code: null }).eq('id', id).eq('status', 'sending')
    if (result.error) throw result.error
    if (job.kind === 'receipt') {
      const marker = await db.from('participants').update({ receipt_email_sent_at: new Date().toISOString() }).eq('id', job.participant_id).is('receipt_email_sent_at', null)
      if (marker.error) throw marker.error
    }
    return { sent: true }
  } catch (error) {
    const status = accepted ? 'sent' : smtpStarted ? failureStatus(error) : 'failed'
    const failure = mailFailure(error)
    const smtpStatus = Number(error.responseCode)
    const smtpResponse = stage === 'smtp' && typeof error.response === 'string' ? error.response : ''
    const enhancedStatus = /^\d{3}[ -]([245]\.\d{1,3}\.\d{1,3})\b/.exec(smtpResponse)?.[1]
    const rejectionReason = /message contains a dangerous attachment/i.test(smtpResponse) ? 'attachment-blocked'
      : /sending of spam is not permitted/i.test(smtpResponse) ? 'spam-filter'
      : /refused by local policy/i.test(smtpResponse) ? 'local-policy' : undefined
    const code = failure.code !== 'MAIL_ERROR' ? failure.code
      : stage === 'data' ? 'MAIL_DATA' : stage === 'build' ? 'MAIL_BUILD'
      : smtpStatus >= 400 && smtpStatus < 600 ? 'ESMTP' : 'MAIL_FAILURE'
    const result = await db.from('mail_deliveries').update({ status, ...(accepted ? { sent_at: new Date().toISOString() } : {}), error_code: accepted ? 'MARKER_UPDATE' : code, next_attempt_at: new Date(Date.now() + 15 * 60000).toISOString() }).eq('id', id)
    console.error('MAIL_DELIVERY', { id, status, stage, code, smtpStatus: smtpStatus >= 400 && smtpStatus < 600 ? smtpStatus : undefined, enhancedStatus, rejectionReason, markerSaved: !result.error })
    return { sent: accepted, status }
  }
}

export async function drainMail({ participantId, clubId, appointmentId, deliveryId, kind, kinds, transport = clubMailTransporter, limit = 20, concurrency = 1, budgetMs = 40000, db = createAdminSupabase() } = {}) {
  // A worker crash may occur after SMTP accepted DATA. Never blindly retry it.
  const scoped = query => {
    if (participantId) query = query.eq('participant_id', participantId)
    if (clubId) query = query.eq('club_id', clubId)
    if (appointmentId) query = query.eq('appointment_id', appointmentId)
    if (kind) query = query.eq('kind', kind)
    if (deliveryId) query = query.eq('id', deliveryId)
    return query
  }
  const stale = await scoped(db.from('mail_deliveries').update({ status: 'uncertain', error_code: 'INTERRUPTED' }).eq('status', 'sending').lt('claimed_at', new Date(Date.now() - 10 * 60000).toISOString()))
  if (stale.error) throw stale.error
  let sent = 0, failed = 0, uncertain = 0, skipped = 0
  const start = Date.now()
  const workers = Math.max(1, Math.min(10, Math.floor(concurrency) || 1))
  let budgetExpired = false
  while (Date.now() - start < budgetMs) {
    let query = db.from('mail_deliveries').select('id').in('status', ['pending', 'failed']).lt('attempts', 5).lte('next_attempt_at', new Date().toISOString()).order('created_at').limit(limit)
    if (kinds?.length) query = query.in('kind', kinds)
    const { data, error } = await scoped(query)
    if (error) throw error
    if (!data?.length) break
    let cursor = 0
    const runWorker = async () => {
      while (cursor < data.length) {
        if (Date.now() - start >= budgetMs) { budgetExpired = true; return }
        const row = data[cursor++]
        const result = await deliverMail(row.id, { db, transport })
        if (result.sent) sent++
        if (result.status === 'failed') failed++
        if (result.status === 'uncertain') uncertain++
        if (result.skipped) skipped++
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, data.length) }, runWorker))
    if (budgetExpired) break
  }
  return { sent, failed, uncertain, skipped }
}
