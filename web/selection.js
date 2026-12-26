export function rankGroups(groups) {
  return groups.filter(group => group.count > 0).sort((left, right) =>
    right.count - left.count || left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id))
}

function sumPosts(groups) {
  return groups.reduce((sum, group) => sum + BigInt(group.count), 0n)
}

export function chooseByCoverage(rankedGroups) {
  const total = sumPosts(rankedGroups)
  const chosen = new Set()
  let covered = 0n
  for (const group of rankedGroups) {
    chosen.add(group.id)
    covered += BigInt(group.count)
    if (covered * 5n > total * 4n) break
  }
  return chosen
}

export function chooseByCount(rankedGroups, input) {
  if (input === 'all') return new Set(rankedGroups.map(group => group.id))
  if (!/^\d+$/.test(input) || BigInt(input) < 1n) throw new Error('请输入大于 0 的整数。')
  const limit = BigInt(input)
  const end = limit >= BigInt(rankedGroups.length) ? rankedGroups.length : Number(limit)
  return new Set(rankedGroups.slice(0, end).map(group => group.id))
}

export function selectionCounts(groups, selected) {
  const chosen = groups.filter(group => selected.has(group.id))
  return { groups: chosen.length, covered: sumPosts(chosen), total: sumPosts(groups) }
}
