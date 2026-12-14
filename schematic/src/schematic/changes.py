from collections.abc import Callable, Hashable, Sequence
from enum import StrEnum

from pydantic import BaseModel

from schematic.scan import FROZEN
from schematic.sheets import Call, Level, Part, PartKind, Sheet, Sheets


class Status(StrEnum):
    SAME = "same"
    ADDED = "added"
    REMOVED = "removed"
    CHANGED = "changed"


class PartChange(BaseModel):
    """How a part changed: its status, each method's status, and whether its docstring changed.

    `changes` counts what changed inside it: methods and docstring for a class or module, and every changed item
    of the folder's components for a folder's box.
    """

    model_config = FROZEN

    status: Status
    methods: dict[str, Status]
    doc: bool
    changes: int


class SheetComparison(BaseModel):
    """One sheet drawn for both states at once: the parts and calls of either, each with its status."""

    model_config = FROZEN

    base: str
    head: str
    sheet: Sheet
    parts: tuple[PartChange, ...]
    calls: tuple[Status, ...]

    def changes(self) -> int:
        statuses = (*(part.status for part in self.parts), *self.calls)
        return sum(1 for status in statuses if status is not Status.SAME)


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
    """The difference between two states of the code, sheet by sheet."""

    def __init__(self, *, base: Sheets, head: Sheets, base_id: str, head_id: str) -> None:
        self._base = base
        self._head = head
        self._base_id = base_id
        self._head_id = head_id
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
        for part_id in ids:
            shown = head_parts.get(part_id) or base_parts[part_id]
            part, change = self._part(shown, base_parts.get(part_id), head_parts.get(part_id))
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
        )

    def _sheet(self, sheets: Sheets, sheet_id: str, level: Level) -> Sheet:
        if sheet_id in sheets.ids:
            return sheets.sheet(sheet_id, level)
        return Sheet(id=sheet_id, title=sheet_id, level=level, parts=(), calls=())

    def _part(self, shown: Part, base: Part | None, head: Part | None) -> tuple[Part, PartChange]:
        status = status_of(
            (base.kind, base.role) if base is not None else None, (head.kind, head.role) if head is not None else None
        )
        base_methods = base.methods if base is not None else ()
        head_methods = head.methods if head is not None else ()
        methods = {
            method: status_of(method if method in base_methods else None, method if method in head_methods else None)
            for method in (*head_methods, *(m for m in base_methods if m not in head_methods))
        }
        doc = base is not None and head is not None and self._base.doc_of(base.id) != self._head.doc_of(head.id)
        changes = sum(1 for method in methods.values() if method is not Status.SAME) + int(doc)
        inside_folder = shown.kind is PartKind.PACKAGE and not shown.outside
        if inside_folder and status is not Status.ADDED and status is not Status.REMOVED:
            changes = self.sheet(shown.id, Level.COMPONENT).changes()
        if status is Status.CHANGED or (status is Status.SAME and changes):
            status = Status.CHANGED
        merged = shown.model_copy(update={"methods": tuple(methods)})
        return merged, PartChange(status=status, methods=methods, doc=doc, changes=changes)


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
