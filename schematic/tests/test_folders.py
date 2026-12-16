"""Sheets per folder: a project of several packages, one of them a namespace package with subfolders."""

import shutil
import sys
from pathlib import Path

import pytest

from schematic.board import Board
from schematic.changes import Comparison, Status
from schematic.errors import UnknownNameError
from schematic.recording import Recording
from schematic.routes import Routes
from schematic.scan import StaticScan
from schematic.sheets import (
    FOUND_MOST,
    ROOT,
    Call,
    Finding,
    FoundKind,
    FunctionRef,
    Level,
    PartKind,
    Sheets,
    SheetSummary,
    Unknown,
)
from schematic.target import Package, Target

LAYERS = {
    "pyproject.toml": """
[project]
name = "layers"
version = "0"

[tool.mypy]
mypy_path = ["src"]
explicit_package_bases = true

[tool.pytest.ini_options]
pythonpath = ["src"]
""",
    "src/api/__init__.py": "",
    "src/api/routes.py": """
from backend.controllers.orders import place_order


def post_order(item: str) -> int:
    return place_order(item)
""",
    "src/backend/vocabulary.py": """
def word(item: str) -> str:
    return item.strip()
""",
    "src/backend/controllers/__init__.py": "",
    "src/backend/controllers/orders.py": """
from backend.services.store import Store
from backend.vocabulary import word
from common.clock import now


def place_order(item: str) -> int:
    now()
    return Store().add(word(item))
""",
    "src/backend/services/__init__.py": '"""Where orders are kept."""\n',
    "src/backend/services/store.py": """
class Store:
    def __init__(self) -> None:
        self.items: list[str] = []

    def add(self, item: str) -> int:
        self.items.append(item)
        return len(self.items)
""",
    "src/common/__init__.py": "",
    "src/common/clock.py": """
import time


def now() -> float:
    return time.time()
""",
    "tests/test_layers.py": """
from api.routes import post_order


def test_an_order_is_posted() -> None:
    assert post_order(" tea ") == 1
""",
}


@pytest.fixture(scope="module")
def layers(tmp_path_factory: pytest.TempPathFactory) -> Target:
    root = tmp_path_factory.mktemp("layers")
    for name, text in LAYERS.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text.lstrip(), encoding="utf-8")
    return Target(
        root=root,
        packages=tuple(Package.python(root / "src" / name) for name in ("api", "backend", "common")),
        interpreter=Path(sys.executable),
    )


@pytest.fixture(scope="module")
def layered_scan(layers: Target) -> StaticScan:
    return layers.scan(output=layers.root / "results" / "scan.json")


@pytest.fixture(scope="module")
def sheets(layers: Target, layered_scan: StaticScan) -> Sheets:
    recording = layers.record(("-q", "tests"), output=layers.root / "results" / "recording.json")
    return Sheets(board=Board(scan=layered_scan, routes=Routes(scan=layered_scan)), recording=recording)


def test_several_packages_are_scanned_as_one_project(layered_scan: StaticScan) -> None:
    assert (layered_scan.project, layered_scan.packages) == ("layers", ("api", "backend", "common"))
    assert layered_scan.sources == ("src/api", "src/backend", "src/common")


def test_a_recording_covers_every_package(sheets: Sheets, layers: Target) -> None:
    recording = Recording.model_validate_json((layers.root / "results" / "recording.json").read_bytes())
    assert recording.packages == ("api", "backend", "common")
    assert {edge.callee for edge in recording.flows[0].edges} >= {"api.routes.post_order", "common.clock.now"}


def test_there_is_a_sheet_per_folder_each_after_the_folder_that_holds_it(sheets: Sheets) -> None:
    assert sheets.index().sheets == (
        SheetSummary(id=ROOT, title="layers", parent=None, files=9),
        SheetSummary(id="api", title="api", parent=ROOT, files=2, layer=1),
        SheetSummary(id="backend", title="backend", parent=ROOT, files=5, layer=2),
        SheetSummary(id="backend.controllers", title="controllers", parent="backend", files=2, layer=1),
        SheetSummary(id="backend.services", title="services", parent="backend", files=2, layer=2),
        SheetSummary(id="common", title="common", parent=ROOT, files=2, layer=3),
    )
    assert sheets.index().top == ROOT


def test_the_elements_inside_a_folder_stand_above_the_elements_their_code_names(sheets: Sheets) -> None:
    assert [(part.id, part.layer) for part in sheets.sheet(ROOT, Level.CONTAINER).parts] == [
        ("api", 1),
        ("backend", 2),
        ("common", 3),
    ]
    assert [(part.id, part.layer) for part in sheets.sheet("backend", Level.CONTAINER).parts] == [
        ("backend.controllers", 1),
        ("backend.services", 2),
        ("backend.vocabulary", 2),
        ("api", None),
        ("common", None),
    ]
    other_levels = (Level.CONTEXT, Level.COMPONENT)
    assert {part.layer for level in other_levels for part in sheets.sheet("backend", level).parts} == {None}


@pytest.mark.parametrize("level", list(Level))
def test_every_folder_is_drawn_alike_at_every_level(sheets: Sheets, level: Level) -> None:
    for sheet_id in sheets.ids:
        sheet = sheets.sheet(sheet_id, level)
        assert (sheet.id, sheet.level) == (sheet_id, level)
        assert any(not part.outside for part in sheet.parts)
        assert all(not (sheet.parts[c.source].outside and sheet.parts[c.target].outside) for c in sheet.calls)


def elements(sheets: Sheets, sheet_id: str, level: Level) -> list[tuple[str, PartKind, bool]]:
    return [(part.id, part.kind, part.outside) for part in sheets.sheet(sheet_id, level).parts]


def test_at_the_context_level_a_folder_is_one_box_among_the_folders_it_calls_or_is_called_by(sheets: Sheets) -> None:
    assert elements(sheets, "backend", Level.CONTEXT) == [
        ("backend", PartKind.PACKAGE, False),
        ("api", PartKind.PACKAGE, True),
        ("common", PartKind.PACKAGE, True),
    ]
    assert sheets.sheet("backend", Level.CONTEXT).calls == (
        Call(source=0, source_method="", target=2, target_method="", count=1, lines=()),
        Call(source=1, source_method="", target=0, target_method="", count=1, lines=()),
    )
    assert elements(sheets, ROOT, Level.CONTEXT) == [(ROOT, PartKind.PACKAGE, False)]


def test_at_the_container_level_a_folder_holds_its_subfolders_and_its_own_files(sheets: Sheets) -> None:
    assert elements(sheets, "backend", Level.CONTAINER) == [
        ("backend.controllers", PartKind.PACKAGE, False),
        ("backend.services", PartKind.PACKAGE, False),
        ("backend.vocabulary", PartKind.MODULE, False),
        ("api", PartKind.PACKAGE, True),
        ("common", PartKind.PACKAGE, True),
    ]
    assert sheets.sheet("backend", Level.CONTAINER).calls == (
        Call(source=0, source_method="", target=1, target_method="", count=2, lines=()),
        Call(source=0, source_method="", target=2, target_method="", count=1, lines=()),
        Call(source=0, source_method="", target=4, target_method="", count=1, lines=()),
        Call(source=3, source_method="", target=0, target_method="", count=1, lines=()),
    )
    assert [part.id for part in sheets.sheet(ROOT, Level.CONTAINER).parts] == ["api", "backend", "common"]


def test_at_the_component_level_a_folder_holds_the_parts_of_every_file_in_it_and_below(sheets: Sheets) -> None:
    assert [part.id for part in sheets.sheet(ROOT, Level.COMPONENT).parts] == [
        "api.routes",
        "backend.controllers.orders",
        "backend.services.store.Store",
        "backend.vocabulary",
        "common.clock",
    ]


def test_the_world_outside_a_folder_is_the_nearest_folder_or_file_out_there(sheets: Sheets) -> None:
    controllers = sheets.sheet("backend.controllers", Level.COMPONENT)
    assert [(part.id, part.kind, part.outside) for part in controllers.parts] == [
        ("backend.controllers.orders", PartKind.MODULE, False),
        ("api", PartKind.PACKAGE, True),
        ("backend.services", PartKind.PACKAGE, True),
        ("backend.vocabulary", PartKind.MODULE, True),
        ("common", PartKind.PACKAGE, True),
    ]
    assert controllers.calls == (
        Call(source=0, source_method="place_order", target=2, target_method="", count=2, lines=(8,)),
        Call(source=0, source_method="place_order", target=3, target_method="", count=1, lines=(8,)),
        Call(source=0, source_method="place_order", target=4, target_method="", count=1, lines=(7,)),
        Call(source=1, source_method="", target=0, target_method="place_order", count=1, lines=()),
    )


def test_a_flow_names_the_element_of_the_sheet_each_function_it_ran_stands_at(sheets: Sheets) -> None:
    flows = sheets.flows("backend.controllers", Level.COMPONENT)
    (flow,) = flows.flows
    ran = {flows.functions[callee] for _, callee, _ in flow.edges}
    assert ran == {
        FunctionRef(part="api", method=""),
        FunctionRef(part="backend.controllers.orders", method="place_order"),
        FunctionRef(part="backend.vocabulary", method=""),
        FunctionRef(part="common", method=""),
        FunctionRef(part="backend.services", method=""),
    }


def test_a_flow_runs_on_the_folders_it_reached_only(sheets: Sheets) -> None:
    assert len(sheets.flows("backend.services", Level.CONTAINER).flows) == 1
    assert len(sheets.flows(ROOT, Level.CONTEXT).flows) == 1


def test_a_box_has_the_details_of_its_folder(sheets: Sheets, layers: Target) -> None:
    services = sheets.detail("backend.services", folder=True)
    assert (services.kind, services.title, services.doc) == (PartKind.PACKAGE, "services", "Where orders are kept.")
    assert Path(services.path) == layers.root / "src" / "backend" / "services"
    assert Path(sheets.detail("backend").path) == layers.root / "src" / "backend"
    assert sheets.detail("backend.services").kind is PartKind.MODULE
    assert (sheets.detail(ROOT).title, Path(sheets.detail(ROOT).path)) == ("layers", layers.root / "src")


def test_a_file_is_no_sheet(sheets: Sheets) -> None:
    with pytest.raises(UnknownNameError, match=r"no sheet 'backend\.vocabulary'"):
        sheets.sheet("backend.vocabulary", Level.CONTAINER)
    with pytest.raises(UnknownNameError, match="no sheet ''"):
        sheets.sheet("", Level.CONTAINER)
    with pytest.raises(UnknownNameError, match=r"no folder 'backend\.vocabulary'"):
        sheets.detail("backend.vocabulary", folder=True)


def test_the_root_is_the_folder_that_holds_the_packages(sheets: Sheets, layers: Target) -> None:
    assert Path(sheets.index().root) == layers.root / "src"


def test_a_change_in_a_folder_shows_on_its_sheet_and_on_the_box_of_each_folder_above(
    layers: Target, sheets: Sheets, tmp_path: Path
) -> None:
    shutil.copytree(layers.root, tmp_path, dirs_exist_ok=True, ignore=shutil.ignore_patterns("results"))
    store = tmp_path / "src" / "backend" / "services" / "store.py"
    store.write_text(
        store.read_text(encoding="utf-8").replace(
            "        self.items.append(item)\n", "        Audit().note(item)\n        self.items.append(item)\n"
        )
        + "\n\nclass Audit:\n    def note(self, item: str) -> None:\n        self.last = item\n",
        encoding="utf-8",
    )
    changed = Target(
        root=tmp_path,
        packages=tuple(Package.python(tmp_path / "src" / name) for name in ("api", "backend", "common")),
        interpreter=Path(sys.executable),
    )
    scan = changed.scan(output=tmp_path / "results" / "scan.json")
    head = Sheets(board=Board(scan=scan, routes=Routes(scan=scan)), recording=None)
    index = Comparison(base=sheets, head=head, base_id="before", head_id="after").index()
    assert [(row.id, row.parent, row.status, row.changes) for row in index.sheets] == [
        (ROOT, None, Status.CHANGED, 3),
        ("api", ROOT, Status.SAME, 0),
        ("backend", ROOT, Status.CHANGED, 3),
        ("backend.controllers", "backend", Status.SAME, 0),
        ("backend.services", "backend", Status.CHANGED, 3),
        ("common", ROOT, Status.SAME, 0),
    ]


def pointed(sheets: Sheets, *names: str, sheet: str | None = None) -> tuple[str, Level, list[str]]:
    pointing = sheets.point(names, sheet=sheet)
    return pointing.sheet, pointing.level, [found.id for found in pointing.found]


def test_named_parts_are_shown_on_the_sheet_of_the_nearest_folder_that_holds_them_all(sheets: Sheets) -> None:
    assert pointed(sheets, "backend.vocabulary", "backend.controllers.orders") == (
        "backend",
        Level.CONTAINER,
        ["backend.vocabulary", "backend.controllers.orders"],
    )
    assert pointed(sheets, "backend.controllers.orders") == (
        "backend.controllers",
        Level.CONTAINER,
        ["backend.controllers.orders"],
    )
    assert pointed(sheets, "api.routes", "common.clock") == (ROOT, Level.CONTAINER, ["api.routes", "common.clock"])


def test_a_folder_is_shown_as_a_box_on_the_sheet_of_the_folder_above(sheets: Sheets) -> None:
    assert pointed(sheets, "backend.services") == ("backend", Level.CONTAINER, ["backend.services"])
    assert pointed(sheets, "api") == (ROOT, Level.CONTAINER, ["api"])
    assert pointed(sheets, ROOT) == (ROOT, Level.CONTAINER, [ROOT])


def test_a_class_or_function_is_shown_at_the_component_level_as_its_part(sheets: Sheets) -> None:
    assert pointed(sheets, "backend.services.store.Store.add") == (
        "backend.services",
        Level.COMPONENT,
        ["backend.services.store.Store"],
    )
    assert pointed(sheets, "place_order") == ("backend.controllers", Level.CONTAINER, ["backend.controllers.orders"])


def test_files_folders_and_unique_ends_name_their_elements(sheets: Sheets, layers: Target) -> None:
    store = sheets.point(["src/backend/services/store.py"]).found[0]
    assert (store.id, store.kind, store.title) == ("backend.services.store", PartKind.MODULE, "store")
    assert Path(store.path) == layers.root / "src" / "backend" / "services" / "store.py"
    assert pointed(sheets, str(layers.root / "src" / "common"), "./src/backend/controllers/") == (
        ROOT,
        Level.CONTAINER,
        ["common", "backend.controllers"],
    )
    assert pointed(sheets, "Store", "clock.now") == (
        ROOT,
        Level.COMPONENT,
        ["backend.services.store.Store", "common.clock"],
    )


def test_a_name_of_nothing_is_told_with_what_it_may_mean(sheets: Sheets) -> None:
    pointing = sheets.point(["vocab", "basket", "word", "library:basket"])
    assert pointing.unknown == (
        Unknown(name="vocab", candidates=("backend.vocabulary",)),
        Unknown(name="basket", candidates=()),
        Unknown(name="library:basket", candidates=()),
    )
    assert [found.id for found in pointing.found] == ["backend.vocabulary"]


def test_the_sheet_and_level_can_be_chosen(sheets: Sheets) -> None:
    pointing = sheets.point(["backend.vocabulary"], sheet=ROOT, level=Level.COMPONENT)
    assert (pointing.sheet, pointing.level) == (ROOT, Level.COMPONENT)
    with pytest.raises(UnknownNameError, match="no sheet 'basket'"):
        sheets.point(["backend"], sheet="basket")


def test_a_class_on_a_sheet_too_large_at_the_component_level_is_shown_by_its_file(
    sheets: Sheets, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("schematic.sheets.READABLE_PARTS", 2)
    assert pointed(sheets, "Store", "clock.now") == (
        ROOT,
        Level.CONTAINER,
        ["backend.services.store.Store", "common.clock"],
    )


def found(sheets: Sheets, query: str) -> list[tuple[str, FoundKind, str]]:
    return [(match.name, match.kind, match.id) for match in sheets.find(query).matches]


def test_a_part_of_a_name_finds_files_classes_and_functions_the_nearest_first(sheets: Sheets) -> None:
    assert found(sheets, "store") == [
        ("store.py", FoundKind.FILE, "backend.services.store"),
        ("Store", FoundKind.CLASS, "backend.services.store.Store"),
        ("Store.add", FoundKind.FUNCTION, "backend.services.store.Store"),
        ("Store.__init__", FoundKind.FUNCTION, "backend.services.store.Store"),
    ]
    assert found(sheets, "ORDER") == [
        ("orders.py", FoundKind.FILE, "backend.controllers.orders"),
        ("post_order", FoundKind.FUNCTION, "api.routes"),
        ("place_order", FoundKind.FUNCTION, "backend.controllers.orders"),
    ]


def test_a_folder_is_found_before_what_it_holds(sheets: Sheets) -> None:
    assert found(sheets, "serv") == [
        ("services", FoundKind.FOLDER, "backend.services"),
        ("store.py", FoundKind.FILE, "backend.services.store"),
        ("Store", FoundKind.CLASS, "backend.services.store.Store"),
        ("Store.add", FoundKind.FUNCTION, "backend.services.store.Store"),
        ("Store.__init__", FoundKind.FUNCTION, "backend.services.store.Store"),
    ]


def test_words_before_the_last_say_where_and_a_path_finds_its_file_with_what_it_holds(sheets: Sheets) -> None:
    assert found(sheets, "common now") == [("now", FoundKind.FUNCTION, "common.clock")]
    assert found(sheets, "backend now") == []
    assert found(sheets, "controllers\\orders.py") == [
        ("orders.py", FoundKind.FILE, "backend.controllers.orders"),
        ("place_order", FoundKind.FUNCTION, "backend.controllers.orders"),
    ]


def test_what_is_found_names_the_element_a_sheet_draws_for_it(sheets: Sheets, layers: Target) -> None:
    (add,) = sheets.find("Store.add").matches
    assert (add.id, add.kind) == ("backend.services.store.Store", FoundKind.FUNCTION)
    assert Path(add.path) == layers.root / "src" / "backend" / "services" / "store.py"
    everything = sheets.find("o", limit=FOUND_MOST).matches
    assert {match.kind for match in everything} == set(FoundKind)
    for match in everything:
        assert [pointed.id for pointed in sheets.point([match.id]).found] == [match.id]


def test_a_search_answers_as_many_as_asked_and_says_how_many_there_are(sheets: Sheets) -> None:
    finding = sheets.find("o", limit=2)
    assert (len(finding.matches), finding.total > 2) == (2, True)
    assert sheets.find("   ") == Finding(matches=(), total=0)
    assert sheets.find("basket") == Finding(matches=(), total=0)


def test_the_outline_is_the_folders_then_their_files_then_the_classes_in_each_file(sheets: Sheets) -> None:
    assert [(node.key, node.holder, node.name, node.kind) for node in sheets.outline().nodes] == [
        (ROOT, None, "layers", FoundKind.FOLDER),
        ("api", ROOT, "api", FoundKind.FOLDER),
        ("backend", ROOT, "backend", FoundKind.FOLDER),
        ("backend.controllers", "backend", "controllers", FoundKind.FOLDER),
        ("backend.services", "backend", "services", FoundKind.FOLDER),
        ("common", ROOT, "common", FoundKind.FOLDER),
        ("common.clock", "common", "clock.py", FoundKind.FILE),
        ("backend.controllers.orders", "backend.controllers", "orders.py", FoundKind.FILE),
        ("api.routes", "api", "routes.py", FoundKind.FILE),
        ("backend.services.store", "backend.services", "store.py", FoundKind.FILE),
        ("backend.vocabulary", "backend", "vocabulary.py", FoundKind.FILE),
        ("backend.services.store.Store", "backend.services.store", "Store", FoundKind.CLASS),
    ]


def test_a_node_of_the_outline_names_the_element_a_sheet_draws_for_it(sheets: Sheets) -> None:
    nodes = sheets.outline().nodes
    assert [node.id for node in nodes] == [node.key for node in nodes]
    for node in nodes:
        assert [pointed.id for pointed in sheets.point([node.id]).found] == [node.id]
