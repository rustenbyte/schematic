import sys
from pathlib import Path

from schematic.board import Board
from schematic.routes import FastApiRoutes
from schematic.scan import Argument, CallKind, Language, StaticScan
from schematic.sheets import Sheets
from schematic.target import Package, Target


def calls_from(scan: StaticScan, caller: str) -> set[tuple[CallKind, str]]:
    return {(call.kind, call.target) for call in scan.calls if call.caller == caller}


def test_a_method_call_resolves_to_the_method(scan: StaticScan) -> None:
    assert (CallKind.FUNCTION, "shop.store.MemoryOrders._count") in calls_from(scan, "shop.store.MemoryOrders.place")


def test_a_call_through_a_protocol_is_marked(scan: StaticScan) -> None:
    assert calls_from(scan, "shop.app.place") == {(CallKind.PROTOCOL, "shop.ports.Orders.place")}


def test_a_raised_construction_is_marked(scan: StaticScan) -> None:
    raised = {call.target for call in scan.calls if call.caller == "shop.store.MemoryOrders.place" and call.raised}
    assert raised == {"shop.errors.EmptyItemError"}


def test_a_nested_function_is_named_as_python_names_it(scan: StaticScan) -> None:
    assert "shop.app.add_health_routes.<locals>.health" in {function.fullname for function in scan.functions}


def test_a_call_keeps_the_strings_and_names_it_passes(scan: StaticScan) -> None:
    (call,) = (call for call in scan.calls if call.target == "shop.app.add_health_routes")
    assert call.arguments == (
        Argument(param="router", literal=None, ref="shop.app.router", from_param=None),
        Argument(param="path", literal="/status", ref=None, from_param=None),
    )


def test_a_protocol_is_bound_where_a_concrete_class_is_given_for_it(scan: StaticScan) -> None:
    bindings = {(binding.protocol, binding.implementation, binding.site) for binding in scan.bindings}
    assert {
        ("shop.ports.Orders", "shop.store.MemoryOrders", "shop.app.orders"),
        ("shop.ports.Clock", "shop.store.SystemClock", "shop.app.orders"),
    } <= bindings


def test_docstrings_are_kept_for_modules_classes_and_functions(scan: StaticScan) -> None:
    assert next(module.doc for module in scan.modules if module.name == "shop.errors") == "What the shop refuses to do."
    assert next(c.doc for c in scan.classes if c.fullname == "shop.errors.ShopError") == (
        "A refusal, with the reason in its message."
    )
    functions = {function.fullname: function.doc for function in scan.functions}
    assert functions["shop.store.MemoryOrders._count"] == "Count every order placed so far."
    assert functions["shop.store.MemoryOrders.place"] is None


def test_a_target_names_each_package_and_the_folder_it_is_in(target: Target, scan: StaticScan) -> None:
    (package,) = target.packages
    assert (package.name, package.language, target.sources) == ("shop", Language.PYTHON, ("src/shop",))
    assert scan.languages == (Language.PYTHON,)


def test_the_folders_of_one_language_are_told_from_those_of_another(scan: StaticScan) -> None:
    both = scan.model_copy(
        update={
            "packages": ("shop", "storefront"),
            "sources": ("src/shop", "web/src"),
            "languages": (Language.PYTHON, Language.TYPESCRIPT),
        }
    )
    assert both.sources_of(Language.PYTHON) == ("src/shop",)
    assert both.sources_of(Language.TYPESCRIPT) == ("web/src",)
    written_before = scan.model_copy(update={"sources": (), "languages": ()})
    assert written_before.sources_of(Language.PYTHON) == ("shop",)


NAMESPACE_SAMPLE = {
    "pyproject.toml": """
[project]
name = "ns"
version = "0"

[tool.mypy]
mypy_path = ["src"]
explicit_package_bases = true
""",
    "src/ns/vocabulary.py": """
def word() -> str:
    return "order"
""",
    "src/ns/services/__init__.py": "",
    "src/ns/services/store.py": """
from ns.vocabulary import word


def label() -> str:
    return word()
""",
}


def test_a_namespace_package_is_scanned(tmp_path: Path) -> None:
    for name, text in NAMESPACE_SAMPLE.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text.lstrip(), encoding="utf-8")
    target = Target(
        root=tmp_path, packages=(Package.python(tmp_path / "src" / "ns"),), interpreter=Path(sys.executable)
    )
    scan = target.scan(output=tmp_path / "results" / "scan.json")
    assert (scan.project, scan.packages, scan.sources) == ("ns", ("ns",), ("src/ns",))
    assert {function.fullname for function in scan.functions} == {"ns.vocabulary.word", "ns.services.store.label"}
    assert calls_from(scan, "ns.services.store.label") == {(CallKind.FUNCTION, "ns.vocabulary.word")}
    sheets = Sheets(board=Board(scan=scan, routes=FastApiRoutes(scan=scan)), recording=None)
    assert Path(sheets.index().root) == tmp_path / "src"


def test_a_call_into_a_library_keeps_its_module_parameters_and_what_it_returns_here(scan: StaticScan) -> None:
    call = next(call for call in scan.calls if call.caller == "shop.receipts.receipt" and call.external is not None)
    assert call.target == "pydantic.main.BaseModel.model_validate"
    assert call.external is not None
    assert (call.external.module, call.external.params[0].name) == ("pydantic.main", "obj")
    assert (call.external.returns.text, call.external.returns.refs) == (
        "shop.receipts.Receipt",
        ("shop.receipts.Receipt",),
    )


def test_a_call_into_the_standard_library_or_the_packages_is_not_external(scan: StaticScan) -> None:
    assert not any(call.external for call in scan.calls if call.target.startswith(("datetime.", "shop.")))


def test_each_library_called_is_owned_by_an_installed_distribution(scan: StaticScan) -> None:
    assert [(found.name, found.distribution) for found in scan.libraries] == [
        ("fastapi", "fastapi"),
        ("pydantic", "pydantic"),
        ("pydantic_core", "pydantic_core"),
    ]
    assert all(found.version for found in scan.libraries)
