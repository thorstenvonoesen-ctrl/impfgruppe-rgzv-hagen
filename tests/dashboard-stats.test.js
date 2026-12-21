import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardStats } from '../appointment-participants.js'

const member = { id: 1, club_id: 'a', vaccination_date_id: 7, registration_status: 'bar_registered',
  is_member: true, payment_amount: '6.35', animal_count: 21, payment_status: 'offen', checked_in: false }
const guest = { ...member, id: 2, registration_status: 'completed', is_member: false,
  payment_amount: '12.45', payment_status: 'bezahlt', checked_in: true }

test('dashboard uses individual tariff snapshots once regardless of check-in and payment', () => {
  const rows = [member, guest, member, { ...member, id: 3, payment_amount: '6.55' }]
  const stats = dashboardStats(rows, 'a', '7')
  assert.deepEqual(stats, { total: 3, animals: 63, revenue: 25.35,
    members: { count: 2, cents: 1290 }, guests: { count: 1, cents: 1245 } })
  assert.deepEqual(dashboardStats(rows.map(p => ({ ...p, checked_in: !p.checked_in, payment_status: 'offen' })), 'a', 7), stats)
})

test('dashboard isolates clubs and dates and reflects corrections, cancellations and removal', () => {
  const rows = [member, { ...guest, vaccination_date_id: 8 }, { ...guest, club_id: 'b' }]
  assert.equal(dashboardStats(rows, 'a', 7).revenue, 6.35)
  assert.equal(dashboardStats(rows, 'a', 8).revenue, 12.45)
  assert.equal(dashboardStats(rows, 'b', 7).total, 1)
  rows[0] = { ...member, is_member: false, payment_amount: 13 }
  assert.deepEqual(dashboardStats(rows, 'a', 7).guests, { count: 1, cents: 1300 })
  const empty = dashboardStats([], 'a', 7)
  assert.equal(empty.revenue, 0)
  for (const status of ['cancelled', 'expired', 'payment_failed', 'pending_payment', 'deleted']) {
    rows[0].registration_status = status
    assert.deepEqual(dashboardStats(rows, 'a', 7), empty)
  }
  assert.deepEqual(dashboardStats(rows.slice(1), 'a', 7), empty)
  assert.deepEqual(dashboardStats(rows, 'a', null), empty)
})
