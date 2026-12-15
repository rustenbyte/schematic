import json
import subprocess
from importlib.resources import as_file, files
from pathlib import Path

import pytest
from storefront import node

from schematic.board import Board
from schematic.cli import parser
from schematic.errors import TargetError
from schematic.recording import PLAYWRIGHT, Flow, FlowRequest, RaiseStep, Recording
from schematic.routes import Routes
from schematic.scan import StaticScan
from schematic.sheets import FunctionRef, Level, Sheets
from schematic.target import Package, Target
from schematic.text import TextView
from schematic.trace import FlowTrace, flow_coverage

ORDERS = "storefront.app.orders"
PAGE = f"{ORDERS}.orders-page.OrdersPage"
API = f"{ORDERS}.http-orders-api.HttpOrdersApi"
BASKET = "storefront.app.basket.basket-page.BasketPage"
SIGNED_IN = f"{ORDERS}.signed-in.signedIn"
HEALTH = "shop.app.add_health_routes.<locals>.health"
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
    assert built[f"{API}.constructor"] == (SIGNED_IN, 1)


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


def test_a_flow_records_the_requests_it_sent_and_the_functions_that_were_sending_them(browsed: Recording) -> None:
    assert set(one(browsed, PLACED).requests) == {
        FlowRequest(
            method="GET",
            path="/orders/status/health",
            callers=(f"{API}.read", f"{API}.status", SIGNED_IN),
            count=1,
        ),
        FlowRequest(
            method="POST",
            path="/orders/tea",
            callers=(f"{API}.place", f"{PAGE}.place", f"{PAGE}.<template>"),
            count=1,
        ),
    }
    assert one(browsed, OPENED).requests == ()


def test_a_request_of_a_flow_is_a_call_from_the_function_that_names_it_into_its_handler(
    system: StaticScan, browsed: Recording
) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    sent = board.sent(one(browsed, PLACED))
    # The guard names the path of the health route; the client it asks through only passes it on.
    assert {(edge.caller, edge.callee, edge.via, edge.count) for edge in sent} == {
        (SIGNED_IN, HEALTH, "GET /orders/status/health", 1),
        (f"{API}.place", "shop.app.place", "POST /orders/{item}", 1),
    }
    assert board.sent(one(browsed, OPENED)) == ()


def test_a_request_the_framework_sent_on_its_own_is_a_call_from_the_function_that_ran_and_names_it(
    system: StaticScan, browsed: Recording
) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    # Angular sends the request of a resource when the function that described it has returned: no function sends it.
    alone = (FlowRequest(method="POST", path="/orders/tea", callers=(), count=2),)
    placed = one(browsed, PLACED).model_copy(update={"requests": alone})
    assert [(edge.caller, edge.callee, edge.count) for edge in board.sent(placed)] == [
        (f"{API}.place", "shop.app.place", 2)
    ]
    # The one sending it does not name it either, as a template that reads what a client described.
    read = (FlowRequest(method="POST", path="/orders/tea", callers=(f"{PAGE}.<template>",), count=1),)
    assert [edge.caller for edge in board.sent(placed.model_copy(update={"requests": read}))] == [f"{API}.place"]
    # A flow that ran no function naming the route was asked from outside, or by the one sending it.
    opened = one(browsed, OPENED)
    assert [edge.caller for edge in board.sent(opened.model_copy(update={"requests": alone}))] == [None]
    assert [edge.caller for edge in board.sent(opened.model_copy(update={"requests": read}))] == [f"{PAGE}.<template>"]


def test_a_flow_in_the_browser_runs_on_into_the_api_it_asked(system: StaticScan, browsed: Recording) -> None:
    sheets = Sheets(board=Board(scan=system, routes=Routes(scan=system)), recording=browsed)
    whole = sheets.flows(sheets.index().top, Level.CONTAINER)
    placed = next(path for path in whole.flows if path.name == PLACED)
    steps = {(whole.functions[caller], whole.functions[callee]) for caller, callee, _ in placed.edges if caller >= 0}
    assert (FunctionRef(part="storefront", method=""), FunctionRef(part="shop", method="")) in steps
    # On the sheet of the API the flow shows where it came in: the handlers it asked.
    api = sheets.flows("shop", Level.COMPONENT)
    assert [path.name for path in api.flows] == [PLACED, REFUSED]
    asked = next(path for path in api.flows if path.name == PLACED)
    assert {api.functions[callee] for _, callee, _ in asked.edges} >= {
        FunctionRef(part="shop.app", method="place"),
        FunctionRef(part="shop.app", method="add_health_routes"),
    }


def test_a_flow_in_the_browser_is_told_with_its_pages_and_the_routes_it_asked(
    system: StaticScan, browsed: Recording
) -> None:
    board = Board(scan=system, routes=Routes(scan=system))
    view = TextView(board=board)
    listed = view.flows(browsed)
    assert listed[0] == "3 flows, Playwright exit code 0"
    assert listed[1].endswith("; GET /orders/status/health, POST /orders/{item}, PAGE /orders)")
    flow = one(browsed, PLACED)
    coverage = flow_coverage(board, flow)
    told = view.flow(flow, FlowTrace(flow=flow, sent=board.sent(flow)).roots(), coverage)
    assert any(line.endswith("⇢ POST /orders/{item}  shop.app.place") for line in told)
    # The flow took the handler it asked; what the handler runs is the API's own.
    assert coverage.handlers == (f"{PAGE}.constructor",)
    assert "shop.app.place" in coverage.taken
    assert "shop.store.MemoryOrders.place" not in coverage.reachable


def test_a_flow_in_the_browser_measures_its_calls_into_libraries(browsed: Recording) -> None:
    calls = {(call.caller, call.library, call.function): call for call in one(browsed, PLACED).library_calls}
    posted = calls[f"{API}.place", "@angular/common", "HttpClient.post"]
    assert (posted.count, posted.returns, posted.raises) == (1, ("Observable",), ())
    # The clock of a page is coarse: a call that comes back at once may take no time it can tell.
    assert posted.seconds is not None
    assert posted.seconds >= 0
    assert calls[f"{API}.place", "rxjs", "firstValueFrom"].returns == ("Promise",)
    # A signal that is set gives nothing back; the field of the page that holds one is made by a call.
    assert calls[f"{PAGE}.place", "@angular/core", "WritableSignal.set"].returns == ("void",)
    assert calls[f"{PAGE}.count", "@angular/core", "computed"].count == 1


def test_a_detour_of_a_flow_in_the_browser_stands_at_the_part_that_made_it(
    system: StaticScan, browsed: Recording
) -> None:
    sheets = Sheets(board=Board(scan=system, routes=Routes(scan=system)), recording=browsed)
    flows = sheets.flows("storefront.app.orders", Level.COMPONENT)
    placed = next(path for path in flows.flows if path.name == PLACED)
    made = {(flows.functions[detour.caller], detour.library, detour.function) for detour in placed.detours}
    assert (FunctionRef(part=API, method="place"), "@angular/common", "HttpClient.post") in made
    assert (FunctionRef(part=API, method="keep"), "@angular/core", "WritableSignal.update") in made


def test_playwright_keeps_its_results_in_its_own_folder(shopfront: Target, browsed: Recording) -> None:
    # The setup of a run may keep what it needs there, and count on Playwright emptying the folder first.
    assert browsed.flows
    assert (shopfront.root / "web" / "test-results" / ".last-run.json").is_file()


def test_a_flow_lasts_as_long_as_its_test(tmp_path: Path) -> None:
    # A worker writes its flows again as each test ends: a flow does not last until the last of them is written.
    spec = tmp_path / "e2e" / "a.spec.ts"
    spec.parent.mkdir()
    spec.write_text("", encoding="utf-8")
    with as_file(files("schematic.probes")) as probes:
        script = f"""
const {{ Flows, Table }} = require({json.dumps(str(probes / "browser_hook.cjs"))});
const settings = {{ root: {json.dumps(str(tmp_path))}, out: {json.dumps(str(tmp_path / "out"))} }};
const flows = new Flows(settings, new Table({{ files: {{}}, templates: {{}} }}));
const test = (testId, duration) => ({{
  testId, retry: 0, file: {json.dumps(str(spec))}, titlePath: ['a.spec.ts', testId], status: 'passed', duration,
}});
const over = flows.of(test('over', 1200));
const running = flows.of(test('running', 0));
setTimeout(() => console.log(JSON.stringify([over, running].map((flow) => flows.json(flow).seconds))), 200);
"""
        done = subprocess.run([str(node()), "-e", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    over, running = json.loads(done.stdout)
    # Playwright tells how long a test took once it is over; a test that still runs lasted until its page was heard.
    assert over == 1.2
    assert running < 0.1


def test_a_test_that_is_tried_again_keeps_the_flow_of_its_last_try() -> None:
    # A test that failed is tried again in a new worker, which keeps a flow of its own.
    tries = [
        {"test": "e2e/a.spec.ts::first", "outcome": "passed", "started": 3},
        {"test": "e2e/a.spec.ts::second", "outcome": "passed", "started": 2},
        {"test": "e2e/a.spec.ts::first", "outcome": "failed", "started": 1},
    ]
    with as_file(files("schematic.probes")) as probes:
        recorder = json.dumps((probes / "browser_recorder.mjs").as_uri())
        told = f"console.log(JSON.stringify(flowsOf({json.dumps(tries)})));"
        script = f"const {{ flowsOf }} = await import({recorder}); {told}"
        done = subprocess.run(
            [str(node()), "--input-type=module", "-e", script], capture_output=True, text=True, check=False
        )
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == [
        {"test": "e2e/a.spec.ts::first", "outcome": "passed"},
        {"test": "e2e/a.spec.ts::second", "outcome": "passed"},
    ]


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
