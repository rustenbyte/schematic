import { execFile } from 'node:child_process'

/**
 * How a program named in the hub's settings is started. On Windows a file of JavaScript (`.cjs`, `.mjs`, `.js`) is
 * run by the Node that runs the hub: a script is not started by its first line there, as the stand-ins of the tests
 * (testing.ts) and a person's own wrapper are elsewhere. On every other platform the program is started as given.
 */
export function commandOf(bin: string, args: readonly string[], platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform === 'win32' && /\.[cm]?js$/i.test(bin)) return [process.execPath, [bin, ...args]]
  return [bin, [...args]]
}

/**
 * Whether a program the hub will stop again is started in a process group of its own, to be ended with all it
 * started by one signal. Windows has no such signal, and a program detached there has no console, so each program it
 * starts would open a window: there it stays with the hub, and `endTree` ends it.
 */
export const OWN_GROUP = process.platform !== 'win32'

/** Ends a process and all it started, on Windows: what a signal to its process group does elsewhere. */
export function endTree(pid: number): void {
  execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined)
}
