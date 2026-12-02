from pydantic import BaseModel, model_validator

from schematic.scan import FROZEN, one_package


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


class Flow(BaseModel):
    model_config = FROZEN

    name: str
    test: str
    outcome: str
    seconds: float
    edges: tuple[FlowEdge, ...]
    raises: tuple[RaiseStep, ...]
    handled: tuple[Handling, ...]
    library_calls: tuple[LibraryCall, ...] = ()

    def functions(self) -> frozenset[str]:
        return frozenset(edge.callee for edge in self.edges)

    def ordered_edges(self) -> tuple[FlowEdge, ...]:
        return tuple(sorted(self.edges, key=lambda edge: edge.order))


class Recording(BaseModel):
    model_config = FROZEN

    packages: tuple[str, ...]
    pytest_exit_code: int
    flows: tuple[Flow, ...]

    _one_package = model_validator(mode="before")(one_package)

    def flow(self, name: str) -> tuple[Flow, ...]:
        return tuple(flow for flow in self.flows if name in (flow.name, flow.test))
