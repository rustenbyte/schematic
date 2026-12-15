from collections import Counter
from pathlib import Path

from schematic.board import Board
from schematic.language import CONVENTIONS
from schematic.routes import Routes
from schematic.scan import (
    Binding,
    CallKind,
    ClassKind,
    Language,
    LibraryScan,
    MountScan,
    Param,
    ParamKind,
    StaticScan,
    TypeText,
)

SAMPLE = Path(__file__).parent / "rust_sample"


def calls_from(scan: StaticScan, caller: str) -> set[tuple[CallKind, str]]:
    return {(call.kind, call.target) for call in scan.calls if call.caller == caller}


def function_names(scan: StaticScan) -> set[str]:
    return {function.fullname for function in scan.functions}


def kinds_of(scan: StaticScan) -> dict[str, tuple[ClassKind, ...]]:
    return {found.fullname.removeprefix("rust_sample."): found.kinds for found in scan.classes}


def test_the_scan_is_of_rust_and_names_the_crate_as_code_does(rust_scan: StaticScan) -> None:
    assert (rust_scan.languages, rust_scan.packages) == ((Language.RUST,), ("rust_sample",))


def test_each_source_file_is_a_module_with_its_path_and_its_doc(rust_scan: StaticScan) -> None:
    modules = {
        module.name: (Path(module.path).relative_to(SAMPLE).as_posix(), module.doc) for module in rust_scan.modules
    }
    assert modules == {
        "rust_sample": ("src/main.rs", "A small shop, to try the Rust scan on."),
        "rust_sample.auth": ("src/auth.rs", None),
        "rust_sample.errors": ("src/errors.rs", None),
        "rust_sample.orders": ("src/orders/mod.rs", "Orders: taking them, and reading them back."),
        "rust_sample.orders.handlers": ("src/orders/handlers.rs", None),
        "rust_sample.orders.models": ("src/orders/models.rs", None),
        "rust_sample.orders.service": ("src/orders/service.rs", None),
        "rust_sample.pricing": ("src/pricing.rs", None),
        "rust_sample.schema": ("src/schema.rs", None),
    }


def test_a_crate_it_depends_on_by_path_is_no_part_of_the_scan(rust_scan: StaticScan) -> None:
    assert not [module.path for module in rust_scan.modules if "stubs" in module.path]
    assert not [name for name in function_names(rust_scan) if not name.startswith("rust_sample.")]


def test_tests_and_what_a_feature_switches_on_are_left_out(rust_scan: StaticScan) -> None:
    names = function_names(rust_scan)
    assert not [name for name in names if name.endswith((".finds_nothing", ".seed"))]
    assert {call.caller for call in rust_scan.calls if call.target == "rust_sample.orders.service.find"} == {
        "rust_sample.orders.handlers.get_order"
    }


def test_every_function_and_every_class_has_a_name_of_its_own(rust_scan: StaticScan) -> None:
    names = Counter(function.fullname for function in rust_scan.functions)
    names.update(found.fullname for found in rust_scan.classes)
    assert [name for name, count in names.items() if count > 1] == []


def test_a_method_is_named_under_the_type_its_impl_is_for(rust_scan: StaticScan) -> None:
    assert {"rust_sample.pricing.Standard.new", "rust_sample.pricing.Standard.total"} <= function_names(rust_scan)


def test_methods_that_share_a_name_are_told_apart_by_their_trait(rust_scan: StaticScan) -> None:
    assert {
        "rust_sample.errors.AppError.from[From<ParseIntError>]",
        "rust_sample.errors.AppError.from[From<fmt::Error>]",
    } <= function_names(rust_scan)


def test_a_function_in_a_function_is_named_below_it(rust_scan: StaticScan) -> None:
    assert "rust_sample.orders.service.orders_of.<locals>.belongs" in function_names(rust_scan)
    assert (CallKind.FUNCTION, "rust_sample.orders.service.orders_of.<locals>.belongs") in calls_from(
        rust_scan, "rust_sample.orders.service.orders_of"
    )


def test_a_function_a_macro_makes_is_one_of_its_module(rust_scan: StaticScan) -> None:
    (made,) = (found for found in rust_scan.functions if found.fullname.endswith(".initial_status"))
    assert (made.module, made.line) == ("rust_sample.orders.service", 13)
    assert (CallKind.FUNCTION, made.fullname) in calls_from(rust_scan, "rust_sample.orders.service.place")


def test_a_signature_is_read_as_written_with_the_types_of_the_crate_it_names(rust_scan: StaticScan) -> None:
    (create,) = (found for found in rust_scan.functions if found.fullname.endswith(".create_order"))
    assert create.is_async
    assert create.params == (
        Param(
            name="user", kind=ParamKind.POSITIONAL, type=TypeText(text="AuthUser", refs=("rust_sample.auth.AuthUser",))
        ),
        Param(
            name="new",
            kind=ParamKind.POSITIONAL,
            type=TypeText(text="NewOrder", refs=("rust_sample.orders.models.NewOrder",)),
        ),
    )
    assert create.returns == TypeText(
        text="Result<Order, AppError>", refs=("rust_sample.orders.models.Order", "rust_sample.errors.AppError")
    )


def test_the_receiver_of_a_method_is_no_parameter(rust_scan: StaticScan) -> None:
    (total,) = (found for found in rust_scan.functions if found.fullname == "rust_sample.pricing.Standard.total")
    assert [param.name for param in total.params] == ["quantity"]
    assert not total.is_async


def test_a_struct_with_methods_of_its_own_is_a_part_and_a_record_is_data(rust_scan: StaticScan) -> None:
    assert kinds_of(rust_scan) == {
        "AppState": (ClassKind.DATA,),
        "auth.AuthUser": (ClassKind.DATA,),
        "errors.AppError": (ClassKind.ENUM,),
        "orders.models.Order": (ClassKind.DATA,),
        "orders.models.NewOrder": (ClassKind.DATA,),
        "orders.models.Status": (ClassKind.ENUM,),
        "pricing.Pricing": (ClassKind.TRAIT,),
        "pricing.Standard": (),
    }


def test_a_struct_is_built_with_its_fields(rust_scan: StaticScan) -> None:
    (order,) = (found for found in rust_scan.classes if found.fullname == "rust_sample.orders.models.Order")
    assert [(field.name, field.kind, field.type.text) for field in order.init] == [
        ("id", ParamKind.KEYWORD, "u32"),
        ("owner", ParamKind.KEYWORD, "String"),
        ("total", ParamKind.KEYWORD, "u32"),
        ("status", ParamKind.KEYWORD, "Status"),
    ]
    assert order.init[3].type.refs == ("rust_sample.orders.models.Status",)
    assert (order.methods, order.doc) == (
        ("rust_sample.orders.models.Order.is_open",),
        "An order as it is stored and sent.",
    )


def test_a_call_resolves_past_text_that_is_not_ascii(rust_scan: StaticScan) -> None:
    (call,) = (
        call for call in rust_scan.calls if call.caller == "rust_sample.main" and call.target.endswith(".rounded")
    )
    assert (call.kind, call.line) == (CallKind.FUNCTION, 32)


def test_a_call_through_a_trait_is_marked_and_a_closure_is_code_of_its_function(rust_scan: StaticScan) -> None:
    assert (CallKind.PROTOCOL, "rust_sample.pricing.Pricing.total") in calls_from(
        rust_scan, "rust_sample.orders.service.place"
    )


def test_a_call_of_a_parameter_is_a_call_of_a_value(rust_scan: StaticScan) -> None:
    assert calls_from(rust_scan, "rust_sample.orders.service.with_pricing") == {
        (CallKind.FUNCTION, "rust_sample.pricing.Standard.new"),
        (CallKind.VALUE, "run"),
    }


def test_a_method_a_derive_makes_is_no_call(rust_scan: StaticScan) -> None:
    assert not [call.target for call in rust_scan.calls if call.target.endswith("Order.clone")]


def test_a_part_is_built_where_it_is_written_out_and_data_where_it_is_named(rust_scan: StaticScan) -> None:
    assert calls_from(rust_scan, "rust_sample.pricing.Standard.new") == {
        (CallKind.CONSTRUCTOR, "rust_sample.pricing.Standard")
    }
    built = {
        target
        for kind, target in calls_from(rust_scan, "rust_sample.orders.service.place")
        if kind is CallKind.CONSTRUCTOR
    }
    assert built == {"rust_sample.errors.AppError", "rust_sample.orders.models.Order"}
    # A variant in a pattern names its enum.
    assert calls_from(rust_scan, "rust_sample.orders.models.Order.is_open") == {
        (CallKind.CONSTRUCTOR, "rust_sample.orders.models.Status")
    }


def test_a_type_a_macro_makes_is_no_class_and_is_named_all_the_same(rust_scan: StaticScan) -> None:
    assert not [found.fullname for found in rust_scan.classes if found.module == "rust_sample.schema"]
    assert calls_from(rust_scan, "rust_sample.orders.service.stored") == {
        (CallKind.CONSTRUCTOR, "rust_sample.schema.orders.id"),
        (CallKind.CONSTRUCTOR, "rust_sample.schema.orders.owner"),
        (CallKind.FUNCTION, "alloc.vec.Vec.new"),
    }


def test_a_call_into_a_crate_names_it_and_one_into_the_standard_library_does_not(rust_scan: StaticScan) -> None:
    calls = {call.target: call.external for call in rust_scan.calls if call.caller == "rust_sample.main"}
    assert calls["alloc.string.String.from"] is None
    (route,) = (call for call in rust_scan.calls if call.caller == "rust_sample.auth.routes" and "route" in call.target)
    assert route.target == "axum.routing.Router.route"
    assert route.external is not None
    assert route.external.module == "axum.routing"
    assert rust_scan.libraries == (LibraryScan(name="axum", distribution="axum", version="0.8.0"),)


def test_a_function_that_is_named_and_not_called_is_handed_to_what_takes_it(rust_scan: StaticScan) -> None:
    passed = {(found.caller, found.target.removeprefix("rust_sample."), found.via) for found in rust_scan.references}
    assert passed == {
        ("rust_sample.app", "health", "axum.routing.method_routing.get"),
        ("rust_sample.orders.routes", "orders.handlers.list_orders", "axum.routing.method_routing.get"),
        ("rust_sample.orders.routes", "orders.handlers.create_order", "axum.routing.method_routing.MethodRouter.post"),
        ("rust_sample.orders.routes", "orders.handlers.get_order", "axum.routing.method_routing.get"),
        ("rust_sample.auth.routes", "auth.login", "axum.routing.method_routing.post"),
    }


def test_an_impl_binds_its_type_to_the_trait(rust_scan: StaticScan) -> None:
    assert set(rust_scan.bindings) == {
        Binding(
            protocol="rust_sample.pricing.Pricing",
            implementation="rust_sample.pricing.Standard",
            site="rust_sample.pricing",
            line=20,
        ),
        Binding(
            protocol="axum_core.extract.FromRequestParts",
            implementation="rust_sample.auth.AuthUser",
            site="rust_sample.auth",
            line=12,
        ),
        Binding(
            protocol="core.convert.From",
            implementation="rust_sample.errors.AppError",
            site="rust_sample.errors",
            line=10,
        ),
        Binding(
            protocol="core.convert.From",
            implementation="rust_sample.errors.AppError",
            site="rust_sample.errors",
            line=16,
        ),
    }


def test_routes_are_read_as_the_function_that_declares_them_writes_them(rust_scan: StaticScan) -> None:
    routes = [
        (route.method, route.path, route.handler.removeprefix("rust_sample."), route.line) for route in rust_scan.routes
    ]
    assert sorted(routes) == [
        ("GET", "/", "orders.handlers.list_orders", 13),
        ("GET", "/health", "health", 24),
        ("GET", "/{id}", "orders.handlers.get_order", 14),
        ("POST", "/", "orders.handlers.create_order", 13),
        ("POST", "/login", "auth.login", 25),
    ]
    assert set(rust_scan.mounts) == {
        MountScan(prefix="/api/orders", routes_of="rust_sample.orders.routes", declared_in="rust_sample.app", line=25),
        MountScan(prefix="", routes_of="rust_sample.auth.routes", declared_in="rust_sample.app", line=26),
    }


def test_a_scan_written_before_there_was_a_choice_of_language_is_of_python(scan: StaticScan) -> None:
    kept = ("languages", "routes", "mounts")
    written = {key: value for key, value in scan.model_dump(mode="json").items() if key not in kept}
    read = StaticScan.model_validate(written)
    assert [read.language_of(package) for package in read.packages] == [Language.PYTHON]
    assert Board(scan=read, routes=Routes(scan=read)).languages == (CONVENTIONS[Language.PYTHON],)


def test_a_scan_is_drawn_by_the_conventions_of_its_language(rust_board: Board) -> None:
    assert rust_board.languages == (CONVENTIONS[Language.RUST],)
    assert rust_board.conventions("rust_sample.orders.service") is CONVENTIONS[Language.RUST]


def test_a_function_runs_from_its_name_to_its_last_line(rust_scan: StaticScan) -> None:
    lines = {function.fullname: (function.line, function.end) for function in rust_scan.functions}
    assert (lines["rust_sample.app"], lines["rust_sample.main"]) == ((22, 28), (30, 34))
