import re
from collections import Counter, defaultdict
from typing import NamedTuple

from pydantic import BaseModel

from schematic.errors import UnknownNameError
from schematic.language import CONVENTIONS
from schematic.scan import (
    FROZEN,
    Argument,
    CallSite,
    DecoratorUse,
    FunctionScan,
    Language,
    MountScan,
    RequestScan,
    StaticScan,
)

HTTP_METHODS = ("get", "post", "put", "patch", "delete", "head", "options")
# The method of a route, or of a request, that may be any.
ANY = "ANY"
ROUTE_OWNERS = ("fastapi.routing.APIRouter", "fastapi.applications.FastAPI")
ROUTE_DECORATORS = {f"{owner}.{method}": method.upper() for owner in ROUTE_OWNERS for method in HTTP_METHODS} | {
    f"{owner}.api_route": ANY for owner in ROUTE_OWNERS
}
DEPENDENCY_MARKERS = frozenset({"fastapi.param_functions.Depends", "fastapi.param_functions.Security"})
PLACEHOLDER = re.compile(r"⟨(\w+)⟩")
# The method of a route that is a page of the application, as `GET` is one of a route of an API.
PAGE = "PAGE"
# What a URL names before its path: the server it is asked of, and a start that is known only where the code runs.
HOST = re.compile(r"^[A-Za-z][\w+.-]*://[^/]*")
LEAD = re.compile(r"^(?:⟨\w+⟩)+(?=/|$)")
EXTRACTORS = {
    "axum_core.extract.FromRequestParts": "from_request_parts",
    "axum_core.extract.FromRequest": "from_request",
}


class Route(BaseModel):
    """A way into the packages: a request an API answers, or a page a router shows.

    `handler` is the function that runs first: the one that answers the request, or the one that builds the page.
    `dependencies` are what must be given or passed before it: FastAPI's dependencies, a router's guards.
    `served_by` names the routers that serve it, where an application has several: for axum, the functions at
    the top of the mounts it is served under.
    """

    model_config = FROZEN

    method: str
    path: str
    handler: str
    operation: str | None
    dependencies: tuple[str, ...]
    served_by: tuple[str, ...] = ()

    @property
    def label(self) -> str:
        return f"{self.method} {self.path}"


class Bound(BaseModel):
    """The value a parameter of a route-building function has for one call of it."""

    model_config = FROZEN

    literal: str | None = None
    ref: str | None = None


type Environment = dict[str, Bound]


class FastApiRoutes:
    """The routes and dependencies of a FastAPI application, read from its decorators and `Depends` markers.

    A route declared inside a function, with a path built from that function's parameters,
    becomes one route per call of the function, with the arguments of that call.
    """

    def __init__(self, *, scan: StaticScan) -> None:
        self._package_prefixes = tuple(f"{package}." for package in scan.packages)
        self._constructions = {construction.name: construction for construction in scan.constructions}
        self._calls_to: dict[str, list[CallSite]] = defaultdict(list)
        for call in scan.calls:
            self._calls_to[call.target].append(call)
        routes = [
            route
            for function in scan.functions
            for decorator in function.decorators
            if decorator.target in ROUTE_DECORATORS
            for route in self._instances(function, decorator)
        ]
        self._routes = tuple(sorted(dict.fromkeys(routes), key=lambda route: (route.path, route.method)))
        self._by_handler: dict[str, list[Route]] = defaultdict(list)
        for route in self._routes:
            self._by_handler[route.handler].append(route)
        self._dependencies = {
            function.fullname: tuple(name for name in parameter_dependencies(function) if self._internal(name))
            for function in scan.functions
        }

    def all(self) -> tuple[Route, ...]:
        return self._routes

    def of_handler(self, function: str) -> tuple[Route, ...]:
        return tuple(self._by_handler.get(function, ()))

    def dependencies(self, function: str) -> tuple[str, ...]:
        routes = self._by_handler.get(function)
        if routes:
            return tuple(dict.fromkeys(name for route in routes for name in route.dependencies))
        return self._dependencies.get(function, ())

    def _internal(self, name: str) -> bool:
        return name.startswith(self._package_prefixes)

    def _instances(self, function: FunctionScan, decorator: DecoratorUse) -> list[Route]:
        factory = function.fullname.rpartition(".<locals>.")[0]
        environments = self._environments(factory, seen=frozenset()) if factory else []
        return [self._route(function, decorator, environment) for environment in environments or [{}]]

    def _environments(self, factory: str, *, seen: frozenset[str]) -> list[Environment]:
        if factory in seen:
            return []
        found: list[Environment] = []
        for call in self._calls_to.get(factory, ()):
            passes_on = any(argument.from_param for argument in call.arguments)
            outers = self._environments(call.caller, seen=seen | {factory}) if passes_on else []
            found.extend(bind(call.arguments, outer) for outer in outers or [{}])
        return found

    def _route(self, function: FunctionScan, decorator: DecoratorUse, environment: Environment) -> Route:
        router_name = decorator.receiver
        if router_name is None and decorator.receiver_param in environment:
            router_name = environment[decorator.receiver_param].ref
        router = self._constructions.get(router_name) if router_name else None
        prefix = router.keywords.get("prefix", "") if router else ""
        path = decorator.args[0] if decorator.args and decorator.args[0] is not None else ""
        path = path or decorator.keywords.get("path", "")
        dependencies = (
            *(router.references if router else ()),
            *(substitute(name, environment) for name in parameter_dependencies(function)),
        )
        return Route(
            method=ROUTE_DECORATORS[decorator.target],
            path=prefix + PLACEHOLDER.sub(lambda match: literal_of(environment, match.group(1)), path),
            handler=function.fullname,
            operation=decorator.keywords.get("operation_id"),
            dependencies=tuple(dict.fromkeys(name for name in dependencies if self._internal(name))),
        )


class AxumRoutes:
    """The routes of an axum application, from the `route`, `nest` and `merge` calls the scan read.

    A function's routes are served under every prefix it is mounted under, and as written where it is mounted
    nowhere. The router that serves a route is the function at the top of its mounts: a crate may serve several,
    each on a port of its own. A handler depends on the extractors among its parameters: the types the crate
    implements `FromRequestParts` or `FromRequest` for, each by the method that reads it from the request.
    """

    def __init__(self, *, scan: StaticScan) -> None:
        self._mounts: dict[str, list[MountScan]] = defaultdict(list)
        for mount in scan.mounts:
            self._mounts[mount.routes_of].append(mount)
        functions = {function.fullname: function for function in scan.functions}
        extractors = {
            binding.implementation: f"{binding.implementation}.{EXTRACTORS[binding.protocol]}"
            for binding in scan.bindings
            if binding.protocol in EXTRACTORS
        }
        self._dependencies: dict[str, tuple[str, ...]] = {}
        for handler in dict.fromkeys(route.handler for route in scan.routes):
            types = (
                [name for param in functions[handler].params for name in param.type.refs]
                if handler in functions
                else []
            )
            found = (extractors[name] for name in types if name in extractors)
            self._dependencies[handler] = tuple(dict.fromkeys(name for name in found if name in functions))
        served: dict[tuple[str, str, str], dict[str, None]] = defaultdict(dict)
        for declared in scan.routes:
            for prefix, top in self._mounted(declared.declared_in, seen=frozenset()):
                served[(declared.method, joined(prefix, declared.path), declared.handler)][top] = None
        routes = [
            Route(
                method=method,
                path=path,
                handler=handler,
                operation=None,
                dependencies=self._dependencies[handler],
                served_by=tuple(sorted(tops)),
            )
            for (method, path, handler), tops in served.items()
        ]
        self._routes = tuple(sorted(routes, key=lambda route: (route.path, route.method)))
        self._by_handler: dict[str, list[Route]] = defaultdict(list)
        for route in self._routes:
            self._by_handler[route.handler].append(route)

    def all(self) -> tuple[Route, ...]:
        return self._routes

    def of_handler(self, function: str) -> tuple[Route, ...]:
        return tuple(self._by_handler.get(function, ()))

    def dependencies(self, function: str) -> tuple[str, ...]:
        return self._dependencies.get(function, ())

    def _mounted(self, function: str, *, seen: frozenset[str]) -> list[tuple[str, str]]:
        """Every prefix the routes a function declares are served under, each with the router at the top."""
        mounts = self._mounts.get(function)
        if not mounts or function in seen:
            return [("", function)]
        return [
            (outer + mount.prefix.rstrip("/"), top)
            for mount in mounts
            for outer, top in self._mounted(mount.declared_in, seen=seen | {function})
        ]


def joined(prefix: str, path: str) -> str:
    """A path under the prefix it is mounted at; the `/` of a mounted router is the prefix itself."""
    if not prefix:
        return path
    return prefix if path == "/" else prefix + path


def bind(arguments: tuple[Argument, ...], outer: Environment) -> Environment:
    environment: Environment = {}
    for argument in arguments:
        if argument.literal is not None or argument.ref is not None:
            environment[argument.param] = Bound(literal=argument.literal, ref=argument.ref)
        elif argument.from_param is not None and argument.from_param in outer:
            environment[argument.param] = outer[argument.from_param]
    return environment


def literal_of(environment: Environment, name: str) -> str:
    bound = environment.get(name)
    return bound.literal if bound is not None and bound.literal is not None else f"⟨{name}⟩"


def substitute(name: str, environment: Environment) -> str:
    match = PLACEHOLDER.fullmatch(name)
    if match is None:
        return name
    bound = environment.get(match.group(1))
    return bound.ref if bound is not None and bound.ref is not None else name


def parameter_dependencies(function: FunctionScan) -> tuple[str, ...]:
    return tuple(
        reference
        for call in function.annotation_calls
        if call.target in DEPENDENCY_MARKERS
        for reference in call.references
    )


class PageRoutes:
    """The pages of an Angular application: each path of its router that shows a component."""

    def __init__(self, *, scan: StaticScan) -> None:
        functions = {function.fullname for function in scan.functions}
        routes: dict[Route, None] = {}
        for page in scan.pages:
            built = f"{page.component}.{CONVENTIONS[Language.TYPESCRIPT].constructor}"
            handler = built if built in functions else page.component
            routes[Route(method=PAGE, path=page.path, handler=handler, operation=None, dependencies=page.guards)] = None
        self._routes = tuple(sorted(routes, key=lambda route: route.path))
        self._by_handler: dict[str, list[Route]] = defaultdict(list)
        for route in self._routes:
            self._by_handler[route.handler].append(route)

    def all(self) -> tuple[Route, ...]:
        return self._routes

    def of_handler(self, function: str) -> tuple[Route, ...]:
        return tuple(self._by_handler.get(function, ()))

    def dependencies(self, function: str) -> tuple[str, ...]:
        """Nothing: a guard is handed to the router by the table that lists the page, and the page names none."""
        return ()


type Parts = tuple[str | None, ...]


class Base(NamedTuple):
    """Where an API stands for the code that asks it: `dropped` from the path of a request, then `added` to it."""

    dropped: tuple[str, ...] = ()
    added: tuple[str, ...] = ()


def parts_of(path: str) -> Parts:
    """The parts of a path between its slashes: `None` for one that is filled in where the code runs."""
    return tuple(None if is_filled(part) else part for part in path.split("/") if part)


def is_filled(part: str) -> bool:
    """Whether a part of a path stands for a value: `{item}` in a route, `⟨item⟩` in a request, `:item`."""
    return "{" in part or "⟨" in part or part.startswith(":")


def written(parts: Parts) -> tuple[str, ...] | None:
    """The parts as they are written, when each of them is."""
    return tuple(part for part in parts if part is not None) if None not in parts else None


def fit(asked: Parts, answered: Parts) -> tuple[int, int] | None:
    """How well a route answers a path, the higher the better, and `None` when it does not.

    A written part of a route is the same part of the path, and a part it takes a value for is any. A part of the
    path that is known only where the code runs fills a value of the route sooner than it is one of its written
    parts; after that, the route with the most written parts answers.
    """
    if len(asked) != len(answered):
        return None
    guessed = shared = 0
    for part, taken in zip(asked, answered, strict=True):
        if taken is None:
            continue
        if part is None:
            guessed += 1
        elif part == taken:
            shared += 1
        else:
            return None
    return -guessed, shared


class Answers:
    """Which routes of an API answer a request, under the base that the requests of a package share.

    The code that sends a request writes its path as far as it knows it. The API may be served under a path that
    only a setting names, as `/api`, or behind one that a proxy takes off: the base of a package is the one under
    which most of its requests name a route.

    An application may serve several routers, each on a port of its own, that answer some paths alike. The code of
    a package asks one of them: the router of which most of its requests name a route, when one leads. Of the routes
    that may answer a request, those of that router are kept when there are any.
    """

    def __init__(self, *, routes: tuple[Route, ...], scan: StaticScan) -> None:
        self._routes = tuple((route, parts_of(route.path)) for route in routes)
        asked: dict[str, dict[RequestScan, None]] = defaultdict(dict)
        for call in scan.calls:
            for request in call.requests:
                asked[package_of(call.caller)][request] = None
        self._bases = {package: self._base(tuple(requests)) for package, requests in asked.items()}
        self._routers = {package: self._router(tuple(requests), package) for package, requests in asked.items()}
        self._found: dict[tuple[str, RequestScan], tuple[Route, ...]] = {}

    def base(self, package: str) -> Base:
        return self._bases.get(package, Base())

    def router(self, package: str) -> str | None:
        """The router the code of a package asks, where the routes say which serves them and one leads."""
        return self._routers.get(package)

    def of(self, request: RequestScan, package: str) -> tuple[Route, ...]:
        """The routes that may answer a request of a package: as it is written, or else under the base."""
        key = (package, request)
        if key not in self._found:
            found = self._candidates(request, package)
            router = self.router(package)
            own = tuple(route for route in found if router in route.served_by) if router is not None else ()
            self._found[key] = own or found
        return self._found[key]

    def _candidates(self, request: RequestScan, package: str) -> tuple[Route, ...]:
        """The routes that may answer a request, of whichever router."""
        as_written = () if LEAD.match(request.path) else self._under(request, Base())
        return as_written or self._under(request, self.base(package))

    def _router(self, requests: tuple[RequestScan, ...], package: str) -> str | None:
        """The router of which most of the requests name a route: none where two name as many."""
        votes: Counter[str] = Counter()
        for request in requests:
            votes.update({top for route in self._candidates(request, package) for top in route.served_by})
        ranked = votes.most_common(2)
        if not ranked or (len(ranked) > 1 and ranked[0][1] == ranked[1][1]):
            return None
        return ranked[0][0]

    def _under(self, request: RequestScan, base: Base) -> tuple[Route, ...]:
        asked = asked_parts(request)
        if written(asked[: len(base.dropped)]) != base.dropped:
            return ()
        path = (*base.added, *asked[len(base.dropped) :])
        ranked = [
            (found, route)
            for route, parts in self._routes
            if same_method(request.method, route.method) and (found := fit(path, parts)) is not None
        ]
        best = max((found for found, _ in ranked), default=None)
        return tuple(route for found, route in ranked if found == best)

    def _base(self, requests: tuple[RequestScan, ...]) -> Base:
        """The base under which most of the requests name a route: of two that serve as many, the shorter."""
        votes: Counter[Base] = Counter()
        for request in requests:
            asked = asked_parts(request)
            votes.update(
                {
                    base
                    for route, parts in self._routes
                    if same_method(request.method, route.method) and (base := base_between(asked, parts)) is not None
                }
            )
        return max(sorted(votes), key=lambda base: (votes[base], -len(base.dropped) - len(base.added)), default=Base())


def asked_parts(request: RequestScan) -> Parts:
    """The parts of the path a request names, after the server and the start that the code does not write."""
    return parts_of(LEAD.sub("", HOST.sub("", request.path)))


def base_between(asked: Parts, answered: Parts) -> Base | None:
    """The base under which a route answers a path: what the route starts with, or what the path does."""
    extra = len(answered) - len(asked)
    start = written(answered[:extra] if extra > 0 else asked[: -extra or None] if extra < 0 else ())
    if start is None:
        return None
    if extra >= 0:
        return Base(added=start) if fit(asked, answered[extra:]) is not None else None
    return Base(dropped=start) if fit(asked[-extra:], answered) is not None else None


def same_method(asked: str, answered: str) -> bool:
    return asked == answered or ANY in (asked, answered)


def package_of(name: str) -> str:
    return name.partition(".")[0]


class Routes:
    """Every route of the packages, whatever framework declares it."""

    def __init__(self, *, scan: StaticScan) -> None:
        self._declared = (FastApiRoutes(scan=scan), AxumRoutes(scan=scan), PageRoutes(scan=scan))
        found = (route for declared in self._declared for route in declared.all())
        self._routes = tuple(sorted(found, key=lambda route: (route.path, route.method)))
        self._answers = Answers(routes=tuple(route for route in self._routes if route.method != PAGE), scan=scan)

    def all(self) -> tuple[Route, ...]:
        return self._routes

    def find(self, label: str) -> Route:
        method, _, path = label.strip().partition(" ")
        for route in self._routes:
            if route.method == method.upper() and route.path == path.strip():
                return route
        raise UnknownNameError(f"no route {label!r}")

    def of_handler(self, function: str) -> tuple[Route, ...]:
        return tuple(route for declared in self._declared for route in declared.of_handler(function))

    def answering(self, request: RequestScan, sender: str) -> tuple[Route, ...]:
        """The routes of an API that may answer a request sent by the code of `sender`."""
        return self._answers.of(request, package_of(sender))

    def base(self, package: str) -> Base:
        """Where the API stands for the requests of a package."""
        return self._answers.base(package)

    def router(self, package: str) -> str | None:
        """The router the requests of a package are taken to ask, where an application serves several."""
        return self._answers.router(package)

    def dependencies(self, function: str) -> tuple[str, ...]:
        """What a function depends on by declaration: the dependencies of the routes it handles, or its own."""
        found = (name for declared in self._declared for name in declared.dependencies(function))
        return tuple(dict.fromkeys(found))
