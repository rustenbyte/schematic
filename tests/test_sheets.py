import pytest

from schematic.board import Board
from schematic.errors import UnknownNameError
from schematic.recording import Recording
from schematic.scan import ClassKind, ParamKind, StaticScan
from schematic.sheets import (
    Call,
    Collaborator,
    DataType,
    Field,
    FunctionRef,
    Level,
    Member,
    Parameter,
    Part,
    PartDetail,
    PartKind,
    Role,
    Sheets,
    SheetSummary,
    Signature,
)


@pytest.fixture
def sheets(board: Board, recording: Recording) -> Sheets:
    return Sheets(board=board, recording=recording)


def store_path(scan: StaticScan) -> str:
    return next(module.path for module in scan.modules if module.name == "shop.store")


def elements(sheets: Sheets, level: Level) -> list[tuple[str, PartKind, bool]]:
    return [(part.title, part.kind, part.outside) for part in sheets.sheet("shop", level).parts]


def test_at_the_context_level_the_folder_is_one_box_among_the_libraries_it_calls(sheets: Sheets) -> None:
    assert elements(sheets, Level.CONTEXT) == [
        ("shop", PartKind.PACKAGE, False),
        ("fastapi", PartKind.LIBRARY, True),
    ]
    assert sheets.sheet("shop", Level.CONTEXT).calls == (
        Call(source=0, source_method="", target=1, target_method="", count=7, lines=()),
    )


def test_at_the_container_level_the_folder_holds_its_files_that_define_something(sheets: Sheets) -> None:
    assert elements(sheets, Level.CONTAINER) == [
        ("app", PartKind.MODULE, False),
        ("errors", PartKind.MODULE, False),
        ("ports", PartKind.MODULE, False),
        ("store", PartKind.MODULE, False),
        ("fastapi", PartKind.LIBRARY, True),
    ]
    assert sheets.sheet("shop", Level.CONTAINER).calls == (
        Call(source=0, source_method="", target=4, target_method="", count=7, lines=()),
        Call(source=0, source_method="", target=3, target_method="", count=3, lines=()),
    )


def test_at_the_component_level_the_folder_holds_the_parts_of_all_its_files(sheets: Sheets, scan: StaticScan) -> None:
    sheet = sheets.sheet("shop", Level.COMPONENT)
    assert [part.id for part in sheet.parts] == [
        "shop.app",
        "shop.errors",
        "shop.errors.Refusal",
        "shop.store.MemoryOrders",
        "shop.store.SystemClock",
        "library:fastapi",
    ]
    assert sheet.parts[3] == Part(
        id="shop.store.MemoryOrders",
        title="MemoryOrders",
        kind=PartKind.CLASS,
        role=Role.SERVICE,
        outside=False,
        file="store.py",
        path=store_path(scan),
        service="MemoryOrders",
        methods=("new", "place"),
    )


def test_a_component_call_is_a_wire_at_the_methods_it_joins(sheets: Sheets) -> None:
    assert sheets.sheet("shop", Level.COMPONENT).calls == (
        Call(source=0, source_method="<module>", target=5, target_method="", count=6, lines=()),
        Call(source=0, source_method="add_health_routes", target=5, target_method="", count=1, lines=()),
        Call(source=0, source_method="orders", target=3, target_method="new", count=1, lines=(10,)),
        Call(source=0, source_method="orders", target=4, target_method="new", count=1, lines=(10,)),
        Call(source=0, source_method="place", target=3, target_method="place", count=1, lines=(24,)),
        Call(source=1, source_method="refusal", target=2, target_method="new", count=1, lines=(26,)),
        Call(source=3, source_method="place", target=4, target_method="now", count=1, lines=(20,)),
    )


def test_the_code_level_has_the_components_the_page_shows_with_every_method(sheets: Sheets) -> None:
    code = sheets.sheet("shop", Level.CODE)
    assert code.level is Level.CODE
    assert (code.parts, code.calls) == (
        sheets.sheet("shop", Level.COMPONENT).parts,
        sheets.sheet("shop", Level.COMPONENT).calls,
    )


def test_the_index_of_one_package_without_folders_is_its_own_sheet(sheets: Sheets) -> None:
    assert sheets.index().sheets == (SheetSummary(id="shop", title="shop", parent=None, files=5),)
    assert sheets.index().top == "shop"


def test_a_flow_is_numbered_against_the_parts_of_the_sheet(sheets: Sheets) -> None:
    flows = sheets.flows("shop", Level.COMPONENT)
    first = next(path for path in flows.flows if path.name == "place an order")
    assert first.edges == ((-1, 0, 1), (-1, 1, 1), (1, 2, 1))
    assert [flows.functions[i] for i in (0, 1, 2)] == [
        FunctionRef(part="shop.store.MemoryOrders", method="new"),
        FunctionRef(part="shop.store.MemoryOrders", method="place"),
        FunctionRef(part="shop.store.MemoryOrders", method="_count"),
    ]


def test_a_flow_on_the_context_level_runs_through_the_folder_box(sheets: Sheets) -> None:
    flows = sheets.flows("shop", Level.CONTEXT)
    assert set(flows.functions) == {FunctionRef(part="shop", method="")}


def test_without_a_recording_a_sheet_has_no_flows(board: Board) -> None:
    assert Sheets(board=board, recording=None).flows("shop", Level.COMPONENT).flows == ()


def test_an_unknown_sheet_is_refused(sheets: Sheets) -> None:
    with pytest.raises(UnknownNameError, match="no sheet 'basket'"):
        sheets.sheet("basket", Level.CONTAINER)


def test_a_class_has_its_place_wiring_members_docstrings_and_raises(sheets: Sheets, scan: StaticScan) -> None:
    assert sheets.detail("shop.store.MemoryOrders") == PartDetail(
        id="shop.store.MemoryOrders",
        title="MemoryOrders",
        kind=PartKind.CLASS,
        role=Role.SERVICE,
        path=store_path(scan),
        line=12,
        doc=None,
        kinds=(),
        implements=("shop.ports.Orders",),
        built_with=(Collaborator(name="clock", type="shop.ports.Clock", parts=("shop.ports.Clock",)),),
        held_by=(),
        members=(
            Member(name="new", line=13, doc=None),
            Member(name="place", line=17, doc=None),
            Member(name="_count", line=23, doc="Count every order placed so far."),
        ),
        raises=("shop.errors.EmptyItemError",),
        types=(),
    )


def test_a_module_lists_its_own_functions_but_not_the_ones_nested_in_them(sheets: Sheets) -> None:
    members = sheets.detail("shop.app").members
    assert [member.name for member in members] == ["orders", "caller_name", "place", "add_health_routes"]
    assert members[3].doc == "Add a health route under `path`."


def test_an_unknown_part_is_refused(sheets: Sheets) -> None:
    with pytest.raises(UnknownNameError, match=r"no part 'shop\.store\.Basket'"):
        sheets.detail("shop.store.Basket")


def test_a_call_sends_its_parameters_and_returns_its_result_with_the_data_classes_in_them(sheets: Sheets) -> None:
    data = sheets.data(["shop.errors|refusal"])
    assert data.signatures == (
        Signature(
            function="shop.errors.refusal",
            parameters=(
                Parameter(name="item", kind=ParamKind.POSITIONAL, type="str", types=()),
                Parameter(name="reason", kind=ParamKind.POSITIONAL, type="str", types=()),
            ),
            returns="shop.errors.Refusal",
            return_types=("shop.errors.Refusal",),
            doc=None,
        ),
    )
    assert data.types == (
        DataType(
            id="shop.errors.Refusal",
            title="Refusal",
            kinds=(ClassKind.DATACLASS,),
            doc="What a refused order was, and why.",
            data=True,
            fields=(Field(name="item", type="str"), Field(name="reason", type="str")),
        ),
    )


def test_a_construction_sends_the_constructor_parameters_and_returns_the_part(sheets: Sheets) -> None:
    data = sheets.data(["shop.store.MemoryOrders|new"])
    clock = Parameter(name="clock", kind=ParamKind.KEYWORD, type="shop.ports.Clock", types=("shop.ports.Clock",))
    assert (data.signatures[0].parameters, data.signatures[0].returns) == ((clock,), "shop.store.MemoryOrders")
    assert [(found.id, found.data, [f.name for f in found.fields]) for found in data.types] == [
        ("shop.ports.Clock", False, []),
        ("shop.store.MemoryOrders", False, ["clock"]),
    ]


def test_a_construction_of_a_dataclass_takes_its_generated_constructor(sheets: Sheets) -> None:
    parameters = sheets.data(["shop.errors.Refusal|new"]).signatures[0].parameters
    assert [(p.name, p.type) for p in parameters] == [("item", "str"), ("reason", "str")]


def test_data_for_an_unknown_function_is_refused(sheets: Sheets) -> None:
    with pytest.raises(UnknownNameError, match=r"no method 'fill' on 'shop\.store\.MemoryOrders'"):
        sheets.data(["shop.store.MemoryOrders|fill"])
