// What runs each of an app's commands on Windows (apps.ts): it starts the command, and ends it with all it started
// when its standard input closes. However the hub stops, its apps stop with it.
//
// Elsewhere this is the script in apps.ts, which starts the command in a process group and signals the group.
// Windows has no such signal: the command's tree is ended by taskkill. And Windows starts a program by its file, so
// the command is found as its shell would find it, and a batch file (npm is `npm.cmd`) is run by cmd.exe.
//
//   node watchdog-windows.cjs '["npm", "start", "--", "--port", "4200"]'
const { spawn, spawnSync } = require('node:child_process')
const { existsSync, statSync } = require('node:fs')
const path = require('node:path')

const [command, ...args] = JSON.parse(process.argv[2])

/** The file a command names: itself when it names one, else the first on the PATH with an extension that runs. */
function fileOf(name, env = process.env) {
  const extensions = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const isFile = (file) => existsSync(file) && statSync(file).isFile()
  const named = (base) => {
    if (path.extname(base) !== '' && isFile(base)) return base
    for (const extension of extensions) if (isFile(base + extension)) return base + extension
    return undefined
  }
  if (/[\\/]/.test(name)) return named(path.resolve(name)) ?? name
  for (const folder of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const found = named(path.join(folder, name))
    if (found !== undefined) return found
  }
  return name
}

/** An argument as a program started by cmd.exe reads it back: in quotes, its own quotes and the backslashes before them kept. */
function quoted(argument) {
  const kept = String(argument)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1')
  return `"${kept}"`
}

/** cmd.exe's own characters, each behind a caret, so that it passes them on and does not act on them. */
function carets(text) {
  return text.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1')
}

/** How to start `file` with `args`: itself, or for a batch file cmd.exe with one line that it reads as written. */
function startOf(file, list) {
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args: list, verbatim: false }
  // A batch file hands its arguments on (`%*`) to the program it starts, and cmd.exe reads them a second time there:
  // each is guarded twice.
  const line = [carets(file), ...list.map((argument) => carets(carets(quoted(argument))))].join(' ')
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

const start = startOf(fileOf(command), args)
const child = spawn(start.file, start.args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, windowsVerbatimArguments: start.verbatim })
const endTree = () => {
  if (child.pid !== undefined) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
}
let ending = false
const end = () => {
  if (ending) return
  ending = true
  endTree()
  setTimeout(() => process.exit(1), 3000).unref()
}
child.on('error', (error) => {
  console.error(command + ': ' + error.message)
  process.exit(127)
})
child.on('exit', (code) => {
  endTree()
  process.exit(code ?? 1)
})
process.stdin.on('end', end)
process.stdin.on('error', end)
process.stdin.resume()
process.on('SIGTERM', end)
process.on('SIGINT', end)
