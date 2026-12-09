import { createAdminSupabase, getBearerToken } from '../server/_supabase-admin.js'
import { clubMailTransporter, mailFrom } from '../server/mail-transport.js'
import { activeStatuses, berlinInstant, escapeHtml, formatDate, isTestAppointment, validEmail } from '../server/mail-rules.js'

const certificates = 'signed_vaccination_certificates'
const deliveries = 'signed_vaccination_certificate_deliveries'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const maxEncodedSize = 4194304

export function readCertificatePdf(base64) {
  if (typeof base64 !== 'string' || base64.length > maxEncodedSize || base64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  const pdf = Buffer.from(base64, 'base64')
  if (pdf.toString('base64') !== base64 || !/^%PDF-\d\.\d/.test(pdf.subarray(0, 8).toString('ascii')) ||
      !/%%EOF\s*$/.test(pdf.subarray(-1024).toString('latin1'))) return null
  return pdf
}

function eligibleParticipants(db, appointment) {
  return db.from('participants').select('id, firstname, lastname, email')
    .eq('club_id', appointment.club_id).eq('vaccination_date_id', appointment.id)
    .eq('checked_in', true).in('registration_status', activeStatuses)
}

function participantEmail(value) {
  const email = String(value || '').trim()
  return validEmail(email) && !/[,:;<>"()\\]/.test(email) ? email : null
}

async function loadRecipients(db, appointment) {
  const recipients = []
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await eligibleParticipants(db, appointment).order('id').range(offset, offset + 199)
    if (error) throw error
    const statuses = new Map()
    if (data.length) {
      const { data: attempts, error: attemptError } = await db.from(deliveries)
        .select('participant_id,status,sent_at').eq('vaccination_date_id', appointment.id)
        .in('participant_id', data.map(participant => participant.id))
      if (attemptError) throw attemptError
      for (const attempt of attempts) statuses.set(attempt.participant_id, attempt)
    }
    for (const participant of data) {
      const email = participantEmail(participant.email)
      const delivery = statuses.get(participant.id)
      recipients.push({ ...participant, email, status: delivery?.status ?? (email ? 'ready' : 'no_email'), sentAt: delivery?.sent_at })
    }
    if (data.length < 200) return recipients
  }
}

async function sendCertificate(db, transporter, appointment, body, res) {
  if (!uuid.test(body.participantId || '')) return res.status(400).json({ error: 'Teilnehmer fehlt.' })
  const { data: participant, error: participantError } = await eligibleParticipants(db, appointment)
    .eq('id', body.participantId).maybeSingle()
  if (participantError) throw participantError
  const email = participantEmail(participant?.email)
  if (!email || email !== body.confirmedEmail) {
    return res.status(409).json({ error: 'Die Anmeldung oder E-Mail-Adresse hat sich geändert. Bitte die Liste neu laden.' })
  }
  const { data: certificate, error: certificateError } = await db.from(certificates)
    .select('pdf_base64').eq('vaccination_date_id', appointment.id).maybeSingle()
  if (certificateError) throw certificateError
  if (!certificate) return res.status(409).json({ error: 'Bitte zuerst die unterschriebene PDF hochladen.' })

  const key = { vaccination_date_id: appointment.id, participant_id: participant.id }
  const { error: claimError } = await db.from(deliveries).insert({ ...key, status: 'pending_confirmation' })
  if (claimError?.code === '23505') {
    const { data: retry, error: retryError } = await db.from(deliveries).update({ status: 'pending_confirmation' })
      .match(key).eq('status', 'rejected').select('participant_id').maybeSingle()
    if (retryError) throw retryError
    if (!retry) return res.status(409).json({ error: 'Für diesen Empfänger ist bereits ein Versand erfasst.' })
  } else if (claimError) {
    throw claimError
  }

  const date = formatDate(appointment.date)
  const name = [participant.firstname, participant.lastname].map(part => String(part || '').trim()).filter(Boolean).join(' ')
  const paragraphs = [
    name ? `Guten Tag ${name},` : 'Guten Tag,',
    `vielen Dank, dass Sie am ${date} bei unserer Newcastle-Sammelimpfung dabei waren.`,
    'Anbei senden wir Ihnen die vom Tierarzt unterschriebene Sammelimpfbescheinigung als PDF für Ihre Unterlagen.',
    'Wenn Sie Fragen zur Bescheinigung haben, melden Sie sich gerne bei uns.',
    'Mit freundlichen Grüßen',
    'Rainer Koplin\nImpfwart\nRGZV Hagen und Umgebung seit 1903 e. V.',
    'Kontakt\nThorsten von Oesen\nE-Mail: t.von-oesen@rgzv-hagen-westfalen.de'
  ]
  try {
    await transporter.sendMail({
      from: mailFrom(),
      to: { address: email, name: '' },
      subject: `Unterschriebene Sammelimpfbescheinigung vom ${date}`,
      text: paragraphs.join('\n\n'),
      html: `
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
          ${paragraphs.map(paragraph => `
            <tr>
              <td style="padding:0 0 18px;font-family:Arial,sans-serif;font-size:16px;line-height:24px">
                ${escapeHtml(paragraph).replaceAll('\n', '<br>')}
              </td>
            </tr>`).join('')}
        </table>
      `,
      attachments: [{
        filename: `Sammelimpfbescheinigung-${appointment.date}.pdf`,
        content: Buffer.from(certificate.pdf_base64, 'base64'),
        contentType: 'application/pdf'
      }]
    })
  } catch (error) {
    // A disconnected SMTP session can leave it unclear whether the server accepted the message.
    if (error.code === 'SMTP_CONFIG' || Number(error.responseCode) >= 400 && Number(error.responseCode) < 600) {
      const { error: updateError } = await db.from(deliveries).update({ status: 'rejected' }).match(key)
      if (updateError) throw updateError
      return res.status(502).json({ error: 'Der Mailserver hat den Versand abgelehnt oder ist nicht konfiguriert.' })
    }
    return res.status(502).json({ error: 'Der Versand konnte nicht bestätigt werden. Bitte vor einem erneuten Versand das Postfach prüfen.' })
  }
  const { error: updateError } = await db.from(deliveries)
    .update({ status: 'sent', sent_at: new Date().toISOString() }).match(key)
  if (updateError) throw updateError
  return res.status(200).json({ success: true })
}

export function createSignedCertificateHandler({
  createDb = createAdminSupabase, transporter = clubMailTransporter
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    try {
      const token = getBearerToken(req)
      if (!token) return res.status(401).json({ error: 'Authentifizierung erforderlich.' })
      const db = createDb()
      const { data: user, error: authError } = await db.auth.getUser(token)
      if (authError || !user?.user) return res.status(401).json({ error: 'Authentifizierung erforderlich.' })
      const body = req.body || {}
      if (!uuid.test(body.vaccinationDateId || '')) return res.status(400).json({ error: 'Impftermin fehlt.' })
      const { data: appointment, error: appointmentError } = await db.from('vaccination_dates')
        .select('*').eq('id', body.vaccinationDateId).maybeSingle()
      if (appointmentError) throw appointmentError
      if (!appointment) return res.status(404).json({ error: 'Impftermin nicht gefunden.' })
      const { data: memberships, error: membershipError } = await db.from('club_admin_memberships')
        .select('club_id, role').eq('user_id', user.user.id).eq('active', true)
      if (membershipError) throw membershipError
      if (!memberships.some(member => member.role === 'superadmin' ||
          member.role === 'clubadmin' && member.club_id === appointment.club_id)) {
        return res.status(403).json({ error: 'Keine Berechtigung für diesen Verein.' })
      }
      if (isTestAppointment(appointment)) return res.status(409).json({ error: 'Diese Funktion ist für Testtermine gesperrt.' })
      if (body.action === 'status' || body.action === 'download') {
        const fields = body.action === 'download' ? 'pdf_base64' : 'uploaded_at'
        const { data: certificate, error } = await db.from(certificates)
          .select(fields).eq('vaccination_date_id', appointment.id).maybeSingle()
        if (error) throw error
        if (body.action === 'download') {
          if (!certificate) return res.status(404).json({ error: 'Es wurde noch keine PDF hochgeladen.' })
          return res.status(200).json({ pdfBase64: certificate.pdf_base64 })
        }
        return res.status(200).json({ uploadedAt: certificate?.uploaded_at, recipients: await loadRecipients(db, appointment) })
      }
      if (appointment.archived || !(berlinInstant(appointment.date) <= Date.now())) {
        return res.status(409).json({ error: 'Für diesen Impftermin sind Upload und Versand gesperrt.' })
      }
      if (body.action === 'upload') {
        if (!readCertificatePdf(body.pdfBase64)) return res.status(400).json({ error: 'Bitte eine gültige PDF mit höchstens 3 MB auswählen.' })
        const { error } = await db.from(certificates).insert({
          vaccination_date_id: appointment.id, pdf_base64: body.pdfBase64
        })
        if (error?.code === '23505') return res.status(409).json({ error: 'Für diesen Termin wurde bereits eine PDF hinterlegt.' })
        if (error) throw error
        return res.status(200).json({ success: true })
      }
      if (body.action === 'send') return await sendCertificate(db, transporter, appointment, body, res)
      return res.status(400).json({ error: 'Unbekannte Aktion.' })
    } catch (error) {
      console.error('[admin-signed-certificate]', error?.code || error?.name)
      return res.status(500).json({ error: 'Die Aktion konnte nicht abgeschlossen werden. Bitte den aktuellen Status prüfen.' })
    }
  }
}

export default createSignedCertificateHandler()
