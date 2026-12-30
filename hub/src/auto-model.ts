/**
 * The model and effort of a workflow that has them chosen (`auto`, as every new one has), from the message that starts
 * it. A model says how demanding the work is, through the plugin (`JUDGING` there); what that runs on is said here,
 * whatever the person's defaults are: those are for work nothing was chosen for. It is chosen once, before anything is
 * typed: a change later would lose the conversation's prompt cache, and is the person's (`/model`, `/effort`).
 */

export type Work = 'small' | 'usual' | 'hard' | 'hardest' | 'unclear'

/** What a chat is launched with (`--model`, `--effort`); null takes the person's default. */
export type Engine = { model: string | null; effort: string | null }

/**
 * What each work runs on, as Anthropic advises for these models: Sonnet for what is well scoped, Opus from its own
 * default effort (medium) up. By their aliases, which Claude Code points at a version the account has. Never Fable: it
 * can cost usage credits, so it is the person's to choose.
 */
const RUNS_ON: Record<Work, Engine> = {
  small: { model: 'sonnet', effort: 'medium' },
  usual: { model: 'opus', effort: 'medium' },
  hard: { model: 'opus', effort: 'high' },
  hardest: { model: 'opus', effort: 'xhigh' },
  unclear: { model: null, effort: null },
}

const SAID: Record<Work, string> = {
  small: 'Small, exact work: runs on Sonnet at medium effort.',
  usual: 'Ordinary work: runs on Opus at medium effort.',
  hard: 'Hard work: runs on Opus at high effort.',
  hardest: 'Hard, long work: runs on Opus at xhigh effort.',
  unclear: 'Your message does not say what the work is: runs on your defaults.',
}

/**
 * The issues a message names (`#12`, or by their address), the first few: where it does not say what the work is, they
 * do.
 */
export function issuesNamed(message: string): number[] {
  const found = [...message.matchAll(/(?<![\w&/])#(\d{1,7})\b|\/issues\/(\d{1,7})\b/g)].map((match) => Number(match[1] ?? match[2]))
  return [...new Set(found)].slice(0, 3)
}

/** The work as the plugin's model said it; undefined for anything else. */
export function readWork(value: unknown): Work | undefined {
  return typeof value === 'string' && Object.hasOwn(RUNS_ON, value) ? (value as Work) : undefined
}

/** What the work runs on, and how the chat's notice says it; without an answer, the person's defaults. */
export function engineFor(work: Work | undefined): Engine & { said: string } {
  const said = work === undefined ? 'Its model and effort could not be chosen: runs on your defaults.' : SAID[work]
  return { ...RUNS_ON[work ?? 'unclear'], said: `${said} /model and /effort change it.` }
}
