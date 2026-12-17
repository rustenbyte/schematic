import { canBranch, makeWorktree, type Worktree } from './worktrees.ts'

/**
 * On Windows a new chat is there before its worktree. Git starts slowly there and a project is often on a network
 * share, so that a worktree takes seconds to make, in which the person would look at a button. The hub answers for
 * the app's new chat at once, as one that starts (`Chats.create`, asked `atOnce`), and this makes its worktree and
 * starts its claude after: its first message waits in the queue, as for any claude that starts. Who makes a chat and
 * reads its worktree next (a chain's step) does not ask so, and gets it whole. Loaded on Windows only.
 */

/** What a chat being prepared needs of the hub. */
export type Prepared = {
  /** Keeps the worktree made on the chat, with the branch it builds on, and tells the app. */
  made(worktree: Worktree): void
  notice(text: string, level?: 'info' | 'error'): void
  /** Starts the chat's claude: in its worktree, or in the project's folder where none could be made. */
  start(): Promise<void>
}

const lastLine = (error: unknown): string => (error as Error).message.trim().split('\n').pop() ?? ''

/**
 * Makes a new chat's worktree, where its project is a repository, on `base` (null: the remote's default branch), and
 * starts its claude. It says what went wrong.
 */
export async function prepare(projectPath: string, chatId: string, base: string | null, chat: Prepared): Promise<void> {
  try {
    if (await canBranch(projectPath)) {
      try {
        const made = await makeWorktree(projectPath, chatId, base)
        chat.made(made)
        chat.notice(`Works in its own worktree, on branch ${made.branch}.`)
      } catch (error) {
        chat.notice(`No worktree of its own (${lastLine(error)}): it works in the project folder.`, 'error')
      }
    }
    await chat.start()
  } catch (error) {
    chat.notice(`Claude did not start: ${lastLine(error)}`, 'error')
  }
}
