import { clubMailTransporter as transporter, mailFrom } from '../server/mail-transport.js'
import { emailSignatureHtml } from '../server/_email-signature.js'
import { createAdminSupabase, getBearerToken } from '../server/_supabase-admin.js'

import { vetRecipient, validVetEmail } from '../server/vet-recipient.js'



function formatGermanDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  return match ? `${match[3]}.${match[2]}.${match[1]}` : null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' })
  }

  try {
    const { pdfData, datum, vaccinationDateId, participantIds } = req.body || {}
    const deutschesDatum = formatGermanDate(datum)

    if (!deutschesDatum || !vaccinationDateId || !pdfData || typeof pdfData !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Impftermin oder Sammelimpfbescheinigung fehlt.'
      })
    }
    const supabase = createAdminSupabase()
    const accessToken = getBearerToken(req)
    const { data: userResult, error: userError } = await supabase.auth.getUser(accessToken)
    if (userError || !userResult.user) {
      return res.status(401).json({ success: false, error: 'Authentifizierung erforderlich.' })
    }
    const { data: appointment, error: appointmentError } = await supabase
      .from('vaccination_dates')
      .select('id, club_id, date, archived')
      .eq('id', vaccinationDateId)
      .single()
    if (appointmentError || !appointment || appointment.date !== datum) {
      return res.status(404).json({ success: false, error: 'Impftermin nicht gefunden.' })
    }
    if (appointment.archived) {
      return res.status(409).json({ success: false, error: 'Dieser Impftermin ist archiviert und schreibgeschützt.' })
    }
    const { data: memberships } = await supabase
      .from('club_admin_memberships')
      .select('club_id, role')
      .eq('user_id', userResult.user.id)
      .eq('active', true)
    const authorized = (memberships || []).some(
      membership => membership.role === 'superadmin' || String(membership.club_id) === String(appointment.club_id)
    )
    if (!authorized) return res.status(403).json({ success: false, error: 'Keine Berechtigung für diesen Verein.' })
    const { data: checkedInParticipants, error: participantsError } = await supabase
      .from('participants')
      .select('id')
      .eq('club_id', appointment.club_id)
      .eq('vaccination_date_id', appointment.id)
      .eq('checked_in', true)
    if (participantsError) throw participantsError
    if (!checkedInParticipants?.length) {
      return res.status(400).json({
        success: false,
        error: 'Für diesen Impftermin wurden noch keine Teilnehmer eingecheckt.'
      })
    }
    const expectedParticipantIds = checkedInParticipants.map(participant => String(participant.id)).sort()
    const providedParticipantIds = Array.isArray(participantIds)
      ? [...new Set(participantIds.map(participantId => String(participantId)))].sort()
      : []
    if (
      providedParticipantIds.length !== expectedParticipantIds.length ||
      providedParticipantIds.some((participantId, index) => participantId !== expectedParticipantIds[index])
    ) {
      return res.status(400).json({
        success: false,
        error: 'Die Teilnehmerauswahl der Sammelimpfbescheinigung ist nicht mehr aktuell.'
      })
    }
    await supabase
      .from('vaccination_dates')
      .update({ vet_certificate_generated_at: new Date().toISOString() })
      .eq('id', appointment.id)

    const pdfContent = pdfData.replace(
      /^data:application\/pdf(?:;filename=[^;]+)?;base64,/,
      ''
    )
    const filenameDate = deutschesDatum.replaceAll('.', '-')
    const subject = `Sammelimpfbescheinigung für den Newcastle-Impftermin vom ${deutschesDatum} – Bitte um Prüfung und Unterzeichnung`

    const { email, cc } = await vetRecipient(supabase, appointment.club_id)
    if (!validVetEmail(email)) return res.status(422).json({ error: 'Bitte eine gültige E-Mail-Adresse unter Tierarztpraxis hinterlegen.' })
    const mail = buildVetCertificateMail(deutschesDatum, pdfContent, email)
    if (cc.length) mail.cc = cc
    const info = await transporter.sendMail(mail)
    await supabase
      .from('vaccination_dates')
      .update({ vet_certificate_sent_at: new Date().toISOString() })
      .eq('id', appointment.id)

    return res.status(200).json({
      success: true,
      message: 'Die Sammelimpfbescheinigung wurde erfolgreich versendet.',
      messageId: info.messageId
    })
  } catch (error) {
    console.error('Tierarztversand fehlgeschlagen:', error)
    return res.status(500).json({
      success: false,
      error: 'Die Sammelimpfbescheinigung konnte nicht versendet werden.'
    })
  }
}

export function buildVetCertificateMail(deutschesDatum, pdfContent, recipient) {
  const filenameDate = deutschesDatum.replaceAll(".", "-")
  const subject = `Sammelimpfbescheinigung für den Newcastle-Impftermin vom ${deutschesDatum} – Bitte um Prüfung und Unterzeichnung`
  return {
      from: mailFrom(),
      to: recipient,
      subject,
      attachments: [{
        filename: `Sammelimpfbescheinigung_${filenameDate}.pdf`,
        content: pdfContent,
        encoding: 'base64'
      }],
      html: `
        <p>Sehr geehrte Frau Dinger,<br>
sehr geehrte Damen und Herren,</p>

        <p>
          anbei übersenden wir Ihnen die Sammelimpfbescheinigung für den Newcastle-Impftermin vom <strong>${deutschesDatum}</strong>
          mit der freundlichen Bitte um Prüfung und Unterzeichnung.
        </p>

        <p>
          Die Bescheinigung wurde auf Grundlage der für diesen Newcastle-Impftermin eingegangenen Anmeldungen erstellt
          und enthält die gemeldeten Teilnehmerdaten einschließlich der relevanten Angaben für die Durchführung
          der Impfung.
        </p>

        <p>
          Das Dokument wird dieser E-Mail als PDF-Datei beigefügt.
        </p>

        <p>
  Wir bitten Sie, die Bescheinigung nach Prüfung zu unterschreiben und uns anschließend wieder zur
  Verfügung zu stellen. Sofern aus Ihrer Sicht Korrekturen, Ergänzungen oder sonstige Anpassungen
  erforderlich sein sollten, bitten wir um eine kurze Mitteilung.
</p>

<p>
  Gleichzeitig bitten wir darum, uns mit der Rücksendung der unterschriebenen Bescheinigung auch
  die entsprechende Rechnung für die durchgeführte Impfung zu übersenden.
</p>

        <p>
          Mit Ihrer Unterstützung leisten Sie einen wichtigen Beitrag zur ordnungsgemäßen Durchführung der
          Sammelimpfung sowie zur vollständigen Dokumentation gegenüber den teilnehmenden Geflügelhaltern
          und den zuständigen Stellen.
        </p>

        <p>
          Für die stets angenehme Zusammenarbeit und Ihre Unterstützung bedanken wir uns bereits im Voraus.
          Bei Rückfragen oder weiteren Informationen stehen wir selbstverständlich jederzeit gerne zur Verfügung.
        </p>

        <p>
          Mit freundlichen Grüßen
        </p>

        <p>
          <strong>Rainer Koplin</strong><br>
          Impfwart<br>
          RGZV Hagen und Umgebung seit 1903 e.V.
        </p>

        <p>
          Kontakt:<br>
          Thorsten von Oesen<br>
          E-Mail: t.von-oesen@rgzv-hagen-westfalen.de
        </p>

        <hr>

        <p style="font-size:12px;color:#666;">
          Diese E-Mail wurde automatisch über das Anmeldesystem des
          RGZV Hagen und Umgebung seit 1903 e.V. erstellt.
        </p>
      `
    }
}
