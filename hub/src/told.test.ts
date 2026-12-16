import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { toldAtStart } from './told.ts'

/**
 * What the plugin tells Claude at a session's start, read from its source: the list its `classic.SessionStart` hook
 * makes, each text as the plugin defines it. A text the plugin adds to that list is in here at once, and the test
 * below then fails until the hub says it too.
 */
async function pluginsWords(project: string | null, gate: boolean): Promise<string[]> {
  const source = (await readFile(resolve(import.meta.dirname, '../../plugin/hooks/register.ts'), 'utf8')).replaceAll('\r\n', '\n')
  const hook = /on\('classic\.SessionStart'[\s\S]+?\n {2}\}\)/.exec(source)?.[0] ?? ''
  const list = /\n {4}const told = \[(.+)\]\n/.exec(hook)?.[1]
  assert.ok(list !== undefined, 'the hook makes its list as `const told = [...]`')
  const [always = '', inAWorktree = ''] = list.split('...(project ? [')
  assert.match(inAWorktree, /^inWorktree\(project, Boolean\(await \$\.env\.get\('CI_GITHUB'\)\)\)\] : \[\]\)$/, 'after the texts every chat hears, a chat in a worktree hears inWorktree')
  const words = always
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .map((name) => {
      const text = new RegExp(`\\nconst ${name} =\\n((?: {2}.+\\n)+)`).exec(source)?.[1]
      assert.ok(text !== undefined, `the plugin defines ${name} as a text`)
      return new Function(`return ${text}`)() as string
    })
  if (project === null) return words
  const body = /\nfunction inWorktree\(project: string, gate: boolean\): string \{\n([\s\S]+?)\n\}\n/.exec(source)?.[1]
  assert.ok(body !== undefined, 'the plugin defines inWorktree(project, gate)')
  return [...words, (new Function('project', 'gate', body) as (project: string, gate: boolean) => string)(project, gate)]
}

test('what the hub tells Claude at the start on Windows is word for word what the plugin tells it elsewhere', async () => {
  assert.deepEqual(toldAtStart(null, false), await pluginsWords(null, false))
  for (const gate of [false, true]) {
    assert.deepEqual(toldAtStart('C:\\dev\\shop', gate), await pluginsWords('C:\\dev\\shop', gate))
  }
  assert.ok((await pluginsWords(null, false)).length >= 2, 'the plugin tells every chat how images show and how to put a choice')
})

test('a chat in a worktree hears where the project folder is, and on GitHub that the person accepts its work', () => {
  assert.equal(toldAtStart(null, true).length, 2)
  const apart = toldAtStart('/dev/shop', false).at(-1) ?? ''
  assert.match(apart, /never in \/dev\/shop\. Commit to this branch; when the work is ready/)
  assert.match(toldAtStart('/dev/shop', true).at(-1) ?? '', /work_ready/)
})