import test from 'node:test'
import assert from 'node:assert/strict'
import assistant from '../api/send-reminder-emails.js'
import settings from '../api/admin-vet-recipient.js'
import send, { buildVetCertificateMail } from '../api/send-vet-certificate.js'
import { clubMailTransporter } from '../server/mail-transport.js'

test('Praxisadresse nach Verein, Adminrechten und Versandzeitpunkt', async t => {
  const env = {
    SUPABASE_URL: 'https://db.example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test',
    VET_RECIPIENT_EMAIL: 'alt@example.invalid'
  }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = value
  }
  const sent = []
  t.mock.method(clubMailTransporter, 'sendMail', async mail => { sent.push(mail); return {} })
  const addresses = new Map()
  let role = 'clubadmin'
  const datum = '2026-12-29'
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    const query = url.searchParams
    switch (url.pathname.split('/').pop()) {
      case 'user': return Response.json({ id: 'admin' })
      case 'club_admin_memberships':
        assert.equal(query.get('active'), 'eq.true')
        assert.equal(query.get('user_id'), 'eq.admin')
        return Response.json([{ role, club_id: 'a' }])
      case 'club_vet_recipients': {
        if (options.method === 'POST') {
          const row = JSON.parse(options.body)
          addresses.set(row.club_id, { email: row.email, cc: row.cc })
          return new Response(null, { status: 201 })
        }
        const row = addresses.get(query.get('club_id').slice(3))
        return Response.json(row ? [row] : [])
      }
      case 'clubs': return Response.json({})
      case 'vaccination_dates': if (query.has('order')) return Response.json([])
        return Response.json({ id: 1, date: datum, club_id: 'a' })
      case 'participants': return Response.json([{ id: 2 }])
      default: throw new Error('Unerwarteter Aufruf')
    }
  })
  const headers = { authorization: 'Bearer test' }
  async function request(clubId, email, status = 200, auth = headers, cc) {
    const res = {
      code: 200, setHeader() {}, status(code) { this.code = code; return this },
      json(body) { this.body = body }
    }
    await settings({ method: email === undefined ? 'GET' : 'PUT', headers: auth, query: { clubId }, body: { email, cc } }, res)
    assert.equal(res.code, status)
    return res.body
  }
  async function warning(clubId) {
    const res = { setHeader() {}, status(code) { this.code = code; return this }, json(body) { this.body = body } }
    await assistant({ method: 'POST', headers, body: { action: 'smart-assistant', clubId } }, res)
    assert.equal(res.code, 200)
    return res.body.tasks.find(task => task.id === 'vet-email-missing')
  }
  const next = 'neu@example.invalid'
  await request('a', undefined, 401, {})
  await request('b', undefined, 403)
  await request('b', next, 403)
  role = 'checkin_admin'
  await request('a', undefined, 403)
  await request('a', next, 403)
  role = 'clubadmin'
  for (const invalid of ['', 'x@', 'a@b.c,x@y.de', 'x..y@test.de', 'x@-test.de']) await request('a', invalid, 400)
  assert.deepEqual(await request('a'), { email: '', cc: [] })
  assert.equal((await warning('a')).action, 'vet-settings')
  addresses.set('a', { email: 'x@-test.de', cc: [] })
  assert.ok(await warning('a'))
  await request('a', 'erste@example.invalid')
  await request('a', next)
  assert.deepEqual(await request('a'), { email: next, cc: [] })
  const cc = ['eins@example.invalid', 'zwei@example.invalid']
  await request('a', next, 200, headers, cc)
  for (const invalid of [[next], [...cc, cc[0].toUpperCase()], ['falsch'], null]) {
    await request('a', next, 400, headers, invalid)
  }
  assert.deepEqual(await request('a'), { email: next, cc })
  role = 'superadmin'
  assert.deepEqual(await request('b'), { email: '', cc: [] })
  delete process.env.VET_RECIPIENT_EMAIL
  assert.equal(await warning('a'), undefined)
  assert.ok(await warning('b'))
  await request('b', 'andere@example.invalid')
  assert.equal(sent.length, 0)
  const body = { datum, vaccinationDateId: 1, participantIds: [2], pdfData: 'YWJj', clubId: 'b' }
  const res = { status(code) { this.code = code; return this }, json() {} }
  await send({ method: 'POST', headers, body }, res)
  assert.equal(res.code, 200)
  const mail = buildVetCertificateMail('29.12.2026', 'YWJj', next)
  assert.deepEqual(sent, [{ ...mail, cc }])
  await request('a', next, 200, headers, [])
  assert.deepEqual(await request('a'), { email: next, cc: [] })
  await send({ method: 'POST', headers, body }, res)
  addresses.delete('a')
  await send({ method: 'POST', headers, body }, res)
  assert.equal(res.code, 422)
  assert.deepEqual(sent, [{ ...mail, cc }, mail])
})
