"""The routes of an axum application, read off the calls that declare them.

axum declares a route by a call: `.route("/teams/{id}", get(show).put(save))`, and serves the routes another
function builds under a prefix by `.nest("/api/teams", teams::routes())`, or beside its own by `.merge(...)`.
"""

from schematic.rust.crate import Crate, Source
from schematic.scan import MountScan, RouteScan

ROUTER = "axum.routing.Router."
METHOD_ROUTING = "axum.routing.method_routing."
VERBS = frozenset({"get", "post", "put", "patch", "delete", "head", "options", "trace", "any"})


class Routing:
    def __init__(self, *, crate: Crate) -> None:
        self._crate = crate
        self.routes: list[RouteScan] = []
        self.mounts: list[MountScan] = []

    def declare(self, source: Source, token: int, target: str, caller: str) -> None:
        """Take in a call into a library: one of a router's `route`, `nest` or `merge` declares routes."""
        tokens = source.tokens
        opener = tokens.called(token)
        closer = tokens.partner(opener) if opener is not None else None
        if not target.startswith(ROUTER) or opener is None or closer is None:
            return
        arguments = tokens.split(opener + 1, closer - 1, angles=False)
        line = tokens[token].line + 1
        verb = target.removeprefix(ROUTER)
        if verb == "merge" and len(arguments) == 1:
            self._mount(source, "", arguments[0], caller, line)
        if len(arguments) != 2 or arguments[0][0] != arguments[0][1]:
            return
        path = tokens.literal(arguments[0][0])
        if path is None:
            return
        if verb == "route":
            self._route(source, path, arguments[1], caller, line)
        elif verb == "nest":
            self._mount(source, path, arguments[1], caller, line)

    def _route(self, source: Source, path: str, stretch: tuple[int, int], caller: str, line: int) -> None:
        """One route for each verb of the method router: `get(show).put(save)` declares two."""
        tokens = source.tokens
        for token in range(stretch[0], stretch[1] + 1):
            opener = tokens.called(token)
            closer = tokens.partner(opener) if opener is not None else None
            verb = self._verb(source, token)
            if verb is None or opener is None or closer is None:
                continue
            handler = self._function(source, opener + 1, closer - 1, called=False)
            if handler is not None:
                self.routes.append(
                    RouteScan(method=verb.upper(), path=path, handler=handler, declared_in=caller, line=line)
                )

    def _mount(self, source: Source, prefix: str, stretch: tuple[int, int], caller: str, line: int) -> None:
        routes_of = self._function(source, stretch[0], stretch[1], called=True)
        if routes_of is not None:
            self.mounts.append(MountScan(prefix=prefix, routes_of=routes_of, declared_in=caller, line=line))

    def _verb(self, source: Source, token: int) -> str | None:
        """The HTTP verb a token names when it is one of axum's method routers, as `get` and `.post` are."""
        for occurrence in source.found.get(token, ()):
            name = self._crate.library_name(occurrence.symbol) or ""
            verb = name.rpartition(".")[2]
            if name.startswith(METHOD_ROUTING) and verb in VERBS:
                return verb
        return None

    def _function(self, source: Source, first: int, last: int, *, called: bool) -> str | None:
        """The first function of the crate named from `first` to `last`: one that is called, or one only named."""
        for token in range(first, last + 1):
            if called != (source.tokens.called(token) is not None):
                continue
            for occurrence in source.found.get(token, ()):
                name = self._crate.function_name(occurrence.symbol)
                if name is not None:
                    return name
        return None
