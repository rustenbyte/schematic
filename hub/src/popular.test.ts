import assert from 'node:assert/strict'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { type Gh, gainedIn, Popular } from './popular.ts'
import { Skills } from './skills.ts'
import { type Rig, rig } from './testing.ts'

const DAY = 24 * 60 * 60 * 1000
/** A Thursday, in the week that began on Sunday the 27th. */
const NOW = Date.UTC(2026, 11, 31, 9)
const WEEK = Date.UTC(2026, 11, 27) / 1000

/** What each repository has: its stars in all, those of each of the last days, and its list of plugins. */
type Repo = { stars: number; daily: number; list?: string }

let r: Rig
let asked: string[]

beforeEach(async () => {
  r = await rig()
  asked = []
})
afterEach(async () => {
  await r.done()
})

const plugins = (...names: string[]) => JSON.stringify({ plugins: names.map((name) => ({ name, description: `Does ${name}. And more.` })) })

function github(repos: Record<string, Repo>): Gh {
  return async (args) => {
    const what = args[1] === 'graphql' ? 'lists' : args[1] === '-X' ? 'search' : args[1]!
    asked.push(what)
    if (what === 'search') return JSON.stringify({ items: Object.entries(repos).map(([full_name, { stars }]) => ({ full_name, stargazers_count: stars, description: `About ${full_name}. Truly.` })) })
    if (what === 'lists') {
      const names = [...args[3]!.matchAll(/owner:"([^"]+)",name:"([^"]+)"/g)].map((match) => `${match[1]}/${match[2]}`)
      return JSON.stringify({ data: Object.fromEntries(names.map((name, index) => [`r${index}`, { object: repos[name]?.list === undefined ? null : { text: repos[name].list } }])) })
    }
    const repo = repos[/^repos\/(.+)\/stargazers/.exec(what)![1]!]!
    if (repo.daily < 0) throw new Error('HTTP 404')
    return JSON.stringify(Array.from({ length: 6 }, (_, index) => ({ week: WEEK - index * 7 * 86400, days: Array.from({ length: 7 }, (_, day) => (index === 0 && day > 4 ? 0 : repo.daily)) })))
  }
}

function popular(gh: Gh, sources = new Map<string, string>()): Popular {
  return new Popular(r.config, r.store, new Skills(r.store, r.chats, join(r.dir, 'claude-config')), { sourceNames: async () => sources }, gh)
}

test('the stars of the last 30 days are counted by day, whatever day the week is at', () => {
  const history = Array.from({ length: 6 }, (_, index) => ({ week: WEEK - index * 7 * 86400, days: [1, 1, 1, 1, 1, 1, 1] }))
  // From Sunday, where the running week has one day, and from Saturday, where it is whole.
  for (const day of [0, 6]) {
    const now = WEEK * 1000 + day * DAY + 1
    const until = history.map((week, index) => (index === 0 ? { ...week, days: week.days.map((count, at) => (at > day ? 0 : count)) } : week))
    assert.equal(gainedIn(until, now), 30)
  }
  assert.equal(gainedIn({ message: 'Not Found' }, NOW), 0)
})

test('those with plugins to add come by the stars of the last 30 days, not by those in all', async () => {
  const found = popular(github({
    'acme/old': { stars: 90_000, daily: 1, list: plugins('old') },
    'acme/new': { stars: 400, daily: 10, list: plugins('a', 'b') },
    'acme/app': { stars: 500_000, daily: 900 },
    'acme/broken': { stars: 5000, daily: 900, list: 'not json' },
    'acme/gone': { stars: 5000, daily: -1, list: plugins('gone') },
    '--flag/x': { stars: 5000, daily: 900, list: plugins('x') },
  }), new Map([['acme/old', 'old-source']]))
  const first = await found.view(NOW)
  assert.deepEqual([first.repos, first.at, first.looking], [[], null, true])
  await found.settled()
  const { repos, at, looking, error } = await found.view(NOW)
  assert.deepEqual([at, looking, error], [NOW, false, null])
  assert.deepEqual(repos.map((one) => [one.repo, one.gained, one.stars, one.source]), [['acme/new', 300, 400, null], ['acme/old', 30, 90_000, 'old-source']])
  assert.deepEqual([repos[0]?.when, repos[0]?.count, repos[0]?.plugins[0]], ['About acme/new.', 2, { name: 'a', what: 'Does a.' }])
})

test('GitHub is asked once a day at most, and not for repositories that can no longer come in', async () => {
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`acme/r${index}`, index < 40 ? { stars: 10_000 - index, daily: 10, list: plugins('p') } : { stars: 100, daily: 1, list: plugins('p') }]))
  const found = popular(github(many))
  await found.view(NOW)
  await found.settled()
  assert.equal((await found.view(NOW)).repos.length, 40)
  assert.equal(asked.filter((what) => what.startsWith('repos/')).length, 40)
  const before = asked.length
  await found.view(NOW + DAY - 1)
  await found.settled()
  assert.equal(asked.length, before)
  await found.view(NOW + DAY + 1)
  await found.settled()
  assert.ok(asked.length > before)
})

test('where GitHub does not answer, what was found before stands, and it is left alone for a while', async () => {
  const working = github({ 'acme/new': { stars: 400, daily: 10, list: plugins('a') } })
  let down = false
  const found = popular(async (args) => {
    if (!down) return working(args)
    asked.push('down')
    throw new Error('GitHub did not answer: HTTP 503')
  })
  await found.view(NOW)
  await found.settled()
  down = true
  const later = NOW + 2 * DAY
  await found.view(later)
  await found.settled()
  const tried = asked.length
  const view = await found.view(later + 1000)
  assert.deepEqual([view.repos.length, view.at, view.error, view.looking], [1, NOW, 'GitHub did not answer: HTTP 503', false])
  assert.equal(asked.length, tried)
})
