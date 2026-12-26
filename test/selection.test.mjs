import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseByCount, chooseByCoverage, rankGroups, selectionCounts } from '../web/src/selection.ts'

const groups = [[40, 'a'], [40, 'b'], ...Array.from({ length: 20 }, (_, i) => [1, 'low-' + i]), [0, 'empty']]
  .map(([count, id]) => ({ id, name: id, count }))
const ranked = rankGroups(groups.toReversed())

test('coverage passes 80 percent strictly and uses only candidate group posts', () => {
  const ids = chooseByCoverage(ranked)
  assert.deepEqual([...ids].slice(0, 2), ['a', 'b'])
  assert.deepEqual(selectionCounts(ranked, ids), { groups: 3, covered: 81n, total: 100n })
  assert.deepEqual(selectionCounts(ranked, chooseByCount(ranked, '2')), { groups: 2, covered: 80n, total: 100n })
  assert.deepEqual([...chooseByCoverage([])], [])
})

test('presets and manual integers use the same ranking and cap at all candidate groups', () => {
  assert.equal(chooseByCount(ranked, '10').size, 10)
  assert.equal(chooseByCount(ranked, '30').size, 22)
  assert.equal(chooseByCount(ranked, 'all').size, 22)
  assert.equal(chooseByCount(ranked, '99999999999999999999').size, 22)
  for (const bad of ['0', '-1', '1.2', 'a', '']) assert.throws(() => chooseByCount(ranked, bad), /整数/)
  assert.equal(chooseByCount(ranked, 'all').has('empty'), false)
})
