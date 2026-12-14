import pytest
from drawn import mount, route

from schematic.board import Board, LinkKind
from schematic.errors import UnknownNameError
from schematic.routes import AxumRoutes, Route
from schematic.scan import Language, MountScan, RouteScan, StaticScan
from schematic.sheets import Sheets
from schematic.text import TextView
from schematic.trace import StaticTrace

EXTRACTOR = "rust_sample.auth.AuthUser.from_request_parts"
APP = "rust_sample.app"


def declared(*routes: RouteScan, mounts: tuple[MountScan, ...]) -> StaticScan:
    return StaticScan(
        packages=("shop",),
        languages=(Language.RUST,),
        modules=(),
        classes=(),
        functions=(),
        calls=(),
        references=(),
        bindings=(),
        constructions=(),
        routes=routes,
        mounts=mounts,
        type_errors=0,
    )


def paths(scan: StaticScan) -> list[str]:
    return [found.label for found in AxumRoutes(scan=scan).all()]


def routers(scan: StaticScan) -> list[tuple[str, tuple[str, ...]]]:
    return [(found.label, found.served_by) for found in AxumRoutes(scan=scan).all()]


def test_routes_are_served_under_the_prefix_their_function_is_mounted_at(rust_board: Board) -> None:
    assert rust_board.routes.all() == (
        Route(
            method="GET",
            path="/api/orders",
            handler="rust_sample.orders.handlers.list_orders",
            operation=None,
            dependencies=(EXTRACTOR,),
            served_by=(APP,),
        ),
        Route(
            method="POST",
            path="/api/orders",
            handler="rust_sample.orders.handlers.create_order",
            operation=None,
            dependencies=(EXTRACTOR,),
            served_by=(APP,),
        ),
        Route(
            method="GET",
            path="/api/orders/{id}",
            handler="rust_sample.orders.handlers.get_order",
            operation=None,
            dependencies=(),
            served_by=(APP,),
        ),
        Route(
            method="GET",
            path="/health",
            handler="rust_sample.health",
            operation=None,
            dependencies=(),
            served_by=(APP,),
        ),
        Route(
            method="POST",
            path="/login",
            handler="rust_sample.auth.login",
            operation=None,
            dependencies=(),
            served_by=(APP,),
        ),
    )


def test_a_route_is_found_by_its_method_and_path(rust_board: Board) -> None:
    assert rust_board.routes.find("post /api/orders").handler == "rust_sample.orders.handlers.create_order"
    with pytest.raises(UnknownNameError, match="no route 'GET /nowhere'"):
        rust_board.routes.find("GET /nowhere")


def test_a_handler_depends_on_the_extractors_among_its_parameters(rust_board: Board) -> None:
    links = rust_board.links("rust_sample.orders.handlers.list_orders")
    assert [link.target for link in links if link.kind is LinkKind.DEPEND] == [EXTRACTOR]
    assert rust_board.routes.dependencies("rust_sample.orders.service.place") == ()


def test_prefixes_join_through_every_mount_above() -> None:
    scan = declared(
        route("/", "shop.list", "shop.items"),
        route("/{id}", "shop.show", "shop.items"),
        mounts=(mount("/items", "shop.items", "shop.v1"), mount("/api/v1", "shop.v1", "shop.app")),
    )
    assert paths(scan) == ["GET /api/v1/items", "GET /api/v1/items/{id}"]


def test_routes_mounted_twice_are_served_twice_and_merged_ones_as_written() -> None:
    scan = declared(
        route("/ping", "shop.ping", "shop.status"),
        route("/ping", "shop.ping", "shop.status", method="HEAD"),
        mounts=(
            mount("/internal", "shop.status", "shop.app"),
            mount("", "shop.status", "shop.app"),
        ),
    )
    assert paths(scan) == ["GET /internal/ping", "HEAD /internal/ping", "GET /ping", "HEAD /ping"]


def test_mounts_that_go_round_end() -> None:
    scan = declared(
        route("/a", "shop.a", "shop.one"),
        mounts=(mount("/one", "shop.one", "shop.two"), mount("/two", "shop.two", "shop.one")),
    )
    assert paths(scan) == ["GET /two/one/a"]


def test_a_route_is_served_by_the_router_at_the_top_of_its_mounts() -> None:
    scan = declared(
        route("/items", "shop.items", "shop.catalogue"),
        route("/ping", "shop.ping", "shop.status"),
        route("/accounts", "shop.accounts", "shop.admin"),
        route("/alone", "shop.alone", "shop.alone_router"),
        mounts=(
            mount("/api", "shop.catalogue", "shop.app"),
            mount("", "shop.status", "shop.app"),
            mount("", "shop.status", "shop.admin"),
        ),
    )
    assert routers(scan) == [
        ("GET /accounts", ("shop.admin",)),
        ("GET /alone", ("shop.alone_router",)),
        ("GET /api/items", ("shop.app",)),
        # A router merged into two is one route of both.
        ("GET /ping", ("shop.admin", "shop.app")),
    ]


def test_a_call_through_a_trait_reaches_the_types_that_implement_it(rust_board: Board) -> None:
    links = rust_board.links("rust_sample.orders.service.place")
    assert [(link.target, link.via) for link in links if link.kind is LinkKind.DISPATCH] == [
        ("rust_sample.pricing.Standard.total", "rust_sample.pricing.Pricing.total")
    ]


def test_a_route_is_traced_through_its_extractor_and_its_service(rust_board: Board) -> None:
    tree = StaticTrace(board=rust_board).tree(rust_board.routes.find("POST /api/orders").handler)
    assert TextView(board=rust_board).tree(tree) == [
        "orders.handlers.create_order",
        "├─ ◇ auth.AuthUser.from_request_parts",
        "│  └─ new auth.AuthUser",
        "└─ orders.service.place",
        "   ├─ new errors.AppError",
        "   ├─ orders.service.with_pricing",
        "   │  └─ pricing.Standard.new",
        "   │     └─ new pricing.Standard",
        "   ├─ pricing.Standard.total  ⇐ pricing.Pricing",
        "   │  ├─ pricing.rounded",
        "   │  └─ pricing.Standard.unit",
        "   ├─ new orders.models.Order",
        "   ├─ orders.service.next_id",
        "   └─ orders.service.initial_status",
    ]


def test_the_summary_speaks_of_traits_and_counts_no_errors_of_the_analyser(rust_board: Board) -> None:
    assert TextView(board=rust_board).summary() == [
        "rust_sample: 9 modules, 8 classes, 26 functions",
        "calls      58: 57 resolved (98.3 %), 1 through a trait, 1 to callables passed as values, 0 unresolved",
        "traits     1: 1 bound to an implementation",
        "routes     5",
    ]


def test_a_type_a_macro_makes_has_no_line_in_a_trace(rust_board: Board) -> None:
    tree = StaticTrace(board=rust_board).tree("rust_sample.orders.service.find")
    assert TextView(board=rust_board).tree(tree) == [
        "orders.service.find",
        "├─ orders.service.stored",
        "└─ orders.models.Order.is_open",
        "   └─ new orders.models.Status",
    ]


def test_a_folder_is_a_sheet_and_the_index_names_what_the_language_calls_an_interface(rust_board: Board) -> None:
    index = Sheets(board=rust_board, recording=None).index()
    assert [(sheet.id, sheet.title, sheet.files) for sheet in index.sheets] == [
        ("rust_sample", "rust_sample", 9),
        ("rust_sample.orders", "orders", 4),
    ]
    assert index.interface == "trait"


def test_a_module_stands_above_what_its_code_names_also_data_and_what_a_macro_makes(rust_board: Board) -> None:
    sheets = Sheets(board=rust_board, recording=None)
    assert sheets.layers("rust_sample") == {
        "rust_sample": 1,
        "rust_sample.orders": 2,
        "rust_sample.auth": 3,
        "rust_sample.errors": 3,
        "rust_sample.pricing": 3,
        "rust_sample.schema": 3,
    }
    assert sheets.layers("rust_sample.orders") == {
        "rust_sample.orders": 1,
        "rust_sample.orders.handlers": 2,
        "rust_sample.orders.service": 3,
        "rust_sample.orders.models": 4,
    }
