import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopCommand, fileManager, ownAddresses, runsWhenOpened } from './desktop.ts'

test("the files open in the Mac's Finder and in Windows' Explorer, nowhere else", () => {
  assert.equal(fileManager('darwin'), 'Finder')
  assert.equal(fileManager('win32'), 'Explorer')
  assert.equal(fileManager('linux'), null)
})

test('on the Mac, open opens a file, as text when asked, and -R shows it in Finder', () => {
  assert.deepEqual(desktopCommand('/p/a b.ts', 'open', 'darwin'), { bin: 'open', args: ['/p/a b.ts'] })
  assert.deepEqual(desktopCommand('/p/run', 'text', 'darwin'), { bin: 'open', args: ['-t', '/p/run'] })
  assert.deepEqual(desktopCommand('/p/src', 'reveal', 'darwin'), { bin: 'open', args: ['-R', '/p/src'] })
})

test('on Windows, Explorer opens a file or selects it, its path quoted whole; Notepad opens text', () => {
  assert.deepEqual(desktopCommand('C:\\p\\a b.ts', 'open', 'win32'), { bin: 'explorer.exe', args: ['"C:\\p\\a b.ts"'], verbatim: true })
  assert.deepEqual(desktopCommand('C:\\p\\a b.ts', 'reveal', 'win32'), { bin: 'explorer.exe', args: ['/select,"C:\\p\\a b.ts"'], verbatim: true })
  assert.deepEqual(desktopCommand('C:\\p\\go.cmd', 'text', 'win32'), { bin: 'notepad.exe', args: ['C:\\p\\go.cmd'] })
})

test('a file that would run when opened opens as text instead', () => {
  assert.equal(runsWhenOpened('/p/notes.md', 0o644, 'darwin'), false)
  assert.equal(runsWhenOpened('/p/bin/deploy', 0o755, 'darwin'), true)
  assert.equal(runsWhenOpened('/p/go.command', 0o644, 'darwin'), true)
  assert.equal(runsWhenOpened('C:\\p\\app.js', 0o666, 'win32'), true)
  assert.equal(runsWhenOpened('C:\\p\\Setup.EXE', 0o666, 'win32'), true)
  assert.equal(runsWhenOpened('C:\\p\\app.ts', 0o666, 'win32'), false)
})

test("this machine's addresses include the loopback ones", () => {
  const own = ownAddresses()
  assert.ok(own.has('127.0.0.1'))
  assert.ok(own.has('::1'))
})
