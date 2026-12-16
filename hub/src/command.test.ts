import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandOf } from './command.ts'

test('a program is started as it is given, on every platform but Windows', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    assert.deepEqual(commandOf('/opt/homebrew/bin/gh', ['api', 'graphql'], platform), ['/opt/homebrew/bin/gh', ['api', 'graphql']])
    assert.deepEqual(commandOf('/tmp/ci/schematic', [], platform), ['/tmp/ci/schematic', []])
    // A script there is started by its first line, whatever its name.
    assert.deepEqual(commandOf('/tmp/ci/gh.cjs', ['api'], platform), ['/tmp/ci/gh.cjs', ['api']])
  }
})

test('on Windows a file of JavaScript is run by the Node that runs the hub, and a program as it is', () => {
  assert.deepEqual(commandOf('C:\\tools\\gh.exe', ['api'], 'win32'), ['C:\\tools\\gh.exe', ['api']])
  for (const script of ['C:\\ci\\gh.cjs', 'C:\\ci\\wrapper.mjs', 'C:\\ci\\tool.JS']) {
    assert.deepEqual(commandOf(script, ['api', 'graphql'], 'win32'), [process.execPath, [script, 'api', 'graphql']])
  }
})

test('the arguments given are not the ones handed on: changing one leaves the other', () => {
  const args = ['scan']
  const [, handed] = commandOf('schematic', args, 'darwin')
  handed.push('--package')
  assert.deepEqual(args, ['scan'])
})
