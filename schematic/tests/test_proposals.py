"""A plan drawn on the sheets: what it adds, changes and removes, marked as a comparison marks it."""

from pathlib import Path

import pytest
from drawn import call, class_, function, module, scan, sheets_of

from schematic.api import read
from schematic.changes import SheetComparison, Status
from schematic.errors import SchematicError
from schematic.proposals import Addition, Asked, PlannedWire, plan, propose
from schematic.sheets import Level, PartKind, Sheets

# shop/app.py's main adds to the Store of shop/store.py; shop/billing/invoices.py's bill lists it.
SHOP = scan(
    packages=("shop",),
    modules=(
        module("shop", "/p/src/shop/__init__.py"),
        module("shop.app", "/p/src/shop/app.py"),
        module("shop.store", "/p/src/shop/store.py"),
        module("shop.billing", "/p/src/shop/billing/__init__.py"),
        module("shop.billing.invoices", "/p/src/shop/billing/invoices.py"),
    ),
    classes=(class_("shop.store", "Store", methods=("add", "all")),),
    functions=(
        function("shop.app", "main"),
        function("shop.store", "Store.add"),
        function("shop.store", "Store.all"),
        function("shop.billing.invoices", "bill"),
    ),
    calls=(call("shop.app.main", "shop.store.Store.add"), call("shop.billing.invoices.bill", "shop.store.Store.all")),
)


@pytest.fixture
def sheets() -> Sheets:
    return sheets_of(SHOP)


def drawn(sheets: Sheets, asked: Asked, *, sheet: str | None = None, level: Level | None = None) -> SheetComparison:
    planning = plan(sheets, asked, sheet=sheet, level=level)
    return propose(sheets, planning.sheet, planning.level, planning.proposal, state="working")


def statuses(found: SheetComparison) -> dict[str, Status]:
    return {part.id: change.status for part, change in zip(found.sheet.parts, found.parts, strict=True)}


def test_a_planned_file_is_drawn_added_in_its_folder_below_the_files_there(sheets: Sheets) -> None:
    planning = plan(sheets, Asked(added=(Addition(name="notes.py", into="shop/billing"),)))
    assert (planning.sheet, planning.level) == ("shop.billing", Level.CONTAINER)
    assert [(p.id, p.kind, p.holder, p.path) for p in planning.proposal.added] == [
        ("shop.billing.notes", PartKind.MODULE, "shop.billing", str(Path("/p/src/shop/billing/notes.py")))
    ]
    found = propose(sheets, planning.sheet, planning.level, planning.proposal, state="working")
    assert statuses(found) == {
        "shop.billing.invoices": Status.SAME,
        "shop.billing.notes": Status.ADDED,
        "shop.store": Status.SAME,
    }
    notes = next(part for part in found.sheet.parts if part.id == "shop.billing.notes")
    assert (notes.title, notes.file, notes.outside, notes.layer) == ("notes", "notes.py", False, 2)
    assert (found.base, found.head) == ("working", "proposal")


def test_a_planned_class_is_added_on_its_own_and_changes_the_file_that_holds_it(sheets: Sheets) -> None:
    asked = Asked(added=(Addition(name="Cache", into="shop/store.py"),))
    planning = plan(sheets, asked)
    assert (planning.sheet, planning.level) == ("shop", Level.COMPONENT)
    assert statuses(drawn(sheets, asked))["shop.store.Cache"] is Status.ADDED
    container = drawn(sheets, asked, level=Level.CONTAINER)
    assert statuses(container)["shop.store"] is Status.CHANGED
    assert container.parts[[p.id for p in container.sheet.parts].index("shop.store")].changes == 1


def test_a_function_planned_in_a_class_is_an_added_method_of_the_class(sheets: Sheets) -> None:
    found = drawn(sheets, Asked(added=(Addition(name="remove(text)", into="Store"),), changed=("Store.add",)))
    store = [p.id for p in found.sheet.parts].index("shop.store.Store")
    assert found.parts[store].status is Status.CHANGED
    assert found.sheet.parts[store].methods == ("add", "all", "remove")
    assert found.parts[store].methods == {"add": Status.CHANGED, "all": Status.SAME, "remove": Status.ADDED}


def test_a_removed_file_is_drawn_removed_and_so_is_its_call(sheets: Sheets) -> None:
    asked = Asked(
        removed=("shop/app.py",), wires=(PlannedWire(source="shop.app", target="Store", status=Status.REMOVED),)
    )
    found = drawn(sheets, asked)
    assert statuses(found)["shop.app"] is Status.REMOVED
    app = [p.id for p in found.sheet.parts].index("shop.app")
    assert [status for c, status in zip(found.sheet.calls, found.calls, strict=True) if c.source == app] == [
        Status.REMOVED
    ]
    assert len(found.sheet.calls) == len(sheets.sheet("shop", Level.COMPONENT).calls)


def test_a_planned_call_joins_planned_and_scanned_parts_on_the_sheet_that_holds_both(sheets: Sheets) -> None:
    asked = Asked(
        added=(Addition(name="notes.py", into="shop/billing"), Addition(name="Store.sorted", into="Store")),
        wires=(PlannedWire(source="notes.py", target="Store.sorted"),),
    )
    planning = plan(sheets, asked)
    assert (planning.sheet, planning.level) == ("shop", Level.COMPONENT)
    found = drawn(sheets, asked)
    index = {part.id: n for n, part in enumerate(found.sheet.parts)}
    added = [
        (c.source, c.source_method, c.target, c.target_method)
        for c, status in zip(found.sheet.calls, found.calls, strict=True)
        if status is Status.ADDED
    ]
    assert added == [(index["shop.billing.notes"], "", index["shop.store.Store"], "sorted")]
    # On the Container level the wire from billing to the store is there already: it is not drawn twice.
    container = drawn(sheets, asked, level=Level.CONTAINER)
    assert statuses(container)["shop.billing"] is Status.CHANGED
    assert Status.ADDED not in container.calls


def test_a_planned_part_out_of_the_folder_is_drawn_only_where_a_planned_call_reaches_it(sheets: Sheets) -> None:
    alone = Asked(added=(Addition(name="notes.py", into="shop/billing"), Addition(name="Cache", into="shop/store.py")))
    unreached = statuses(drawn(sheets, alone, sheet="shop.billing", level=Level.COMPONENT))
    assert ("shop.store.Cache" in unreached, unreached["shop.store"]) == (False, Status.SAME)
    called = alone.model_copy(update={"wires": (PlannedWire(source="notes.py", target="Cache"),)})
    found = drawn(sheets, called, sheet="shop.billing", level=Level.COMPONENT)
    # Out there a component is drawn as the file that holds it, which the sheet has already: that file changes.
    assert statuses(found) == {
        "shop.billing.invoices": Status.SAME,
        "shop.billing.notes": Status.ADDED,
        "shop.store": Status.CHANGED,
    }
    assert found.calls == (Status.SAME, Status.ADDED)
    # A planned call on a wire the sheet draws already is not drawn twice.
    again = alone.model_copy(update={"wires": (PlannedWire(source="shop.billing.invoices.bill", target="Cache"),)})
    assert drawn(sheets, again, sheet="shop.billing", level=Level.COMPONENT).calls == (Status.SAME,)


def test_a_name_that_names_nothing_is_told_with_what_it_may_mean(sheets: Sheets) -> None:
    planning = plan(sheets, Asked(added=(Addition(name="x.py", into="billin"),), changed=("Stor",)))
    assert planning.proposal.added == ()
    assert planning.proposal.changed == ()
    assert [(unknown.name, unknown.candidates) for unknown in planning.unknown] == [
        ("billin", ("shop.billing",)),
        ("Stor", ("shop.store", "shop.store.Store")),
    ]


def test_a_folder_planned_with_a_file_in_it_is_one_added_box(sheets: Sheets) -> None:
    asked = Asked(
        added=(Addition(name="plans/", into="shop"), Addition(name="draft.py", into="plans/")),
    )
    planning = plan(sheets, asked)
    assert [(p.id, p.kind) for p in planning.proposal.added] == [
        ("shop.plans", PartKind.PACKAGE),
        ("shop.plans.draft", PartKind.MODULE),
    ]
    assert planning.sheet == "shop"
    found = drawn(sheets, asked)
    assert statuses(found)["shop.plans"] is Status.ADDED
    assert "shop.plans.draft" not in statuses(found)


def test_a_proposal_that_is_no_proposal_is_refused() -> None:
    with pytest.raises(SchematicError, match="not a proposal"):
        read(Asked, {"proposal": ['{"added": [{"name": "x.py"}]}']})
    assert read(Asked, {}) == Asked()
