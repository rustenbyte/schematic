import { execFile, spawn } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { extname } from 'node:path'
import { UserError } from './chats.ts'

/** The file manager of the machine the hub runs on, as the app names it; none where schematic does not run. */
export type FileManager = 'Finder' | 'Explorer'

export function fileManager(platform: NodeJS.Platform = process.platform): FileManager | null {
  return platform === 'darwin' ? 'Finder' : platform === 'win32' ? 'Explorer' : null
}

/** What is done with a file or folder: opened as a double-click would, opened as text, or shown in its folder. */
export type Way = 'open' | 'text' | 'reveal'

/** A program to start, with its arguments; `verbatim` passes them on Windows as written, quotes and all. */
export type DesktopCommand = { bin: string; args: string[]; verbatim?: true }

/** Kinds of file the Mac runs, in Terminal, rather than opens. */
const MAC_RUNS = new Set(['.command', '.tool', '.terminal'])
/** Kinds of file Windows runs, or hands to what runs them, rather than opens. */
const WINDOWS_RUNS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.msc', '.msi', '.msp', '.scr', '.hta', '.lnk', '.pif', '.cpl',
  '.url', '.reg', '.inf', '.scf', '.jar', '.application', '.appref-ms', '.settingcontent-ms',
])

/**
 * Whether opening a file as a double-click does would run it: on the Mac one marked executable (Terminal runs it) or
 * of a kind Terminal runs; on Windows one of the kinds it runs. Such a file opens as text instead.
 */
export function runsWhenOpened(path: string, mode: number, platform: NodeJS.Platform = process.platform): boolean {
  const extension = extname(path).toLowerCase()
  if (platform === 'win32') return WINDOWS_RUNS.has(extension)
  return (mode & 0o111) !== 0 || MAC_RUNS.has(extension)
}

/**
 * The program that does it, on this machine: `open` on the Mac, File Explorer on Windows (Notepad for text). Explorer
 * reads its own command line, so the path goes quoted whole: a Windows path holds no quote. The path is absolute, so
 * it is never taken for an option.
 */
export function desktopCommand(path: string, way: Way, platform: NodeJS.Platform = process.platform): DesktopCommand {
  if (platform === 'win32') {
    if (way === 'text') return { bin: 'notepad.exe', args: [path] }
    return { bin: 'explorer.exe', args: [way === 'reveal' ? `/select,"${path}"` : `"${path}"`], verbatim: true }
  }
  return { bin: 'open', args: way === 'reveal' ? ['-R', path] : way === 'text' ? ['-t', path] : [path] }
}

/** Starts a command and leaves it be. On the Mac `open` answers at once, and says when it could not; Explorer says nothing. */
export function launch(command: DesktopCommand, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'win32') {
    return new Promise((resolve, reject) => {
      const child = spawn(command.bin, command.args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: command.verbatim === true })
      child.once('error', reject)
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    })
  }
  return new Promise((resolve, reject) => {
    execFile(command.bin, command.args, { timeout: 15_000 }, (error, _out, err) => {
      if (error === null) resolve()
      else reject(new UserError(String(err).trim().split('\n')[0] || `${command.bin} failed: ${error.message}`))
    })
  })
}

/** This machine's own addresses, as a request names them: lower case, with no zone. */
export function ownAddresses(): Set<string> {
  const addresses = new Set(['127.0.0.1', '::1'])
  for (const list of Object.values(networkInterfaces())) {
    for (const each of list ?? []) addresses.add(each.address.toLowerCase().replace(/%.*$/, ''))
  }
  return addresses
}
