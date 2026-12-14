"""The answers about one project's sheets: what the engine serves for each project, by path."""

from pydantic import BaseModel

from schematic.changes import Comparison
from schematic.errors import UnknownNameError
from schematic.sheets import Level, Sheets
from schematic.states import States


def answer(states: States, parts: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    """What is answered at a path (its parts, as `states/working/sheets`) for one project's states; None for nothing."""
    match parts:
        case ["states"]:
            return states.index()
        case ["states", state, "data"]:
            return states.sheets(state).data(query.get("call", []))
        case ["states", state, *rest]:
            return _state(states.sheets(state), rest, query)
        case ["compare", base, head, *rest]:
            comparison = Comparison(base=states.sheets(base), head=states.sheets(head), base_id=base, head_id=head)
            return _compare(comparison, rest, query)
    return None


def _state(sheets: Sheets, rest: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    match rest:
        case ["sheets"]:
            return sheets.index()
        case ["sheets", sheet_id]:
            return sheets.sheet(sheet_id, level_of(query))
        case ["sheets", sheet_id, "flows"]:
            return sheets.flows(sheet_id, level_of(query))
        case ["point"]:
            sheet = query.get("sheet", [None])[-1]
            return sheets.point(query.get("name", []), sheet=sheet, level=level_of(query) if "level" in query else None)
        case ["parts", part_id]:
            return sheets.detail(part_id, folder=query.get("kind") == ["package"])
    return None


def _compare(comparison: Comparison, rest: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    match rest:
        case []:
            return comparison.index()
        case ["sheets", sheet_id]:
            return comparison.sheet(sheet_id, level_of(query))
    return None


def level_of(query: dict[str, list[str]]) -> Level:
    """The C4 level asked for with `?level=`, Container when none is."""
    asked = query.get("level", [Level.CONTAINER.value])[-1]
    try:
        return Level(asked)
    except ValueError:
        raise UnknownNameError(f"no level {asked!r}") from None
