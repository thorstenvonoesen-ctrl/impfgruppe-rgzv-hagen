import test from 'node:test'
import assert from 'node:assert/strict'
import { seasonalState } from '../seasonal-greetings.js'

for (const year of [2026, 2031]) {
  for (const [date, before, after] of [
    [`${year}-12-23`, undefined, 'christmas'],
    [`${year}-12-26`, 'christmas', 'eve'],
    [`${year}-12-31`, 'eve', 'newyear'],
    [`${year + 1}-01-06`, 'newyear', undefined]
  ]) {
    test(`Berlin midnight after ${date}`, () => {
      const midnight = Date.parse(date + 'T23:00:00Z')
      const previous = seasonalState(new Date(midnight - 1))
      assert.equal(previous.delay, 1)
      assert.equal(previous.greeting?.theme, before)
      const next = seasonalState(new Date(midnight))
      assert.equal(next.greeting?.theme, after)
      assert.equal(next.displayYear, ['eve', 'newyear'].includes(after) ? year + 1 : null)
    })
  }
}
