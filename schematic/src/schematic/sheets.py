import os
import sys
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator, Sequence
from enum import StrEnum
from pathlib import Path
from typing import NamedTuple

from pydantic import BaseModel

from schematic.board import Board, LinkKind
from schematic.errors import UnknownNameError
from schematic.recording import Recording
from schematic.scan import FROZEN, CallKind, CallSite, ClassKind, ClassScan, ParamKind, StaticScan

VALUE_KINDS = frozenset(
    {
        ClassKind.PYDANTIC,
        ClassKind.ENUM,
        ClassKind.EXCEPTION,
        ClassKind.NAMEDTUPLE,
        ClassKind.PROTOCOL,
        ClassKind.INTERFACE,
        ClassKind.TRAIT,
        ClassKind.DATA,
    }
)
DATA_KINDS = frozenset(
    {
        ClassKind.PYDANTIC,
        ClassKind.DATACLASS,
        ClassKind.NAMEDTUPLE,
        ClassKind.ENUM,
        ClassKind.EXCEPTION,
        ClassKind.INTERFACE,
        ClassKind.DATA,
    }
)
# What a decorator of Angular makes of a class: the class is built on Angular, whatever its code calls.
ANGULAR_KINDS = frozenset(
    {ClassKind.COMPONENT, ClassKind.DIRECTIVE, ClassKind.PIPE, ClassKind.INJECTABLE, ClassKind.NGMODULE}
)
VIEW_KINDS = frozenset({ClassKind.COMPONENT, ClassKind.DIRECTIVE, ClassKind.PIPE})
SHAPELESS_KINDS = frozenset({ClassKind.ENUM, ClassKind.PROTOCOL, ClassKind.TRAIT})
MODULE_SCOPE = "<module>"
BUILD = "new"
# What a language is called, and the frameworks a sheet names after it: those whose routes and pages are read.
ANGULAR = "@angular/core"
FRAMEWORKS = {"fastapi": "FastAPI", ANGULAR: "Angular", "axum": "axum"}
ROOT = "*"
# The parts a sheet may draw at the Component level for a class named on it to be shown there rather than its file.
READABLE_PARTS = 40
LIBRARY = "library:"
SHARED = "Shared by services"
DIRECT = "Reached from outside only"


class Level(StrEnum):
    """The C4 levels a folder is drawn at.

    Context: the folder as one box among the folders, files and libraries it calls or is called by.
    Container: the folder's subfolders and own files inside its boundary, and that world outside it.
    Component: every class and module in the folder and below inside its boundary, and that world outside it.
    Code: the components with their methods; the server sends them as for Component, the page shows every row.
    """

    CONTEXT = "context"
    CONTAINER = "container"
    COMPONENT = "component"
    CODE = "code"


class PartKind(StrEnum):
    CLASS = "class"
    MODULE = "module"
    PACKAGE = "package"
    LIBRARY = "library"


class Role(StrEnum):
    """What a part is for on its sheet.

    A view is what a template is made of: an Angular component, directive or pipe. A service is a class handed out
    where another is built: one bound to a Protocol, or one the injector provides. Any other class is internal.
    """

    VIEW = "view"
    SERVICE = "service"
    INTERNAL = "internal"
    MODULE = "module"
    PACKAGE = "package"
    LIBRARY = "library"


class Part(BaseModel):
    """An element of a sheet: a folder, a file, a class with behaviour, a module of functions, or a library.

    `outside` marks an element out of the sheet's folder: the nearest folder or file out there that holds what a
    call reaches, or a library. `methods` are those that take part in a call, in the order of the source file; a
    folder, a file at the Container level and anything outside are boxes without them, but for a library, whose
    methods are its functions that the folder calls. `service` names the service whose calls alone reach the part,
    or says that several do. `owner` names the installed distribution, and its version, that provides a library.
    `layer` is the layer of an element inside the folder at the Container level (see `layered`), else None.
    """

    model_config = FROZEN

    id: str
    title: str
    kind: PartKind
    role: Role
    outside: bool
    file: str
    path: str
    service: str
    methods: tuple[str, ...]
    owner: str = ""
    layer: int | None = None
    technology: str = ""


class Collaborator(BaseModel):
    """A constructor parameter of a class, with the parts its type names."""

    model_config = FROZEN

    name: str
    type: str
    parts: tuple[str, ...]


class Member(BaseModel):
    model_config = FROZEN

    name: str
    line: int
    doc: str | None


class PartDetail(BaseModel):
    """What a sheet does not draw about one part: where it is, how it is built and held, all its members."""

    model_config = FROZEN

    id: str
    title: str
    kind: PartKind
    role: Role
    path: str
    line: int | None
    doc: str | None
    kinds: tuple[ClassKind, ...]
    implements: tuple[str, ...]
    built_with: tuple[Collaborator, ...]
    held_by: tuple[str, ...]
    members: tuple[Member, ...]
    raises: tuple[str, ...]
    types: tuple[str, ...]


class Call(BaseModel):
    """Calls from one method to another; `lines` are where they stand in the source part's file.

    `requests` are the routes the calls ask for over HTTP, where they are requests of an API and no calls within
    one program: the wire then runs into the handlers that answer them.
    """

    model_config = FROZEN

    source: int
    source_method: str
    target: int
    target_method: str
    count: int
    lines: tuple[int, ...]
    requests: tuple[str, ...] = ()


class Sheet(BaseModel):
    """One folder at one C4 level: its elements inside and the ones outside it, and the calls between them."""

    model_config = FROZEN

    id: str
    title: str
    level: Level
    parts: tuple[Part, ...]
    calls: tuple[Call, ...]


class SheetSummary(BaseModel):
    """A folder's sheet: `parent` is the sheet of the folder above, `files` counts the modules in and below it.

    `layer` is the folder's layer among the elements of the folder above, None for the top folder.
    """

    model_config = FROZEN

    id: str
    title: str
    parent: str | None
    files: int
    layer: int | None = None


class Layer(BaseModel):
    """One layer of the elements inside a folder, the top layer first.

    An element's code names only elements in lower layers, or elements of its own layer that name it back. A call
    through a Protocol counts for the Protocol, so the class bound to it at run time can stand higher.
    """

    model_config = FROZEN

    number: int
    elements: tuple[str, ...]


class SheetIndex(BaseModel):
    """The folders, `top` first, each after the folder that holds it and the subfolders of a folder by layer.

    `root` is where the top folder is on disk. `interface` is the kind of a class that others implement, which
    is what the language of the project calls one: `protocol`, or `trait`.
    """

    model_config = FROZEN

    project: str
    root: str
    top: str
    interface: str
    sheets: tuple[SheetSummary, ...]


class Pointed(BaseModel):
    """A name as it was asked, and the element of the sheets it names."""

    model_config = FROZEN

    name: str
    id: str
    title: str
    kind: PartKind
    path: str


class Unknown(BaseModel):
    """A name that names no element, and those it may have meant."""

    model_config = FROZEN

    name: str
    candidates: tuple[str, ...]


class Pointing(BaseModel):
    """Where named elements stand: the sheet of the nearest folder that holds them all, at a level that draws them.

    A folder is held by the folder above it, so a folder named alone is shown as a box on that folder's sheet. The
    level is Component where a class is named and the sheet stays readable there, as Container draws the file around
    the class; on a larger sheet the file stands for it.
    """

    model_config = FROZEN

    sheet: str
    level: Level
    found: tuple[Pointed, ...]
    unknown: tuple[Unknown, ...]


class FoundKind(StrEnum):
    """What a name that was searched for names."""

    FOLDER = "folder"
    FILE = "file"
    CLASS = "class"
    FUNCTION = "function"


class Match(BaseModel):
    """An element found by a part of its name.

    `id` is the element a sheet draws for it, which `Sheets.point` places: the folder, the file, the class; for a
    class of data its file, and for a function the class or file it belongs to. `name` is what was found, as the
    code writes it: a file with its extension, a method with its class.
    """

    model_config = FROZEN

    id: str
    name: str
    kind: FoundKind
    path: str


class Finding(BaseModel):
    """What a search found: the nearest matches first, and how many there are in all."""

    model_config = FROZEN

    matches: tuple[Match, ...]
    total: int


class OutlineNode(BaseModel):
    """A folder, a file that defines something, or a class, in the outline of the code.

    `key` names the node and `holder` the node that holds it: a folder is held by the folder above it (the top one
    by none), a file by its folder and a class by its file. `id` is the element a sheet draws for it, as a `Match`
    has it: a folder's own sheet goes by it, and a class of data is drawn by its file.
    """

    model_config = FROZEN

    key: str
    holder: str | None
    name: str
    kind: FoundKind
    id: str


class Outline(BaseModel):
    """The code as a tree: every folder, then the files of each, then the classes of each file."""

    model_config = FROZEN

    nodes: tuple[OutlineNode, ...]


class FunctionRef(BaseModel):
    """A function a flow ran: the part of the sheet it stands at, and its method there ("" for a box or no part)."""

    model_config = FROZEN

    part: str
    method: str


class Detour(BaseModel):
    """The calls a flow made from one function into one library function, which came back to that function.

    `caller` is in the function table. `seconds` is the time until they came back, None when no return was seen;
    `returns` are the types that came back, `raises` the exceptions that came out instead.
    """

    model_config = FROZEN

    caller: int
    library: str
    function: str
    count: int
    seconds: float | None
    returns: tuple[str, ...]
    raises: tuple[str, ...]


class FlowPath(BaseModel):
    """One recorded flow; `edges` are (caller, callee, count) into the function table, a caller of -1 is the test.

    `detours` are its calls into libraries from functions inside the sheet's folder.
    """

    model_config = FROZEN

    test: str
    name: str
    outcome: str
    edges: tuple[tuple[int, int, int], ...]
    raises: tuple[tuple[int, str, bool], ...]
    detours: tuple[Detour, ...] = ()


class SheetFlows(BaseModel):
    model_config = FROZEN

    functions: tuple[FunctionRef, ...]
    flows: tuple[FlowPath, ...]


class Field(BaseModel):
    model_config = FROZEN

    name: str
    type: str


class DataType(BaseModel):
    """A class of the packages that a call sends or returns.

    `data` marks a value class (a model, dataclass, named tuple, enum, exception or interface of fields), whose
    fields are listed and followed; a part or a Protocol is named without its insides.
    """

    model_config = FROZEN

    id: str
    title: str
    kinds: tuple[ClassKind, ...]
    doc: str | None
    data: bool
    fields: tuple[Field, ...]


class Parameter(BaseModel):
    """One parameter of a call; `types` are the packages' classes its type names."""

    model_config = FROZEN

    name: str
    kind: ParamKind
    type: str
    types: tuple[str, ...]


class Signature(BaseModel):
    """What a call sends (its parameters) and what comes back (its return type)."""

    model_config = FROZEN

    function: str
    parameters: tuple[Parameter, ...]
    returns: str
    return_types: tuple[str, ...]
    doc: str | None


class CallData(BaseModel):
    model_config = FROZEN

    signatures: tuple[Signature, ...]
    types: tuple[DataType, ...]


class Step(NamedTuple):
    """Where a call of a function leads: a method of a part, from a line, and the route asked for when over HTTP."""

    part: str
    method: str
    line: int | None
    request: str | None = None


type Wiring = dict[tuple[str, str, str, str], list[tuple[int | None, str | None]]]


def behaves(found: ClassScan | None) -> bool:
    return found is not None and not (set(found.kinds) & VALUE_KINDS)


def slashed(path: str) -> str:
    """A path with `/` between its folders, as a person and git write one, where the platform writes `\\` (Windows)."""
    return path.replace("\\", "/") if os.sep == "\\" else path


def by_path(route: str) -> tuple[str, str]:
    """The order of routes on a wire: by their paths, then by their methods."""
    method, _, path = route.partition(" ")
    return path, method


def outer(name: str) -> str:
    return name.partition(".<locals>.")[0]


def library_of(target: str) -> str:
    return target.partition(".")[0]


def library_function(call: CallSite) -> str:
    """The name of a library function within its module, such as `BaseModel.model_validate`.

    Without the module the scan found for it, the name runs from the first part that names a class, else it is the
    last part.
    """
    if call.external is not None and call.target.startswith(f"{call.external.module}."):
        return call.target[len(call.external.module) + 1 :]
    parts = call.target.split(".")
    first = next((n for n, part in enumerate(parts) if n and part[:1].isupper()), len(parts) - 1)
    return ".".join(parts[first:])


def parent_of(name: str) -> str:
    return name.rpartition(".")[0]


def within(module: str, folder: str) -> bool:
    """Whether a module is the folder's own or is in it or below it; every module is in the folder above all ("")."""
    return not folder or module == folder or module.startswith(f"{folder}.")


def child_of(folder: str, module: str) -> str:
    """The folder's own subfolder or file that holds a module below it."""
    rest = module[len(folder) + 1 :] if folder else module
    first = rest.partition(".")[0]
    return f"{folder}.{first}" if folder else first


class Place(NamedTuple):
    """Where a function stands on one folder's sheet at one level: at the element `id`, inside the folder or not.

    A `box` is drawn without methods. A name of no scanned package has no place.
    """

    inside: bool
    box: bool
    id: str


NOWHERE = Place(inside=False, box=False, id="")


class Findable(NamedTuple):
    """An element a search can find, with what a search reads of it, in lower case.

    `own` are its own names (a file's with and without its extension), `dotted` is its full name and `path` its file
    or folder below the root, with `/` between the folders.
    """

    match: Match
    own: tuple[str, ...]
    dotted: str
    path: str

    def nearness(self, words: Sequence[str]) -> int | None:
        """How near the element is to what was asked, 0 the nearest; None when a word is in none of its names.

        The last word is what is looked for; the words before it only say where.
        """
        if not all(word in self.dotted or word in self.path for word in words):
            return None
        asked = words[-1]
        if asked in self.own or f".{self.dotted}".endswith(f".{asked}") or f"/{self.path}".endswith(f"/{asked}"):
            return 0
        if any(own.startswith(asked) for own in self.own):
            return 1
        return 2 if any(asked in own for own in self.own) else 3


# The order of what is found equally near, and how many matches a search answers at most.
FOUND_ORDER = (FoundKind.FOLDER, FoundKind.FILE, FoundKind.CLASS, FoundKind.FUNCTION)
FOUND_MOST = 200


class Sheets:
    """The drawings of the scanned packages: every folder, from the one that holds them all down, at every C4 level.

    Each folder is drawn alike: the elements of the level inside its boundary, and outside it the nearest folder or
    file out there that its calls reach or come from, and the libraries it calls.
    """

    def __init__(self, *, board: Board, recording: Recording | None) -> None:
        self._board = board
        self._recording = recording
        scan = board.scan
        self._classes = {found.fullname: found for found in scan.classes}
        self._modules = {module.name: Path(module.path).name for module in scan.modules}
        self._paths = {module.name: module.path for module in scan.modules}
        self._docs = {module.name: module.doc for module in scan.modules}
        self._lines = {function.fullname: function.line for function in scan.functions}
        self._functions = {function.fullname: function for function in scan.functions}
        self._module_of: dict[str, str] = {}
        self._defining = frozenset(found.module for found in scan.functions) | {found.module for found in scan.classes}
        self._callers = (*(function.fullname for function in scan.functions), *sorted(self._modules))
        self._targets = {caller: tuple(self._resolve(caller)) for caller in self._callers}
        self._outbound: dict[str, list[CallSite]] = defaultdict(list)
        for call in scan.calls:
            if call.kind in (CallKind.VALUE, CallKind.UNRESOLVED) or board.internal(call.target):
                continue
            # The scan marks a call into a library, whatever its name: an npm package can be named as a module of
            # Python's standard library is. A scan written before it marked them tells a library by that name.
            standard = self._board.conventions(call.caller).standard_library
            if call.external is not None or library_of(call.target) not in standard:
                self._outbound[call.caller].append(call)
        self._owners = {found.name: f"{found.distribution} {found.version}" for found in scan.libraries}
        # The frameworks the code of each module calls, and what each element is made with, once it is asked.
        self._built_on: dict[str, set[str]] = defaultdict(set)
        for caller, calls in self._outbound.items():
            self._built_on[self.module_of(outer(caller))].update(
                FRAMEWORKS[library] for call in calls if (library := library_of(call.target)) in FRAMEWORKS
            )
        for found in scan.classes:
            if ANGULAR_KINDS.intersection(found.kinds):
                self._built_on[found.module].add(FRAMEWORKS[ANGULAR])
        self._technologies: dict[str, str] = {}
        self._top = "" if len(board.packages) > 1 else board.packages[0]
        self._folders, self._children, self._files, self._folder_paths = self._tree()
        # Which module's code names which other module, as the layers are made of.
        self._names = frozenset(
            (self.module_of(outer(caller)), self.module_of(outer(named)))
            for caller in self._callers
            for named in self._named(caller)
        )
        self._layers: dict[str, dict[str, int]] = {}
        self._order = tuple(self._ordered(self._top))
        self._sheets: dict[tuple[str, Level], Sheet] = {}
        self._findables: tuple[Findable, ...] | None = None

    @property
    def top(self) -> str:
        return self._public(self._top)

    @property
    def scan(self) -> StaticScan:
        return self._board.scan

    @property
    def classes(self) -> frozenset[str]:
        """The full names of the classes: each is a part of its own at the Component and Code levels."""
        return frozenset(self._classes)

    def function_of(self, part: str, method: str) -> str:
        """The full name of a part's method as its function goes by: building is `new` here, `__init__` there."""
        builder = self._board.builder(part)
        return f"{part}.{builder}" if method == BUILD and builder else f"{part}.{method}"

    @property
    def ids(self) -> tuple[str, ...]:
        """Every folder's sheet, the top one first, each folder after the one that holds it."""
        return tuple(self._public(folder) for folder in self._order)

    def index(self) -> SheetIndex:
        return SheetIndex(
            project=self._title(self._top),
            root=self._root(),
            top=self.top,
            interface="/".join(dict.fromkeys(found.interface.lower() for found in self._board.languages)),
            sheets=tuple(self.summary(sheet_id) for sheet_id in self.ids),
        )

    def summary(self, sheet_id: str) -> SheetSummary:
        folder = self._folder(sheet_id)
        if folder == self._top:
            return SheetSummary(id=sheet_id, title=self._title(folder), parent=None, files=self._files[folder])
        above = parent_of(folder)
        return SheetSummary(
            id=sheet_id,
            title=self._title(folder),
            parent=self._public(above),
            files=self._files[folder],
            layer=self.layers(above).get(folder),
        )

    def layers(self, folder: str) -> dict[str, int]:
        """The layer of each element inside the folder at the Container level: its subfolders and own files.

        An element stands above every element its code calls, builds, raises or hands off, and elements that name
        each other share a layer; see `layered`.
        """
        found = self._layers.get(folder)
        if found is None:
            edges = {
                (self._container(folder, source), self._container(folder, target))
                for source, target in self._names
                if within(source, folder) and within(target, folder)
            }
            edges = {(source, target) for source, target in edges if source != target}
            ids = sorted(self._contained(folder) | {end for edge in edges for end in edge})
            found = self._layers[folder] = {
                element: layer.number for layer in layered(ids, edges) for element in layer.elements
            }
        return found

    def sheet(self, sheet_id: str, level: Level) -> Sheet:
        folder = self._folder(sheet_id)
        found = self._sheets.get((folder, level))
        if found is None:
            found = self._sheets[(folder, level)] = self._draw(folder, level)
        return found

    def flows(self, sheet_id: str, level: Level) -> SheetFlows:
        folder = self._folder(sheet_id)
        sheet = self.sheet(sheet_id, level)
        if self._recording is None:
            return SheetFlows(functions=(), flows=())
        table = FunctionTable(sheets=self, sheet=sheet, folder=folder)
        # A request a flow sent is a call into the handler that answers it: a flow in the browser reaches the API.
        edges = {flow.test: (*flow.ordered_edges(), *self._board.sent(flow)) for flow in self._recording.flows}
        paths = [
            FlowPath(
                test=flow.test,
                name=flow.name,
                outcome=flow.outcome,
                edges=tuple(
                    (table.ref(edge.caller) if edge.caller else -1, table.ref(edge.callee), edge.count)
                    for edge in edges[flow.test]
                ),
                raises=tuple((table.ref(step.function), step.exception, step.origin) for step in flow.raises),
                detours=tuple(
                    Detour(
                        caller=table.ref(call.caller),
                        library=call.library,
                        function=call.function,
                        count=call.count,
                        seconds=call.seconds,
                        returns=call.returns,
                        raises=call.raises,
                    )
                    for call in flow.library_calls
                    if call.library not in self._board.conventions(call.caller).standard_library
                    and self.place(folder, level, call.caller).inside
                ),
            )
            for flow in self._recording.flows
            if any(self.place(folder, level, edge.callee).inside for edge in edges[flow.test])
        ]
        return SheetFlows(functions=table.functions(), flows=tuple(paths))

    def doc_of(self, part_id: str) -> str | None:
        found = self._classes.get(part_id)
        if found is not None:
            return found.doc
        return self._docs.get(part_id)

    def detail(self, part_id: str, *, folder: bool = False) -> PartDetail:
        """A part's details; `folder` asks for a folder's box, as a package's own module shares its name."""
        if folder or part_id == ROOT or (part_id in self._folders and part_id not in self._modules):
            name = "" if part_id == ROOT else part_id
            if not part_id or name not in self._folders:
                raise UnknownNameError(f"no folder {part_id!r}")
            return PartDetail(
                id=part_id,
                title=self._title(name),
                kind=PartKind.PACKAGE,
                role=Role.PACKAGE,
                path=self._folder_paths[name],
                line=None,
                doc=self.doc_of(name) if name else None,
                kinds=(),
                implements=(),
                built_with=(),
                held_by=(),
                members=(),
                raises=(),
                types=(),
            )
        found = self._classes.get(part_id)
        if not behaves(found) and part_id not in self._modules:
            raise UnknownNameError(f"no part {part_id!r}")
        functions = sorted(
            (
                function
                for function in self._board.scan.functions
                if outer(function.fullname) == function.fullname and self.part_of(function.fullname) == part_id
            ),
            key=lambda function: function.line,
        )
        raises = sorted(
            {
                link.via
                for function in functions
                for link in self._board.links(function.fullname)
                if link.kind is LinkKind.RAISE and link.via is not None
            }
        )
        return PartDetail(
            id=part_id,
            title=self._name(part_id),
            kind=PartKind.CLASS if found is not None else PartKind.MODULE,
            role=self._role(part_id),
            path=self._paths[self.module_of(part_id)],
            line=found.line if found is not None else None,
            doc=self.doc_of(part_id),
            kinds=found.kinds if found is not None else (),
            implements=self._board.protocols_of(part_id),
            built_with=tuple(
                Collaborator(name=wire.name, type=wire.type, parts=wire.components)
                for wire in (self._board.wires(part_id) if found is not None else ())
            ),
            held_by=tuple(f"{holder.component}.{holder.wire.name}" for holder in self._board.holders(part_id)),
            members=tuple(
                Member(name=self.member(part_id, function.fullname), line=function.line, doc=function.doc)
                for function in functions
            ),
            raises=tuple(raises),
            types=tuple(c.fullname for c in self._board.scan.classes if c.module == part_id and not behaves(c)),
        )

    def point(self, names: Sequence[str], *, sheet: str | None = None, level: Level | None = None) -> Pointing:
        """Where the elements `names` name stand, on `sheet` when it is given.

        A name is an element's id, a function's (which names its class or module), a library's name, a file or
        folder path (whole, or relative to any folder above it), or a unique end of an id.
        """
        found: list[Pointed] = []
        unknown: list[Unknown] = []
        for name in dict.fromkeys(name.strip() for name in names if name.strip()):
            element = self._named_element(name)
            if isinstance(element, str):
                found.append(self._pointed(name, element))
            else:
                unknown.append(Unknown(name=name, candidates=element))
        if sheet is None:
            holders = [self._holder(pointed.id) for pointed in found if pointed.kind is not PartKind.LIBRARY]
            common = holders[0] if holders else self._top
            for holder in holders[1:]:
                while common != self._top and not within(holder, common):
                    common = parent_of(common)
            folder = common
        else:
            folder = self._folder(sheet)
        if level is None:
            classes = any(pointed.kind is PartKind.CLASS for pointed in found)
            readable = classes and len(self.sheet(self._public(folder), Level.COMPONENT).parts) <= READABLE_PARTS
            level = Level.COMPONENT if readable else Level.CONTAINER
        return Pointing(sheet=self._public(folder), level=level, found=tuple(found), unknown=tuple(unknown))

    def find(self, query: str, *, limit: int = FOUND_MOST) -> Finding:
        """The folders, files, classes and functions whose names hold every word of `query`, whatever their case.

        A word is looked for in an element's full name (`backend.services.store.Store.add`) and in its path below
        the root (`backend/services/store.py`). The nearest come first: a name that is the last word, then one that
        starts with it, then one that holds it, then the rest; among those as near, a folder before a file, a class
        and a function, and a short name before a long one.
        """
        words = query.replace("\\", "/").lower().split()
        findables = self._findable()
        found = sorted(
            (near, FOUND_ORDER.index(findable.match.kind), len(findable.dotted), findable.dotted, n)
            for n, findable in enumerate(findables)
            if words and (near := findable.nearness(words)) is not None
        )
        most = max(0, min(limit, FOUND_MOST))
        return Finding(matches=tuple(findables[n].match for *_, n in found[:most]), total=len(found))

    def outline(self) -> Outline:
        """The folders, the files in each that define something, and the classes in each file.

        The folders come first, each after the folder that holds it and the subfolders of a folder by layer, as the
        index has them; then the files, by their names; then the classes, each file's as the file writes them. A
        folder's own module is the folder, so it is no file here.
        """
        folders = (
            OutlineNode(
                key=self._public(folder),
                holder=None if folder == self._top else self._public(parent_of(folder)),
                name=self._title(folder),
                kind=FoundKind.FOLDER,
                id=self._public(folder),
            )
            for folder in self._order
        )
        modules = sorted(
            (module for module in self._defining if module in self._modules and module not in self._folders),
            key=lambda module: (self._modules[module].lower(), module),
        )
        files = (
            OutlineNode(
                key=module,
                holder=self._public(self._holder(module)),
                name=self._modules[module],
                kind=FoundKind.FILE,
                id=module,
            )
            for module in modules
        )
        listed = frozenset(modules)
        classes = (
            OutlineNode(
                key=found.fullname,
                holder=found.module,
                name=found.fullname[len(found.module) + 1 :],
                kind=FoundKind.CLASS,
                id=self.part_of(found.fullname),
            )
            for found in sorted(self._classes.values(), key=lambda found: (found.module, found.line, found.fullname))
            if found.module in listed
        )
        return Outline(nodes=(*folders, *files, *classes))

    def _findable(self) -> tuple[Findable, ...]:
        """What a search can find: the folders, the files that define something, the classes, and the functions
        that are not nested in another; each with the element a sheet draws for it."""
        if self._findables is None:
            root = slashed(self._root()).rstrip("/")

            def entry(element: str, name: str, kind: FoundKind, dotted: str, path: str, *own: str) -> Findable:
                below = slashed(path).removeprefix(f"{root}/")
                return Findable(
                    match=Match(id=element, name=name, kind=kind, path=path),
                    own=tuple(found.lower() for found in own or (name.rpartition(".")[2],)),
                    dotted=dotted.lower(),
                    path=below.lower(),
                )

            folders = (
                entry(folder, self._title(folder), FoundKind.FOLDER, folder, self._folder_paths[folder])
                for folder in sorted(self._folders)
                if folder
            )
            files = (
                entry(module, self._modules[module], FoundKind.FILE, module, self._paths[module], self._name(module))
                for module in sorted(self._defining)
                if module in self._modules and module not in self._folders
            )
            classes = (
                entry(self.part_of(name), name[len(module) + 1 :], FoundKind.CLASS, name, self._paths[module])
                for name in sorted(self._classes)
                if (module := self.module_of(name)) and name != module
            )
            functions = (
                entry(self.part_of(name), name[len(module) + 1 :], FoundKind.FUNCTION, name, self._paths[module])
                for name in sorted(self._functions)
                if outer(name) == name and (module := self.module_of(name)) and name != module
            )
            self._findables = (*folders, *files, *classes, *functions)
        return self._findables

    def _named_element(self, name: str) -> str | tuple[str, ...]:
        """The element a name names, or what it may have meant when it names none or several."""
        bare = name.removesuffix("()")
        if bare == ROOT or bare in self._folders:
            return ROOT if bare == ROOT else bare
        if bare in self._modules or bare in self._classes or bare in self._functions:
            return self.part_of(bare)
        library = bare.removeprefix(LIBRARY)
        if library in self._owners or any(library_of(call.target) == library for call in self._calls_out()):
            return f"{LIBRARY}{library}"
        relative = slashed(bare).removeprefix("./").rstrip("/")
        by_path = [
            element
            for element, path in (*self._paths.items(), *self._folder_paths.items())
            if element and (slashed(path) == relative or slashed(path).endswith(f"/{relative}"))
        ]
        ends = by_path or sorted(
            {
                self.part_of(element) if element not in self._folders else element
                for element in (*self._folders, *self._modules, *self._classes, *self._functions)
                if element.endswith(f".{bare}") or element == bare
            }
        )
        if len(set(ends)) == 1:
            return ends[0]
        if ends:
            return tuple(sorted(set(ends)))[:8]
        lower = bare.lower().rpartition(".")[2]
        return tuple(
            sorted(
                element
                for element in (*self._folders, *self._modules, *self._classes)
                if element and lower in element.lower().rpartition(".")[2]
            )
        )[:8]

    def _calls_out(self) -> Iterator[CallSite]:
        """Every call into a library that a sheet draws."""
        for calls in self._outbound.values():
            yield from calls

    def _pointed(self, name: str, element: str) -> Pointed:
        if element.startswith(LIBRARY):
            title = element.removeprefix(LIBRARY)
            return Pointed(name=name, id=element, title=title, kind=PartKind.LIBRARY, path="")
        folder = "" if element == ROOT else element
        if folder in self._folders:
            return Pointed(
                name=name, id=element, title=self._title(folder), kind=PartKind.PACKAGE, path=self._folder_paths[folder]
            )
        kind = PartKind.CLASS if element in self._classes else PartKind.MODULE
        path = self._paths[self.module_of(element)]
        return Pointed(name=name, id=element, title=self._name(element), kind=kind, path=path)

    def _holder(self, element: str) -> str:
        """The nearest folder that holds an element and is not the element itself, unless it is the top folder."""
        folder = "" if element == ROOT else element
        if folder == self._top:
            return folder
        # A folder's own module (its `__init__`) is the folder: what it defines is drawn inside the folder.
        holder = parent_of(folder) if folder in self._folders else self.module_of(folder)
        while holder != self._top and holder not in self._folders:
            holder = parent_of(holder)
        return holder

    def data(self, calls: Sequence[str]) -> CallData:
        """The data that calls move, each named `<part>|<method>`, with every class of the packages it is made of.

        A construction (`new`) sends the class's constructor parameters, also generated or inherited ones, and
        returns the class. A call into a library may name its caller too, `<part>|<function>|<part>|<method>`, as
        what it returns can depend on the caller: `model_validate` returns the model it is called on.
        """
        signatures = [self._signature(*call.split("|")) for call in calls]
        pending = [ref for signature in signatures for ref in self._sent(signature)]
        types: dict[str, DataType] = {}
        while pending:
            ref = pending.pop(0)
            if ref in types:
                continue
            found_class = self._classes[ref]
            data = bool(set(found_class.kinds) & DATA_KINDS)
            shapeless = bool(set(found_class.kinds) & SHAPELESS_KINDS)
            types[ref] = DataType(
                id=ref,
                title=ref.rpartition(".")[2],
                kinds=found_class.kinds,
                doc=found_class.doc,
                data=data,
                fields=() if shapeless else tuple(Field(name=p.name, type=p.type.text) for p in found_class.init),
            )
            if data and not shapeless:
                pending.extend(ref for p in found_class.init for ref in self._known(p.type.refs))
        return CallData(signatures=tuple(signatures), types=tuple(types.values()))

    def place(self, folder: str, level: Level, name: str) -> Place:
        """Where a function or part named `name` stands on the sheet of `folder` ("" for the folder above all)."""
        module = self.module_of(outer(name))
        if not module:
            return NOWHERE
        if within(module, folder):
            if level is Level.CONTEXT:
                return Place(inside=True, box=True, id=self._public(folder))
            if level is Level.CONTAINER:
                return Place(inside=True, box=True, id=module if module == folder else child_of(folder, module))
            return Place(inside=True, box=False, id=self.part_of(name))
        above = folder
        while above != self._top:
            above = parent_of(above)
            if within(module, above):
                # The own module of a folder above stands for itself: its folder holds the sheet's folder.
                return Place(inside=False, box=True, id=module if module == above else child_of(above, module))
        return NOWHERE

    def module_of(self, name: str) -> str:
        found = self._module_of.get(name)
        if found is None:
            found = name
            while found and found not in self._modules:
                found = found.rpartition(".")[0]
            self._module_of[name] = found
        return found

    def part_of(self, name: str) -> str:
        """The part a function belongs to; a part's own name, of a class or a module, is that part."""
        name = outer(name)
        if name in self._modules or behaves(self._classes.get(name)):
            return name
        owner = self._board.owner(name)
        return owner.fullname if owner is not None and behaves(owner) else self.module_of(name)

    def member(self, part: str, name: str) -> str:
        name = outer(name)
        if name == part:
            return MODULE_SCOPE
        label = name[len(part) + 1 :] if name.startswith(f"{part}.") else name.rpartition(".")[2]
        return BUILD if label == self._board.builder(part) else label

    def _resolve(self, caller: str) -> Iterator[Step]:
        for link in self._board.links(caller):
            if link.kind in (LinkKind.VALUE, LinkKind.TERMINAL):
                continue
            if link.kind in (LinkKind.CONSTRUCT, LinkKind.RAISE):
                built = self._classes.get(link.via or "")
                if built is not None and behaves(built):
                    yield Step(part=built.fullname, method=BUILD, line=link.line)
                continue
            part = self.part_of(link.target)
            request = link.via if link.kind is LinkKind.REQUEST else None
            yield Step(part=part, method=self.member(part, link.target), line=link.line, request=request)

    def _wiring(self, folder: str, level: Level) -> Wiring:
        """Every call with an end inside the folder, between the elements its ends stand at.

        Each call is told with its line, and with the route it asks for when it is a request over HTTP. A request
        goes from one program into another, so where the components are drawn, its end outside the folder stands as
        the component that sends it or the one that answers it, not as the folder that holds that.
        """
        calls: Wiring = defaultdict(list)
        places: dict[str, Place] = {}

        def place(name: str) -> Place:
            found = places.get(name)
            if found is None:
                found = places[name] = self.place(folder, level, name)
            return found

        for caller in self._callers:
            source = place(caller)
            if not source.id:
                continue
            source_method = "" if source.box else self.member(source.id, caller)
            if source.inside:
                for call in self._outbound.get(caller, ()):
                    library = f"{LIBRARY}{library_of(call.target)}"
                    calls[(source.id, source_method, library, library_function(call))].append(
                        (None if source.box else call.line, None)
                    )
            for step in self._targets[caller]:
                target = place(step.part)
                sender = source
                if step.request is not None and level in (Level.COMPONENT, Level.CODE):
                    sender = source if source.inside else Place(inside=False, box=True, id=self.part_of(caller))
                    target = target if target.inside or not target.id else Place(inside=False, box=True, id=step.part)
                if not target.id or sender.id == target.id or not (sender.inside or target.inside):
                    continue
                method = "" if target.box else step.method
                calls[(sender.id, "" if sender.box else source_method, target.id, method)].append(
                    (None if sender.box else step.line, step.request)
                )
        return calls

    def _draw(self, folder: str, level: Level) -> Sheet:
        calls = self._wiring(folder, level)
        methods: dict[str, set[str]] = {}
        if level is Level.CONTEXT:
            methods[self._public(folder)] = set()
        if level is Level.CONTAINER:
            methods.update({element: set() for element in self._contained(folder)})
        for source, source_method, target, target_method in calls:
            methods.setdefault(source, set()).add(source_method)
            methods.setdefault(target, set()).add(target_method)
        inside = sorted(found for found in methods if self._inside(folder, found))
        outside = sorted(
            (found for found in methods if not self._inside(folder, found)),
            key=lambda found: (found.startswith(LIBRARY), found),
        )
        ids = [*inside, *outside]
        index = {part: position for position, part in enumerate(ids)}
        services = self._services([part for part in inside if level in (Level.COMPONENT, Level.CODE)], calls)
        return Sheet(
            id=self._public(folder),
            title=self._title(folder),
            level=level,
            parts=tuple(self._element(folder, level, part, methods[part], services) for part in ids),
            calls=tuple(
                Call(
                    source=index[s],
                    source_method=sm,
                    target=index[t],
                    target_method=tm,
                    count=len(made),
                    lines=tuple(sorted({line for line, _ in made if line is not None})),
                    requests=tuple(sorted({request for _, request in made if request}, key=by_path)),
                )
                for (s, sm, t, tm), made in sorted(calls.items(), key=lambda item: (index[item[0][0]], item[0]))
            ),
        )

    def _inside(self, folder: str, element: str) -> bool:
        if element.startswith(LIBRARY):
            return False
        if element == self._public(folder):
            return True
        named = element in self._folders or element in self._modules
        return within(element if named else self.module_of(element), folder)

    def _element(
        self, folder: str, level: Level, element: str, methods: Iterable[str], services: dict[str, str]
    ) -> Part:
        """The part for an element of the folder's sheet at a level."""
        if element.startswith(LIBRARY):
            name = element.removeprefix(LIBRARY)
            return Part(
                id=element,
                title=name,
                kind=PartKind.LIBRARY,
                role=Role.LIBRARY,
                outside=True,
                file="",
                path="",
                service="",
                methods=tuple(sorted(methods)),
                owner=self._owners.get(name, ""),
            )
        inside = self._inside(folder, element)
        if element == self._public(folder) and level is Level.CONTEXT:
            return self._box(element, self._title(folder), PartKind.PACKAGE, outside=False)
        components = inside and level in (Level.COMPONENT, Level.CODE)
        drawn_whole = element in self._folders or self.place(folder, level, element).id == element
        if not inside and level in (Level.COMPONENT, Level.CODE) and not drawn_whole:
            # Out there, what is drawn is the folder or file that holds a part, but for the ends of a request.
            return self._component_outside(element)
        if not components:
            folder_box = element in self._folders and element != folder
            if not inside:
                title = element
            elif folder_box:
                title = element.rpartition(".")[2]
            else:
                # A folder's own file is titled as on disk too: `__init__`, or the name it shares with the folder.
                title = Path(self._paths[element]).stem
            return self._box(
                element,
                title,
                PartKind.PACKAGE if folder_box else PartKind.MODULE,
                outside=not inside,
                layer=self.layers(folder).get(element) if inside and level is Level.CONTAINER else None,
            )
        module = self.module_of(element)
        return Part(
            id=element,
            title=self._name(element),
            kind=PartKind.CLASS if element in self._classes else PartKind.MODULE,
            role=self._role(element),
            outside=False,
            file=self._modules[module],
            path=self._paths[module],
            service=services[element],
            methods=tuple(sorted(methods, key=lambda method: (self._line(element, method), method))),
            technology=self.technology(element),
        )

    def _component_outside(self, element: str) -> Part:
        """A component out of the sheet's folder, drawn whole: the one that sends a request in, or answers one.

        A class goes by its name, and a module by its name below its package, as `orders.handlers`: a request may
        go to the modules of one name in several folders.
        """
        module = self.module_of(element)
        title = self._name(element) if element in self._classes else element.partition(".")[2] or element
        return Part(
            id=element,
            title=title,
            kind=PartKind.CLASS if element in self._classes else PartKind.MODULE,
            role=self._role(element),
            outside=True,
            file=self._modules[module],
            path=self._paths[module],
            service="",
            methods=(),
            technology=self.technology(element),
        )

    def _box(self, element: str, title: str, kind: PartKind, *, outside: bool, layer: int | None = None) -> Part:
        """A folder or a file drawn whole, without methods."""
        name = "" if element == ROOT else element
        folder = kind is PartKind.PACKAGE
        return Part(
            id=element,
            title=title,
            kind=kind,
            role=Role.PACKAGE if folder else Role.MODULE,
            outside=outside,
            file="" if folder else self._modules[name],
            path=self._folder_paths[name] if folder else self._paths[name],
            service="",
            methods=(),
            layer=layer,
            technology=self.technology(element),
        )

    def technology(self, element: str) -> str:
        """What an element is made with: the languages of its files, then the frameworks their code calls.

        A folder is made with what the files in it and below it are, a class with what its file is:
        `TypeScript, Angular`.
        """
        found = self._technologies.get(element)
        if found is None:
            name = "" if element == ROOT else element
            folder = not name or name in self._folders
            modules = [module for module in self._modules if within(module, name)] if folder else [self.module_of(name)]
            languages = dict.fromkeys(self._board.conventions(module).name for module in modules)
            built_on = set().union(*(self._built_on.get(module, ()) for module in modules))
            frameworks = [framework for framework in FRAMEWORKS.values() if framework in built_on]
            found = self._technologies[element] = ", ".join((*languages, *frameworks))
        return found

    def _contained(self, folder: str) -> set[str]:
        """The folder's elements at the Container level: its subfolders, and its own files that define something."""
        own = (module for module in self._defining if module == folder or parent_of(module) == folder)
        return {
            *self._children.get(folder, ()),
            *(module for module in own if module not in self._folders or module == folder),
        }

    @staticmethod
    def _container(folder: str, module: str) -> str:
        """The element that stands for a module in or below the folder at the Container level."""
        return module if module == folder else child_of(folder, module)

    def _named(self, caller: str) -> Iterator[str]:
        """What the caller's code names in the packages: a dispatch names its Protocol method, not the bound class."""
        for link in self._board.links(caller):
            if link.kind in (LinkKind.VALUE, LinkKind.TERMINAL):
                continue
            named = link.via if link.kind in (LinkKind.DISPATCH, LinkKind.CONSTRUCT, LinkKind.RAISE) else link.target
            if named and self.module_of(outer(named)):
                yield named

    def _ordered(self, folder: str) -> Iterator[str]:
        """The folder and every folder below it, each after the folder that holds it, the subfolders by layer."""
        yield folder
        layers = self.layers(folder)
        for child in sorted(self._children.get(folder, ()), key=lambda name: (layers.get(name, sys.maxsize), name)):
            yield from self._ordered(child)

    def _tree(self) -> tuple[frozenset[str], dict[str, tuple[str, ...]], Counter[str], dict[str, str]]:
        """The folders from the one above all, the subfolders of each, the files each holds, and where each is."""
        folders: set[str] = {self._top}
        paths: dict[str, str] = {}
        depths: dict[str, int] = {}
        holders: set[str] = set()
        for module, path in self._paths.items():
            source = Path(path)
            names = module.split(".")
            depth = len(names) if source.stem in self._board.conventions(module).own_modules else len(names) - 1
            depths[module] = depth
            ancestors = (source.parent, *source.parent.parents)
            holders.add(str(ancestors[depth]))
            for level in range(1, depth + 1):
                folder = ".".join(names[:level])
                folders.add(folder)
                paths.setdefault(folder, str(ancestors[depth - level]))
        if self._top == "" and holders:
            # Packages can be in different folders: the folder above all is the nearest one that holds them all.
            paths[""] = os.path.commonpath(sorted(holders))
        files: Counter[str] = Counter()
        for module, depth in depths.items():
            names = module.split(".")
            for level in range(depth + 1):
                if (folder := ".".join(names[:level])) in folders:
                    files[folder] += 1
        children: dict[str, list[str]] = defaultdict(list)
        for folder in sorted(folders):
            if folder != self._top:
                children[parent_of(folder)].append(folder)
        return (
            frozenset(folders),
            {parent: tuple(found) for parent, found in children.items()},
            files,
            paths,
        )

    def _folder(self, sheet_id: str) -> str:
        folder = "" if sheet_id == ROOT else sheet_id
        if not sheet_id or folder not in self._folders:
            raise UnknownNameError(f"no sheet {sheet_id!r}")
        return folder

    @staticmethod
    def _public(folder: str) -> str:
        return folder or ROOT

    def _title(self, folder: str) -> str:
        if folder:
            return folder.rpartition(".")[2]
        return self._board.scan.project or ", ".join(self._board.packages)

    def _name(self, part: str) -> str:
        """What a part is titled: a file as it is named on disk, where its id may spell that otherwise."""
        path = self._paths.get(part)
        if path is not None and (stem := Path(path).stem) not in self._board.conventions(part).own_modules:
            return stem
        return part.rpartition(".")[2]

    def _role(self, part: str) -> Role:
        found = self._classes.get(part)
        if found is None:
            return Role.MODULE
        # A view first: a component that implements an interface of the packages is still what a template shows.
        if VIEW_KINDS.intersection(found.kinds):
            return Role.VIEW
        if ClassKind.INJECTABLE in found.kinds or self._board.protocols_of(part):
            return Role.SERVICE
        return Role.INTERNAL

    def _line(self, part: str, method: str) -> int:
        if method == MODULE_SCOPE:
            return 0
        builder = self._board.builder(part)
        name = f"{part}.{builder}" if method == BUILD and builder else f"{part}.{method}"
        return self._lines.get(name, sys.maxsize)

    def _signature(self, part: str, method: str = "", *caller: str) -> Signature:
        if part.startswith(LIBRARY):
            return self._library_signature(part.removeprefix(LIBRARY), method, caller)
        label = f"{part}.{method}"
        built = self._classes.get(part)
        # Where building is no method, a class may have a method named as a construction is: that one is asked for.
        written = self._board.builder(part) is None and self._board.method(part, method) is not None
        if method == BUILD and built is not None and not written:
            # A view is built by a template, which sets its inputs; what it is built with, the injector gives.
            sent = built.inputs if VIEW_KINDS.intersection(built.kinds) else built.init
            return Signature(
                function=label,
                parameters=tuple(
                    Parameter(name=p.name, kind=p.kind, type=p.type.text, types=self._known(p.type.refs)) for p in sent
                ),
                returns=part,
                return_types=(part,),
                doc=built.doc,
            )
        name = self._board.method(part, method) if built is not None else label
        found = self._functions.get(name or "")
        if found is None:
            raise UnknownNameError(f"no method {method!r} on {part!r}")
        return Signature(
            function=label,
            parameters=tuple(
                Parameter(name=p.name, kind=p.kind, type=p.type.text, types=self._known(p.type.refs))
                for p in found.params
            ),
            returns=found.returns.text,
            return_types=self._known(found.returns.refs),
            doc=found.doc,
        )

    def _library_signature(self, library: str, function: str, caller: Sequence[str]) -> Signature:
        """What calls into a library function send and return, from the caller that a part and method name, if any.

        The parameters are those of the first call the scan typed; the return is each type the calls return.
        """
        source, source_method = (*caller, "", "")[:2]
        sites = [
            call
            for name, found in self._outbound.items()
            if not source_method or (self.part_of(name) == source and self.member(source, name) == source_method)
            for call in found
            if library_of(call.target) == library and library_function(call) == function
        ]
        if not sites:
            raise UnknownNameError(f"no call to {function!r} in {library!r}")
        typed = [call.external for call in sites if call.external is not None]
        if not typed:
            return Signature(function=f"{library}.{function}", parameters=(), returns="", return_types=(), doc=None)
        return Signature(
            function=f"{typed[0].module}.{function}",
            parameters=tuple(
                Parameter(name=p.name, kind=p.kind, type=p.type.text, types=self._known(p.type.refs))
                for p in typed[0].params
            ),
            returns=" | ".join(dict.fromkeys(found.returns.text for found in typed)),
            return_types=self._known(ref for found in typed for ref in found.returns.refs),
            doc=None,
        )

    def _known(self, refs: Iterable[str]) -> tuple[str, ...]:
        return tuple(dict.fromkeys(ref for ref in refs if ref in self._classes))

    @staticmethod
    def _sent(signature: Signature) -> Iterator[str]:
        for parameter in signature.parameters:
            yield from parameter.types
        yield from signature.return_types

    def _root(self) -> str:
        """The folder that holds the top folder's packages: the parent of the top package's own directory."""
        return self._folder_paths[""] if self._top == "" else str(Path(self._folder_paths[self._top]).parent)

    def _services(self, ids: list[str], calls: Iterable[tuple[str, str, str, str]]) -> dict[str, str]:
        """Group each part under the one service that reaches it, or mark it as shared or reached directly."""
        onward: dict[str, set[str]] = defaultdict(set)
        for source, _, target, _ in calls:
            onward[source].add(target)
        services = [part for part in ids if self._role(part) is Role.SERVICE]
        reached_by: dict[str, set[str]] = defaultdict(set)
        for service in services:
            seen, pending = {service}, [service]
            while pending:
                for found in onward[pending.pop()] - seen:
                    seen.add(found)
                    pending.append(found)
            for found in seen - {service}:
                reached_by[found].add(service)
        groups = {}
        for part in ids:
            owners = reached_by.get(part, set())
            if part in services:
                groups[part] = part.rpartition(".")[2]
            elif len(owners) == 1:
                groups[part] = next(iter(owners)).rpartition(".")[2]
            else:
                groups[part] = SHARED if owners else DIRECT
        return groups


def layered(ids: list[str], edges: set[tuple[str, str]]) -> tuple[Layer, ...]:
    """Layer elements by what they name: one stands above those it names; elements naming each other share one."""
    group = {element: element for element in ids}
    reach = {element: reachable(element, edges) for element in ids}
    for element in ids:
        for other in ids:
            if other in reach[element] and element in reach[other]:
                group[other] = min(group[other], group[element])
    rank: dict[str, int] = {}

    def depth(element: str) -> int:
        key = group[element]
        if key not in rank:
            rank[key] = 0
            callers = {group[a] for a, b in edges if group[b] == key and group[a] != key}
            rank[key] = max((depth(caller) + 1 for caller in callers), default=0)
        return rank[key]

    levels: dict[int, list[str]] = defaultdict(list)
    for element in ids:
        levels[depth(element)].append(element)
    return tuple(
        Layer(number=number, elements=tuple(sorted(levels[level])))
        for number, level in enumerate(sorted(levels), start=1)
    )


def reachable(start: str, edges: set[tuple[str, str]]) -> set[str]:
    seen, pending = {start}, [start]
    while pending:
        current = pending.pop()
        for a, b in edges:
            if a == current and b not in seen:
                seen.add(b)
                pending.append(b)
    return seen


class FunctionTable:
    """Numbers the functions that flows ran, once each, as seen from one folder's sheet at its level."""

    def __init__(self, *, sheets: Sheets, sheet: Sheet, folder: str) -> None:
        self._sheets = sheets
        self._folder = folder
        self._level = sheet.level
        self._parts = {part.id for part in sheet.parts}
        self._refs: dict[str, int] = {}
        self._rows: list[FunctionRef] = []

    def ref(self, name: str) -> int:
        found = self._refs.get(name)
        if found is not None:
            return found
        place = self._sheets.place(self._folder, self._level, name)
        if place.id not in self._parts:
            row = FunctionRef(part="", method="")
        else:
            row = FunctionRef(part=place.id, method="" if place.box else self._sheets.member(place.id, name))
        self._refs[name] = len(self._rows)
        self._rows.append(row)
        return self._refs[name]

    def functions(self) -> tuple[FunctionRef, ...]:
        return tuple(self._rows)
