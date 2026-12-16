"""A plan drawn on the sheets: what it would add, change and remove, marked as a comparison of two states marks it.

Claude names what a plan touches (`Asked`); `plan` places the names on the scanned elements, and gives the planned
ones ids as a scan would (`Proposal`), with the sheet that holds them all. `propose` draws one sheet with the plan in
it, as a `SheetComparison` from the scanned state to the planned one: a planned part is added, a part named changed
or holding something planned is changed, a part named removed is removed, and so are the planned calls.
"""

import os
from collections import Counter
from pathlib import PurePosixPath
from typing import Literal

from pydantic import BaseModel

from schematic.changes import PartChange, SheetComparison, Status
from schematic.errors import UnknownNameError
from schematic.scan import FROZEN
from schematic.sheets import (
    LIBRARY,
    READABLE_PARTS,
    ROOT,
    Call,
    Level,
    Part,
    PartKind,
    Pointed,
    Role,
    Sheet,
    Sheets,
    Unknown,
    child_of,
    parent_of,
    slashed,
    within,
)

PROPOSED = "proposal"


class Addition(BaseModel):
    """Something a plan adds: `name` as it will be called (a file with its extension, a folder ending in `/`), `into`
    the folder, file or class that will hold it (a scanned name, or a name added before it). Without `kind` it is a
    folder or file in a folder, a class (capitalized) or function in a file, and a function in a class."""

    model_config = FROZEN

    name: str
    into: str
    kind: Literal["folder", "file", "class", "function"] | None = None


class PlannedWire(BaseModel):
    """A call a plan adds, changes or removes, between two names, scanned or added."""

    model_config = FROZEN

    source: str
    target: str
    status: Status = Status.ADDED


class Asked(BaseModel):
    """What a plan touches, as Claude names it."""

    model_config = FROZEN

    added: tuple[Addition, ...] = ()
    changed: tuple[str, ...] = ()
    removed: tuple[str, ...] = ()
    wires: tuple[PlannedWire, ...] = ()


class Planned(BaseModel):
    """A part the plan adds: a folder, a file or a class, held by the folder or file `holder`, scanned or planned."""

    model_config = FROZEN

    name: str
    id: str
    title: str
    kind: PartKind
    holder: str
    path: str


class PlannedMember(BaseModel):
    """A function the plan adds to, changes in or removes from a class or a file, scanned or planned."""

    model_config = FROZEN

    part: str
    name: str
    status: Status


class PlannedCall(BaseModel):
    """A call the plan adds, changes or removes, from one part's function to another's ("" where none is named)."""

    model_config = FROZEN

    source: str
    source_method: str
    target: str
    target_method: str
    status: Status


class Proposal(BaseModel):
    """A plan placed on the scanned elements: planned parts with their ids, and scanned ones by their ids."""

    model_config = FROZEN

    added: tuple[Planned, ...] = ()
    changed: tuple[str, ...] = ()
    removed: tuple[str, ...] = ()
    members: tuple[PlannedMember, ...] = ()
    calls: tuple[PlannedCall, ...] = ()


class Planning(BaseModel):
    """Where a plan is drawn: the sheet of the nearest folder that holds all it touches, at a level that shows it.

    `found` are the scanned elements it names, `unknown` the names that name none, with those they may have meant.
    """

    model_config = FROZEN

    sheet: str
    level: Level
    proposal: Proposal
    found: tuple[Pointed, ...]
    unknown: tuple[Unknown, ...]


ROLES = {PartKind.PACKAGE: Role.PACKAGE, PartKind.MODULE: Role.MODULE, PartKind.CLASS: Role.INTERNAL}
KINDS = {"folder": PartKind.PACKAGE, "file": PartKind.MODULE, "class": PartKind.CLASS}


def plan(sheets: Sheets, asked: Asked, *, sheet: str | None = None, level: Level | None = None) -> Planning:
    """The proposal `asked` names, placed on the sheets, and the sheet to draw it on."""
    return _Planner(sheets).plan(asked, sheet=sheet, level=level)


class _Planner:
    def __init__(self, sheets: Sheets) -> None:
        self._sheets = sheets
        self._folders = {"" if found == ROOT else found for found in sheets.ids}
        self._top = "" if sheets.top == ROOT else sheets.top
        # Every spelling of a planned part (its name, title, id) and of a planned function, to what it is.
        self._planned: dict[str, tuple[Planned | None, str, str]] = {}
        self._found: dict[str, Pointed] = {}
        self._unknown: dict[str, Unknown] = {}

    def plan(self, asked: Asked, *, sheet: str | None, level: Level | None) -> Planning:
        added: list[Planned] = []
        members: list[PlannedMember] = []
        for addition in asked.added:
            made = self._add(addition)
            if isinstance(made, Planned):
                added.append(made)
            elif made is not None:
                members.append(made)
        changed: list[str] = []
        removed: list[str] = []
        for names, status, into in ((asked.changed, Status.CHANGED, changed), (asked.removed, Status.REMOVED, removed)):
            for name in names:
                end = self._end(name)
                if end is None:
                    continue
                part, method = end
                if method:
                    members.append(PlannedMember(part=part, name=method, status=status))
                elif part not in into:
                    into.append(part)
        calls: list[PlannedCall] = []
        for wire in asked.wires:
            source, target = self._end(wire.source), self._end(wire.target)
            if source is not None and target is not None:
                calls.append(
                    PlannedCall(
                        source=source[0],
                        source_method=source[1],
                        target=target[0],
                        target_method=target[1],
                        status=wire.status,
                    )
                )
        proposal = Proposal(
            added=tuple(added),
            changed=tuple(changed),
            removed=tuple(removed),
            members=tuple(members),
            calls=tuple(calls),
        )
        if sheet is None:
            sheet = self._holding(proposal)
        if level is None:
            level = self._level(proposal, sheet)
        return Planning(
            sheet=sheet,
            level=level,
            proposal=proposal,
            found=tuple(self._found.values()),
            unknown=tuple(self._unknown.values()),
        )

    def _add(self, addition: Addition) -> Planned | PlannedMember | None:
        """The part or function an addition plans, in what holds it; None where that is no known name."""
        holder = self._holder(addition.into)
        if holder is None:
            return None
        holder_id, holder_kind, holder_path = holder
        name = addition.name.strip().partition("(")[0].strip()
        kind = addition.kind or self._kind(name, holder_kind)
        if kind == "function" or holder_kind is PartKind.CLASS:
            member = name.rpartition(".")[2]
            for spelling in (member, f"{holder_id}.{member}", f"{holder_id.rpartition('.')[2]}.{member}"):
                self._planned.setdefault(spelling, (None, holder_id, member))
            return PlannedMember(part=holder_id, name=member, status=Status.ADDED)
        bare = name.rstrip("/")
        if holder_kind is PartKind.PACKAGE:
            stem = bare if kind == "folder" else PurePosixPath(bare).stem
            folder = "" if holder_id == ROOT else holder_id
            planned_id = f"{folder}.{stem}" if folder else stem
            path = f"{holder_path}{os.sep}{bare.replace('/', os.sep)}" if holder_path else bare
        else:
            stem = bare
            planned_id = f"{holder_id}.{bare}"
            path = holder_path
        made = Planned(name=addition.name, id=planned_id, title=stem, kind=KINDS[kind], holder=holder_id, path=path)
        for spelling in (addition.name, bare, stem, planned_id):
            self._planned.setdefault(spelling, (made, planned_id, ""))
        return made

    @staticmethod
    def _kind(name: str, holder: PartKind) -> str:
        if holder is PartKind.PACKAGE:
            return "folder" if name.endswith("/") else "file"
        return "class" if name[:1].isupper() else "function"

    def _holder(self, name: str) -> tuple[str, PartKind, str] | None:
        """What a name for a holder names: a planned part, or a scanned folder, file or class."""
        planned = self._planned.get(name.strip())
        if planned is not None and planned[0] is not None:
            return planned[0].id, planned[0].kind, planned[0].path
        found = self._point(name)
        if found is None or found.kind is PartKind.LIBRARY:
            return None
        return found.id, found.kind, found.path

    def _end(self, name: str) -> tuple[str, str] | None:
        """A part and the function of it that a name names ("" for the part itself), planned or scanned."""
        planned = self._planned.get(name.strip()) or self._planned.get(name.strip().removesuffix("()"))
        if planned is not None:
            return planned[1], planned[2]
        found = self._point(name)
        if found is None:
            return None
        bare = name.strip().removesuffix("()")
        last = bare.rpartition(".")[2]
        own = (
            "/" in bare
            or found.kind not in (PartKind.CLASS, PartKind.MODULE)
            or last == found.id.rpartition(".")[2]
            or (found.path != "" and slashed(found.path).endswith(slashed(bare).removeprefix("./")))
        )
        return found.id, "" if own else last

    def _point(self, name: str) -> Pointed | None:
        pointing = self._sheets.point([name])
        for unknown in pointing.unknown:
            candidates = tuple(dict.fromkeys(unknown.candidates))  # a folder and its own file share a name
            self._unknown.setdefault(unknown.name, unknown.model_copy(update={"candidates": candidates}))
        if not pointing.found:
            return None
        found = pointing.found[0]
        self._found.setdefault(found.id, found)
        return found

    def _holding(self, proposal: Proposal) -> str:
        """The sheet of the nearest folder that holds everything the proposal touches."""
        folders = [self._home(planned.holder) for planned in proposal.added]
        scanned = [*proposal.changed, *proposal.removed, *(member.part for member in proposal.members)]
        scanned += [end for call in proposal.calls for end in (call.source, call.target)]
        planned_ids = {planned.id: planned for planned in proposal.added}
        for element in scanned:
            if element in planned_ids:
                folders.append(self._home(planned_ids[element].holder))
            elif not element.startswith(LIBRARY):
                folders.append(self._folder_of(element))
        common = folders[0] if folders else self._top
        for folder in folders[1:]:
            while common != self._top and not within(folder, common):
                common = parent_of(common)
        return common or ROOT

    def _home(self, holder: str) -> str:
        """The scanned folder a planned part is drawn in: its holder, or the folder that holds its holder."""
        element = "" if holder == ROOT else holder
        while element not in self._folders and element:
            element = parent_of(element)
        return element if within(element, self._top) else self._top

    def _folder_of(self, element: str) -> str:
        """The folder whose sheet draws a scanned element inside it: the folder above a folder, else the nearest."""
        sheet = self._sheets.point([element]).sheet
        return "" if sheet == ROOT else sheet

    def _level(self, proposal: Proposal, sheet: str) -> Level:
        classes = any(planned.kind is PartKind.CLASS for planned in proposal.added) or bool(proposal.members)
        classes = classes or any(
            found.kind is PartKind.CLASS
            for found in self._found.values()
            if found.id in (*proposal.changed, *proposal.removed)
        )
        if classes and len(self._sheets.sheet(sheet, Level.COMPONENT).parts) <= READABLE_PARTS:
            return Level.COMPONENT
        return Level.CONTAINER


def propose(sheets: Sheets, sheet_id: str, level: Level, proposal: Proposal, *, state: str) -> SheetComparison:
    """The sheet with the proposal drawn in, from the state `state` to the one the plan would make."""
    return _Drawing(sheets, sheet_id, level, proposal).draw(state)


class _Drawing:
    def __init__(self, sheets: Sheets, sheet_id: str, level: Level, proposal: Proposal) -> None:
        self._sheets = sheets
        self._sheet = sheets.sheet(sheet_id, level)
        self._level = level
        self._proposal = proposal
        self._folder = "" if self._sheet.id == ROOT else self._sheet.id
        self._top = "" if sheets.top == ROOT else sheets.top
        self._planned = {planned.id: planned for planned in proposal.added}
        self._parts: dict[str, Part] = {part.id: part for part in self._sheet.parts}
        self._statuses: dict[str, Status] = {}
        self._methods: dict[str, dict[str, Status]] = {}
        self._changes: Counter[str] = Counter()

    def draw(self, state: str) -> SheetComparison:
        ends = {end for call in self._proposal.calls for end in (call.source, call.target)}
        for planned in self._proposal.added:
            self._mark(planned.id, Status.ADDED, drawn_outside=planned.id in ends)
        for element in self._proposal.changed:
            self._mark(element, Status.CHANGED, drawn_outside=False)
        for element in self._proposal.removed:
            self._mark(element, Status.REMOVED, drawn_outside=False)
        for member in self._proposal.members:
            self._member(member)
        planned_calls: list[tuple[str, str, str, str, Status]] = []
        for call in self._proposal.calls:
            source = self._spot(call.source, outside=True)
            target = self._spot(call.target, outside=True)
            if source is None or target is None or source[0] == target[0]:
                continue
            for end, element in ((source, call.source), (target, call.target)):
                self._ensure(end[0], element, inside=end[1])
            planned_calls.append(
                (
                    source[0],
                    self._drawn_method(source[0], call.source_method),
                    target[0],
                    self._drawn_method(target[0], call.target_method),
                    call.status,
                )
            )
        return self._comparison(planned_calls, state)

    def _drawn_method(self, part: str, method: str) -> str:
        """The function a call is drawn from or to: none on a box, which is drawn without them."""
        found = self._parts[part]
        return method if method in found.methods or method in self._methods.get(part, {}) else ""

    def _spot(self, element: str, *, outside: bool) -> tuple[str, bool] | None:
        """The part of this sheet that stands for an element, and whether it is inside the folder; None for none."""
        if element.startswith(LIBRARY):
            return (element, False) if element in self._parts else None
        name = "" if element == ROOT else element
        if within(name, self._folder):
            inside = self._inside(element, name)
            return None if inside is None else (inside, True)
        return self._outside(name) if outside else None

    def _inside(self, element: str, name: str) -> str | None:
        """The part inside the folder that stands for an element in it, at this sheet's level."""
        if self._level is Level.CONTEXT:
            return self._sheet.id
        if self._level is Level.CONTAINER:
            return name if name == self._folder else child_of(self._folder, name)
        planned = self._planned.get(element)
        if planned is not None:
            return element if planned.kind is not PartKind.PACKAGE else None
        # A folder has no part of its own at the Component level: its classes and files stand there.
        return None if element in self._sheets.ids else self._sheets.part_of(element)

    def _outside(self, name: str) -> tuple[str, bool] | None:
        """The folder or file out of the sheet's folder that holds an element, as the sheet draws one out there."""
        above = self._folder
        while above != self._top:
            above = parent_of(above)
            if within(name, above):
                return (name if name == above else child_of(above, name)), False
        return None

    def _mark(self, element: str, status: Status, *, drawn_outside: bool) -> None:
        spot = self._spot(element, outside=drawn_outside)
        if spot is None:
            return
        part, inside = spot
        self._ensure(part, element, inside=inside)
        if part == element:
            self._statuses[part] = status
        else:
            self._holds(part)

    def _member(self, member: PlannedMember) -> None:
        spot = self._spot(member.part, outside=False)
        if spot is None:
            return
        part, inside = spot
        self._ensure(part, member.part, inside=inside)
        if part != member.part:
            self._holds(part)
            return
        self._methods.setdefault(part, {})[member.name] = member.status
        self._holds(part)

    def _holds(self, part: str) -> None:
        """A part holds something the plan touches: it is changed, unless the plan adds or removes it whole."""
        self._changes[part] += 1
        self._statuses.setdefault(part, Status.CHANGED)

    def _ensure(self, part: str, element: str, *, inside: bool) -> None:
        """Draws a part the sheet does not have: one the plan adds, or a scanned one no call of it reaches."""
        if part in self._parts:
            return
        planned = self._planned.get(part)
        if planned is not None:
            self._parts[part] = Part(
                id=part,
                title=planned.title,
                kind=planned.kind,
                role=ROLES[planned.kind],
                outside=not inside,
                file=PurePosixPath(slashed(planned.path)).name if planned.kind is PartKind.MODULE else "",
                path=planned.path,
                service="",
                methods=(),
            )
            return
        pointed = self._sheets.point([part]).found
        if not pointed:
            raise UnknownNameError(f"no element {part!r} to draw for {element!r}")
        found = pointed[0]
        self._parts[part] = Part(
            id=part,
            title=found.title,
            kind=found.kind,
            role=ROLES.get(found.kind, Role.LIBRARY),
            outside=not inside,
            file=PurePosixPath(slashed(found.path)).name if found.kind in (PartKind.MODULE, PartKind.CLASS) else "",
            path=found.path,
            service="",
            methods=(),
        )

    def _comparison(self, planned: list[tuple[str, str, str, str, Status]], state: str) -> SheetComparison:
        ids = sorted(
            self._parts,
            key=lambda found: (self._parts[found].outside, self._parts[found].kind is PartKind.LIBRARY, found),
        )
        index = {part: position for position, part in enumerate(ids)}
        calls: list[Call] = []
        statuses: list[Status] = []
        # A call the plan changes or removes marks the scanned calls on its wire; one it adds already there is not
        # drawn twice.
        undone = {(s, t): status for s, _, t, _, status in planned if status is not Status.ADDED}
        marked: set[tuple[str, str]] = set()
        scanned: set[tuple[str, str, str, str]] = set()
        for call in self._sheet.calls:
            source, target = self._sheet.parts[call.source].id, self._sheet.parts[call.target].id
            calls.append(call.model_copy(update={"source": index[source], "target": index[target]}))
            statuses.append(undone.get((source, target), Status.SAME))
            if (source, target) in undone:
                marked.add((source, target))
            scanned.add((source, call.source_method, target, call.target_method))
        for source, source_method, target, target_method, status in planned:
            if (source, target) in marked or (source, source_method, target, target_method) in scanned:
                continue
            calls.append(
                Call(
                    source=index[source],
                    source_method=source_method,
                    target=index[target],
                    target_method=target_method,
                    count=0,
                    lines=(),
                )
            )
            statuses.append(status)
        parts: list[Part] = []
        changes: list[PartChange] = []
        layers = self._layers(planned)
        for part_id in ids:
            part = self._parts[part_id]
            methods = dict.fromkeys(part.methods, Status.SAME)
            methods.update(self._methods.get(part_id, {}))
            layer = layers.get(part_id, part.layer)
            parts.append(part.model_copy(update={"methods": tuple(methods), "layer": layer}))
            changes.append(
                PartChange(
                    status=self._statuses.get(part_id, Status.SAME),
                    methods=methods,
                    doc=False,
                    changes=self._changes[part_id],
                )
            )
        sheet = Sheet(
            id=self._sheet.id, title=self._sheet.title, level=self._level, parts=tuple(parts), calls=tuple(calls)
        )
        return SheetComparison(base=state, head=PROPOSED, sheet=sheet, parts=tuple(changes), calls=tuple(statuses))

    def _layers(self, planned: list[tuple[str, str, str, str, Status]]) -> dict[str, int]:
        """A layer for each planned box inside the folder at the Container level: below what calls it, else above
        what it calls, else at the bottom."""
        if self._level is not Level.CONTAINER:
            return {}
        known = {part.id: part.layer for part in self._sheet.parts if part.layer is not None}
        bottom = max(known.values(), default=0) + 1
        found: dict[str, int] = {}
        for part_id, part in self._parts.items():
            if part_id in known or part.outside:
                continue
            callers = [known[s] for s, _, t, _, _ in planned if t == part_id and s in known]
            called = [known[t] for s, _, t, _, _ in planned if s == part_id and t in known]
            found[part_id] = max(callers) + 1 if callers else max(1, min(called) - 1) if called else bottom
        return found
