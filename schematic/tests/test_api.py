import json
from urllib.parse import parse_qs, unquote, urlsplit

import pytest

from schematic.api import answer
from schematic.errors import SchematicError, UnknownNameError
from schematic.states import States
from schematic.target import Results


@pytest.fixture
def states(results: Results) -> States:
    return States(results=results)


def ask(states: States, path: str) -> str:
    """The JSON the engine would send for `path`."""
    address = urlsplit(path)
    body = answer(states, [unquote(part) for part in address.path.split("/")], parse_qs(address.query))
    assert body is not None, path
    return body.model_dump_json()


def test_the_index_of_sheets_is_answered(states: States) -> None:
    assert [sheet["id"] for sheet in json.loads(ask(states, "states/working/sheets"))["sheets"]] == ["shop"]


def test_a_sheet_and_its_flows_are_answered(states: States) -> None:
    sheet = json.loads(ask(states, "states/working/sheets/shop?level=component"))
    flows = json.loads(ask(states, "states/working/sheets/shop/flows?level=component"))
    assert [part["title"] for part in sheet["parts"]] == [
        "app",
        "errors",
        "Refusal",
        "receipts",
        "MemoryOrders",
        "SystemClock",
        "fastapi",
        "pydantic",
        "pydantic_core",
    ]
    assert len(flows["flows"]) == 6


def test_the_details_of_a_part_are_answered(states: States) -> None:
    detail = json.loads(ask(states, "states/working/parts/shop.store.MemoryOrders"))
    assert (detail["title"], detail["implements"]) == ("MemoryOrders", ["shop.ports.Orders"])


def test_the_data_of_calls_is_answered(states: States) -> None:
    data = json.loads(ask(states, "states/working/data?call=shop.errors%7Crefusal"))
    assert (data["signatures"][0]["returns"], [t["title"] for t in data["types"]]) == (
        "shop.errors.Refusal",
        ["Refusal"],
    )


def test_an_unknown_sheet_is_refused(states: States) -> None:
    with pytest.raises(UnknownNameError, match="no sheet 'basket'"):
        json.loads(ask(states, "states/working/sheets/basket"))


def test_the_states_list_the_working_tree_first(states: States) -> None:
    answered = json.loads(ask(states, "states"))
    assert (answered["current"], [state["id"] for state in answered["states"]]) == ("working", ["working"])


def test_an_unknown_state_is_refused(states: States) -> None:
    with pytest.raises(UnknownNameError, match="no state 'v9'"):
        json.loads(ask(states, "states/v9/sheets"))


def test_a_sheet_is_drawn_at_the_container_level_unless_another_is_asked_for(states: States) -> None:
    sheet = json.loads(ask(states, "states/working/sheets/shop"))
    context = json.loads(ask(states, "states/working/sheets/shop?level=context"))
    assert (sheet["level"], [part["title"] for part in context["parts"]]) == (
        "container",
        ["shop", "fastapi", "pydantic", "pydantic_core"],
    )


def test_an_unknown_level_is_refused(states: States) -> None:
    with pytest.raises(UnknownNameError, match="no level 'deployment'"):
        json.loads(ask(states, "states/working/sheets/shop?level=deployment"))


def test_a_folder_box_is_detailed_as_a_folder_when_asked(states: States) -> None:
    detail = json.loads(ask(states, "states/working/parts/shop?kind=package"))
    assert (detail["kind"], detail["title"]) == ("package", "shop")


def test_a_path_with_nothing_there_has_no_answer(states: States) -> None:
    assert answer(states, ["sheets"], {}) is None


def test_named_elements_are_pointed_at_on_a_sheet(states: States) -> None:
    pointing = json.loads(ask(states, "states/working/point?name=MemoryOrders&name=fastapi&name=basket"))
    assert (pointing["sheet"], pointing["level"]) == ("shop", "component")
    assert [(found["name"], found["id"], found["kind"]) for found in pointing["found"]] == [
        ("MemoryOrders", "shop.store.MemoryOrders", "class"),
        ("fastapi", "library:fastapi", "library"),
    ]
    assert pointing["unknown"] == [{"name": "basket", "candidates": []}]
    chosen = json.loads(ask(states, "states/working/point?name=shop.store&sheet=shop&level=context"))
    assert (chosen["sheet"], chosen["level"]) == ("shop", "context")


def test_a_search_is_answered_with_what_it_found(states: States) -> None:
    finding = json.loads(ask(states, "states/working/find?q=ShopError&limit=1"))
    assert finding["total"] == 2
    assert [(found["name"], found["kind"], found["id"]) for found in finding["matches"]] == [
        ("ShopError", "class", "shop.errors"),
    ]
    assert json.loads(ask(states, "states/working/find")) == {"matches": [], "total": 0}
    with pytest.raises(SchematicError, match="no limit 'many'"):
        ask(states, "states/working/find?q=shop&limit=many")


def test_the_outline_is_answered_with_a_class_of_data_drawn_by_its_file(states: States) -> None:
    nodes = {node["key"]: node for node in json.loads(ask(states, "states/working/outline"))["nodes"]}
    assert (nodes["shop"]["holder"], nodes["shop"]["kind"]) == (None, "folder")
    assert (nodes["shop.errors"]["holder"], nodes["shop.errors"]["name"]) == ("shop", "errors.py")
    assert (nodes["shop.errors.ShopError"]["holder"], nodes["shop.errors.ShopError"]["id"]) == (
        "shop.errors",
        "shop.errors",
    )
    assert nodes["shop.store.MemoryOrders"]["id"] == "shop.store.MemoryOrders"
