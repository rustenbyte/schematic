"""Requests of a frontend joined to the routes of an API, on scans written by hand."""

from collections.abc import Sequence

from drawn import answers, board_of, call, external, function, module, mount, request, route, scan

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


def two_routers(asked: dict[str, Sequence[str]]) -> Board:
    """A crate that serves a main router and an admin router with paths alike, and a package that sends each list."""
    main = [("GET", "/api/clubs", "list_clubs"), ("GET", "/api/clubs/{id}", "club"), ("GET", "/api/me", "me")]
    admin = [("GET", "/api/clubs", "all_clubs"), ("GET", "/api/clubs/{id}", "any_club"), ("GET", "/api/audit", "log")]
    routes = [
        *(
            route("/" + path.split("/", 2)[2], f"api.clubs.{handler}", "api.clubs.routes", method)
            for method, path, handler in main[:2]
        ),
        route("/api/me", "api.me", "api.app"),
        route("/api/teams", "api.teams", "api.app"),
        *(route(path, f"api.admin.{handler}", "api.admin.router", method) for method, path, handler in admin),
    ]
    sent = [
        call(
            f"{package}.page.show",
            CLIENT,
            line=index + 1,
            external=external("@angular/common"),
            requests=(request(label),),
        )
        for package, labels in asked.items()
        for index, label in enumerate(labels)
    ]
    return board_of(
        scan(
            packages=("api", *asked),
            languages=(Language.RUST, *(Language.TYPESCRIPT for _ in asked)),
            modules=(
                module("api", "/project/backend/src/main.rs"),
                *(module(f"{package}.page", f"/project/{package}/src/page.ts") for package in asked),
            ),
            functions=tuple(function(f"{package}.page", "show") for package in asked),
            calls=sent,
            routes=routes,
            mounts=(mount("/api", "api.clubs.routes", "api.app"),),
        )
    )


def handlers(board: Board, label: str, package: str) -> list[str]:
    return [found.handler for found in board.routes.answering(request(label), f"{package}.page.show")]


def test_each_package_asks_the_router_of_which_most_of_its_requests_name_a_route() -> None:
    board = two_routers(
        {
            "front": ["GET /api/clubs", "GET /api/clubs/⟨id⟩", "GET /api/me"],
            "admin": ["GET /api/clubs", "GET /api/clubs/⟨id⟩", "GET /api/audit"],
        }
    )
    assert (board.routes.router("front"), board.routes.router("admin")) == ("api.app", "api.admin.router")
    assert handlers(board, "GET /api/clubs", "front") == ["api.clubs.list_clubs"]
    assert handlers(board, "GET /api/clubs/⟨id⟩", "front") == ["api.clubs.club"]
    assert handlers(board, "GET /api/clubs", "admin") == ["api.admin.all_clubs"]
    assert handlers(board, "GET /api/clubs/⟨id⟩", "admin") == ["api.admin.any_club"]


def test_a_request_that_only_another_router_answers_is_still_answered() -> None:
    board = two_routers({"front": ["GET /api/clubs", "GET /api/me", "GET /api/teams", "GET /api/audit"]})
    assert board.routes.router("front") == "api.app"
    assert handlers(board, "GET /api/audit", "front") == ["api.admin.log"]


def test_where_no_router_leads_a_request_may_reach_either() -> None:
    board = two_routers({"front": ["GET /api/clubs", "GET /api/me", "GET /api/audit"]})
    assert board.routes.router("front") is None
    assert sorted(handlers(board, "GET /api/clubs", "front")) == ["api.admin.all_clubs", "api.clubs.list_clubs"]
