"""Scans written by hand: what a probe would resolve, for drawings that need no project on disk."""

from collections.abc import Sequence

from schematic.board import Board
from schematic.routes import Routes
from schematic.scan import (
    CallKind,
    CallSite,
    ClassKind,
    ClassScan,
    DecoratorUse,
    ExternalCall,
    FunctionScan,
    Language,
    LibraryScan,
    ModuleScan,
    MountScan,
    Param,
    ParamKind,
    RequestScan,
    RouteScan,
    StaticScan,
    TypeText,
)
from schematic.sheets import Sheets

NOTHING = TypeText(text="None", refs=())


def module(name: str, path: str) -> ModuleScan:
    return ModuleScan(name=name, path=path, doc=None)


def param(name: str, type_text: str, *refs: str) -> Param:
    """A parameter or a field, with the classes of the packages its type names."""
    return Param(name=name, kind=ParamKind.POSITIONAL, type=TypeText(text=type_text, refs=refs))


def answers(label: str) -> DecoratorUse:
    """What makes a function the handler of a route such as `GET /orders`, as FastAPI's `@app.get` does."""
    method, _, path = label.partition(" ")
    return DecoratorUse(target=f"fastapi.applications.FastAPI.{method.lower()}", args=(path,))


def route(path: str, handler: str, declared_in: str, method: str = "GET") -> RouteScan:
    """A route as axum's `.route` declares it, in the function that builds a router."""
    return RouteScan(method=method, path=path, handler=handler, declared_in=declared_in, line=1)


def mount(prefix: str, routes_of: str, declared_in: str) -> MountScan:
    """The routes of one function served under a prefix of another's, as axum's `.nest`; `.merge` with no prefix."""
    return MountScan(prefix=prefix, routes_of=routes_of, declared_in=declared_in, line=1)


def request(label: str) -> RequestScan:
    method, _, path = label.partition(" ")
    return RequestScan(method=method, path=path)


def function(
    module_name: str,
    name: str,
    *,
    line: int = 1,
    params: Sequence[Param] = (),
    decorators: Sequence[DecoratorUse] = (),
) -> FunctionScan:
    """A function of a module; a method is named with its class, as `Orders.place`."""
    return FunctionScan(
        fullname=f"{module_name}.{name}",
        module=module_name,
        line=line,
        is_async=False,
        params=tuple(params),
        returns=NOTHING,
        annotation_calls=(),
        decorators=tuple(decorators),
        doc=None,
    )


def class_(
    module_name: str,
    name: str,
    *,
    kinds: Sequence[ClassKind] = (),
    methods: Sequence[str] = (),
    init: Sequence[Param] = (),
    bases: Sequence[str] = (),
    line: int = 1,
) -> ClassScan:
    fullname = f"{module_name}.{name}"
    return ClassScan(
        fullname=fullname,
        module=module_name,
        line=line,
        kinds=tuple(kinds),
        bases=tuple(bases),
        methods=tuple(f"{fullname}.{method}" for method in methods),
        init=tuple(init),
        doc=None,
    )


def call(
    caller: str,
    target: str,
    *,
    line: int = 1,
    kind: CallKind = CallKind.FUNCTION,
    external: ExternalCall | None = None,
    requests: Sequence[RequestScan] = (),
) -> CallSite:
    return CallSite(
        caller=caller,
        line=line,
        kind=kind,
        target=target,
        receiver=None,
        arguments=(),
        raised=False,
        external=external,
        requests=tuple(requests),
    )


def external(library: str) -> ExternalCall:
    """What marks a call as one into a library, here without parameters."""
    return ExternalCall(module=library, params=(), returns=NOTHING)


def scan(
    *,
    packages: Sequence[str],
    languages: Sequence[Language] = (),
    modules: Sequence[ModuleScan],
    classes: Sequence[ClassScan] = (),
    functions: Sequence[FunctionScan] = (),
    calls: Sequence[CallSite] = (),
    libraries: Sequence[LibraryScan] = (),
    routes: Sequence[RouteScan] = (),
    mounts: Sequence[MountScan] = (),
) -> StaticScan:
    return StaticScan(
        project="drawn",
        packages=tuple(packages),
        languages=tuple(languages),
        modules=tuple(modules),
        classes=tuple(classes),
        functions=tuple(functions),
        calls=tuple(calls),
        references=(),
        bindings=(),
        constructions=(),
        libraries=tuple(libraries),
        routes=tuple(routes),
        mounts=tuple(mounts),
        type_errors=0,
    )


def board_of(found: StaticScan) -> Board:
    return Board(scan=found, routes=Routes(scan=found))


def sheets_of(found: StaticScan) -> Sheets:
    return Sheets(board=board_of(found), recording=None)
