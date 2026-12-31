import { createHash } from 'node:crypto'
import { topics } from '../contact-topics.js'
import { validVetEmail as valid } from './vet-recipient.js'
import { mailFrom } from './mail-transport.js'
import { escapeHtml } from './mail-rules.js'
import { emailSignatureHtml } from './_email-signature.js'

export const clean = (v) => (typeof v === 'string' ? v.trim() : '')
export function parseContact(b) {
  const [first, last, email, phone, message] = [
    'first',
    'last',
    'email',
    'phone',
    'message',
  ].map((k) => clean(b[k]))
  if (
    !first ||
    !last ||
    first.length > 80 ||
    last.length > 80 ||
    !valid(email) ||
    !topics.includes(b.topic) ||
    !message ||
    message.length > 4000 ||
    !/^[0-9+() ./-]{0,40}$/.test(phone) ||
    /[\r\n]/.test(first + last) ||
    (b.appointment && !/^\d{4}-\d\d-\d\d$/.test(b.appointment))
  )
    return null
  return {
    name: first + ' ' + last,
    email,
    phone,
    message,
    topic: b.topic,
    appointment: b.appointment || null,
  }
}
export function addresses(email, cc) {
  return (
    valid(email) &&
    Array.isArray(cc) &&
    cc.length <= 20 &&
    cc.every(valid) &&
    new Set([email, ...cc].map((v) => v.toLowerCase())).size === cc.length + 1
  )
}
export function limits(req, email) {
  const ip = String(
    req.headers['x-vercel-forwarded-for'] ||
      req.socket?.remoteAddress ||
      'local',
  ).split(',')[0]
  const hash = (v) => createHash('sha256').update(v).digest('hex')
  return {
    ip_key: hash('ip:' + ip),
    email_key: hash('mail:' + email.toLowerCase()),
  }
}
export function contactMail(row, settings, kind, answer) {
  const number = row.id.slice(0, 8).toUpperCase()
  const admin = kind === 'notify'
  const title = admin
    ? 'Neue Kontaktanfrage'
    : kind === 'reply'
      ? 'Antwort auf Ihre Anfrage'
      : 'Ihre Anfrage ist eingegangen'
  const link =
    'https://impfgruppe-rgzv-hagen.vercel.app/#admin-kontakt/' + row.id
  const body = admin
    ? row.topic +
      '\n' +
      (row.appointment || '') +
      '\nAnfrage im Adminbereich öffnen: ' +
      link
    : kind === 'reply'
      ? answer
      : 'Vielen Dank für Ihre Nachricht zum Thema „' +
        row.topic +
        '“. Wir melden uns so bald wie möglich. Ihre Anmeldung wurde dadurch nicht geändert.'
  return {
    from: mailFrom(),
    to: admin ? settings.email : row.email,
    ...(admin && settings.cc.length ? { cc: settings.cc } : {}),
    replyTo: admin ? row.email : settings.email,
    subject: title + ' · RGZV Hagen #' + number,
    text: body + '\n\nRGZV Hagen und Umgebung seit 1903 e. V.',
    html:
      '<p>' +
      escapeHtml(body).replaceAll('\n', '<br>') +
      '</p>' +
      (admin ? '<a href="' + link + '">Anfrage bearbeiten</a>' : '') +
      emailSignatureHtml(),
  }
}
export async function result(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}
export async function contactSummary(db, clubId) {
  const { data, error, count } = await db
    .from('contact_requests')
    .select('created_at', { count: 'exact' })
    .eq('club_id', clubId)
    .neq('status', 'done')
    .order('created_at')
    .limit(1)
  if (error) throw error
  return {
    count,
    overdue:
      count > 0 && Date.now() - Date.parse(data[0].created_at) > 48 * 3600000,
  }
}
