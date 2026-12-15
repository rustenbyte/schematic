from pathlib import Path

import pytest

from schematic.board import Board
from schematic.errors import MissingResultError, ProbeFailedError, TargetError
from schematic.recording import PLAYWRIGHT, PYTEST, Flow, RaiseStep, Recording
from schematic.target import Results, Target, is_package
from schematic.trace import flow_coverage


def test_each_test_is_a_flow_named_by_its_marker_or_its_id(recording: Recording) -> None:
    assert [(flow.name, flow.outcome) for flow in recording.flows] == [
        ("place an order", "passed"),
        ("place an empty order", "passed"),
        ("place an order through the route", "passed"),
        ("tests/test_orders.py::test_without_a_flow_name", "passed"),
        ("print a receipt", "passed"),
        ("refuse a receipt", "passed"),
    ]


def test_a_flow_records_who_called_whom_in_order(recording: Recording) -> None:
    (flow,) = recording.flow("place an order")
    assert [(edge.caller, edge.callee) for edge in flow.ordered_edges()] == [
        (None, "shop.store.MemoryOrders.__init__"),
        (None, "shop.store.MemoryOrders.place"),
        ("shop.store.MemoryOrders.place", "shop.store.MemoryOrders._count"),
    ]


def test_a_flow_records_where_an_exception_was_raised(recording: Recording) -> None:
    (flow,) = recording.flow("place an empty order")
    assert flow.raises == (
        RaiseStep(
            function="shop.store.MemoryOrders.place", exception="shop.errors.EmptyItemError", origin=True, count=1
        ),
    )


def test_a_flow_through_a_handler_shows_what_it_left_untaken(board: Board, recording: Recording) -> None:
    (flow,) = recording.flow("place an order through the route")
    coverage = flow_coverage(board, flow)
    assert coverage.handlers == ("shop.app.place",)
    assert coverage.missed == {"shop.app.caller_name", "shop.errors.ShopError.__init__"}


def test_results_are_kept_in_the_home_cache_whatever_the_project_path(home: Path, sample: Path) -> None:
    directory = Results.of(sample).directory
    assert directory.parent == home / ".cache" / "schematic"
    assert directory.name.endswith("sample0")


def test_a_recording_written_when_pytest_was_the_only_runner_is_still_read() -> None:
    recording = Recording.model_validate({"package": "shop", "pytest_exit_code": 1, "flows": []})
    assert (recording.packages, recording.runner, recording.exit_code) == (("shop",), PYTEST, 1)


def test_the_flows_of_both_runners_are_read_as_one_recording(tmp_path: Path) -> None:
    results = Results(directory=tmp_path)
    placed = Flow(name="place an order", test="tests/test_orders.py::test_place", outcome="passed", seconds=0.1,
                  edges=(), raises=(), handled=())  # fmt: skip
    opened = Flow(name="open the basket", test="web/e2e/basket.spec.ts::opens the basket", outcome="failed",
                  seconds=0.2, edges=(), raises=(), handled=())  # fmt: skip
    by_pytest = Recording(packages=("shop",), exit_code=0, flows=(placed,))
    in_browser = Recording(packages=("storefront",), exit_code=1, flows=(opened,), runner=PLAYWRIGHT)
    results.recording_file.write_text(by_pytest.model_dump_json(), encoding="utf-8")
    assert results.recording() == by_pytest
    results.browser_recording_file.write_text(in_browser.model_dump_json(), encoding="utf-8")
    assert results.recordings() == (by_pytest, in_browser)
    assert results.recording() == Recording(
        packages=("shop", "storefront"), exit_code=1, flows=(placed, opened), runner="pytest, Playwright"
    )


def test_without_a_recording_there_are_no_flows_to_read(tmp_path: Path) -> None:
    results = Results(directory=tmp_path)
    assert not results.has_recording()
    with pytest.raises(MissingResultError, match="no recording yet"):
        results.recording()


def test_a_namespace_package_is_a_package(tmp_path: Path) -> None:
    (tmp_path / "backend" / "services").mkdir(parents=True)
    (tmp_path / "backend" / "services" / "store.py").write_text("", encoding="utf-8")
    (tmp_path / "empty").mkdir()
    assert is_package(tmp_path / "backend")
    assert not is_package(tmp_path / "empty")
    assert not is_package(tmp_path / "absent")


def test_a_folder_without_modules_is_not_a_target(tmp_path: Path) -> None:
    (tmp_path / "src" / "empty").mkdir(parents=True)
    with pytest.raises(TargetError, match="no package 'empty'"):
        Target.at(tmp_path, packages=("empty",))


def test_a_probe_that_fails_is_reported(broken_target: Target) -> None:
    with pytest.raises(ProbeFailedError, match=r"static_scan\.py stopped with exit code"):
        broken_target.scan(output=broken_target.root / "broken" / "scan.json")


def test_a_flow_records_its_calls_into_libraries_and_what_came_back(recording: Recording) -> None:
    (flow,) = recording.flow("print a receipt")
    assert [(call.caller, call.module, call.function, call.count, call.returns) for call in flow.library_calls] == [
        ("shop.receipts.receipt", "pydantic.main", "BaseModel.model_validate", 1, ("shop.receipts.Receipt",)),
        ("shop.receipts.receipt_json", "pydantic_core._pydantic_core", "to_json", 1, ()),
    ]
    assert all(call.seconds is not None for call in flow.library_calls)
    assert [call.library for call in flow.library_calls] == ["pydantic", "pydantic_core"]


def test_a_call_into_a_library_that_raises_records_the_exception(recording: Recording) -> None:
    (flow,) = recording.flow("refuse a receipt")
    assert [(call.function, call.returns, call.raises) for call in flow.library_calls] == [
        ("BaseModel.model_validate", (), ("pydantic_core._pydantic_core.ValidationError",)),
    ]


def test_calls_into_the_standard_library_and_the_tests_are_not_library_calls(recording: Recording) -> None:
    (flow,) = recording.flow("place an order")
    assert flow.library_calls == ()
