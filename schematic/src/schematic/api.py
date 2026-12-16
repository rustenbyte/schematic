"""The answers about one project's sheets: what the engine serves for each project, by path."""

from pydantic import BaseModel, ValidationError

from schematic.changes import Comparison
from schematic.errors import SchematicError, UnknownNameError
from schematic.proposals import Asked, Proposal, plan, propose
from schematic.sheets import Level, Sheets
from schematic.states import States


def answer(states: States, parts: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    """What is answered at a path (its parts, as `states/working/sheets`) for one project's states; None for nothing."""
    match parts:
        case ["states"]:
            return states.index()
        case ["states", state, "data"]:
            return states.sheets(state).data(query.get("call", []))
        case ["states", state, "plan"] | ["states", state, "sheets", _, "proposed"]:
            return _planned(states.sheets(state), state, parts[2:], query)
        case ["states", state, *rest]:
            return _state(states.sheets(state), rest, query)
        case ["compare", base, head, *rest]:
            comparison = Comparison(
                base=states.sheets(base),
                head=states.sheets(head),
                base_id=base,
                head_id=head,
                touched=states.touched(base, head),
            )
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
        case ["point" | "find" | "outline" as asked]:
            return _named(sheets, asked, query)
        case ["parts", part_id]:
            return sheets.detail(part_id, folder=query.get("kind") == ["package"])
    return None


def _named(sheets: Sheets, asked: str, query: dict[str, list[str]]) -> BaseModel:
    """What a state's names answer: where the elements `?name=` names stand (`point`), what a part of a name finds
    (`find`, with `?q=`), or all of them as a tree (`outline`)."""
    if asked == "outline":
        return sheets.outline()
    if asked == "find":
        return sheets.find(query.get("q", [""])[-1], limit=limit_of(query))
    sheet = query.get("sheet", [None])[-1]
    return sheets.point(query.get("name", []), sheet=sheet, level=level_of(query) if "level" in query else None)


def _planned(sheets: Sheets, state: str, rest: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    """A plan placed on the state's sheets, and a sheet drawn with it: `?proposal=` gives it as JSON."""
    match rest:
        case ["plan"]:
            sheet = query.get("sheet", [None])[-1]
            level = level_of(query) if "level" in query else None
            return plan(sheets, read(Asked, query), sheet=sheet, level=level)
        case ["sheets", sheet_id, "proposed"]:
            return propose(sheets, sheet_id, level_of(query), read(Proposal, query), state=state)
    return None


def _compare(comparison: Comparison, rest: list[str], query: dict[str, list[str]]) -> BaseModel | None:
    match rest:
        case []:
            return comparison.index()
        case ["sheets", sheet_id]:
            return comparison.sheet(sheet_id, level_of(query))
    return None


def read[T: BaseModel](model: type[T], query: dict[str, list[str]]) -> T:
    """The proposal given as JSON with `?proposal=`: what a plan touches, as named or as placed."""
    try:
        return model.model_validate_json(query.get("proposal", ["{}"])[-1])
    except ValidationError as error:
        raise SchematicError(f"not a proposal: {error.errors()[0]['msg']}") from None


def limit_of(query: dict[str, list[str]]) -> int:
    """How many matches a search is asked for with `?limit=`, 50 when it says none."""
    asked = query.get("limit", ["50"])[-1]
    if not asked.isascii() or not asked.isdigit():
        raise SchematicError(f"no limit {asked!r}")
    return int(asked)


def level_of(query: dict[str, list[str]]) -> Level:
    """The C4 level asked for with `?level=`, Container when none is."""
    asked = query.get("level", [Level.CONTAINER.value])[-1]
    try:
        return Level(asked)
    except ValueError:
        raise UnknownNameError(f"no level {asked!r}") from None
