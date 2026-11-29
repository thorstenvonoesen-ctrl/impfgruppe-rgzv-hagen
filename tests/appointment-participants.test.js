import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchAppointmentParticipants } from '../appointment-participants.js'

test('term roster uses both scopes on every request and exhausts pages below the requested limit', async () => {
  const requests = []
  const pages = [
    [{ id: '1', created_at: '2026-11-01' }, { id: '2', created_at: '2026-11-02' }],
    [{ id: '3', created_at: '2026-11-03' }],
    []
  ]
  const signal = new AbortController().signal
  const db = {
    from(table) {
      assert.equal(table, 'participants')
      const params = {}
      const query = {
        select() { return query },
        eq(field, value) { params[field] = value; return query },
        order(field) { assert.equal(field, 'id'); return query },
        limit(size) { assert.equal(size, 500); return query },
        gt(field, cursor) { assert.equal(field, 'id'); params.cursor = cursor; return query },
        abortSignal(value) { assert.equal(value, signal); return query },
        then(resolve) {
          requests.push(params)
          resolve({ data: pages.shift() })
        }
      }
      return query
    }
  }

  const rows = await fetchAppointmentParticipants(db, { clubId: 'club', appointmentId: 'term', signal })
  assert.deepEqual(rows.map(row => row.id), ['3', '2', '1'])
  assert.deepEqual(requests, [
    { club_id: 'club', vaccination_date_id: 'term' },
    { club_id: 'club', vaccination_date_id: 'term', cursor: '2' },
    { club_id: 'club', vaccination_date_id: 'term', cursor: '3' }
  ])
})
