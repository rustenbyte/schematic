# hub-link

The Claude Code plugin (mod) that connects one chat of the schematic hub to its `claude` session. The hub starts
each chat with `--plugin-dir` pointing at this folder and puts these variables in its environment:

- `CI_SOCKET`, `CI_CHAT` and `CI_SECRET`: the hub's Unix socket (on Windows, which has none, the address of its link:
  `http://127.0.0.1:<port>`), the chat's id and the chat's secret;
- `CI_PROJECT`: the project folder, for a chat that works in a worktree of its own (optional);
- `CI_BASE`: the branch on the remote such a chat's work builds on, and `CI_CHOOSE_BASE` set while it has yet to
  choose it (optional);
- `CI_CHAIN`: set for a chat that is a step of a running chain of workflows, which nobody attends (optional);
- `CI_SCHEMATIC`: the schematic CLI (optional);
- `CI_TOLD`: set where the hub told Claude at the start itself what this plugin tells it (on Windows): the plugin then
  does not say it a second time.

When these variables are missing, the plugin does nothing.

What it does:

- Posts the session's events to the hub: state, the permission mode, prompts, streamed text and thinking, tool calls and
  their results with diffs and images (screenshots, image files read: their bytes go to the hub first), turn ends with
  usage, `/clear`, and the subscription's limits.
- Tells Claude at each session start that the chat shows the images tool results hold, so it reads a screenshot's file
  to show it, and that the options of its questions come with their pros (`+ `) and cons (`- `), a recommendation
  standing on its merits.
- Long-polls the hub for requests: a resync, usage, the command list.
- Sends each permission request to the hub while the terminal also shows it. Whichever is answered first wins. Claude's
  questions (AskUserQuestion) come as permission requests too: the chat's answers go to the tool as the dialog's do.
- With `CI_PROJECT`, tells Claude it works in a worktree of its own, never in the project folder, and gives it
  `workflow_base`: a new workflow chooses first the branch its work builds on, and the hub moves the worktree there.
  With `CI_GITHUB` too, finished work is put to the person with `work_ready`, and a chain of workflows is drafted for
  them with `chain_plan`: steps the hub runs one after another, each in a workflow of its own.
- With `CI_CHAIN`, tells Claude the workflow is a step of a chain that nobody attends (a question takes the option it
  marks recommended, a plan is approved as written), and gives it `chain_blocked`, which stops the chain for the
  person where the step cannot go on without them.
- With `CI_SCHEMATIC`, gives Claude schematic's read-only queries as tools, and the project's schema in the app:
  `map_show` shows the person parts of it, `map_view` tells what they have in sight there. The hub answers both.

Checks: `claude plugin validate . && claude plugin test .`
