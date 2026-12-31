# Contributing

schematic is a personal tool, developed in the open. Questions, ideas and bug reports are welcome as
[issues](https://github.com/rustenbyte/schematic/issues). For a change of more than a few lines, open an issue first:
what gets built follows what its maker needs, so a pull request may be declined however good it is.

In a bug report, say what you did, what you expected and what happened, with your macOS or Windows version, the output
of `claude --version` and `git rev-parse --short HEAD`, and the last lines of `~/.schematic/hub.log`. Read them first:
they can name your files and projects. Report a security problem as [SECURITY.md](SECURITY.md) says.

## Running it for development

```sh
(cd hub && npm ci)
(cd web && npm ci)
(cd schematic && uv sync && npm ci --prefix tests/angular)
```

A second hub, with data of its own, beside the one you use:

```sh
CI_DATA_DIR=/tmp/schematic-dev CI_PORT=4455 node hub/src/main.ts
```

Its chats are real ones, on your subscription. In schematic itself it is easier: the App view of a workflow runs the web
app and a hub of its own (`.claude/launch.json`), and reloads as the web app changes.

## Checks

There is no CI: the checks run on the machine the work is done on.

```sh
cd hub && npm test && npx tsc -p .
cd plugin && claude plugin validate . && claude plugin test .
cd web && npx ng test --watch=false && npx ng build
cd schematic && uv run ruff check src tests && uv run ruff format --check src tests && uv run mypy && uv run pytest
```

Some code differs between macOS and Windows. Say in the pull request which of the two you did not check.

## Where things are

[docs/architecture.md](docs/architecture.md) is the place to start. [CLAUDE.md](CLAUDE.md) says what each file does and
which rules hold; it is written for Claude and reads well for people too. A change to what the app does also changes
the [guide](docs/guide.md) and the app's Help page (`web/src/app/pages/help.ts`).
