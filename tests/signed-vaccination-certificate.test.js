import assert from 'node:assert/strict'
import test from 'node:test'
import { jsPDF } from 'jspdf'
import { createSignedCertificateHandler, readCertificatePdf } from '../api/admin-signed-certificate.js'

const appointmentId = 'a0000000-0000-0000-0000-000000000001'
const participantId = 'b0000000-0000-0000-0000-000000000001'
const otherParticipantId = 'b0000000-0000-0000-0000-000000000002'
const document = new jsPDF()
document.text('Muster', 20, 20)
const pdf = Buffer.from(document.output('arraybuffer'))
const pdfBase64 = pdf.toString('base64')

function fixture(sendMail) {
  const appointment = { id: appointmentId, club_id: 'our-club', date: '2025-01-01', archived: false }
  const membership = { user_id: 'admin', club_id: 'our-club', role: 'clubadmin', active: true }
  const participant = { id: participantId, club_id: 'our-club', vaccination_date_id: appointmentId,
    checked_in: true, registration_status: 'completed', firstname: 'Anna', lastname: 'Muster & Sohn', email: 'person@example.org' }
  const unchecked = { ...participant, id: otherParticipantId, checked_in: false, email: 'unchecked@example.org' }
  const rows = {
    vaccination_dates: [appointment],
    club_admin_memberships: [membership],
    participants: [participant, unchecked],
    signed_vaccination_certificates: [],
    signed_vaccination_certificate_deliveries: []
  }
  const db = {
    auth: { getUser: async token => ({ data: { user: token === 'admin' ? { id: 'admin' } : null } }) },
    from(table) {
      const filters = []
      let updates
      let columns = '*'
      let single = false
      const query = {
        select(value) { columns = value; return this },
        eq(key, value) { filters.push(row => row[key] === value); return this },
        in(key, values) { filters.push(row => values.includes(row[key])); return this },
        match(values) { for (const [key, value] of Object.entries(values)) this.eq(key, value); return this },
        order() { return this },
        range() { return this },
        maybeSingle() { single = true; return this },
        update(values) { updates = values; return this },
        async insert(row) {
          if (rows[table].some(existing => existing.vaccination_date_id === row.vaccination_date_id &&
              existing.participant_id === row.participant_id)) return { error: { code: '23505' } }
          rows[table].push({ uploaded_at: '2025-01-02T00:00:00Z', ...row })
          return { error: null }
        },
        then(resolve) {
          const matches = rows[table].filter(row => filters.every(filter => filter(row)))
          if (updates) for (const row of matches) Object.assign(row, updates)
          const data = matches.map(row => columns === '*' ? row :
            Object.fromEntries(columns.split(',').map(key => key.trim()).map(key => [key, row[key]])))
          return Promise.resolve(resolve({ data: single ? data[0] ?? null : data, error: null }))
        }
      }
      return query
    }
  }
  const handler = createSignedCertificateHandler({ createDb: () => db, transporter: { sendMail } })
  async function request(action, payload = {}, token = 'admin') {
    const response = {
      setHeader() {},
      status(code) { this.code = code; return this },
      json(body) { this.body = body; return this }
    }
    return handler({
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: { vaccinationDateId: appointmentId, action, ...payload }
    }, response)
  }
  return { request, appointment, membership }
}

const recipient = { participantId, confirmedEmail: 'person@example.org' }

test('validates the PDF without changing any bytes', () => {
  assert.deepEqual(readCertificatePdf(pdfBase64), pdf)
  assert.equal(readCertificatePdf(Buffer.from('Not a PDF').toString('base64')), null)
  assert.equal(readCertificatePdf(Buffer.from('%PDF-1.7\ntruncated').toString('base64')), null)
  assert.equal(readCertificatePdf('A'.repeat(4194308)), null)
})

test('protects the upload and lists only checked-in registrations for the appointment', async () => {
  const { request, membership, appointment } = fixture(() => assert.fail('Unexpected email'))
  assert.equal((await request('upload', { pdfBase64 }, 'unknown')).code, 401)
  membership.club_id = 'other-club'
  assert.equal((await request('upload', { pdfBase64 })).code, 403)
  membership.club_id = 'our-club'
  appointment.is_test = true
  assert.equal((await request('upload', { pdfBase64 })).code, 409)
  appointment.is_test = false
  assert.equal((await request('upload', { pdfBase64 })).code, 200)
  assert.equal((await request('upload', { pdfBase64 })).code, 409)
  const { body } = await request('status')
  assert.deepEqual(body.recipients.map(({ id, status }) => [id, status]), [[participantId, 'ready']])
  assert.equal((await request('download')).body.pdfBase64, pdfBase64)
  appointment.archived = true
  assert.equal((await request('send', recipient)).code, 409)
})

test('sends the original PDF once, even with concurrent requests', async () => {
  const messages = []
  const { request } = fixture(async mail => { messages.push(mail) })
  await request('upload', { pdfBase64 })
  assert.equal((await request('send', { ...recipient, participantId: otherParticipantId })).code, 409)
  assert.equal((await request('send', { ...recipient, confirmedEmail: 'wrong@example.org' })).code, 409)
  const responses = await Promise.all([request('send', recipient), request('send', recipient)])
  assert.deepEqual(responses.map(response => response.code).sort(), [200, 409])
  assert.equal(messages.length, 1)
  assert.equal(messages[0].to.address, recipient.confirmedEmail)
  assert.match(messages[0].html, /Guten Tag Anna Muster &amp; Sohn,/)
  assert.match(messages[0].html, /vielen Dank, dass Sie am 01\.01\.2025/)
  assert.equal((messages[0].html.match(/padding:0 0 18px/g) || []).length, 7)
  assert.match(messages[0].text, /^Guten Tag Anna Muster & Sohn,\n\nvielen Dank/)
  assert.match(messages[0].text, /Mit freundlichen Grüßen\n\nRainer Koplin\nImpfwart/)
  assert.deepEqual(messages[0].attachments[0].content, pdf)
  assert.equal((await request('status')).body.recipients[0].status, 'sent')
})

test('allows retry after a confirmed SMTP rejection and holds a delivery with uncertain outcome', async () => {
  let attempts = 0
  const { request } = fixture(async () => {
    attempts++
    if (attempts === 1) throw Object.assign(new Error('Rejected'), { responseCode: 450 })
    throw new Error('Connection lost')
  })
  await request('upload', { pdfBase64 })
  assert.equal((await request('send', recipient)).code, 502)
  assert.equal((await request('status')).body.recipients[0].status, 'rejected')
  assert.equal((await request('send', recipient)).code, 502)
  assert.equal((await request('status')).body.recipients[0].status, 'pending_confirmation')
  assert.equal((await request('send', recipient)).code, 409)
  assert.equal(attempts, 2)
})
