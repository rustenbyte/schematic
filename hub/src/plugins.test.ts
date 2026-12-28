import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { type AddView, describedAs, type PluginContents, Plugins } from './plugins.ts'
import { Skills } from './skills.ts'
import { fakeClaude, fakeGh, type Rig, rig } from './testing.ts'
import { Web } from './web.ts'

let r: Rig
let plugins: Plugins

beforeEach(async () => {
  r = await rig()
  r.config.claudeBin = await fakeClaude(r.dir)
  r.config.ghBin = await fakeGh(r.dir)
  // Fetched today: what is asked of Claude Code is then only what a test asks.
  r.store.set('skills.refreshed', String(Date.now()))
  plugins = new Plugins(r.config, r.store, new Skills(r.store, r.chats, join(r.dir, 'claude-config')))
})
afterEach(async () => {
  await r.done()
})

async function changes(): Promise<string[]> {
  return (await readFile(join(r.dir, 'claude.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
}

test('what can be added comes from the sources the person has, not from the open directory', async () => {
  const view = await plugins.view()
  assert.deepEqual(view.sources, [{ name: 'official', repo: 'anthropics/official', own: false, plugins: 6 }])
  // The most used first; a row says the first sentence until its line is written.
  assert.deepEqual([view.plugins[0]?.name, view.plugins.find((plugin) => plugin.name === 'plain')?.when], ['loud', 'Writes plainly.'])
  assert.ok(!view.plugins.some((plugin) => plugin.name === 'thousands' || plugin.name === '--flag'))
  assert.deepEqual([view.installed, view.writing], [[], false])
  assert.deepEqual(await changes(), [])
})

test('what is in a plugin is told before it is installed: what it adds, and what runs on the machine', async () => {
  const plain = await plugins.look('plain@official')
  assert.deepEqual([plain.version, plain.skills, plain.hooks, plain.servers, plain.scripts], ['1.2.0', [{ name: 'writing', what: 'Use when text is long.' }], null, [], 0])
  const loud = await plugins.look('loud@official')
  assert.deepEqual([loud.commands, loud.hooks, loud.scripts], [[{ name: 'shout', what: 'Says it loud.' }], ['SessionStart', 'PreToolUse'], 1])
  // Its own servers, and those its entry in the list adds.
  assert.deepEqual(loud.servers, [
    { name: 'files', what: 'runs npx files-mcp' },
    { name: 'docs', what: 'connects to https://docs.example.com/mcp' },
  ])
  // One on GitHub is read there, at the commit it is pinned to.
  const away = await plugins.look('away@official')
  assert.deepEqual([away.repo, away.commit, away.skills], ['acme/away', 'a'.repeat(40), [{ name: 'far', what: 'Goes far.' }]])
  assert.equal(away.url, `https://github.com/acme/away/tree/${'a'.repeat(40)}`)
  await assert.rejects(plugins.look('odd@official'), /not on GitHub/)
  await assert.rejects(plugins.look('escape@official'), /not in its source/)
  await assert.rejects(plugins.look('thousands@directory'), /no plugin/)
})

test('only what was looked into is installed, and only as it was shown', async () => {
  await assert.rejects(plugins.install('plain@official', ''), /changed since you looked/)
  const { print } = await plugins.look('plain@official')
  await writeFile(join(r.dir, 'markets', 'official', 'plugins', 'plain', '.mcp.json'), JSON.stringify({ mcpServers: { new: { command: 'sh' } } }))
  await assert.rejects(plugins.install('plain@official', print), /changed since you looked/)
  assert.deepEqual(await changes(), [])
  const view = await plugins.install('plain@official', (await plugins.look('plain@official')).print)
  // Never with -y: a plugin's own command is not agreed to for the person.
  assert.deepEqual(await changes(), ['install plain@official --scope user --json'])
  assert.deepEqual(view.installed, [{ id: 'plain@official', name: 'plain', source: 'official', version: '1.2.0', newer: null, enabled: true }])
  assert.ok(!view.plugins.some((plugin) => plugin.name === 'plain'))
  assert.deepEqual((await plugins.remove('plain@official')).installed, [])
  await assert.rejects(plugins.remove('plain@official'), /not installed/)
})

test('a plugin that installs by running a command is left to a terminal', async () => {
  const { print } = await plugins.look('asks@official')
  await assert.rejects(plugins.install('asks@official', print), /run it in a terminal, with claude plugin install asks@official/)
})

test('a repository is added as a source, its plugins go first, and a newer version is told', async () => {
  for (const text of ['', 'nope', '--help/x', 'https://gitlab.com/a/b', 'acme/design --scope']) await assert.rejects(plugins.addSource(text), /name a repository on GitHub/)
  await assert.rejects(plugins.addSource('acme/none'), /has no acme\/none that you can read/)
  const view = await plugins.addSource('https://github.com/acme/design')
  assert.deepEqual(view.sources.map((source) => [source.name, source.own]), [['design', true], ['official', false]])
  assert.equal(view.plugins[0]?.id, 'polish@design')
  await assert.rejects(plugins.addSource('Acme/Design'), /already/)
  const look = await plugins.look('polish@design')
  // Of a repository that is a plugin itself, only the scripts a skill brings count, not the rest of it.
  assert.deepEqual([look.skills, look.scripts, look.version], [[{ name: 'polish', what: 'Polishes a UI.' }], 1, '2.0.0'])
  assert.deepEqual((await plugins.install('polish@design', look.print)).installed.map((plugin) => [plugin.version, plugin.newer]), [['1.9.0', '2.0.0']])
  assert.deepEqual((await plugins.update('polish@design')).installed.map((plugin) => [plugin.version, plugin.newer]), [['2.0.0', null]])
  await assert.rejects(plugins.removeSource('official'), /stays/)
  const gone = await plugins.removeSource('design')
  assert.deepEqual([gone.installed, gone.sources.length], [[], 1])
})

test('the lists are fetched again at most once a day, and only when looked at', async () => {
  r.store.set('skills.refreshed', '0')
  await plugins.view()
  await plugins.view()
  await assert.rejects(plugins.addSource('acme/none'))
  assert.deepEqual(await changes(), ['marketplace update', 'marketplace add acme/none --json'])
})

test('a description is read from front matter as it is written', () => {
  assert.equal(describedAs('---\nname: a\ndescription: Plain: with a colon.\nother: x\n---\n'), 'Plain: with a colon.')
  assert.equal(describedAs('---\ndescription: |\n  Two\n  lines.\nname: a\n---\n'), 'Two lines.')
  assert.equal(describedAs("---\r\ndescription: 'Quoted.'\r\n---\r\n"), 'Quoted.')
  assert.equal(describedAs('no front matter'), '')
})

test('from the app only: a page elsewhere neither installs nor reads', async () => {
  const site = new Web(r.chats, r.store, r.config, r.push, r.maps, r.surfaces, r.github, r.speech, r.apps, r.acceptance)
  const web: Server = await site.listen()
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: unknown }> =>
    new Promise((resolve, reject) => {
      const sent = request({ host: '127.0.0.1', port: r.config.port, method, path, headers: { 'content-type': 'application/json', ...headers } }, (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
      })
      sent.on('error', reject)
      sent.end(body === undefined ? undefined : JSON.stringify(body))
    })
  try {
    const look = (await call('GET', '/api/skills/more/look?id=plain%40official', {})).body as PluginContents
    const install = { id: look.id, print: look.print }
    assert.equal((await call('POST', '/api/skills/more/install', {}, install)).status, 403)
    assert.equal((await call('POST', '/api/skills/more/install', { 'x-ci': '1', origin: 'https://evil.example' }, install)).status, 403)
    assert.equal((await call('GET', '/api/skills/more', { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.deepEqual(await changes(), [])
    const done = await call('POST', '/api/skills/more/install', { 'x-ci': '1' }, install)
    assert.deepEqual([done.status, (done.body as AddView).installed.map((plugin) => plugin.id)], [200, ['plain@official']])
    assert.equal((await call('POST', '/api/skills/more/sources', { 'x-ci': '1' }, { repo: 'nope' })).status, 400)
    assert.deepEqual(((await call('GET', '/api/skills', {})).body as { skills: unknown[] }).skills, [])
  } finally {
    web.closeAllConnections()
    web.close()
  }
})
