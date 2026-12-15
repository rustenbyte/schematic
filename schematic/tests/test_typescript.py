"""The scan of TypeScript: the `storefront` sample, read with the compiler it is built with, beside `shop`."""

import json
from pathlib import Path

import pytest
from storefront import STOREFRONT, write

from schematic.board import Board, LinkKind, Wire
from schematic.errors import TargetError
from schematic.routes import Routes
from schematic.scan import (
    Argument,
    Binding,
    CallKind,
    ClassKind,
    ClassScan,
    FunctionScan,
    Language,
    PageScan,
    StaticScan,
)
from schematic.sheets import ROOT, Call, Level, PartKind, Role, Sheet, Sheets, SheetSummary
from schematic.target import Package, Target, packages_named
from schematic.text import TextView
from schematic.trace import StaticTrace

ORDERS = "storefront.app.orders"
PAGE = f"{ORDERS}.orders-page.OrdersPage"
HTTP_API = f"{ORDERS}.http-orders-api.HttpOrdersApi"
API = f"{ORDERS}.orders-api.OrdersApi"
BASKET = "storefront.app.basket.basket-page.BasketPage"
LINE = f"{ORDERS}.order-line.OrderLine"
SIGNED_IN = f"{ORDERS}.signed-in.signedIn"
TABLE = "storefront.app.app-routes"
BASKET_TABLE = "storefront.app.basket.basket-routes"


def class_of(scan: StaticScan, fullname: str) -> ClassScan:
    return next(found for found in scan.classes if found.fullname == fullname)


def function_of(scan: StaticScan, fullname: str) -> FunctionScan:
    return next(found for found in scan.functions if found.fullname == fullname)


def calls_from(scan: StaticScan, caller: str) -> set[tuple[CallKind, str]]:
    return {(call.kind, call.target) for call in scan.calls if call.caller == caller}


def members(scan: StaticScan, fullname: str) -> list[str]:
    return [method.removeprefix(f"{fullname}.") for method in class_of(scan, fullname).methods]


@pytest.fixture(scope="module")
def sheets(system: StaticScan) -> Sheets:
    return Sheets(board=Board(scan=system, routes=Routes(scan=system)), recording=None)


def test_two_languages_are_scanned_as_one_project(system: StaticScan) -> None:
    assert (system.project, system.packages, system.sources) == (
        "shop",
        ("shop", "storefront"),
        ("src/shop", "web/src"),
    )
    assert system.languages == (Language.PYTHON, Language.TYPESCRIPT)
    assert system.type_errors == 0


def test_a_module_is_a_file_the_build_reaches_from_its_entry(system: StaticScan) -> None:
    modules = [module.name for module in system.modules if module.name.startswith("storefront.")]
    assert modules == [
        "storefront.app.app",
        "storefront.app.app-config",
        "storefront.app.app-routes",
        "storefront.app.basket.basket-page",
        "storefront.app.basket.basket-routes",
        "storefront.app.basket.index",
        "storefront.app.orders.amount-pipe",
        "storefront.app.orders.errors",
        "storefront.app.orders.http-orders-api",
        "storefront.app.orders.index",
        "storefront.app.orders.order",
        "storefront.app.orders.order-line",
        "storefront.app.orders.orders-api",
        "storefront.app.orders.orders-page",
        "storefront.app.orders.signed-in",
        "storefront.app.orders.totals",
        "storefront.main",
    ]


def test_a_module_keeps_the_file_it_is_and_the_comment_it_opens_with(system: StaticScan, shopfront: Target) -> None:
    config = next(module for module in system.modules if module.name == "storefront.app.app-config")
    assert Path(config.path) == shopfront.root / "web" / "src" / "app" / "app.config.ts"
    assert config.doc == "What the application is started with."


def test_a_class_lists_its_methods_and_the_properties_that_hold_code(system: StaticScan) -> None:
    assert members(system, HTTP_API) == ["constructor", "placed", "place", "status", "read", "keep"]
    assert class_of(system, HTTP_API).bases == (API,)
    assert class_of(system, HTTP_API).doc == "Places orders with the API of the shop."


def test_an_abstract_class_of_abstract_members_is_a_contract(system: StaticScan) -> None:
    assert class_of(system, API).kinds == (ClassKind.PROTOCOL,)
    assert members(system, API) == ["placed", "place", "status"]
    assert function_of(system, f"{API}.placed").doc == "Every order placed so far."


def test_an_interface_of_fields_is_a_shape_with_its_fields(system: StaticScan) -> None:
    order = class_of(system, f"{ORDERS}.order.Order")
    assert order.kinds == (ClassKind.INTERFACE,)
    assert [(field.name, field.type.text) for field in order.init] == [("item", "string"), ("count", "number")]


def test_a_class_that_extends_error_is_an_exception_built_with_its_parameters(system: StaticScan) -> None:
    refused = class_of(system, f"{ORDERS}.errors.RefusedOrderError")
    assert refused.kinds == (ClassKind.EXCEPTION,)
    assert [(param.name, param.type.text) for param in refused.init] == [("item", "string")]


def test_a_function_has_its_lines_its_types_and_its_comment(system: StaticScan) -> None:
    total = function_of(system, f"{ORDERS}.totals.total")
    assert (total.line, total.end, total.doc) == (4, 6, "How many items the orders hold together.")
    (orders,) = total.params
    assert (orders.name, orders.type.text, orders.type.refs) == (
        "orders",
        f"readonly {ORDERS}.order.Order[]",
        (f"{ORDERS}.order.Order",),
    )
    assert total.returns.text == "number"
    assert function_of(system, f"{HTTP_API}.place").is_async


def test_a_function_kept_in_a_constant_is_a_function_of_its_module(system: StaticScan) -> None:
    signed_in = function_of(system, f"{ORDERS}.signed-in.signedIn")
    assert signed_in.doc == "Lets everyone through while the shop is well: it has no accounts yet."


def test_a_call_resolves_through_a_barrel_and_a_path_alias(system: StaticScan) -> None:
    # `OrdersApi` reaches the basket through `@shop/orders`, which names the folder's `index.ts`.
    assert (CallKind.PROTOCOL, f"{API}.placed") in calls_from(
        system, "storefront.app.basket.basket-page.BasketPage.placed"
    )


def test_a_call_through_an_abstract_class_is_a_call_through_a_contract(system: StaticScan) -> None:
    assert calls_from(system, f"{PAGE}.place") >= {
        (CallKind.PROTOCOL, f"{API}.place"),
        (CallKind.FUNCTION, f"{PAGE}.item"),
    }


def test_a_class_is_bound_to_the_contract_it_extends(system: StaticScan) -> None:
    extended = Binding(protocol=API, implementation=HTTP_API, site=f"{ORDERS}.http-orders-api", line=10)
    assert extended in system.bindings


def test_a_class_is_bound_to_the_contract_it_is_given_for(system: StaticScan) -> None:
    wording = f"{ORDERS}.totals.Wording"
    assert class_of(system, wording).kinds == (ClassKind.PROTOCOL,)
    assert [binding for binding in system.bindings if binding.protocol == wording] == [
        Binding(
            protocol=wording,
            implementation=f"{ORDERS}.totals.ItemWording",
            site=f"{ORDERS}.amount-pipe.AmountPipe.transform",
            line=9,
        )
    ]
    assert calls_from(system, f"{ORDERS}.totals.worded") == {(CallKind.PROTOCOL, f"{wording}.of")}


def test_a_callback_counts_for_the_member_that_holds_it(system: StaticScan) -> None:
    assert (CallKind.FUNCTION, f"{ORDERS}.totals.total") in calls_from(system, f"{PAGE}.count")


def test_a_constructor_makes_the_values_its_properties_hold(system: StaticScan) -> None:
    assert calls_from(system, f"{PAGE}.constructor") == {
        (CallKind.FUNCTION, f"{PAGE}.item"),
        (CallKind.FUNCTION, f"{PAGE}.count"),
        (CallKind.FUNCTION, f"{PAGE}.<template>"),
    }


def test_a_thrown_error_is_a_construction_that_is_raised(system: StaticScan) -> None:
    (raised,) = (call for call in system.calls if call.caller == f"{HTTP_API}.place" and call.raised)
    assert (raised.kind, raised.target) == (CallKind.CONSTRUCTOR, f"{ORDERS}.errors.RefusedOrderError")
    assert raised.arguments == (Argument(param="item", literal=None, ref=None, from_param="item"),)


def test_a_function_handed_on_is_a_reference(system: StaticScan) -> None:
    (reference,) = (found for found in system.references if found.caller == "storefront.app.app-routes")
    assert (reference.target, reference.line) == (f"{ORDERS}.signed-in.signedIn", 7)


def test_a_decorator_is_no_call(system: StaticScan) -> None:
    assert calls_from(system, "storefront.app.app") == set()


def test_a_decorator_says_what_angular_makes_of_a_class(system: StaticScan) -> None:
    assert class_of(system, PAGE).kinds == (ClassKind.COMPONENT,)
    assert class_of(system, HTTP_API).kinds == (ClassKind.INJECTABLE,)
    assert class_of(system, f"{ORDERS}.amount-pipe.AmountPipe").kinds == (ClassKind.PIPE,)
    assert class_of(system, f"{ORDERS}.totals.ItemWording").kinds == ()


def test_an_injected_service_is_what_a_component_is_built_with(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    assert board.wires(PAGE) == (Wire(name="api", type=API, components=(API,)),)
    assert [holder.component for holder in board.holders(HTTP_API)] == [PAGE, BASKET]
    assert "api" not in members(system, PAGE)


def test_an_injection_within_an_expression_is_named_by_what_it_asks_for(system: StaticScan) -> None:
    assert [(param.name, param.type.text) for param in class_of(system, BASKET).init] == [("ordersApi", API)]
    assert [param.name for param in class_of(system, HTTP_API).init] == ["http"]


def test_an_injection_is_no_call(system: StaticScan) -> None:
    assert "@angular/core.inject" not in {call.target for call in system.calls}


def test_a_provider_binds_a_class_to_the_token_it_stands_for(system: StaticScan) -> None:
    provided = Binding(protocol=API, implementation=HTTP_API, site="storefront.app.app-config", line=14)
    assert provided in system.bindings


def test_a_component_handed_to_a_library_is_built_there(system: StaticScan) -> None:
    assert (CallKind.CONSTRUCTOR, "storefront.app.app.App") in calls_from(system, "storefront.main")


def test_the_hooks_of_a_class_are_called_where_it_is_built(system: StaticScan) -> None:
    assert (CallKind.FUNCTION, f"{BASKET}.ngOnInit") in calls_from(system, f"{BASKET}.constructor")


def test_a_component_is_a_view_and_an_injectable_a_service(sheets: Sheets) -> None:
    parts = {part.id: part for part in sheets.sheet("storefront.app.orders", Level.COMPONENT).parts}
    assert (parts[PAGE].role, parts[HTTP_API].role) == (Role.VIEW, Role.SERVICE)
    assert parts[f"{ORDERS}.signed-in"].role is Role.MODULE


def test_a_template_is_a_member_its_component_shows_where_it_is_built(system: StaticScan) -> None:
    assert members(system, PAGE) == ["constructor", "item", "count", "orders", "place", "<template>"]
    assert (CallKind.FUNCTION, "storefront.app.app.App.<template>") in calls_from(
        system, "storefront.app.app.App.constructor"
    )


def test_a_template_builds_the_views_it_uses_and_calls_the_pipes_it_names(system: StaticScan) -> None:
    assert calls_from(system, f"{PAGE}.<template>") == {
        (CallKind.CONSTRUCTOR, LINE),
        (CallKind.FUNCTION, f"{ORDERS}.amount-pipe.AmountPipe.transform"),
        (CallKind.FUNCTION, f"{PAGE}.item"),
        (CallKind.FUNCTION, f"{PAGE}.place"),
        (CallKind.FUNCTION, f"{PAGE}.orders"),
        (CallKind.FUNCTION, f"{PAGE}.count"),
    }


def test_a_name_a_template_declares_is_no_member(system: StaticScan) -> None:
    # `order` is the variable of a loop in the page's template, and `name` a field it names: neither is a member.
    targets = {target for _, target in calls_from(system, f"{PAGE}.<template>")}
    assert not {target for target in targets if target.endswith((".order", ".name"))}


def test_a_view_of_a_library_is_built_on_the_rail(system: StaticScan) -> None:
    (outlet,) = (call for call in system.calls if call.caller == "storefront.app.app.App.<template>")
    assert (outlet.kind, outlet.target) == (CallKind.CONSTRUCTOR, "@angular/router.RouterOutlet")
    assert outlet.external is not None
    assert outlet.external.module == "@angular/router"


def test_a_template_in_the_decorator_has_its_lines_in_the_module(system: StaticScan) -> None:
    template = function_of(system, f"{LINE}.<template>")
    assert (template.line, template.end, template.source) == (8, 8, None)
    assert {call.line for call in system.calls if call.caller == f"{LINE}.<template>"} == {8}


def test_a_template_in_a_file_of_its_own_stands_at_the_line_that_names_it(
    system: StaticScan, shopfront: Target
) -> None:
    template = function_of(system, f"{PAGE}.<template>")
    assert template.line == 13
    assert template.source is not None
    assert Path(template.source) == shopfront.root / "web" / "src" / "app" / "orders" / "orders-page.html"
    assert {call.line for call in system.calls if call.caller == f"{PAGE}.<template>"} == {13}


def test_a_view_takes_its_inputs_from_the_template_that_builds_it(system: StaticScan, sheets: Sheets) -> None:
    assert [(found.name, found.type.text) for found in class_of(system, LINE).inputs] == [
        ("order", f"{ORDERS}.order.Order")
    ]
    (built,) = sheets.data([f"{LINE}|new"]).signatures
    assert [(sent.name, sent.type) for sent in built.parameters] == [("order", f"{ORDERS}.order.Order")]
    (service,) = sheets.data([f"{HTTP_API}|new"]).signatures
    assert [sent.name for sent in service.parameters] == ["http"]


def test_a_template_wires_its_page_to_the_view_it_builds(sheets: Sheets) -> None:
    sheet = sheets.sheet("storefront.app.orders", Level.COMPONENT)
    ids = [part.id for part in sheet.parts]
    wires = {
        (ids[call.source], call.source_method, ids[call.target], call.target_method)
        for call in sheet.calls
        if ids[call.source] == PAGE
    }
    assert (PAGE, "<template>", LINE, "new") in wires
    assert (PAGE, "<template>", f"{ORDERS}.amount-pipe.AmountPipe", "transform") in wires


def test_pages_are_listed_beside_the_api_routes(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    assert [(route.label, route.handler) for route in board.routes.all()] == [
        ("PAGE /basket", f"{BASKET}.constructor"),
        ("PAGE /basket/saved/items", f"{BASKET}.constructor"),
        ("PAGE /orders", f"{PAGE}.constructor"),
        ("GET /orders/status/health", "shop.app.add_health_routes.<locals>.health"),
        ("POST /orders/{item}", "shop.app.place"),
    ]
    assert TextView(board=board).routes()[:3] == [
        f"PAGE /basket               {BASKET}",
        f"PAGE /basket/saved/items   {BASKET}",
        f"PAGE /orders               {PAGE}",
    ]


def test_a_page_is_a_path_of_the_table_given_to_the_router(system: StaticScan) -> None:
    assert PageScan(path="/orders", component=PAGE, guards=(SIGNED_IN,), table=TABLE, line=7) in system.pages
    # The route that only sends on to another path shows no page.
    assert "/" not in {page.path for page in system.pages}


def test_a_lazily_loaded_table_joins_the_path_that_loads_it(system: StaticScan) -> None:
    assert PageScan(path="/basket", component=BASKET, guards=(), table=BASKET_TABLE, line=10) in system.pages
    assert (CallKind.FUNCTION, BASKET_TABLE) in calls_from(system, TABLE)


def test_a_function_that_builds_a_table_lists_its_pages_with_what_a_call_gives_it(system: StaticScan) -> None:
    built = PageScan(
        path="/basket/saved/items", component=BASKET, guards=(), table=f"{BASKET_TABLE}.basketRoutesOf", line=7
    )
    assert built in system.pages


def test_a_table_builds_the_pages_it_lists(system: StaticScan, sheets: Sheets) -> None:
    assert (CallKind.CONSTRUCTOR, PAGE) in calls_from(system, TABLE)
    assert (CallKind.CONSTRUCTOR, BASKET) in calls_from(system, f"{BASKET_TABLE}.basketRoutesOf")
    layers = {part.title: part.layer for part in sheets.sheet("storefront.app", Level.CONTAINER).parts}
    assert (layers["app.config"], layers["app.routes"], layers["basket"], layers["orders"]) == (1, 2, 3, 4)


def test_a_guard_is_handed_on_by_the_table_and_no_dependency_of_the_page(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    page = board.routes.find("PAGE /orders")
    assert page.dependencies == (SIGNED_IN,)
    assert LinkKind.DEPEND not in {link.kind for link in board.links(page.handler)}
    assert (LinkKind.HANDOFF, SIGNED_IN) in {(link.kind, link.target) for link in board.links(TABLE)}


def test_a_trace_from_a_page_runs_through_its_template_into_what_it_calls(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    reached = StaticTrace(board=board).reach(board.routes.find("page /orders").handler)
    assert {f"{PAGE}.<template>", f"{LINE}.constructor", f"{HTTP_API}.place", f"{ORDERS}.totals.total"} <= reached


def test_a_request_is_read_where_its_path_is_written(system: StaticScan) -> None:
    (sent,) = (call for call in system.calls if call.caller == f"{HTTP_API}.place" and call.requests)
    assert sent.target == "@angular/common.HttpClient.post"
    assert [request.label for request in sent.requests] == ["POST /orders/⟨item⟩"]
    # The page that gives the item names no path: the request is not its own.
    assert not [call for call in system.calls if call.caller == f"{PAGE}.place" and call.requests]


def test_a_path_given_through_a_contract_is_requested_by_the_call_that_names_it(system: StaticScan) -> None:
    (asked,) = (call for call in system.calls if call.caller == SIGNED_IN)
    assert (asked.kind, asked.target) == (CallKind.PROTOCOL, f"{API}.status")
    assert [request.label for request in asked.requests] == ["GET /orders/status/health"]
    for sender in ("status", "read"):
        assert not [call for call in system.calls if call.caller == f"{HTTP_API}.{sender}" and call.requests]


def test_a_request_is_a_step_into_the_handler_that_answers_it(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    steps = {(link.target, link.via) for link in board.links(f"{HTTP_API}.place") if link.kind is LinkKind.REQUEST}
    assert steps == {("shop.app.place", "POST /orders/{item}")}
    asked = {(link.target, link.via) for link in board.links(SIGNED_IN) if link.kind is LinkKind.REQUEST}
    assert asked == {("shop.app.add_health_routes.<locals>.health", "GET /orders/status/health")}


def test_a_trace_runs_from_a_page_into_the_api_handler(system: StaticScan) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    trace = StaticTrace(board=board)
    page = board.routes.find("PAGE /orders").handler
    assert {"shop.app.place", "shop.store.MemoryOrders.place"} <= trace.reach(page)
    lines = TextView(board=board).tree(trace.tree(page))
    assert "│  │  │  ├─ ⇢ POST /orders/{item}  shop.app.place" in lines


def wires_of(sheet: Sheet) -> dict[tuple[str, str, str, str], Call]:
    ids = [part.id for part in sheet.parts]
    return {(ids[call.source], call.source_method, ids[call.target], call.target_method): call for call in sheet.calls}


def test_a_request_is_a_wire_into_the_handler_that_names_its_route(sheets: Sheets) -> None:
    # Where components are drawn, the end of a request in the other program is the component there.
    sent = wires_of(sheets.sheet("storefront.app.orders", Level.COMPONENT))[(HTTP_API, "place", "shop.app", "")]
    assert (sent.count, sent.lines, sent.requests) == (1, (20,), ("POST /orders/{item}",))
    answered = wires_of(sheets.sheet("shop", Level.COMPONENT))[(HTTP_API, "", "shop.app", "place")]
    assert answered.requests == ("POST /orders/{item}",)
    # Where folders are drawn, it is the folder.
    asked = wires_of(sheets.sheet("shop", Level.CONTAINER))[("storefront", "", "shop.app", "")]
    assert asked.requests == ("GET /orders/status/health", "POST /orders/{item}")
    # A call within the program asks for no route.
    called = wires_of(sheets.sheet("storefront.app.orders", Level.COMPONENT))[(PAGE, "place", HTTP_API, "place")]
    assert called.requests == ()


def test_the_frontend_stands_a_layer_above_the_api_it_requests(sheets: Sheets) -> None:
    top = sheets.sheet(ROOT, Level.CONTAINER)
    assert {part.id: part.layer for part in top.parts if part.kind is PartKind.PACKAGE} == {"storefront": 1, "shop": 2}
    asked = wires_of(top)[("storefront", "", "shop", "")]
    assert (asked.count, asked.requests) == (2, ("GET /orders/status/health", "POST /orders/{item}"))


def test_an_element_names_the_language_and_the_framework_it_is_made_with(sheets: Sheets) -> None:
    top = {part.title: part.technology for part in sheets.sheet(ROOT, Level.CONTAINER).parts}
    assert (top["shop"], top["storefront"]) == ("Python, FastAPI", "TypeScript, Angular")
    # A library is what it is: its owner says which.
    assert top["@angular/core"] == ""
    orders = {part.title: part.technology for part in sheets.sheet("storefront.app.orders", Level.COMPONENT).parts}
    # A pipe is built on Angular by what its decorator makes of it, though its code calls nothing of Angular.
    assert (orders["OrdersPage"], orders["AmountPipe"], orders["totals"]) == (
        "TypeScript, Angular",
        "TypeScript, Angular",
        "TypeScript",
    )
    (whole,) = (part for part in sheets.sheet(ROOT, Level.CONTEXT).parts if part.kind is PartKind.PACKAGE)
    assert whole.technology == "Python, TypeScript, FastAPI, Angular"


def test_a_call_into_an_npm_package_names_the_package_and_what_it_calls(system: StaticScan) -> None:
    calls = {call.target: call for call in system.calls if call.caller == f"{HTTP_API}.place" and call.external}
    assert set(calls) == {"rxjs.firstValueFrom", "@angular/common.HttpClient.post"}
    post = calls["@angular/common.HttpClient.post"].external
    assert post is not None
    assert (post.module, post.params[0].name, post.returns.text) == ("@angular/common", "url", "Observable<number>")


def test_an_npm_package_is_kept_with_the_version_installed(system: StaticScan) -> None:
    libraries = {(found.name, found.distribution) for found in system.libraries}
    assert libraries == {
        ("@angular/common", "@angular/common"),
        ("@angular/core", "@angular/core"),
        ("@angular/platform-browser", "@angular/platform-browser"),
        ("@angular/router", "@angular/router"),
        ("fastapi", "fastapi"),
        ("pydantic", "pydantic"),
        ("pydantic_core", "pydantic_core"),
        ("rxjs", "rxjs"),
    }
    assert next(found.version for found in system.libraries if found.name == "rxjs") == "7.8.2"


def test_the_languages_own_library_is_named_builtins(system: StaticScan) -> None:
    assert calls_from(system, f"{ORDERS}.totals.total") == {(CallKind.FUNCTION, "builtins.ReadonlyArray.reduce")}


def test_each_package_is_a_sheet_under_the_one_above_all(sheets: Sheets) -> None:
    assert sheets.index().sheets == (
        SheetSummary(id=ROOT, title="shop", parent=None, files=23),
        SheetSummary(id="storefront", title="storefront", parent=ROOT, files=17, layer=1),
        SheetSummary(id="storefront.app", title="app", parent="storefront", files=16, layer=2),
        SheetSummary(id="storefront.app.basket", title="basket", parent="storefront.app", files=3, layer=3),
        SheetSummary(id="storefront.app.orders", title="orders", parent="storefront.app", files=10, layer=4),
        SheetSummary(id="shop", title="shop", parent=ROOT, files=6, layer=2),
    )


def test_the_libraries_of_both_languages_stand_on_one_rail(sheets: Sheets) -> None:
    parts = sheets.sheet(ROOT, Level.CONTAINER).parts
    assert [part.id for part in parts if part.kind is PartKind.PACKAGE] == ["shop", "storefront"]
    assert [(part.title, part.owner) for part in parts if part.kind is PartKind.LIBRARY] == [
        ("@angular/common", "@angular/common 22.2.3"),
        ("@angular/core", "@angular/core 22.2.3"),
        ("@angular/platform-browser", "@angular/platform-browser 22.2.3"),
        ("@angular/router", "@angular/router 22.2.3"),
        ("fastapi", "fastapi 0.165.0"),
        ("pydantic", "pydantic 2.14.4"),
        ("pydantic_core", "pydantic_core 2.50.5"),
        ("rxjs", "rxjs 7.8.2"),
    ]


def test_a_class_stands_with_its_members_and_a_file_as_it_is_named(sheets: Sheets) -> None:
    parts = {part.id: part for part in sheets.sheet("storefront.app.orders", Level.COMPONENT).parts}
    assert parts[HTTP_API].title == "HttpOrdersApi"
    assert parts[HTTP_API].methods == ("placed", "place", "status", "read", "keep")
    assert parts[f"{ORDERS}.signed-in"].title == "signed-in"
    assert sheets.detail("storefront.app.app-routes").title == "app.routes"


def test_the_summary_names_the_checker_of_each_language(system: StaticScan) -> None:
    summary = TextView(board=Board(scan=system, routes=Routes(scan=system))).summary()
    assert summary[0].startswith("shop, storefront: 23 modules, ")
    assert summary[-1] == "mypy + tsc 0 error lines"


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    """A project with a Python package, an Angular workspace and a folder of plain TypeScript."""
    write(tmp_path, {name: text for name, text in STOREFRONT.items() if "/orders/" not in name})
    write(tmp_path, {"src/shop/__init__.py": "", "tools/package.json": "{}", "tools/build.ts": "export {};"})
    return tmp_path


def test_an_angular_workspace_names_its_projects_and_the_folder_of_their_sources(workspace: Path) -> None:
    storefront = Package(name="storefront", directory=workspace / "web" / "src", language=Language.TYPESCRIPT)
    assert packages_named(workspace, "web") == (storefront,)
    assert packages_named(workspace, "web/src") == (storefront,)


def test_a_folder_is_a_package_of_the_language_it_holds(workspace: Path) -> None:
    assert packages_named(workspace, "shop") == (Package.python(workspace / "src" / "shop"),)
    assert packages_named(workspace, "tools") == (
        Package(name="tools", directory=workspace / "tools", language=Language.TYPESCRIPT),
    )


def test_typescript_can_be_named_apart_from_its_folder(workspace: Path) -> None:
    (front,) = packages_named(workspace, "front=web/src")
    assert (front.name, front.directory, front.language) == ("front", workspace / "web" / "src", Language.TYPESCRIPT)
    with pytest.raises(TargetError, match="only TypeScript is named apart from its folder"):
        packages_named(workspace, "store=src/shop")
    with pytest.raises(TargetError, match="no folder 'nowhere'"):
        packages_named(workspace, "front=nowhere")


def test_a_project_of_typescript_only_needs_no_virtual_environment(workspace: Path) -> None:
    target = Target.at(workspace, packages=("web",))
    assert (target.interpreter, target.sources) == (None, ("web/src",))
    with pytest.raises(TargetError, match="no virtual environment"):
        Target.at(workspace, packages=("shop", "web"))


def test_a_project_of_typescript_folders_is_found_without_naming_them(tmp_path: Path) -> None:
    def ts(path: str) -> None:
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_text("export {};\n", encoding="utf-8")

    for folder in ("server", "plugin", "web", ".tools", "notes"):
        (tmp_path / folder).mkdir()
    for folder in ("server", "plugin", "web", ".tools"):
        (tmp_path / folder / "tsconfig.json").write_text("{}", encoding="utf-8")
    ts("server/src/main.ts")
    ts("plugin/hooks/register.ts")
    ts("web/src/main.ts")
    (tmp_path / "web" / "angular.json").write_text(
        json.dumps({"projects": {"app": {"root": "", "sourceRoot": "src"}}}), encoding="utf-8"
    )
    ts(".tools/run.ts")
    ts("notes/draft.ts")
    target = Target.at(tmp_path, work=tmp_path / "work")
    assert [(package.name, package.directory) for package in target.packages] == [
        ("plugin", tmp_path / "plugin"),
        ("server", tmp_path / "server" / "src"),
        ("app", tmp_path / "web" / "src"),
    ]
    assert (target.interpreter, target.sources) == (None, ("plugin", "server/src", "web/src"))
