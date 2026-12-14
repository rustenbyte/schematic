import argparse
import sys
import webbrowser
from collections.abc import Callable, Sequence
from importlib.resources import files
from pathlib import Path

from schematic.board import Board
from schematic.engine import serve_engine
from schematic.errors import SchematicError, TargetError
from schematic.revision import Repository
from schematic.routes import Routes
from schematic.scan import Language
from schematic.server import SheetServer
from schematic.states import States
from schematic.target import Results, Target
from schematic.text import TextView
from schematic.trace import FlowTrace, StaticTrace, flow_coverage


class Commands:
    """The command line's verbs: each reads its arguments and returns the lines to show."""

    def __init__(self, *, project: Path) -> None:
        self._project = project
        self._results = Results.of(project)

    def scan(self, arguments: argparse.Namespace) -> list[str]:
        target = Target.at(self._project, packages=arguments.package or (), work=self._results.work_dir)
        if arguments.revision is not None:
            revision = Repository(root=target.root).resolve(arguments.revision)
            scan = target.scan_revision(revision, results=self._results)
            board = Board(scan=scan, routes=Routes(scan=scan))
            saved = self._results.revision_scan_file(revision.sha)
            return [f"{revision.label}: {revision.subject}", *TextView(board=board).summary(), f"saved      {saved}"]
        scan = target.scan(output=self._results.scan_file)
        board = Board(scan=scan, routes=Routes(scan=scan))
        return [*TextView(board=board).summary(), f"saved      {self._results.scan_file}"]

    def routes(self, arguments: argparse.Namespace) -> list[str]:
        return TextView(board=self._board()).routes()

    def trace(self, arguments: argparse.Namespace) -> list[str]:
        board = self._board()
        start = str(arguments.start)
        root = board.routes.find(start).handler if " " in start.strip() else board.function(start).fullname
        return TextView(board=board).tree(StaticTrace(board=board).tree(root))

    def chip(self, arguments: argparse.Namespace) -> list[str]:
        return TextView(board=self._board()).chip(str(arguments.component))

    def record(self, arguments: argparse.Namespace) -> list[str]:
        board = self._board()
        crates = board.scan.sources_of(Language.RUST)
        if crates and set(board.scan.languages) == {Language.RUST}:
            name = board.scan.project or ", ".join(board.packages)
            raise TargetError(f"{name} is a Rust crate: flows are recorded from the tests of a Python project only")
        given = tuple(arguments.runner_args)
        runner_args = given[1:] if given[:1] == ("--",) else given
        if arguments.browser:
            if crates:
                raise TargetError(
                    "the scan holds a Rust crate: `record --browser` is not yet tried against an API of Rust"
                )
            saved = self._results.browser_recording_file
            sources = board.scan.named_sources(Language.TYPESCRIPT)
            if not sources:
                raise TargetError(
                    "the scan holds no TypeScript package: `record --browser` runs the Playwright tests of one"
                )
            target = Target.at(self._project, packages=sources)
            recording = target.record_browser(runner_args, scan=self._results.scan_file, output=saved)
        else:
            saved = self._results.recording_file
            sources = board.scan.sources_of(Language.PYTHON)
            if not sources:
                raise TargetError("the scan holds no Python package: `record` runs the tests of one with pytest")
            recording = Target.at(self._project, packages=sources).record(runner_args, output=saved)
        return [*TextView(board=board).flows(recording), f"saved {saved}"]

    def flows(self, arguments: argparse.Namespace) -> list[str]:
        view = TextView(board=self._board())
        return [line for recording in self._results.recordings() for line in view.flows(recording)]

    def flow(self, arguments: argparse.Namespace) -> list[str]:
        board = self._board()
        view = TextView(board=board)
        lines: list[str] = []
        for flow in self._results.recording().flow(str(arguments.name)):
            roots = FlowTrace(flow=flow, sent=board.sent(flow)).roots()
            lines.extend(view.flow(flow, roots, flow_coverage(board, flow)))
        if not lines:
            raise SchematicError(f"no recorded flow is named {arguments.name!r}")
        return lines

    def serve(self, arguments: argparse.Namespace) -> list[str]:
        server = SheetServer(states=States(results=self._results), web=files("schematic.web"), port=0)
        sys.stdout.write(f"schematic serves {self._project} at {server.url} (Ctrl+C stops it)\n")
        sys.stdout.flush()
        webbrowser.open(server.url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            return ["stopped"]
        finally:
            server.close()
        return []

    def engine(self, arguments: argparse.Namespace) -> list[str]:
        serve_engine(Path(arguments.socket), until_eof=bool(arguments.until_eof))
        return []

    def _board(self) -> Board:
        scan = self._results.scan()
        return Board(scan=scan, routes=Routes(scan=scan))


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="schematic", description="Map the architecture of an application.")
    root.add_argument("--project", type=Path, default=Path.cwd(), help="root of the project (default: here)")
    verbs = root.add_subparsers(dest="verb", required=True)
    scan = verbs.add_parser(
        "scan",
        help="resolve every call of the packages with the project's own analyser: mypy, TypeScript, or rust-analyzer",
    )
    scan.add_argument(
        "--package",
        action="append",
        help="a package to scan: a name, a folder such as server/api, the folder of an Angular workspace, or "
        "name=folder for TypeScript named apart from its folder, or the folder of a Rust crate; repeat it for several "
        "(default: the project's name, and the Angular projects at its root; without a pyproject.toml, the Rust "
        "crate at the root or a folder below, with the Angular projects at the root and a folder below)",
    )
    scan.add_argument("--revision", help="a commit, tag or branch to scan instead of the working tree")
    verbs.add_parser("routes", help="list the routes of the API and the pages of the frontend, with their handlers")
    trace = verbs.add_parser("trace", help="every path a route or a function may take")
    trace.add_argument("start", help='a route such as "GET /api/cm/components", or a function name')
    chip = verbs.add_parser("chip", help="one component: its wires, pins, holders and callers")
    chip.add_argument("component", help="a class name, or a unique end of one")
    record = verbs.add_parser("record", help="run tests and record the path each one takes (not for Rust)")
    record.add_argument(
        "--browser",
        action="store_true",
        help="run the Playwright tests of the frontend instead, and record the path each one takes in the browser",
    )
    record.add_argument(
        "runner_args", nargs=argparse.REMAINDER, help="arguments for pytest, or for Playwright with --browser, after --"
    )
    verbs.add_parser("flows", help="list the recorded flows")
    flow = verbs.add_parser("flow", help="the path one recorded flow took, against the paths it may take")
    flow.add_argument("name", help="the flow's name, or its test id")
    verbs.add_parser("serve", help="draw the sheets in the browser")
    engine = verbs.add_parser("engine", help="serve the sheets of any project as JSON on a Unix socket, for the hub")
    engine.add_argument("--socket", required=True, help="the path of the socket to listen on")
    engine.add_argument(
        "--until-eof", action="store_true", help="stop when the standard input closes, as it does when the hub stops"
    )
    return root


def main(argv: Sequence[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    commands = Commands(project=arguments.project)
    verbs: dict[str, Callable[[argparse.Namespace], list[str]]] = {
        "scan": commands.scan,
        "routes": commands.routes,
        "trace": commands.trace,
        "chip": commands.chip,
        "record": commands.record,
        "flows": commands.flows,
        "flow": commands.flow,
        "serve": commands.serve,
        "engine": commands.engine,
    }
    try:
        lines = verbs[arguments.verb](arguments)
    except SchematicError as error:
        sys.stderr.write(f"schematic: {error}\n")
        return 2
    sys.stdout.write("\n".join(lines) + "\n")
    return 0
