from collections import defaultdict

from pydantic import BaseModel

from schematic.board import Board, Link, LinkKind
from schematic.recording import Flow, FlowEdge
from schematic.scan import FROZEN

LEAF_KINDS = frozenset({LinkKind.TERMINAL, LinkKind.VALUE})


class TraceNode(BaseModel):
    """One function in a trace. `repeat` marks a function already expanded above, or a cycle back into the path."""

    model_config = FROZEN

    name: str
    kind: LinkKind
    line: int | None = None
    via: str | None = None
    count: int | None = None
    detail: tuple[str, ...] = ()
    repeat: bool = False
    children: tuple[TraceNode, ...] = ()


class StaticTrace:
    """Every path a call can take, as the types resolve it: what a function may reach.

    What a function builds is shown where the scan holds the class. A type that a macro makes, as each column of
    a Diesel table is, is named by the code and is no class: it counts for the layers, and has no line here.
    """

    def __init__(self, *, board: Board) -> None:
        self._board = board

    def tree(self, root: str) -> TraceNode:
        return self._node(Link(kind=LinkKind.ENTRY, target=root), expanded=set(), path=frozenset())

    def reach(self, root: str) -> frozenset[str]:
        """Every function a function may reach, through the requests it sends into the API as well."""
        return self._reach(root, beyond=True)

    def within(self, root: str) -> frozenset[str]:
        """What a function may reach where it runs: a request reaches the handler that answers it, and no further."""
        return self._reach(root, beyond=False)

    def _reach(self, root: str, *, beyond: bool) -> frozenset[str]:
        reached = {root}
        pending = [root]
        while pending:
            for link in self._board.links(pending.pop()):
                if link.kind not in LEAF_KINDS and link.target not in reached:
                    reached.add(link.target)
                    if beyond or link.kind is not LinkKind.REQUEST:
                        pending.append(link.target)
        return frozenset(name for name in reached if self._board.has_function(name))

    def _node(self, link: Link, *, expanded: set[str], path: frozenset[str]) -> TraceNode:
        name = link.target
        if name in path or name in expanded:
            return TraceNode(name=name, kind=link.kind, line=link.line, via=link.via, repeat=True)
        expanded.add(name)
        links = self._board.links(name)
        children = [
            self._node(child, expanded=expanded, path=path | {name})
            for child in first_per_target(links)
            if child.kind not in LEAF_KINDS and self._shown(child)
        ]
        children.extend(terminal_groups(links, quiet=self._board.quiet))
        return TraceNode(name=name, kind=link.kind, line=link.line, via=link.via, children=tuple(children))

    def _shown(self, link: Link) -> bool:
        return link.kind is not LinkKind.CONSTRUCT or self._board.has_component(link.via or link.target)


def first_per_target(links: tuple[Link, ...]) -> tuple[Link, ...]:
    seen: dict[tuple[LinkKind, str, str | None], Link] = {}
    for link in links:
        seen.setdefault((link.kind, link.target, link.via), link)
    return tuple(seen.values())


def terminal_groups(links: tuple[Link, ...], *, quiet: frozenset[str]) -> list[TraceNode]:
    """Group the calls that leave the package by their top-level module: the terminals at the edge of the board.

    The `quiet` modules are left out: what every function calls, such as the builtins.
    """
    grouped: dict[str, set[str]] = defaultdict(set)
    for link in links:
        if link.kind is not LinkKind.TERMINAL:
            continue
        module, _, rest = link.target.partition(".")
        if module not in quiet:
            grouped[module].add(rest or module)
    return [
        TraceNode(name=module, kind=LinkKind.TERMINAL, detail=tuple(sorted(names)))
        for module, names in sorted(grouped.items())
    ]


class FlowTrace:
    """The path one recorded flow took, in the order its calls first happened.

    `sent` are the requests it sent, as calls into the handlers that answer them: the path ends there.
    """

    def __init__(self, *, flow: Flow, sent: tuple[FlowEdge, ...] = ()) -> None:
        self._flow = flow
        self._sent = frozenset(sent)
        self._children: dict[str | None, list[FlowEdge]] = defaultdict(list)
        for edge in (*flow.ordered_edges(), *sent):
            self._children[edge.caller].append(edge)
        self._events: dict[str, list[str]] = defaultdict(list)
        for step in flow.raises:
            verb = "raises" if step.origin else "passes on"
            self._events[step.function].append(f"{verb} {step.exception}")
        for handling in flow.handled:
            self._events[handling.function].append(f"handles {handling.exception}")

    def roots(self) -> tuple[TraceNode, ...]:
        expanded: set[str] = set()
        return tuple(self._node(edge, expanded=expanded, path=frozenset()) for edge in self._children[None])

    def _node(self, edge: FlowEdge, *, expanded: set[str], path: frozenset[str]) -> TraceNode:
        name = edge.callee
        kind = LinkKind.ENTRY if edge.caller is None else LinkKind.CALL
        if edge in self._sent:
            return TraceNode(name=name, kind=LinkKind.REQUEST, via=edge.via, count=edge.count)
        events = tuple(self._events.get(name, ()))
        if name in path or name in expanded:
            return TraceNode(name=name, kind=kind, via=edge.via, count=edge.count, detail=events, repeat=True)
        expanded.add(name)
        children = tuple(
            self._node(child, expanded=expanded, path=path | {name}) for child in self._children.get(name, ())
        )
        return TraceNode(name=name, kind=kind, via=edge.via, count=edge.count, detail=events, children=children)


class FlowCoverage(BaseModel):
    """What a flow took of the paths that the routes it entered may take."""

    model_config = FROZEN

    handlers: tuple[str, ...]
    reachable: frozenset[str]
    taken: frozenset[str]

    @property
    def missed(self) -> frozenset[str]:
        return self.reachable - self.taken


def flow_coverage(board: Board, flow: Flow) -> FlowCoverage:
    """What a flow took of what the routes it entered may reach where they run.

    A flow in the browser enters pages, and reaches the API by the requests it sent: it took a handler it asked,
    and what the handler runs is not its to take.
    """
    functions = flow.functions()
    handlers = tuple(sorted(name for name in functions if board.routes.of_handler(name)))
    trace = StaticTrace(board=board)
    reachable: frozenset[str] = frozenset().union(*(trace.within(handler) for handler in handlers))
    taken = functions | {edge.callee for edge in board.sent(flow)}
    return FlowCoverage(handlers=handlers, reachable=reachable, taken=reachable & taken)
