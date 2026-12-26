import assert from 'node:assert/strict'
import test from 'node:test'
import { letterDateRanges, letterYearRange } from '../web/src/format.ts'

test('the year selector offers whole past years and stops the current year at today in Beijing', () => {
  const now = new Date('2026-01-01T16:00:00Z')
  assert.deepEqual(letterYearRange(2024, now), { start: '2024-01-01', end: '2024-12-31' })
  assert.deepEqual(letterYearRange(2025, now), { start: '2025-01-01', end: '2025-12-31' })
  assert.deepEqual(letterYearRange(2026, now), { start: '2026-01-01', end: '2026-01-02' })
  assert.throws(() => letterYearRange(2027, now))
})

test('January through March defaults to the complete prior year in Beijing time', () => {
  assert.deepEqual(letterDateRanges(new Date('2026-01-01T00:00:00+08:00')).annual, {
    start: '2025-01-01', end: '2025-12-31',
  })
  assert.deepEqual(letterDateRanges(new Date('2026-03-31T15:59:59.999Z')).annual, {
    start: '2025-01-01', end: '2025-12-31',
  })
  assert.deepEqual(letterDateRanges(new Date('2026-03-31T16:00:00.000Z')).annual, {
    start: '2026-01-01', end: '2026-04-01',
  })
})

test('the last 365 Beijing calendar dates include today across a leap day', () => {
  const { recent } = letterDateRanges(new Date('2024-02-28T16:00:00.000Z'))
  assert.deepEqual(recent, { start: '2023-03-02', end: '2024-02-29' })
  assert.equal((Date.parse(recent.end) - Date.parse(recent.start)) / 86_400_000 + 1, 365)
})
