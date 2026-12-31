import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/contact.js'
import { contactSummary, parseContact, addresses } from '../server/contact.js'
import { clubMailTransporter } from '../server/mail-transport.js'

const input = {
  action: 'submit',
  first: 'Bea',
  last: 'Beispiel',
  email: 'bea@example.invalid',
  topic: 'Anmeldung ändern',
  message: 'Testnachricht',
  privacy: true,
}
test('Kontaktformular begrenzt Felder und erlaubt keine Adresslisten', () => {
  for (const field of [
    { email: 'a@test.de,b@test.de' },
    { topic: 'x' },
    { message: ' ' },
    { message: 'a'.repeat(4001) },
    { appointment: 'xyz' },
  ])
    assert.equal(parseContact({ ...input, ...field }), null)
  assert.equal(addresses(input.email, [input.email.toUpperCase()]), false)
})
test('Kontakt-Ampel berücksichtigt nur offene Anfragen und die 48-Stunden-Grenze', async () => {
  for (const age of [0, 47, 49]) {
    const query = {
      from() {
        return this
      },
      select() {
        return this
      },
      eq(k, v) {
        assert.equal(v, 'club')
        return this
      },
      neq(k, v) {
        assert.equal(v, 'done')
        return this
      },
      order() {
        return this
      },
      limit() {
        return {
          count: age ? 1 : 0,
          data: age
            ? [
                {
                  created_at: new Date(
                    Date.now() - age * 3600000,
                  ).toISOString(),
                },
              ]
            : [],
        }
      },
    }
    assert.deepEqual(await contactSummary(query, 'club'), {
      count: age ? 1 : 0,
      overdue: age > 48,
    })
  }
})
test('Kontakt vom Eingang bis zur Antwort, mit Rollen, CC, Spam und Doppelversand', async (t) => {
  process.env.SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake'
  const sent = []
  let row,
    role = 'checkin_admin',
    allow = true
  t.mock.method(clubMailTransporter, 'sendMail', async (mail) => {
    sent.push(mail)
    return {}
  })
  t.mock.method(globalThis, 'fetch', async (input, opts) => {
    const u = new URL(input),
      q = u.searchParams
    const body = opts.body ? JSON.parse(opts.body) : {}
    switch (u.pathname.split('/').pop()) {
      case 'clubs':
        return Response.json({ id: 'club' })
      case 'user':
        return Response.json({ id: 'admin' })
      case 'club_admin_memberships':
        return Response.json([{ club_id: 'club', role }])
      case 'contact_allow':
        return Response.json(allow)
      case 'contact_settings':
        return Response.json([
          { email: 'office@example.invalid', cc: ['cc@example.invalid'] },
        ])
      case 'contact_requests':
        if (opts.method === 'POST') {
          row = {
            ...body,
            id: '12345678-1000-4000-b000-123456789012',
            status: 'new',
          }
          return Response.json(row)
        }
        assert.equal(q.get('club_id'), 'eq.club')
        if (opts.method === 'PATCH') {
          assert.equal(q.get('id'), 'eq.' + row.id)
          if (q.has('status') && row.status === 'done') return Response.json([])
          Object.assign(row, body)
        }
        return Response.json([row])
      default:
        throw Error('Unerwartete Tabelle')
    }
  })
  async function call(body, code = 200) {
    const res = {
      setHeader() {},
      status(n) {
        this.code = n
        return this
      },
      json(out) {
        this.out = out
      },
    }
    await handler(
      {
        body,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer test',
        },
      },
      res,
    )
    assert.equal(res.code || 200, code, JSON.stringify(res.out))
    return res.out
  }
  await call({ ...input, website: 'spam' }, 400)
  await call({ ...input, privacy: false }, 400)
  allow = false
  await call(input, 429)
  assert.equal(sent.length, 0)
  allow = true
  assert.equal((await call(input)).confirmed, true)
  assert.equal(sent[0].to, 'office@example.invalid')
  assert.deepEqual(sent[0].cc, ['cc@example.invalid'])
  assert.ok(sent[0].html.includes('#admin-kontakt/' + row.id))
  assert.equal(sent[1].to, input.email)
  assert.equal(sent[1].cc, undefined)
  await call({ action: 'list' }, 403)
  role = 'clubadmin'
  assert.equal((await call({ action: 'list' })).rows.length, 1)
  const reply = { action: 'reply', id: row.id, answer: 'Danke <Test>' }
  await call(reply)
  assert.equal(row.status, 'done')
  assert.equal(sent[2].to, input.email)
  assert.ok(sent[2].html.includes('&lt;Test&gt;'))
  await call(reply, 409)
  assert.equal(sent.length, 3)
})
