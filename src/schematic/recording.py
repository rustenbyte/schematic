from pydantic import BaseModel, model_validator

from schematic.scan import FROZEN, one_package

# The runners of tests whose flows are recorded.
PYTEST = "pytest"
PLAYWRIGHT = "Playwright"


class FlowEdge(BaseModel):
    """One caller-to-callee step of a flow; a caller of None entered from outside the packages."""

    model_config = FROZEN

    caller: str | None
    callee: str
    via: str | None
    count: int
    order: int


class RaiseStep(BaseModel):
    """An exception passing through a function; origin marks the function that raised it."""

    model_config = FROZEN

    function: str
    exception: str
    origin: bool
    count: int


class Handling(BaseModel):
    model_config = FROZEN

    function: str
    exception: str
    count: int


class LibraryCall(BaseModel):
    """Calls from one function of the packages to one function of a library, and how they came back.

    `function` is the target's qualified name within `module`. `seconds` adds up the calls whose return was seen,
    callbacks into the packages included; it is None when none was, as for a coroutine that was never awaited.
    `returns` are the types of the values that came back, `raises` the exceptions that came out instead.
    """

    model_config = FROZEN

    caller: str
    module: str
    function: str
    count: int
    seconds: float | None
    returns: tuple[str, ...]
    raises: tuple[str, ...]

    @property
    def library(self) -> str:
        return self.module.partition(".")[0]


class FlowRequest(BaseModel):
    """The requests for one path that a flow sent over HTTP, and the functions that were sending them.

    `path` is the path as it was sent, without the host and the query. `callers` are the functions that were
    running, the innermost first: the one that sent it, the one that called that, and so on up to where the flow
    came in.
    """

    model_config = FROZEN

    method: str
    path: str
    callers: tuple[str, ...]
    count: int


class Flow(BaseModel):
    """The path one test took. `requests` are what it sent over HTTP: a test in the browser asks the API."""

    model_config = FROZEN

    name: str
    test: str
    outcome: str
    seconds: float
    edges: tuple[FlowEdge, ...]
    raises: tuple[RaiseStep, ...]
    handled: tuple[Handling, ...]
    library_calls: tuple[LibraryCall, ...] = ()
    requests: tuple[FlowRequest, ...] = ()

    def functions(self) -> frozenset[str]:
        return frozenset(edge.callee for edge in self.edges)

    def ordered_edges(self) -> tuple[FlowEdge, ...]:
        return tuple(sorted(self.edges, key=lambda edge: edge.order))


def any_runner(data: object) -> object:
    """Read a recording written when pytest was the only runner, which kept its exit code as `pytest_exit_code`."""
    if isinstance(data, dict) and "pytest_exit_code" in data:
        found = {key: value for key, value in data.items() if key != "pytest_exit_code"}
        found["exit_code"] = data["pytest_exit_code"]
        return found
    return data


class Recording(BaseModel):
    """The flows of a run of the tests: `runner` is what ran them, and `exit_code` what it ended with.

    pytest runs the tests of the Python packages, Playwright those of a frontend in the browser.
    """

    model_config = FROZEN

    packages: tuple[str, ...]
    exit_code: int
    flows: tuple[Flow, ...]
    runner: str = PYTEST

    _one_package = model_validator(mode="before")(one_package)
    _any_runner = model_validator(mode="before")(any_runner)

    def flow(self, name: str) -> tuple[Flow, ...]:
        return tuple(flow for flow in self.flows if name in (flow.name, flow.test))

    def joined(self, other: Recording) -> Recording:
        """This recording and another as one: the flows of both runners, with the worse of their exit codes."""
        return self.model_copy(
            update={
                "packages": tuple(dict.fromkeys(self.packages + other.packages)),
                "exit_code": self.exit_code or other.exit_code,
                "flows": self.flows + other.flows,
                "runner": f"{self.runner}, {other.runner}",
            }
        )
