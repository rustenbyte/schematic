# hub-link

The Claude Code plugin (mod) that connects one chat of the claude-interface hub to its `claude` session. The hub starts
each chat with `--plugin-dir` pointing at this folder and puts these variables in its environment:

- `CI_SOCKET`, `CI_CHAT` and `CI_SECRET`: the hub's Unix socket, the chat's id and the chat's secret;
- `CI_SCHEMATIC`: the schematic CLI (optional).

When these variables are missing, the plugin does nothing.

What it does:

- Posts the session's events to the hub: state, the permission mode, prompts, streamed text and thinking, tool calls and
  their results with diffs, turn ends with usage, `/clear`, and the subscription's limits.
- Long-polls the hub for requests: a resync, usage, the command list.
- Sends each permission request to the hub while the terminal also shows it. Whichever is answered first wins.
- With `CI_SCHEMATIC`, gives Claude schematic's read-only queries as tools, and the project's map in the app:
  `map_show` shows the person parts of it, `map_view` tells what they have in sight there. The hub answers both.

Checks: `claude plugin validate . && claude plugin test .`
