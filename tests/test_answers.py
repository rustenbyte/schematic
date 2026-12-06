"""Requests of a frontend joined to the routes of an API, on scans written by hand."""

from collections.abc import Sequence

from drawn import answers, board_of, call, external, function, module, request, scan

from schematic.board import Board, Link, LinkKind
from schematic.routes import Base
from schematic.scan import Language

CLIENT = "@angular/common.HttpClient.request"


def system(routes: Sequence[str], asked: Sequence[str]) -> Board:
    """An API that answers `routes` with the handlers `shop.app.r0`, `r1`…, and a page that sends each of `asked`."""
    handlers = [function("shop.app", f"r{index}", decorators=(answers(route),)) for index, route in enumerate(routes)]
    sent = [
        call(
            "front.page.show", CLIENT, line=index + 1, external=external("@angular/common"), requests=(request(label),)
        )
        for index, label in enumerate(asked)
    ]
    return board_of(
        scan(
            packages=("shop", "front"),
            languages=(Language.PYTHON, Language.TYPESCRIPT),
            modules=(module("shop.app", "/project/shop/app.py"), module("front.page", "/project/web/src/page.ts")),
            functions=(*handlers, function("front.page", "show")),
            calls=sent,
        )
    )


def answered(board: Board, label: str) -> list[str]:
    return [route.label for route in board.routes.answering(request(label), "front.page.show")]


def test_a_request_reaches_the_route_its_path_names_under_the_shared_base() -> None:
    board = system(
        ["GET /api/tasks", "POST /api/tasks", "GET /api/tasks/{task}"],
        ["GET ⟨base⟩/tasks", "GET ⟨base⟩/tasks/{taskId}", "POST ⟨base⟩/tasks", "GET /config.json"],
    )
    assert board.routes.base("front") == Base(added=("api",))
    assert answered(board, "GET ⟨base⟩/tasks") == ["GET /api/tasks"]
    assert answered(board, "GET ⟨base⟩/tasks/{taskId}") == ["GET /api/tasks/{task}"]
    assert answered(board, "POST ⟨base⟩/tasks") == ["POST /api/tasks"]
    assert answered(board, "GET /config.json") == []


def test_a_path_written_from_the_root_is_answered_as_written_before_the_base_is_tried() -> None:
    board = system(
        ["GET /api/tasks", "GET /api/health", "GET /api/api/health"],
        ["GET ⟨base⟩/tasks", "GET ⟨base⟩/health", "GET /api/health"],
    )
    assert board.routes.base("front") == Base(added=("api",))
    assert answered(board, "GET /api/health") == ["GET /api/health"]
    assert answered(board, "GET ⟨base⟩/api/health") == ["GET /api/api/health"]


def test_a_start_that_a_proxy_takes_off_is_dropped_from_the_path() -> None:
    board = system(["GET /orders", "GET /baskets"], ["GET /shop/v1/orders", "GET /shop/v1/baskets"])
    assert board.routes.base("front") == Base(dropped=("shop", "v1"))
    assert answered(board, "GET /shop/v1/orders") == ["GET /orders"]
    assert answered(board, "GET /other/v1/orders") == []


def test_the_server_a_url_names_is_no_part_of_its_path() -> None:
    board = system(["GET /orders"], ["GET https://shop.example/orders"])
    assert answered(board, "GET https://shop.example/orders") == ["GET /orders"]


def test_the_route_with_the_most_written_parts_answers() -> None:
    board = system(["GET /orders/{order}", "GET /orders/open"], ["GET /orders/open", "GET /orders/7"])
    assert answered(board, "GET /orders/open") == ["GET /orders/open"]
    assert answered(board, "GET /orders/7") == ["GET /orders/{order}"]


def test_a_part_known_only_where_the_code_runs_fills_a_value_of_a_route_before_a_written_part() -> None:
    board = system(["GET /orders/{order}", "GET /orders/open"], ["GET /orders/⟨id⟩"])
    assert answered(board, "GET /orders/⟨id⟩") == ["GET /orders/{order}"]
    # Where no route takes a value there, it may be any of the written ones.
    only = system(["GET /orders/open", "GET /orders/closed"], ["GET /orders/⟨kind⟩"])
    assert answered(only, "GET /orders/⟨kind⟩") == ["GET /orders/closed", "GET /orders/open"]


def test_a_request_is_answered_by_a_route_of_its_method() -> None:
    board = system(["GET /orders", "POST /orders"], ["POST /orders", "ANY /orders", "PUT /orders"])
    assert answered(board, "POST /orders") == ["POST /orders"]
    assert answered(board, "ANY /orders") == ["GET /orders", "POST /orders"]
    assert answered(board, "PUT /orders") == []


def test_a_request_is_a_step_into_the_handler_of_the_route_that_answers_it() -> None:
    board = system(["GET /api/tasks"], ["GET ⟨base⟩/tasks"])
    assert Link(kind=LinkKind.REQUEST, target="shop.app.r0", line=1, via="GET /api/tasks") in board.links(
        "front.page.show"
    )
