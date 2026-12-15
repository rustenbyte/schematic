from collections.abc import Callable, Hashable, Sequence
from enum import StrEnum

from pydantic import BaseModel

from schematic.scan import FROZEN
from schematic.sheets import Call, Level, Part, PartKind, Sheet, Sheets
from schematic.touched import MODULE_SCOPE, Touched


class Status(StrEnum):
    SAME = "same"
    ADDED = "added"
    REMOVED = "removed"
    CHANGED = "changed"


class PartChange(BaseModel):
    """How a part changed: its status, each method's status, and whether its docstring changed.

    `changes` counts what changed inside it: methods and docstring for a class or module, its own code where that
    changed and no method did, and every changed item of the folder's components for a folder's box. A method
    whose code changed is changed, as is the part that holds code that changed (`code`).
    """

    model_config = FROZEN

    status: Status
    methods: dict[str, Status]
    doc: bool
    changes: int
    code: bool = False


class SheetComparison(BaseModel):
    """One sheet drawn for both states at once: the parts and calls of either, each with its status.

    `loose` names the modules of the folder whose own code changed (what runs as each is loaded) where no part
    stands for that module at this level, only its classes: each counts as a change of the sheet. A sheet's changes
    are those inside it: a neighbour outside shows its own status, and counts on its own sheet.
    """

    model_config = FROZEN

    base: str
    head: str
    sheet: Sheet
    parts: tuple[PartChange, ...]
    calls: tuple[Status, ...]
    loose: tuple[str, ...] = ()

    def changes(self) -> int:
        inside = (change.status for part, change in zip(self.sheet.parts, self.parts, strict=True) if not part.outside)
        statuses = (*inside, *self.calls)
        return sum(1 for status in statuses if status is not Status.SAME) + len(self.loose)


class SheetChanges(BaseModel):
    model_config = FROZEN

    id: str
    title: str
    parent: str | None
    status: Status
    changes: int


class ComparisonIndex(BaseModel):
    model_config = FROZEN

    base: str
    head: str
    top: str
    sheets: tuple[SheetChanges, ...]


def status_of(base: object | None, head: object | None) -> Status:
    if base is None:
        return Status.ADDED
    if head is None:
        return Status.REMOVED
    return Status.SAME if base == head else Status.CHANGED


class Comparison:
    """The difference between two states of the code, sheet by sheet.

    With `touched`, the names whose code changed line by line (as git tells), a part that holds changed code is
    changed too, and so is each method whose code changed: without it, only what the structure changed counts.
    """

    def __init__(
        self, *, base: Sheets, head: Sheets, base_id: str, head_id: str, touched: Touched | None = None
    ) -> None:
        self._base = base
        self._head = head
        self._base_id = base_id
        self._head_id = head_id
        self._touched = touched
        self._sheets: dict[tuple[str, Level], SheetComparison] = {}

    def index(self) -> ComparisonIndex:
        """Every folder of either state, each after the one that holds it, with what changed in it as components."""
        top = self._head.top
        base_ids = {self._in_head(found) for found in self._base.ids}
        head_ids = set(self._head.ids)
        rows = []
        for sheet_id in sorted(base_ids | head_ids, key=lambda found: (found != top, found.split("."))):
            changes = self.sheet(sheet_id, Level.COMPONENT).changes()
            status = status_of(sheet_id if sheet_id in base_ids else None, sheet_id if sheet_id in head_ids else None)
            summary = self._head.summary(sheet_id) if sheet_id in head_ids else self._base.summary(sheet_id)
            rows.append(
                SheetChanges(
                    id=sheet_id,
                    title=summary.title,
                    parent=None if sheet_id == top or summary.parent is None else self._in_head(summary.parent),
                    status=Status.CHANGED if status is Status.SAME and changes else status,
                    changes=changes,
                )
            )
        return ComparisonIndex(base=self._base_id, head=self._head_id, top=top, sheets=tuple(rows))

    def sheet(self, sheet_id: str, level: Level) -> SheetComparison:
        found = self._sheets.get((sheet_id, level))
        if found is None:
            found = self._sheets[(sheet_id, level)] = self._compare(sheet_id, level)
        return found

    def _in_head(self, sheet_id: str) -> str:
        """The head's name for a sheet of the base: the same, but for the top sheet, should the packages differ."""
        return self._head.top if sheet_id == self._base.top else sheet_id

    def _compare(self, sheet_id: str, level: Level) -> SheetComparison:
        base = self._sheet(self._base, self._base.top if sheet_id == self._head.top else sheet_id, level)
        head = self._sheet(self._head, sheet_id, level)
        base_parts = {part.id: part for part in base.parts}
        head_parts = {part.id: part for part in head.parts}
        ids = sorted(
            base_parts.keys() | head_parts.keys(),
            key=lambda found: (
                (head_parts.get(found) or base_parts[found]).outside,
                (head_parts.get(found) or base_parts[found]).kind is PartKind.LIBRARY,
                found,
            ),
        )
        index = {part_id: position for position, part_id in enumerate(ids)}
        parts: list[Part] = []
        changes: list[PartChange] = []
        drawn = frozenset(part_id for part_id in ids if not (head_parts.get(part_id) or base_parts[part_id]).outside)
        for part_id in ids:
            shown = head_parts.get(part_id) or base_parts[part_id]
            part, change = self._part(shown, base_parts.get(part_id), head_parts.get(part_id), level, drawn)
            parts.append(part)
            changes.append(change)
        calls, call_statuses = merge(
            base.calls,
            head.calls,
            base.parts,
            head.parts,
            key=lambda c, p: (p[c.source].id, c.source_method, p[c.target].id, c.target_method),
            rebuild=lambda c, p: c.model_copy(
                update={"source": index[p[c.source].id], "target": index[p[c.target].id]}
            ),
            weight=lambda c: c.count,
        )
        return SheetComparison(
            base=self._base_id,
            head=self._head_id,
            sheet=head.model_copy(update={"parts": tuple(parts), "calls": calls}),
            parts=tuple(changes),
            calls=call_statuses,
            loose=self._loose(sheet_id, parts),
        )

    def _loose(self, sheet_id: str, parts: list[Part]) -> tuple[str, ...]:
        """The folder's own modules whose own code changed, where no part on the sheet stands for the module."""
        if self._touched is None:
            return ()
        drawn = {part.id for part in parts if not part.outside}
        suffix = f".{MODULE_SCOPE}"
        modules = {
            name.removesuffix(suffix) for name in self._touched.base | self._touched.head if name.endswith(suffix)
        }
        top = self._head.top
        return tuple(
            sorted(
                module
                for module in modules
                if module not in drawn
                and (
                    module == sheet_id
                    or module.rpartition(".")[0] == sheet_id
                    or (sheet_id == top and "." not in module)
                )
            )
        )

    def _sheet(self, sheets: Sheets, sheet_id: str, level: Level) -> Sheet:
        if sheet_id in sheets.ids:
            return sheets.sheet(sheet_id, level)
        return Sheet(id=sheet_id, title=sheet_id, level=level, parts=(), calls=())

    def _part(
        self, shown: Part, base: Part | None, head: Part | None, level: Level, drawn: frozenset[str] = frozenset()
    ) -> tuple[Part, PartChange]:
        status = status_of(
            (base.kind, base.role) if base is not None else None, (head.kind, head.role) if head is not None else None
        )
        base_methods = base.methods if base is not None else ()
        head_methods = head.methods if head is not None else ()
        methods = {
            method: status_of(method if method in base_methods else None, method if method in head_methods else None)
            for method in (*head_methods, *(m for m in base_methods if m not in head_methods))
        }
        if base is not None and head is not None:
            for method, found in methods.items():
                if found is Status.SAME and self._method_touched(base.id, head.id, method):
                    methods[method] = Status.CHANGED
        doc = base is not None and head is not None and self._base.doc_of(base.id) != self._head.doc_of(head.id)
        changes = sum(1 for method in methods.values() if method is not Status.SAME) + int(doc)
        # A part holds the code of what it stands for, a neighbour outside the sheet too: changed code changes it.
        own = base is not None and head is not None and self._own_touched(shown, level, tuple(methods), drawn)
        changes += int(own)
        code = own or any(
            found is Status.CHANGED and method in base_methods and method in head_methods
            for method, found in methods.items()
        )
        inside_folder = shown.kind is PartKind.PACKAGE and not shown.outside
        if inside_folder and status is not Status.ADDED and status is not Status.REMOVED:
            changes = self.sheet(shown.id, Level.COMPONENT).changes()
        if status is Status.CHANGED or (status is Status.SAME and changes):
            status = Status.CHANGED
        merged = shown.model_copy(update={"methods": tuple(methods)})
        return merged, PartChange(status=status, methods=methods, doc=doc, changes=changes, code=code)

    def _method_touched(self, base_id: str, head_id: str, method: str) -> bool:
        touched = self._touched
        if touched is None:
            return False
        return (
            self._base.function_of(base_id, method) in touched.base
            or self._head.function_of(head_id, method) in touched.head
        )

    def _own_touched(self, part: Part, level: Level, methods: tuple[str, ...], drawn: frozenset[str]) -> bool:
        """Whether code the part holds changed outside the methods it shows: one change more of the part.

        That is a class's own body (its fields) or a method it does not show, a module's own code (`<module>`), a
        function or a class it does not show, all of a module's file where it is drawn whole (Context and Container),
        and any code below a folder's box. A class drawn as a part of its own (`drawn`) counts for itself, not for
        its module.
        """
        touched = self._touched
        if touched is None or part.kind is PartKind.LIBRARY:
            return False
        names = touched.base | touched.head
        prefix = f"{part.id}."
        if part.kind is PartKind.PACKAGE:
            return any(name.startswith(prefix) for name in names)
        if part.kind is PartKind.MODULE and level in (Level.CONTEXT, Level.CONTAINER):
            return part.id in names
        shown = {self._head.function_of(part.id, method) for method in methods} | {
            self._base.function_of(part.id, method) for method in methods
        }
        under = {name for name in names if name.startswith(prefix) and name not in shown}
        if part.kind is PartKind.MODULE:
            parts = (self._head.classes | self._base.classes) & drawn
            under = {name for name in under if not any(name == c or name.startswith(f"{c}.") for c in parts)}
        return bool(under)


def merge[T: Call](
    base: Sequence[T],
    head: Sequence[T],
    base_parts: Sequence[Part],
    head_parts: Sequence[Part],
    *,
    key: Callable[[T, Sequence[Part]], Hashable],
    rebuild: Callable[[T, Sequence[Part]], T],
    weight: Callable[[T], int],
) -> tuple[tuple[T, ...], tuple[Status, ...]]:
    """Pair the items of two sheets by what they connect, and renumber them onto the merged parts."""
    before = {key(item, base_parts): item for item in base}
    after = {key(item, head_parts): item for item in head}
    items: list[T] = []
    statuses: list[Status] = []
    for found in sorted(before.keys() | after.keys(), key=repr):
        old, new = before.get(found), after.get(found)
        if new is not None:
            items.append(rebuild(new, head_parts))
        elif old is not None:
            items.append(rebuild(old, base_parts))
        statuses.append(status_of(weight(old) if old else None, weight(new) if new else None))
    return tuple(items), tuple(statuses)
