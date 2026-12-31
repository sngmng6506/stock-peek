import assert from 'node:assert/strict'
import test from 'node:test'
import { createViewRepository, mergeVersions, versionDay } from '../src/shared/viewNotes.js'
import { createBackup, parseBackup } from '../src/shared/backup.js'
import { createWatchlistRepository } from '../src/main/watchlistRepository.js'

function setup(initial) {
  let state = initial
  let clock = new Date(2026, 9, 3, 12)
  let n = 0
  const repo = createViewRepository({
    read: () => structuredClone(state),
    write: (value) => {
      state = structuredClone(value)
    },
    now: () => clock.toISOString(),
    newId: () => 'id-' + ++n
  })
  return { repo, data: () => state, day: (m, d) => (clock = new Date(2026, m - 1, d, 12)) }
}
const save = (repo, versions) => repo.saveDraft('KR', '035420', versions)

test('first note becomes v1 dated by its last edit', () => {
  const { repo, day } = setup()
  let v = save(repo, [{ text: ' AI가 광고를 키운다 ' }])
  assert.equal(v[0].text, 'AI가 광고를 키운다')
  assert.equal(versionDay(v[0]), '2026-10-03')
  day(10, 9)
  v = save(repo, [{ ...v[0], text: 'AI가 광고 매출을 키운다' }])
  assert.equal(v.length, 1)
  assert.equal(versionDay(v[0]), '2026-10-09')
  day(10, 20)
  assert.equal(versionDay(save(repo, v)[0]), '2026-10-09')
})

test('a new version keeps earlier text, whatever the screen sends', () => {
  const { repo, day } = setup()
  const [v1] = save(repo, [{ text: '처음 관점' }])
  day(11, 13)
  let v = save(repo, [v1, { text: '바뀐 관점', reason: '실적을 보고' }])
  assert.deepEqual(
    v.map((x) => [x.text, x.reason, versionDay(x)]),
    [
      ['처음 관점', '', '2026-10-03'],
      ['바뀐 관점', '실적을 보고', '2026-11-13']
    ]
  )
  v = save(repo, [{ ...v[0], text: '과거를 고침' }, v[1]])
  assert.equal(v[0].text, '처음 관점')
  assert.equal(save(repo, [v[1]]).length, 2)
})

test('an unchanged copy or blank version is not recorded', () => {
  const { repo } = setup()
  const v = save(repo, [{ text: '관점' }])
  assert.equal(save(repo, [...v, { text: '관점' }]).length, 1)
  assert.equal(save(repo, [...v, { text: '  ' }]).length, 1)
})

test('typed dates stay when the text changes and can return to the edit date', () => {
  const { repo, day } = setup()
  let v = save(repo, [{ text: '관점', date: '2025-03-02' }])
  day(12, 1)
  v = save(repo, [{ ...v[0], text: '고친 관점' }])
  assert.equal(versionDay(v[0]), '2025-03-02')
  v = save(repo, [{ ...v[0], date: null }])
  assert.equal(versionDay(v[0]), '2026-12-01')
})

test('typed dates cannot be in the future, malformed or out of order', () => {
  const { repo, day } = setup()
  const [v1] = save(repo, [{ text: '하나' }])
  day(11, 1)
  const v = save(repo, [v1, { text: '둘' }])
  for (const bad of ['2026-11-02', '2026-02-30', '어제'])
    assert.throws(() => save(repo, [v[0], { ...v[1], date: bad }]), /ERR_VIEW_DATE/)
  assert.throws(() => save(repo, [v[0], { ...v[1], date: '2026-10-02' }]), /ERR_VIEW_DATE/)
  assert.throws(() => save(repo, [{ ...v[0], date: '2026-11-02' }, v[1]]), /ERR_VIEW_DATE/)
  assert.equal(versionDay(save(repo, [{ ...v[0], date: '2024-01-05' }, v[1]])[0]), '2024-01-05')
})

test('limits, clearing the latest version and removing a stock', () => {
  const { repo, data } = setup()
  assert.throws(() => save(repo, [{ text: '가'.repeat(151) }]), /ERR_VIEW_TEXT/)
  assert.throws(() => save(repo, [{ text: '가', reason: '나'.repeat(41) }]), /ERR_VIEW_TEXT/)
  const v = save(repo, [{ text: '하나' }, { text: '둘' }])
  assert.deepEqual(
    save(repo, [v[0], { ...v[1], text: '' }]).map((x) => x.text),
    ['하나']
  )
  repo.remove('KR', '035420')
  assert.deepEqual(data().notes, {})
})

test('unreadable storage is never overwritten', () => {
  const { repo, data } = setup({ schemaVersion: 9, notes: {} })
  assert.throws(() => save(repo, [{ text: '관점' }]), /ERR_VIEW_STORE/)
  assert.equal(data().schemaVersion, 9)
})

test('two PCs keep every version and the later edit of the same one', () => {
  const at = (d) => new Date(2026, 10, d, 12).toISOString()
  const v = (id, text, d) => ({ id, text, reason: '', date: null, editedAt: at(d) })
  const mine = [v('a', '하나', 1), v('b', '집에서', 9)]
  const theirs = [v('a', '하나 고침', 3), v('c', '회사에서', 5)]
  const merged = mergeVersions(mine, theirs)
  assert.deepEqual(
    merged.map((x) => x.text),
    ['하나 고침', '회사에서', '집에서']
  )
  assert.deepEqual(mergeVersions(merged, theirs), merged)
})

test('backup round trip adds stocks without removing any', () => {
  const now = new Date(2026, 11, 31, 12).toISOString()
  const { repo } = setup()
  save(repo, [{ text: '관점' }])
  const items = [
    { market: 'KR', symbol: '035420', quantity: 10, avgPrice: 162000 },
    { market: 'US', symbol: 'AAPL' }
  ]
  const file = JSON.stringify(createBackup({ items, notes: repo.all(), now }))
  const { items: read, notes } = parseBackup('\uFEFF' + file, now)
  assert.deepEqual(read, items)

  let state = {
    items: [
      { market: 'KR', symbol: '005930', quantity: 1 },
      { market: 'US', symbol: 'AAPL', quantity: 3 }
    ]
  }
  const list = createWatchlistRepository({ read: () => state, write: (v) => (state = v) })
  assert.deepEqual(list.mergeItems(read), [
    { market: 'KR', symbol: '005930', quantity: 1 },
    { market: 'US', symbol: 'AAPL', quantity: 3 },
    { market: 'KR', symbol: '035420', quantity: 10, avgPrice: 162000 }
  ])
  assert.equal(state.activityHistory.events.at(-1).type, 'watchlist_replaced')

  const other = setup()
  other.repo.prepareMerge(notes)()
  assert.equal(other.repo.get('KR', '035420')[0].text, '관점')
})

test('broken backup files are refused', () => {
  const now = new Date().toISOString()
  const base = (stocks) => JSON.stringify({ kind: 'stock-peek-backup', schemaVersion: 1, stocks })
  const view = { id: 'a', text: '관점', editedAt: now }
  for (const text of [
    'not json',
    '{}',
    base('x'),
    base([{ market: 'XX', symbol: '1' }]),
    base([{ market: 'KR', symbol: '005930', quantity: -1 }]),
    base([
      { market: 'KR', symbol: '005930' },
      { market: 'KR', symbol: '005930' }
    ]),
    base([{ market: 'KR', symbol: '005930', views: [{ ...view, text: '가'.repeat(151) }] }]),
    base([{ market: 'KR', symbol: '005930', views: [view, view] }])
  ])
    assert.throws(() => parseBackup(text, now), /ERR_BACKUP_FILE/)
})
