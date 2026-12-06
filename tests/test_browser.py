from pathlib import Path

import pytest

from schematic.cli import parser
from schematic.errors import TargetError
from schematic.recording import PLAYWRIGHT, Flow, RaiseStep, Recording
from schematic.target import Package, Target

ORDERS = "storefront.app.orders"
PAGE = f"{ORDERS}.orders-page.OrdersPage"
API = f"{ORDERS}.http-orders-api.HttpOrdersApi"
BASKET = "storefront.app.basket.basket-page.BasketPage"
PLACED = "place an order in the browser"
REFUSED = "web/e2e/orders.spec.ts::orders › refuses an empty order"
OPENED = "web/e2e/orders.spec.ts::opens the basket"


def one(recording: Recording, name: str) -> Flow:
    (flow,) = recording.flow(name)
    return flow


def calls(flow: Flow) -> list[tuple[str | None, str]]:
    return [(edge.caller, edge.callee) for edge in flow.ordered_edges()]


def test_each_playwright_test_is_a_flow_named_by_its_annotation_or_its_file_and_titles(browsed: Recording) -> None:
    assert (browsed.runner, browsed.exit_code, browsed.packages) == (PLAYWRIGHT, 0, ("storefront",))
    assert [(flow.name, flow.test, flow.outcome) for flow in browsed.flows] == [
        (PLACED, "web/e2e/orders.spec.ts::orders › places an order", "passed"),
        (REFUSED, REFUSED, "passed"),
        (OPENED, OPENED, "passed"),
    ]


def test_a_flow_in_the_browser_records_who_called_whom_in_order(browsed: Recording) -> None:
    found = calls(one(browsed, PLACED))
    path = [
        (f"{PAGE}.<template>", f"{PAGE}.place"),
        (f"{PAGE}.place", f"{API}.place"),
        (f"{API}.place", f"{API}.keep"),
    ]
    assert [call for call in found if call in path] == path


def test_a_function_that_waited_is_the_caller_of_what_it_calls_after(browsed: Recording) -> None:
    # `place` asks the API and waits for the answer, then keeps the order: the page ran other code meanwhile.
    callers = {caller for caller, callee in calls(one(browsed, PLACED)) if callee == f"{API}.keep"}
    assert callers == {f"{API}.place"}


def test_a_template_builds_the_views_it_shows_and_calls_what_it_reads(browsed: Recording) -> None:
    drawn = {callee for caller, callee in calls(one(browsed, PLACED)) if caller == f"{PAGE}.<template>"}
    assert {
        f"{ORDERS}.order-line.OrderLine.constructor",
        f"{PAGE}.orders",
        f"{PAGE}.count",
        f"{ORDERS}.amount-pipe.AmountPipe.transform",
    } <= drawn


def test_a_class_is_built_once_by_whoever_asked_for_it_first(browsed: Recording) -> None:
    built = {
        edge.callee: (edge.caller, edge.count)
        for edge in one(browsed, PLACED).edges
        if edge.callee.endswith(".constructor")
    }
    assert built[f"{PAGE}.constructor"] == (None, 1)
    # The guard of the page asks the injector for the API before the page does.
    assert built[f"{API}.constructor"] == (f"{ORDERS}.signed-in.signedIn", 1)


def test_a_flow_records_where_an_error_was_thrown_and_what_it_passed_through(browsed: Recording) -> None:
    refused = f"{ORDERS}.errors.RefusedOrderError"
    assert set(one(browsed, REFUSED).raises) == {
        RaiseStep(function=f"{API}.place", exception=refused, origin=True, count=1),
        RaiseStep(function=f"{PAGE}.place", exception=refused, origin=False, count=1),
    }
    assert one(browsed, PLACED).raises == ()


def test_a_page_that_is_loaded_when_first_visited_is_recorded_as_any_other(browsed: Recording) -> None:
    found = calls(one(browsed, OPENED))
    assert (None, f"{BASKET}.constructor") in found
    assert (None, f"{BASKET}.ngOnInit") in found
    # The page asks the injector for the API where it fills its field of the orders placed.
    assert (f"{BASKET}.constructor", f"{BASKET}.placed") in found
    assert (f"{BASKET}.placed", f"{API}.constructor") in found


def test_the_browser_is_asked_for_with_a_flag_before_the_arguments_of_playwright() -> None:
    arguments = parser().parse_args(["record", "--browser", "--", "--project=smoke", "-g", "orders"])
    assert arguments.browser
    assert arguments.runner_args == ["--", "--project=smoke", "-g", "orders"]
    assert not parser().parse_args(["record", "--", "-m", "flow"]).browser


def test_a_frontend_without_playwright_tests_is_not_recorded_in_the_browser(tmp_path: Path) -> None:
    sources = tmp_path / "web" / "src"
    sources.mkdir(parents=True)
    target = Target(root=tmp_path, packages=(Package.typescript("web", sources),), interpreter=None, node=Path("node"))
    with pytest.raises(TargetError, match=r"no playwright\.config at or above the TypeScript sources"):
        target.record_browser((), scan=tmp_path / "scan.json", output=tmp_path / "recording.browser.json")
