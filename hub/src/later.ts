import { canBranch, makeWorktree } from './worktrees.ts'

/**
 * On Windows a new chat is there before its worktree. Git starts slowly there and a project is often on a network
 * share, so that a worktree takes seconds to make, in which the person would look at a button. The hub answers for
 * the chat at once, as one that starts (`Chats.create`), and this makes its worktree and starts its claude after: its
 * first message waits in the queue, as for any claude that starts. Loaded on Windows only.
 */

/** What a chat being prepared needs of the hub. */
export type Prepared = {
  /** Keeps the worktree made on the chat, and tells the app. */
  made(worktree: string, branch: string): void
  notice(text: string, level?: 'info' | 'error'): void
  /** Starts the chat's claude: in its worktree, or in the project's folder where none could be made. */
  start(): Promise<void>
}

const lastLine = (error: unknown): string => (error as Error).message.trim().split('\n').pop() ?? ''

/** Makes a new chat's worktree, where its project is a repository, and starts its claude. It says what went wrong. */
export async function prepare(projectPath: string, chatId: string, chat: Prepared): Promise<void> {
  try {
    if (await canBranch(projectPath)) {
      try {
        const made = await makeWorktree(projectPath, chatId)
        chat.made(made.path, made.branch)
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
