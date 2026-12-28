/**
 * What Claude is told at the start of a chat's session, for the hub to say on Windows.
 *
 * On the Mac the plugin says it, as the session starts (`classic.SessionStart` in plugin/hooks/register.ts). Where an
 * organization's Claude plan seats its own plugin first, a person's plugin may tell Claude nothing: its hooks on the
 * prompt are passed by. The hub then says the same words itself, as it starts claude (`--append-system-prompt`), and
 * tells the plugin so (`CI_TOLD`), which then says nothing a second time.
 *
 * The words are the plugin's, kept the same by a test (told.test.ts).
 */

const SHOWING_IMAGES =
  'The person follows this session in schematic, a web app, often on their phone. Besides your text, it shows them ' +
  'the images your tool results hold: a Read of an image file, a screenshot tool\'s picture. To show them a screenshot ' +
  'or any other image, Read its file; a path alone shows them nothing.'

const WEIGHING_OPTIONS =
  'When you ask the person to choose (AskUserQuestion), write each option\'s description as its pros and cons, one ' +
  'per line: "+ " and what speaks for it, "- " and what speaks against it, a few words each, weighed on the same ' +
  'points across the options (effort is one point, not the deciding one). schematic shows them as a list. Mark an ' +
  'option (Recommended) only where its pros and cons, weighed, make it the better choice, never because it is the ' +
  'least work; where none clearly is, recommend none. When you set out a choice for them in your reply instead, give ' +
  'each option the same "+ " and "- " lines there, rather than naming only the one you would pick.'

const PLANNING_PACKAGES =
  'When you plan work as issues for a chain (a milestone\'s packages, each done later by a workflow of its own), give ' +
  'each issue a line that says what it comes after: `After: m4-b1, m4-k1` (or `#12`) names the packages whose work it ' +
  'builds on, `After: nothing` says it can start at once, `After: every other package` that it closes the milestone. A ' +
  'package starts once those it names are merged, and packages that do not come after each other run at the same time: ' +
  'name every package it needs, however many, and no other, and put what several of them would change in a package ' +
  'before them. One without such a line runs after the one listed before it.'

function inWorktree(project: string, gate: boolean, base: string, choose: boolean): string {
  const into = base === '' || choose ? 'into the branch it builds on' : `into ${base} (\`gh pr create --base ${base}\`)`
  const first = choose ? chooseBase(project, base) : base === '' ? '' : `It builds on ${base}. `
  const finish = gate
    ? `Commit to this branch. When the work is done and checked: push it, open its pull request ${into}, show the ` +
      'person what to look at (app_show on the page where a UI change shows, files_show for the code that matters), ' +
      'then put it to them with work_ready and end your turn. The person accepts the work in schematic, which merges ' +
      'it, or sends it back with what to change. Never merge it yourself, and do not tell them that merging is theirs. '
    : `Commit to this branch; when the work is ready, push it and open a pull request ${into}, and leave merging to ` +
      'the person. '
  return (
    `This chat works in its own git worktree of the project, on a branch of its own, so that other chats and the ` +
    `project's own folder (${project}) are not touched by your work. Make every change here, never in ${project}. ` +
    first +
    finish +
    'A new worktree has no installed dependencies (node_modules, virtual environments): install them before you run ' +
    'what needs them.'
  )
}

/**
 * What a new workflow's Claude does first: choose the branch the work builds on, from what the person asks and how
 * the project is worked on, and settle it with `workflow_base`. Until then the worktree is on the remote's default
 * branch (`base`), a place to start from and nothing more.
 */
function chooseBase(project: string, base: string): string {
  return (
    `This workflow has not chosen the branch its work builds on yet: its worktree starts on ${base || "the remote's default branch"} ` +
    'for now. Before you change anything, choose the branch the work belongs on, from what the person asks and how the ' +
    `project is worked on: its branches on the remote (\`git branch -r\`), the branch the project folder is on ` +
    `(\`git -C ${project} branch --show-current\`), the branches recent pull requests went into (\`gh pr list --state all ` +
    '--json number,title,baseRefName` on GitHub) and the open milestones. Work for a release goes on its release ' +
    'branch; a hotfix on the branch it fixes. Then call workflow_base with that branch and why, which moves the ' +
    'worktree onto it. Ask the person first (AskUserQuestion) only when it is not clear. '
  )
}

/** A side chat's Claude hears what it is, and what stays the main chat's: its fork holds what the main chat was told. */
const SIDE_CHAT =
  'This is a side chat. The person branched it off the main chat of this workflow, to work something out beside it: ' +
  'you know what was said there up to that point, and nothing the main chat does after it. Both work in the same ' +
  "folder, so the main chat's Claude may change files meanwhile: read a file again before you edit it, and keep your " +
  'changes to what the person asks here. When it is settled the person closes this side chat, and its conclusion goes ' +
  "back to the main chat. Whatever you were told before about finishing the work is the main chat's to do: here you " +
  'do not push, open a pull request, call work_ready, choose the branch (workflow_base) or draft a chain (chain_plan).'

/**
 * What a chat's claude is told as it starts: how the person sees images, how to put a choice to them, and, for a chat
 * in a worktree of its own (`project` is the project's own folder), to work there, on the branch its work builds on
 * (`base`) or first to choose it (`choose`), and how its work goes in (`gate`: on GitHub, through the app), where it
 * also hears how the packages of a milestone say what they come after. A side chat (`side`) hears what it is in place of
 * how the work goes in. In the plugin's order.
 */
export function toldAtStart(project: string | null, gate: boolean, base = '', choose = false, side = false): string[] {
  if (side) return [SHOWING_IMAGES, WEIGHING_OPTIONS, SIDE_CHAT]
  return [SHOWING_IMAGES, WEIGHING_OPTIONS, ...(project === null ? [] : [inWorktree(project, gate, base, choose)]), ...(project !== null && gate ? [PLANNING_PACKAGES] : [])]
}
