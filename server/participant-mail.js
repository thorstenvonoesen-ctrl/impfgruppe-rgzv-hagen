import { pickupTitle, pickupWindow, pickupAdvice } from '../pickup.js'
import QRCode from 'qrcode'
import { unsubscribeUrl } from './future-consent.js'
import { makeCheckinUrl } from '../checkin-links.js'
import { bringVaccineContainer } from '../appointment-preparation.js'
import { emailSignatureHtml } from './_email-signature.js'
import { appointmentAddress, appointmentTime, canEditRegistration, escapeHtml as e, formatDate, managementUrl, money, publicBaseUrl } from './mail-rules.js'

export const mailSubjects = {
  registration: 'Ihre Anmeldung zum Newcastle-Impftermin ist erfolgreich eingegangen',
  changed: 'Ihre Anmeldung wurde geändert',
  cancelled: 'Ihre Anmeldung wurde storniert',
  'reminder-7d': 'Erinnerung an Ihren Newcastle-Impftermin (7-Tage-Erinnerung)',
  'reminder-24h': 'Erinnerung an Ihren Newcastle-Impftermin (24-Stunden-Erinnerung)',
  'appointment-change': 'Wichtige Änderung zu Ihrem Newcastle-Impftermin',
  'new-appointment': 'Neuer Newcastle-Impftermin verfügbar'
}

export async function buildParticipantMail(kind, p, a, { test = false, pickupChange = false, clubSlug, changes = [] } = {}) {
  if (!mailSubjects[kind]) throw new Error('Unbekannter Mailtyp.')
  const slot = !['new-appointment','cancelled'].includes(kind) && pickupWindow(a.pickup,p.pickup_slot)
  const timing = slot ? '<strong>Ihr persönliches Abholzeitfenster: '+e(slot)+'</strong><br>'+pickupAdvice
    : a.pickup ? (kind==='new-appointment' ? 'Ihr persönliches Abholzeitfenster wird bei der Anmeldung vergeben.' : '')
    : '<strong>Uhrzeit:</strong> '+e(appointmentTime(a) || 'Noch nicht angegeben')
  const subject = pickupChange ? 'Ihr neues Abholzeitfenster' : mailSubjects[kind]
  const appointment = `<p><strong>Newcastle-Impftermin:</strong> ${e(pickupTitle(a) || 'Newcastle-Impftermin')}<br><strong>Datum:</strong> ${e(formatDate(a.date))}<br>${timing}${appointmentAddress(a) ? `<br><strong>Treffpunkt:</strong> ${e(appointmentAddress(a))}` : ''}</p>`
  const intro = {
    registration: 'Ihre Anmeldung wurde erfolgreich erfasst.', changed: 'Ihre Änderungen wurden erfolgreich gespeichert. Hier finden Sie Ihre vollständigen aktuellen Anmeldedaten.',
    cancelled: 'Ihre Anmeldung wurde erfolgreich storniert. Für diesen Newcastle-Impftermin besteht keine aktive Anmeldung mehr.',
    'reminder-7d': 'Dies ist die 7-Tage-Erinnerung zu Ihrem gebuchten Termin zur Newcastle-Impfung.', 'reminder-24h': 'Dies ist die 24-Stunden-Erinnerung zu Ihrem gebuchten Termin zur Newcastle-Impfung.',
    'appointment-change': `Ihr Newcastle-Impftermin wurde geändert.${changes.length ? ` Geändert: ${changes.map(e).join(', ')}.` : ''} Bitte beachten Sie die aktuellen Angaben.`,
    'new-appointment': 'Ein neuer Newcastle-Impftermin steht zur Anmeldung zur Verfügung.'
  }[kind]
  let html = `<h2>${e(subject)}</h2><p>${p.firstname || p.lastname ? `Hallo ${e(p.firstname)} ${e(p.lastname)},` : 'Guten Tag,'}</p><p>${pickupChange ? 'Hiermit bestätigen wir Ihr neues Abholzeitfenster.' : intro}</p>${appointment}`
  if (kind === 'registration') html += '<p>Wenn Sie Ihren gebuchten Impftermin ändern möchten, antworten Sie bitte auf diese E-Mail.</p>'
  if (['registration', 'changed', 'reminder-7d', 'reminder-24h', 'appointment-change'].includes(kind)) {
    html += `<p><strong>Bitte mitbringen</strong><br>${e(bringVaccineContainer)}</p>`
  }
  const attachments = []
  if (kind === 'new-appointment') {
    const deadline = a.registration_closes_at || a.registration_deadline
    if (deadline) html += `<p><strong>Anmeldeschluss:</strong> ${e(/^\d{4}-\d{2}-\d{2}$/.test(deadline) ? formatDate(deadline) : new Date(deadline).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' }))}</p>`
    const url = test ? 'https://example.invalid/test-anmeldung' : `${publicBaseUrl()}/${encodeURIComponent(clubSlug || '')}?vaccinationDateId=${encodeURIComponent(a.id)}#signup`
    html += `<p><a style="display:inline-block;padding:14px 20px;background:#123c2b;color:white;border-radius:6px" href="${e(url)}">Zum neuen Newcastle-Impftermin anmelden</a></p>`
    const revoke = test ? 'https://example.invalid/test-abmeldung' : unsubscribeUrl(p.consentId)
    html += `<p>Sie können Ihre Einwilligung jederzeit widerrufen. <a href="${e(revoke)}">Informationen über weitere Impftermine abbestellen</a></p>`
  } else {
    const counts = [['chicken_count', 'Hühner'], ['bantam_count', 'Zwerghühner'], ['turkey_count', 'Puten']]
    const animals = counts.some(([key]) => p[key] != null) ? counts.filter(([key]) => Number(p[key]) > 0).map(([key, label]) => `${label}: ${Number(p[key])}`).join('<br>') : `${e(p.animal_type)}: ${Number(p.animal_count || 0)}`
    html += `<p><strong>Angemeldete Tiere:</strong><br>${animals}<br><strong>Gesamtzahl:</strong> ${Number(p.animal_count || 0)}<br><strong>Impfstoff:</strong> ${e(p.vaccine || 'Newcastle')}</p>`
    if (kind !== 'cancelled') {
      html += `<p>${p.payment_status === 'bezahlt' ? '<strong>Bezahlt</strong>' : `<strong>Offener Betrag:</strong> ${e(money(p.payment_amount))}<br>Zahlung: vor Ort in bar`}</p>`
      if (p.tariff_review_required) html += '<p>Die Mitgliedschaft konnte noch nicht abschließend geprüft werden. Der ausgewiesene reguläre Betrag ist bis zur Klärung durch den Verein vorläufig; Ihre Anmeldung ist verbindlich gespeichert.</p>'
      if (kind === 'changed') html += `<p><strong>Kontaktdaten:</strong><br>${e(p.firstname)} ${e(p.lastname)}<br>${e(p.street)} ${e(p.housenumber)}<br>${e(p.zipcode)} ${e(p.city)}<br>${e(p.email)}<br>${e(p.phone)}<br>TSK-Betriebsnummer: ${e(p.tsk_number)}</p>`
      if (kind !== 'registration' && (kind === 'changed' || canEditRegistration(a, p))) {
        const url = test ? 'https://example.invalid/test-verwaltung' : managementUrl(p.id)
        html += `<p><a style="display:inline-block;padding:14px 20px;background:#123c2b;color:white;border-radius:6px" href="${e(url)}">Meine Anmeldung verwalten</a></p>`
      }
      if (!p.checkin_token && !test) throw new Error('Check-in-Token fehlt.')
      const checkinLink=test?'https://example.invalid/#checkin=TEST-KEIN-ECHTER-CHECKIN':makeCheckinUrl(publicBaseUrl(),p.checkin_token)
      attachments.unshift({ filename: 'check-in-qr-code.png', content: await QRCode.toBuffer(checkinLink, { width: 320, margin: 2, errorCorrectionLevel: 'M' }), cid: 'participant-checkin-qr' })
      html += '<p><img src="cid:participant-checkin-qr" width="320" height="320" alt="Persönlicher Check-in-QR-Code"></p><p>Bitte bringen Sie diesen QR-Code am Impftag mit. Er dient dem Check-in und ist kein Verwaltungslink.</p>'
    }
  }
  html += `${emailSignatureHtml()}<hr><p>Diese E-Mail wurde automatisch über das Anmeldesystem des RGZV Hagen erstellt.</p>`
  return { to: p.email, subject: `${test ? '[TEST] ' : ''}${subject}`, html, attachments }
}
