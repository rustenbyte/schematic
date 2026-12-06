"""Run tests of the target and record, per test, which functions of its packages call which.

Runs inside the target's interpreter, so it imports only the standard library and
pytest: `python -I -B flow_recorder.py <package dirs> <output file> [pytest args...]`,
with the package folders joined by `os.pathsep`.
A test marked `@pytest.mark.flow("<use case>")` records under that name, any other
test under its node id. Only the call phase of a test is recorded, not its fixtures.

It also records each call from the packages into a library: how often, how long until it
came back, and what came back. A library is a module of an installed distribution that lies
outside the project; the standard library is not one.
"""

import json
import os
import sys
import time
from collections.abc import Callable, Generator, Sequence
from dataclasses import dataclass, field
from importlib.metadata import packages_distributions
from importlib.util import find_spec
from pathlib import Path
from types import CodeType, FrameType

import pytest

MONITORING = sys.monitoring
TOOL = MONITORING.PROFILER_ID
EVENTS = MONITORING.events
IN_PACKAGE = EVENTS.CALL | EVENTS.C_RETURN | EVENTS.C_RAISE
KEPT_TYPES = 8

type LibraryKey = tuple[str, str, str]


@dataclass
class LibraryStats:
    """What the calls from one function into one library function did, added up over a flow."""

    count: int = 0
    timed: int = 0
    seconds: float = 0.0
    returns: dict[str, None] = field(default_factory=dict)
    raises: dict[str, None] = field(default_factory=dict)

    def finish(self, started: float, *, returned: str | None = None, raised: str | None = None) -> None:
        self.timed += 1
        self.seconds += time.perf_counter() - started
        if returned is not None and len(self.returns) < KEPT_TYPES:
            self.returns[returned] = None
        if raised is not None:
            self.raises[raised] = None


@dataclass(frozen=True)
class Outgoing:
    """A call into a library that has not come back yet: where it stands in its caller, and the code it runs."""

    key: LibraryKey
    offset: int
    code: CodeType | None
    started: float


class Flow:
    def __init__(self, *, name: str, test: str) -> None:
        self.name = name
        self.test = test
        self.outcome = "unknown"
        self.started = time.perf_counter()
        self.seconds = 0.0
        self.edges: dict[tuple[str | None, str, str | None], list[int]] = {}
        self.raises: dict[tuple[str, str, bool], int] = {}
        self.handled: dict[tuple[str, str], int] = {}
        self.library_calls: dict[LibraryKey, LibraryStats] = {}

    def edge(self, caller: str | None, callee: str, via: str | None) -> None:
        found = self.edges.get((caller, callee, via))
        if found is None:
            self.edges[(caller, callee, via)] = [1, len(self.edges)]
            return
        found[0] += 1

    def raised(self, function: str, exception: str, *, origin: bool) -> None:
        key = (function, exception, origin)
        self.raises[key] = self.raises.get(key, 0) + 1

    def caught(self, function: str, exception: str) -> None:
        key = (function, exception)
        self.handled[key] = self.handled.get(key, 0) + 1

    def library_call(self, key: LibraryKey) -> None:
        found = self.library_calls.get(key)
        if found is None:
            found = self.library_calls[key] = LibraryStats()
        found.count += 1

    def as_json(self) -> dict[str, object]:
        return {
            "name": self.name,
            "test": self.test,
            "outcome": self.outcome,
            "seconds": round(self.seconds, 4),
            "edges": [
                {"caller": caller, "callee": callee, "via": via, "count": count, "order": order}
                for (caller, callee, via), (count, order) in self.edges.items()
            ],
            "raises": [
                {"function": function, "exception": exception, "origin": origin, "count": count}
                for (function, exception, origin), count in self.raises.items()
            ],
            "handled": [
                {"function": function, "exception": exception, "count": count}
                for (function, exception), count in self.handled.items()
            ],
            "library_calls": [
                {
                    "caller": caller,
                    "module": module,
                    "function": function,
                    "count": stats.count,
                    "seconds": round(stats.seconds, 6) if stats.timed else None,
                    "returns": list(stats.returns),
                    "raises": list(stats.raises),
                }
                for (caller, module, function), stats in self.library_calls.items()
            ],
        }


def absolute(path: Path) -> Path:
    """A path as Python names the files it runs: absolute, but with a mapped drive kept, not resolved to its share."""
    return Path(os.path.abspath(path))  # noqa: PTH100 - resolve() turns a mapped drive into its UNC share


def is_inline(code: CodeType) -> bool:
    return code.co_name.startswith("<") and code.co_name != "<module>"


def enclosing_function(qualname: str) -> list[str]:
    """Count a generator expression or a lambda as part of the function that holds it."""
    parts = qualname.split(".")
    while parts and parts[-1].startswith("<") and parts[-1] != "<module>":
        parts.pop()
    return parts


def exception_name(exception: BaseException) -> str:
    kind = type(exception)
    return f"{kind.__module__}.{kind.__qualname__}"


def type_name(kind: type) -> str:
    if kind is type(None):
        return "None"
    return kind.__qualname__ if kind.__module__ == "builtins" else f"{kind.__module__}.{kind.__qualname__}"


def module_name(target: object) -> str | None:
    """The module that defines a callable: its own, or for a method of a built-in type the module of that type."""
    module = getattr(target, "__module__", None)
    if module is None:
        owner = getattr(target, "__objclass__", None) or getattr(target, "__self__", None)
        module = getattr(owner if isinstance(owner, type) else type(owner), "__module__", None)
    return module if isinstance(module, str) else None


def qualified_name(target: object) -> str:
    name = getattr(target, "__qualname__", None)
    return name if isinstance(name, str) else f"{type(target).__qualname__}.__call__"


def function_code(target: object) -> CodeType | None:
    """The code a call to a Python function runs, by which its return is known; None for any other callable."""
    code = getattr(getattr(target, "__func__", target), "__code__", None)
    return code if isinstance(code, CodeType) else None


class Recorder:
    """Records the flows: the calls between functions of the packages, and the calls they make into libraries.

    A function of the packages has its calls watched from its first run. A call into a library comes back
    through `C_RETURN` or `C_RAISE` when its target is not a Python function, else through the `PY_RETURN` of
    the function it ran, or as an exception that `RAISE` sees arrive in its caller. A call site that calls a
    built-in function, such as `len`, is no longer watched after that call.
    """

    def __init__(self, *, package_dirs: Sequence[Path], root: Path) -> None:
        self._package_dirs = tuple(package_dirs)
        self._prefixes = tuple(f"{package_dir}{os.sep}" for package_dir in package_dirs)
        packages = frozenset(package_dir.name for package_dir in package_dirs)
        self._installed = frozenset(packages_distributions()) - packages - sys.stdlib_module_names
        self._root = absolute(root)
        self._names: dict[CodeType, str | None] = {}
        self._libraries: dict[str, bool] = {}
        self._watched: set[CodeType] = set()
        self._returning: set[CodeType] = set()
        self._open: dict[FrameType, list[Outgoing]] = {}
        self._raising: dict[FrameType, Outgoing] = {}
        self.current: Flow | None = None
        self.flows: list[Flow] = []

    def start(self) -> None:
        MONITORING.use_tool_id(TOOL, "schematic")
        MONITORING.register_callback(TOOL, EVENTS.PY_START, self._on_start)
        MONITORING.register_callback(TOOL, EVENTS.RAISE, self._on_raise)
        MONITORING.register_callback(TOOL, EVENTS.EXCEPTION_HANDLED, self._on_handled)
        MONITORING.register_callback(TOOL, EVENTS.CALL, self._on_call)
        MONITORING.register_callback(TOOL, EVENTS.C_RETURN, self._on_c_return)
        MONITORING.register_callback(TOOL, EVENTS.C_RAISE, self._on_c_raise)
        MONITORING.register_callback(TOOL, EVENTS.PY_RETURN, self._on_py_return)
        MONITORING.set_events(TOOL, EVENTS.PY_START | EVENTS.RAISE | EVENTS.EXCEPTION_HANDLED)

    def stop(self) -> None:
        MONITORING.set_events(TOOL, 0)
        for code in (*self._watched, *self._returning):
            MONITORING.set_local_events(TOOL, code, 0)
        MONITORING.free_tool_id(TOOL)

    def begin(self, flow: Flow) -> None:
        self._open.clear()
        self._raising.clear()
        self.current = flow

    def end(self) -> None:
        self.current = None
        self._open.clear()
        self._raising.clear()

    def name_of(self, code: CodeType) -> str | None:
        if code in self._names:
            return self._names[code]
        name = None
        for package_dir, prefix in zip(self._package_dirs, self._prefixes, strict=True):
            if code.co_filename.startswith(prefix):
                parts = Path(code.co_filename).relative_to(package_dir.parent).with_suffix("").parts
                module = ".".join(parts[:-1] if parts[-1] == "__init__" else parts)
                name = ".".join([module, *enclosing_function(code.co_qualname)])
                break
        self._names[code] = name
        return name

    def is_library(self, module: str) -> bool:
        """Whether a module belongs to an installed distribution and lies outside the project, its venv aside."""
        found = self._libraries.get(module)
        if found is None:
            top = module.partition(".")[0]
            loaded = sys.modules.get(module) or sys.modules.get(top)
            path = getattr(loaded, "__file__", None)
            in_project = isinstance(path, str) and self._in_project(Path(path))
            found = self._libraries[module] = top in self._installed and not in_project
        return found

    def _in_project(self, path: Path) -> bool:
        found = absolute(path)
        return found.is_relative_to(self._root) and "site-packages" not in found.parts

    def _on_start(self, code: CodeType, offset: int) -> object:
        callee = self.name_of(code)
        if callee is None:
            return MONITORING.DISABLE
        if code not in self._watched:
            self._watched.add(code)
            MONITORING.set_local_events(TOOL, code, IN_PACKAGE)
        flow = self.current
        if flow is None or is_inline(code):
            return None
        caller, via = self._caller(sys._getframe(1).f_back)
        flow.edge(caller, callee, via)
        return None

    def _caller(self, frame: FrameType | None) -> tuple[str | None, str | None]:
        via = None
        while frame is not None:
            name = self.name_of(frame.f_code)
            if name is not None:
                return name, via
            if via is None:
                via = str(frame.f_globals.get("__name__", ""))
            frame = frame.f_back
        return None, via

    def _on_raise(self, code: CodeType, offset: int, exception: BaseException) -> object:
        function = self.name_of(code)
        flow = self.current
        if function is not None and flow is not None:
            trace = exception.__traceback__
            flow.raised(function, exception_name(exception), origin=trace is None or trace.tb_next is None)
            self._came_back_raising(flow, sys._getframe(1), exception)
        return None

    def _on_handled(self, code: CodeType, offset: int, exception: BaseException) -> object:
        function = self.name_of(code)
        flow = self.current
        if function is not None and flow is not None:
            flow.caught(function, exception_name(exception))
        return None

    def _on_call(self, code: CodeType, offset: int, target: object, arg0: object) -> object:
        module = module_name(target)
        if module is None or not self.is_library(module):
            return MONITORING.DISABLE if module == "builtins" else None
        flow = self.current
        caller = self.name_of(code)
        if flow is None or caller is None:
            return None
        callee = function_code(target)
        if callee is not None and callee not in self._returning:
            self._returning.add(callee)
            MONITORING.set_local_events(TOOL, callee, EVENTS.PY_RETURN)
        key = (caller, module, qualified_name(target))
        flow.library_call(key)
        outgoing = Outgoing(key=key, offset=offset, code=callee, started=time.perf_counter())
        self._open.setdefault(sys._getframe(1), []).append(outgoing)
        return None

    def _on_c_return(self, code: CodeType, offset: int, target: object, arg0: object) -> object:
        outgoing = self._close(sys._getframe(1), lambda found: found.offset == offset and found.code is None)
        if outgoing is not None and self.current is not None:
            returned = type_name(target) if isinstance(target, type) else None
            self.current.library_calls[outgoing.key].finish(outgoing.started, returned=returned)
        return None

    def _on_c_raise(self, code: CodeType, offset: int, target: object, arg0: object) -> object:
        frame = sys._getframe(1)
        outgoing = self._close(frame, lambda found: found.offset == offset and found.code is None)
        if outgoing is not None:
            # The exception is not known here; RAISE names it when it arrives in the caller, next.
            self._raising[frame] = outgoing
        return None

    def _on_py_return(self, code: CodeType, offset: int, value: object) -> object:
        caller = sys._getframe(1).f_back
        if caller is None or caller not in self._open:
            return None
        outgoing = self._close(caller, lambda found: found.code is code)
        if outgoing is not None and self.current is not None:
            self.current.library_calls[outgoing.key].finish(outgoing.started, returned=type_name(type(value)))
        return None

    def _came_back_raising(self, flow: Flow, frame: FrameType, exception: BaseException) -> None:
        """Close the call into a library whose exception has just arrived in the frame of its caller."""
        outgoing = self._raising.pop(frame, None)
        if outgoing is None:
            trace = exception.__traceback__
            below = trace.tb_next.tb_frame.f_code if trace is not None and trace.tb_next is not None else None
            if below is None:
                return
            outgoing = self._close(frame, lambda found: found.code is below)
        if outgoing is not None:
            flow.library_calls[outgoing.key].finish(outgoing.started, raised=exception_name(exception))

    def _close(self, frame: FrameType, matches: Callable[[Outgoing], bool]) -> Outgoing | None:
        """Take the latest call of a frame that has not come back yet and that matches."""
        pending = self._open.get(frame)
        if not pending:
            return None
        for position in range(len(pending) - 1, -1, -1):
            if matches(pending[position]):
                found = pending.pop(position)
                if not pending:
                    del self._open[frame]
                return found
        return None


class FlowPlugin:
    def __init__(self, *, recorder: Recorder) -> None:
        self._recorder = recorder
        self._by_test: dict[str, Flow] = {}

    @pytest.hookimpl(wrapper=True)
    def pytest_runtest_call(self, item: pytest.Item) -> Generator[None, object, object]:
        marker = item.get_closest_marker("flow")
        name = str(marker.args[0]) if marker is not None and marker.args else item.nodeid
        flow = Flow(name=name, test=item.nodeid)
        self._by_test[item.nodeid] = flow
        self._recorder.flows.append(flow)
        self._recorder.begin(flow)
        try:
            return (yield)
        finally:
            self._recorder.end()
            flow.seconds = time.perf_counter() - flow.started

    def pytest_runtest_logreport(self, report: pytest.TestReport) -> None:
        flow = self._by_test.get(report.nodeid)
        if flow is not None and report.when == "call":
            flow.outcome = report.outcome


def quiet_options() -> list[str]:
    """Keep the run from writing into the target: no pytest cache, and no coverage data file."""
    options = ["-p", "no:cacheprovider"]
    if find_spec("pytest_cov") is not None:
        options.append("--no-cov")
    return options


def main() -> None:
    package_dirs = [absolute(Path(found)) for found in sys.argv[1].split(os.pathsep)]
    output = Path(sys.argv[2])
    recorder = Recorder(package_dirs=package_dirs, root=Path.cwd())
    recorder.start()
    try:
        exit_code = pytest.main([*quiet_options(), *sys.argv[3:]], plugins=[FlowPlugin(recorder=recorder)])
    finally:
        recorder.stop()
    output.write_text(
        json.dumps(
            {
                "packages": [package_dir.name for package_dir in package_dirs],
                "exit_code": int(exit_code),
                "runner": "pytest",
                "flows": [flow.as_json() for flow in recorder.flows],
            }
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
