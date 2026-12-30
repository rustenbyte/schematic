import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Store, type ChatRecord, type TurnUsage, type WorkRecord } from './store.ts'
import { usageReport } from './usage.ts'

const MINUTE = 60_000
/** A Wednesday, local time. */
const now = new Date(2026, 11, 30, 15, 0)
const at = (back: number, hour: number) => new Date(2026, 11, 30 - back, hour).getTime()

function chat(store: Store, id: string, projectPath: string, parent: string | null = null): void {
  store.createChat({
    id, projectPath, title: `The ${id}`, sessionId: id, launched: true, model: null, effort: null, auto: false, permissionMode: null, secret: 's',
    createdAt: 0, updatedAt: 0, lastText: '', archived: false, verbose: false, worktree: null, branch: null, base: null, baseChosen: true,
    parent, forkSession: null, forkPoint: null,
  } as ChatRecord)
}

let turns = 0
function turn(store: Store, chatId: string, ended: number, more: Partial<TurnUsage> = {}): void {
  store.addTurn({
    chatId, turnId: `t${++turns}`, at: ended, model: 'claude-opus-5-6', inputTokens: 1, outputTokens: 100, cacheReadTokens: 10, cacheCreationTokens: 5,
    durationMs: 10 * MINUTE, agent: false, ...more,
  })
}

test('usage adds up turns by day, model, hour and workflow; a subagent counts in tokens, not in turns or time', () => {
  const store = new Store(':memory:')
  chat(store, 'one', '/work/a')
  chat(store, 'side', '/work/a', 'one')
  chat(store, 'two', '/work/b')
  turn(store, 'one', at(0, 9) + 5 * MINUTE)
  turn(store, 'one', at(0, 9), { agent: true, model: 'claude-haiku-5-5', outputTokens: 30 })
  turn(store, 'side', at(1, 12), { outputTokens: 50 })
  turn(store, 'two', at(6, 0), { outputTokens: 7 })
  turn(store, 'two', at(7, 23), { outputTokens: 1000 })
  store.addWork({ id: 'w', chatId: 'one', state: 'accepted', at: at(0, 10) } as WorkRecord)

  const all = usageReport(store, 7, null, now)
  assert.equal(all.dates.length, 7)
  assert.deepEqual([all.dates[0], all.dates[6]], ['2026-12-24', '2026-12-30'])
  assert.deepEqual(all.totals, { turns: 3, durationMs: 30 * MINUTE, outputTokens: 187, waitedMs: 0, workflows: 2, accepted: 1 })
  assert.equal(all.before, null, 'the seven days before were not all kept')
  assert.deepEqual(all.projects, ['/work/a', '/work/b'])
  const today = all.days.filter((day) => day.day === '2026-12-30')
  assert.deepEqual(today.map((day) => [day.model, day.turns, day.agentTurns, day.agentOutputTokens]).toSorted(), [
    ['claude-haiku-5-5', 0, 1, 30],
    ['claude-opus-5-6', 1, 0, 0],
  ])
  // By the hour it started: ten minutes before 9:05.
  assert.ok(all.hours.some((hour) => hour.weekday === 3 && hour.hour === 8 && hour.turns === 1))
  assert.deepEqual(all.workflows.map((flow) => [flow.id, flow.turns, flow.outputTokens]), [['one', 2, 180], ['two', 1, 7]])

  const one = usageReport(store, 7, '/work/b', now)
  assert.deepEqual(one.totals, { turns: 1, durationMs: 10 * MINUTE, outputTokens: 7, waitedMs: 0, workflows: 1, accepted: 0 })
  assert.deepEqual(one.projects, ['/work/a', '/work/b'], 'the others can still be chosen')

  assert.deepEqual(usageReport(store, 3, null, now).before, { turns: 0, durationMs: 0, outputTokens: 0, waitedMs: 0, workflows: 0, accepted: 0 })
  store.close()
})

test("what a turn waited for the person is not Claude's time: once for requests at the same time, and only within the turn", () => {
  const store = new Store(':memory:')
  chat(store, 'one', '/work/a')
  const end = at(0, 9)
  const event = (minutes: number, type: string, askId: string) => store.addEvent('one', type, { askId }, end - minutes * MINUTE)
  event(15, 'permission.ask', 'before')
  event(12, 'permission.closed', 'before')
  event(8, 'permission.ask', 'a')
  event(7, 'permission.ask', 'b')
  event(6, 'permission.answer', 'b')
  event(5, 'permission.answer', 'a')
  event(5, 'permission.closed', 'a')
  event(1, 'permission.ask', 'open')
  turn(store, 'one', end)
  turn(store, 'one', end, { agent: true })
  const totals = store.usageTotals(0, Number.MAX_SAFE_INTEGER)
  assert.deepEqual([totals.durationMs, totals.waitedMs], [6 * MINUTE, 4 * MINUTE])
  store.close()
})

test('without any turns, usage is zeros', () => {
  const store = new Store(':memory:')
  const report = usageReport(store, 7, null, now)
  assert.deepEqual(report.totals, { turns: 0, durationMs: 0, outputTokens: 0, waitedMs: 0, workflows: 0, accepted: 0 })
  assert.deepEqual([report.days, report.hours, report.workflows, report.before], [[], [], [], null])
  store.close()
})

test("turns kept before subagents were told apart learn it from their events", () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'))
  try {
    const path = join(dir, 'hub.db')
    const made = new Store(path)
    chat(made, 'one', '/work/a')
    turn(made, 'one', at(0, 9), { turnId: 'main' })
    turn(made, 'one', at(0, 9), { turnId: 'sub' })
    made.close()
    const old = new DatabaseSync(path)
    old.exec('alter table turns drop column agent; alter table turns drop column waited_ms')
    const event = old.prepare("insert into events (chat_id, at, type, data) values ('one', 0, 'turn.end', ?)")
    event.run(JSON.stringify({ turnId: 'main' }))
    event.run(JSON.stringify({ turnId: 'sub', agentId: 'a1' }))
    const request = old.prepare("insert into events (chat_id, at, type, data) values ('one', ?, ?, ?)")
    request.run(at(0, 9) - 6 * MINUTE, 'permission.ask', JSON.stringify({ askId: 'q' }))
    request.run(at(0, 9) - 2 * MINUTE, 'permission.answer', JSON.stringify({ askId: 'q' }))
    old.close()
    const store = new Store(path)
    const totals = store.usageTotals(0, Number.MAX_SAFE_INTEGER)
    assert.deepEqual([totals.turns, totals.durationMs, totals.waitedMs], [1, 6 * MINUTE, 4 * MINUTE])
    assert.equal(store.usageByDay(0)[0]?.agentTurns, 1)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
