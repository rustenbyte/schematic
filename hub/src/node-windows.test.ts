import assert from 'node:assert/strict'
import { test } from 'node:test'

// Only Windows puts the hub's Node first on the PATH (node-windows.ts): loaded where it runs only, as the hub loads it.
const windows = process.platform === 'win32' ? await import('./node-windows.ts') : undefined

test('on Windows the Node that runs the hub comes first on the PATH of what it starts', { skip: windows === undefined ? 'only Windows' : false }, () => {
  assert.ok(windows !== undefined)
  const node = 'H:\\tools\\node-v24.24.0-win-x64\\node.exe'
  const env: NodeJS.ProcessEnv = { Path: 'C:\\Program Files\\nodejs\\;C:\\Windows\\system32', USERPROFILE: 'C:\\Users\\me' }
  windows.nodeFirst(env, node)
  assert.deepEqual(env, { Path: 'H:\\tools\\node-v24.24.0-win-x64;C:\\Program Files\\nodejs\\;C:\\Windows\\system32', USERPROFILE: 'C:\\Users\\me' })
  // Once: a hub started again, in an environment it set, does not add it again.
  windows.nodeFirst(env, node)
  assert.equal(env.Path, 'H:\\tools\\node-v24.24.0-win-x64;C:\\Program Files\\nodejs\\;C:\\Windows\\system32')
  // The name as the environment has it, in any case, and with a trailing backslash on the folder already first.
  const upper: NodeJS.ProcessEnv = { PATH: 'h:\\tools\\node-v24.24.0-win-x64\\;C:\\bin' }
  windows.nodeFirst(upper, node)
  assert.deepEqual(upper, { PATH: 'h:\\tools\\node-v24.24.0-win-x64\\;C:\\bin' })
  const none: NodeJS.ProcessEnv = {}
  windows.nodeFirst(none, node)
  assert.deepEqual(none, { Path: 'H:\\tools\\node-v24.24.0-win-x64' })
})
