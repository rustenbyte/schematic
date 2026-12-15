import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from storefront import INSTALLED

from schematic.changes import Comparison, SheetChanges, SheetComparison, Status
from schematic.errors import TargetError
from schematic.revision import Repository, Revision
from schematic.scan import StaticScan
from schematic.sheets import Level
from schematic.states import States
from schematic.target import Package, Results, Target

RELEASE_TWO = {
    "src/shop/store.py": """
from datetime import UTC, datetime

from shop.errors import EmptyItemError
from shop.ports import Clock


class UtcClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


class AuditLog:
    def note(self, item: str) -> None:
        self.last = item


class MemoryOrders:
    \"\"\"Orders kept in memory, each with the time it was placed.\"\"\"

    def __init__(self, *, clock: Clock) -> None:
        self._clock = clock
        self._placed: list[tuple[str, datetime]] = []

    def place(self, item: str) -> int:
        if not item:
            raise EmptyItemError("an order needs an item")
        AuditLog().note(item)
        self._placed.append((item, self._clock.now()))
        return self._count()

    def _count(self) -> int:
        \"\"\"Count every order placed so far.\"\"\"
        return len(self._placed)
""",
}


def git(root: Path, *arguments: str, when: str = "2026-01-01T12:00:00+00:00") -> None:
    command = [
        shutil.which("git") or "git",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        *arguments,
    ]
    dates = {"GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}
    subprocess.run(command, cwd=root, check=True, capture_output=True, env={**os.environ, **dates})


@pytest.fixture(scope="session")
def repository(sample: Path, tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("repository")
    shutil.copytree(sample, root, dirs_exist_ok=True)
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-q", "-m", "Place orders")
    git(root, "tag", "v1")
    for name, text in RELEASE_TWO.items():
        (root / name).write_text(text.lstrip(), encoding="utf-8")
    app = root / "src/shop/app.py"
    app.write_text(app.read_text(encoding="utf-8").replace("SystemClock", "UtcClock"), encoding="utf-8")
    git(root, "commit", "-q", "-am", "Note each order", when="2026-02-01T12:00:00+00:00")
    git(root, "tag", "v2")
    return root


@pytest.fixture(scope="session")
def releases(repository: Path, tmp_path_factory: pytest.TempPathFactory) -> tuple[Results, Revision, Revision]:
    root = repository
    results = Results(directory=tmp_path_factory.mktemp("results"))
    target = Target(root=root, packages=(Package.python(root / "src" / "shop"),), interpreter=Path(sys.executable))
    named = Repository(root=root)
    one, two = named.resolve("v1"), named.resolve("v2")
    target.scan_revision(one, results=results)
    target.scan_revision(two, results=results)
    return results, one, two


@pytest.fixture(scope="session")
def comparison(releases: tuple[Results, Revision, Revision]) -> Comparison:
    results, one, two = releases
    states = States(results=results)
    return Comparison(base=states.sheets(one.sha), head=states.sheets(two.sha), base_id=one.sha, head_id=two.sha)


def statuses(found: SheetComparison) -> dict[str, list[tuple[str, Status]]]:
    parts = found.sheet.parts
    return {
        "parts": [(part.title, change.status) for part, change in zip(parts, found.parts, strict=True)],
        "calls": [
            (f"{parts[c.source].title}.{c.source_method} > {parts[c.target].title}.{c.target_method}", status)
            for c, status in zip(found.sheet.calls, found.calls, strict=True)
        ],
    }


def test_a_revision_is_named_by_its_tag(releases: tuple[Results, Revision, Revision]) -> None:
    _, one, two = releases
    assert (one.label, one.subject, two.label, two.subject) == ("v1", "Place orders", "v2", "Note each order")


def test_the_scanned_revisions_are_states_newest_first(releases: tuple[Results, Revision, Revision]) -> None:
    results, one, two = releases
    assert [state.label for state in States(results=results).index().states] == ["v2", "v1"]
    assert [revision.sha for revision in results.revisions()] == [two.sha, one.sha]


def test_a_sheet_shows_what_two_states_added_removed_and_changed(comparison: Comparison) -> None:
    assert statuses(comparison.sheet("shop", Level.COMPONENT)) == {
        "parts": [
            ("app", Status.SAME),
            ("errors", Status.SAME),
            ("Refusal", Status.SAME),
            ("receipts", Status.SAME),
            ("AuditLog", Status.ADDED),
            ("MemoryOrders", Status.CHANGED),
            ("SystemClock", Status.REMOVED),
            ("UtcClock", Status.ADDED),
            ("fastapi", Status.SAME),
            ("pydantic", Status.SAME),
            ("pydantic_core", Status.SAME),
        ],
        "calls": [
            ("app.<module> > fastapi.APIRouter", Status.SAME),
            ("app.<module> > fastapi.APIRouter.post", Status.SAME),
            ("app.<module> > fastapi.Depends", Status.SAME),
            ("app.<module> > fastapi.FastAPI", Status.SAME),
            ("app.<module> > fastapi.FastAPI.include_router", Status.SAME),
            ("app.add_health_routes > fastapi.APIRouter.get", Status.SAME),
            ("app.orders > MemoryOrders.new", Status.SAME),
            ("app.orders > SystemClock.new", Status.REMOVED),
            ("app.orders > UtcClock.new", Status.ADDED),
            ("app.place > MemoryOrders.place", Status.SAME),
            ("errors.refusal > Refusal.new", Status.SAME),
            ("receipts.receipt > pydantic.BaseModel.model_validate", Status.SAME),
            ("receipts.receipt > MemoryOrders.place", Status.SAME),
            ("receipts.receipt_json > pydantic_core.to_json", Status.SAME),
            ("MemoryOrders.place > AuditLog.new", Status.ADDED),
            ("MemoryOrders.place > AuditLog.note", Status.ADDED),
            ("MemoryOrders.place > SystemClock.now", Status.REMOVED),
            ("MemoryOrders.place > UtcClock.now", Status.ADDED),
        ],
    }


def test_a_part_whose_docstring_changed_is_changed(comparison: Comparison) -> None:
    found = comparison.sheet("shop", Level.COMPONENT)
    memory = next(
        change for part, change in zip(found.sheet.parts, found.parts, strict=True) if part.title == "MemoryOrders"
    )
    assert (memory.doc, memory.methods, memory.changes) == (True, {"new": Status.SAME, "place": Status.SAME}, 1)


def test_the_index_counts_the_changes_of_each_sheet(comparison: Comparison) -> None:
    assert comparison.index().sheets == (
        SheetChanges(id="shop", title="shop", parent=None, status=Status.CHANGED, changes=10),
    )


RELEASE_THREE = {
    "src/shop/store.py": ("from shop.ports import Clock\n", "from shop.ports import Clock\n\nLIMIT = 100\n"),
    "src/shop/receipts.py": ("    count: int\n", "    count: int = 0\n"),
}


@pytest.fixture(scope="session")
def third_release(repository: Path, releases: tuple[Results, Revision, Revision]) -> tuple[Results, Revision, Revision]:
    """A third release that changes code inside a method, a class's field and a module's own code, and no structure."""
    results, _, two = releases
    root = repository
    for name, (old, new) in RELEASE_THREE.items():
        path = root / name
        path.write_text(path.read_text(encoding="utf-8").replace(old, new, 1), encoding="utf-8")
    store = root / "src/shop/store.py"
    store.write_text(
        store.read_text(encoding="utf-8").replace('"an order needs an item"', '"an order needs an item to place"'),
        encoding="utf-8",
    )
    git(root, "commit", "-q", "-am", "Word the refusal", when="2026-03-01T12:00:00+00:00")
    git(root, "tag", "v3")
    target = Target(root=root, packages=(Package.python(root / "src" / "shop"),), interpreter=Path(sys.executable))
    three = Repository(root=root).resolve("v3")
    target.scan_revision(three, results=results)
    return results, two, three


def test_code_changed_inside_a_method_a_field_or_a_module_changes_what_holds_it(
    repository: Path, third_release: tuple[Results, Revision, Revision]
) -> None:
    results, two, three = third_release
    states = States(results=results, root=repository)
    comparison = Comparison(
        base=states.sheets(two.sha),
        head=states.sheets(three.sha),
        base_id=two.sha,
        head_id=three.sha,
        touched=states.touched(two.sha, three.sha),
    )
    found = comparison.sheet("shop", Level.COMPONENT)
    changed = {
        part.title: (change.methods, change.changes, change.code)
        for part, change in zip(found.sheet.parts, found.parts, strict=True)
        if change.status is not Status.SAME
    }
    # The receipt's field is the receipts module's: a shape of data is drawn in its module, not as a part.
    assert changed == {
        "MemoryOrders": ({"new": Status.SAME, "place": Status.CHANGED}, 1, True),
        "receipts": ({"receipt": Status.SAME, "receipt_json": Status.SAME}, 1, True),
    }
    assert set(found.calls) == {Status.SAME}
    # The store's own code changed (a constant), and no part stands for the store at this level: its classes do.
    assert found.loose == ("shop.store",)
    assert comparison.index().sheets == (
        SheetChanges(id="shop", title="shop", parent=None, status=Status.CHANGED, changes=3),
    )
    container = comparison.sheet("shop", Level.CONTAINER)
    assert {
        part.title
        for part, change in zip(container.sheet.parts, container.parts, strict=True)
        if change.status is Status.CHANGED
    } == {"store", "receipts"}


def test_without_the_project_only_the_structure_is_compared(third_release: tuple[Results, Revision, Revision]) -> None:
    results, two, three = third_release
    states = States(results=results)
    assert states.touched(two.sha, three.sha) is None
    comparison = Comparison(
        base=states.sheets(two.sha), head=states.sheets(three.sha), base_id=two.sha, head_id=three.sha
    )
    assert comparison.index().sheets == (
        SheetChanges(id="shop", title="shop", parent=None, status=Status.SAME, changes=0),
    )


def test_an_unknown_revision_is_refused(repository: Path) -> None:
    with pytest.raises(TargetError, match="no revision 'v9'"):
        Repository(root=repository).resolve("v9")


KEPT_ORDERS = """
  private keep(order: Order): Order {
    this.placed.update((placed) => [...placed, order]);
    this.note(order);
    return order;
  }

  /** Says what was placed, for whoever reads the console. */
  private note(order: Order): void {
    console.info(order.item);
  }
}
"""


@pytest.fixture(scope="session")
def storefront_repository(shopfront: Target, tmp_path_factory: pytest.TempPathFactory) -> Target:
    """A repository of the shop and its Angular application, at two releases."""
    root = tmp_path_factory.mktemp("storefront-repository")
    shutil.copytree(shopfront.root, root, dirs_exist_ok=True, ignore=shutil.ignore_patterns("node_modules"))
    (root / ".gitignore").write_text("node_modules\n", encoding="utf-8")
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-q", "-m", "Place orders in the browser")
    git(root, "tag", "v1")
    api = root / "web/src/app/orders/http-orders-api.ts"
    written = api.read_text(encoding="utf-8")
    kept = written[: written.index("  private keep(")] + KEPT_ORDERS.lstrip("\n")
    api.write_text(kept, encoding="utf-8")
    git(root, "commit", "-q", "-am", "Note each order", when="2026-02-01T12:00:00+00:00")
    git(root, "tag", "v2")
    (root / "web" / "node_modules").symlink_to(INSTALLED, target_is_directory=True)
    return Target(
        root=root,
        packages=tuple(
            Package(name=package.name, directory=root / source, language=package.language)
            for package, source in zip(shopfront.packages, shopfront.sources, strict=True)
        ),
        interpreter=shopfront.interpreter,
        node=shopfront.node,
    )


@pytest.fixture(scope="session")
def storefront_releases(
    storefront_repository: Target, tmp_path_factory: pytest.TempPathFactory
) -> tuple[Results, Revision, StaticScan, StaticScan]:
    """Where the two releases are kept, the first of them, and the scan of each."""
    target = storefront_repository
    results = Results(directory=tmp_path_factory.mktemp("results"))
    named = Repository(root=target.root)
    one, two = named.resolve("v1"), named.resolve("v2")
    return results, one, target.scan_revision(one, results=results), target.scan_revision(two, results=results)


def members_of(scan: StaticScan, fullname: str) -> list[str]:
    found = next(found for found in scan.classes if found.fullname == fullname)
    return [method.removeprefix(f"{fullname}.") for method in found.methods]


def test_a_revision_of_typescript_is_scanned_against_what_the_working_tree_has_installed(
    storefront_releases: tuple[Results, Revision, StaticScan, StaticScan],
) -> None:
    _, _, before, after = storefront_releases
    api = "storefront.app.orders.http-orders-api.HttpOrdersApi"
    assert members_of(before, api) == ["constructor", "placed", "place", "status", "read", "keep"]
    assert members_of(after, api) == ["constructor", "placed", "place", "status", "read", "keep", "note"]
    assert (before.type_errors, after.type_errors) == (0, 0)
    assert ("rxjs", "7.8.2") in {(library.name, library.version) for library in before.libraries}
    assert before.sources == ("src/shop", "web/src")


def test_code_changed_in_a_typescript_method_changes_it_and_each_sheet_down_to_it(
    storefront_repository: Target, storefront_releases: tuple[Results, Revision, StaticScan, StaticScan]
) -> None:
    results, one, _, _ = storefront_releases
    two = Repository(root=storefront_repository.root).resolve("v2")
    states = States(results=results, root=storefront_repository.root)
    comparison = Comparison(
        base=states.sheets(one.sha),
        head=states.sheets(two.sha),
        base_id=one.sha,
        head_id=two.sha,
        touched=states.touched(one.sha, two.sha),
    )
    # `note` is new and private, so not drawn: its lines are the class's own. Only the sheets down to the class
    # changed: the ones that show it only as a neighbour (the shop's, the basket's) did not.
    assert {sheet.id: sheet.status for sheet in comparison.index().sheets} == {
        "*": Status.CHANGED,
        "shop": Status.SAME,
        "storefront": Status.CHANGED,
        "storefront.app": Status.CHANGED,
        "storefront.app.basket": Status.SAME,
        "storefront.app.orders": Status.CHANGED,
    }
    # A neighbour holds the code it stands for: the basket's sheet shows the orders changed, but counts no change.
    basket = comparison.sheet("storefront.app.basket", Level.COMPONENT)
    assert {
        part.title: change.status
        for part, change in zip(basket.sheet.parts, basket.parts, strict=True)
        if change.status is not Status.SAME
    } == {"storefront.app.orders": Status.CHANGED}
    assert all(part.outside for part, change in zip(basket.sheet.parts, basket.parts, strict=True) if change.changes)
    found = comparison.sheet("storefront.app.orders", Level.COMPONENT)
    api = next(
        change for part, change in zip(found.sheet.parts, found.parts, strict=True) if part.title == "HttpOrdersApi"
    )
    assert (api.status, api.methods["keep"], api.methods["read"], api.changes) == (
        Status.CHANGED,
        Status.CHANGED,
        Status.SAME,
        2,
    )


def test_an_export_holds_the_settings_the_sources_are_built_with(
    storefront_releases: tuple[Results, Revision, StaticScan, StaticScan],
) -> None:
    results, one, _, _ = storefront_releases
    exported = results.export_dir(one)
    assert sorted(path.name for path in (exported / "web").iterdir()) == [
        "angular.json",
        "src",
        "tsconfig.app.json",
        "tsconfig.json",
    ]


def test_an_export_made_of_less_than_is_asked_now_is_made_again(
    storefront_repository: Target, storefront_releases: tuple[Results, Revision, StaticScan, StaticScan], tmp_path: Path
) -> None:
    target, one = storefront_repository, storefront_releases[1]
    results = Results(directory=tmp_path)
    stale = results.export_dir(one)
    shutil.copytree(target.root / "web" / "src", stale / "web" / "src")
    shutil.copytree(target.root / "src", stale / "src")
    assert target.scan_revision(one, results=results).type_errors == 0
    assert (stale / "web" / "angular.json").is_file()
