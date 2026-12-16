/**
 * Whether `ops\hub.ps1 run` keeps this hub running on Windows, as launchd does on the Mac (`keptAlive` in live.ts): it
 * starts the hub again ten seconds after it exits, so the hub can restart itself for accepted work (live.ts). The
 * script says so in the hub's environment.
 */

/** What `ops\hub.ps1 run` sets in the environment of the hub it keeps: `CI_KEPT_BY=hub.ps1`. */
export const KEPT_BY = 'CI_KEPT_BY'

/**
 * Whether the script keeps this hub. The hub takes the word out of its own environment as it reads it: nothing it
 * starts may take it as its own, or a hub started in a workflow's terminal would stop for a restart and not start
 * again. (A workflow's terminal leaves it out besides: `sessionEnvironment` in conpty.ts.)
 */
export function keptByScript(env: NodeJS.ProcessEnv = process.env): boolean {
  const kept = env[KEPT_BY] === 'hub.ps1'
  delete env[KEPT_BY]
  return kept
}
