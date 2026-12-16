import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { toldAtStart } from './told.ts'

/** The list the plugin's `classic.SessionStart` hook tells Claude, as its source makes it: told.ts follows any change. */
const LIST =
  'SHOWING_IMAGES, WEIGHING_OPTIONS, ...(project ? [inWorktree(project, gate, base, choose)] : []), ...(chained ? [UNATTENDED] : [])'

type Words = (project: string | null, gate: boolean, base: string, choose: boolean, chained: boolean) => string[]

/**
 * What the plugin tells Claude at a session's start, read from its source: its texts and the functions that word them,
 * as it defines them, put in the list its hook makes. A text the plugin adds to that list fails the test until the hub
 * says it too.
 */
async function pluginsWords(): Promise<Words> {
  const source = (await readFile(resolve(import.meta.dirname, '../../plugin/hooks/register.ts'), 'utf8')).replaceAll('\r\n', '\n')
  const hook = /on\('classic\.SessionStart'[\s\S]+?\n {2}\}\)/.exec(source)?.[0] ?? ''
  assert.equal(/\n {4}const told = \[(.+)\]\n/.exec(hook)?.[1], LIST, 'the hook tells what told.ts says, in its order')
  const text = (name: string): string => {
    const found = new RegExp(`\\nconst ${name} =\\n((?: {2}.+\\n)+)`).exec(source)?.[1]
    assert.ok(found !== undefined, `the plugin defines ${name} as a text`)
    return new Function(`return ${found}`)() as string
  }
  const words = (name: string, ...helpers: [string, unknown][]): ((...args: unknown[]) => string) => {
    const found = new RegExp(`\\nfunction ${name}\\(([^)]*)\\): string \\{\\n([\\s\\S]+?)\\n\\}\\n`).exec(source)
    assert.ok(found !== null, `the plugin defines ${name} as a function of words`)
    const params = (found[1] ?? '').split(',').map((param) => param.split(':')[0]?.trim() ?? '')
    const made = new Function(...helpers.map(([helper]) => helper), ...params, found[2] ?? '') as (...args: unknown[]) => string
    return (...args) => made(...helpers.map(([, value]) => value), ...args)
  }
  const chooseBase = words('chooseBase')
  const inWorktree = words('inWorktree', ['chooseBase', chooseBase])
  const [images, options, unattended] = [text('SHOWING_IMAGES'), text('WEIGHING_OPTIONS'), text('UNATTENDED')]
  return (project, gate, base, choose, chained) => [images, options, ...(project ? [inWorktree(project, gate, base, choose)] : []), ...(chained ? [unattended] : [])]
}

test('what the hub tells Claude at the start on Windows is word for word what the plugin tells it elsewhere', async () => {
  const plugin = await pluginsWords()
  assert.deepEqual(toldAtStart(null, false), plugin(null, false, '', false, false))
  for (const gate of [false, true]) {
    for (const [base, choose] of [['', false], ['main', true], ['release/2.0.0', false]] as const) {
      for (const chained of [false, true]) {
        assert.deepEqual(toldAtStart('C:\\dev\\shop', gate, base, choose, chained), plugin('C:\\dev\\shop', gate, base, choose, chained))
      }
    }
  }
  assert.ok(plugin(null, false, '', false, false).length >= 2, 'the plugin tells every chat how images show and how to put a choice')
})

test('a chat in a worktree hears where the project folder is, and on GitHub that the person accepts its work', () => {
  assert.equal(toldAtStart(null, true).length, 2)
  const apart = toldAtStart('/dev/shop', false).at(-1) ?? ''
  assert.match(apart, /never in \/dev\/shop\. Commit to this branch; when the work is ready/)
  assert.match(toldAtStart('/dev/shop', true).at(-1) ?? '', /work_ready/)
  assert.match(toldAtStart('/dev/shop', true, 'release/2.0.0').at(-1) ?? '', /It builds on release\/2\.0\.0\. .*--base release\/2\.0\.0/)
  assert.match(toldAtStart('/dev/shop', true, 'main', true).at(-1) ?? '', /workflow_base/)
})

test('a step of a chain hears that nobody attends it, last', () => {
  const told = toldAtStart('/dev/shop', true, 'release/2.0.0', false, true)
  assert.match(told.at(-1) ?? '', /one step of a chain.*\(Recommended\).*chain_blocked/s)
  assert.equal(toldAtStart('/dev/shop', true, 'release/2.0.0').length, told.length - 1)
})
