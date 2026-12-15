from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel

from schematic.board import Board
from schematic.errors import MissingResultError, UnknownNameError
from schematic.routes import Routes
from schematic.scan import FROZEN, StaticScan
from schematic.sheets import Sheets
from schematic.target import Results
from schematic.touched import Changes, Touched

WORKING = "working"


class State(BaseModel):
    """A scanned state of the code: the working tree, or a revision; only the working tree has recorded flows."""

    model_config = FROZEN

    id: str
    label: str
    subject: str
    date: str
    flows: bool


class StateList(BaseModel):
    model_config = FROZEN

    current: str
    states: tuple[State, ...]


class States:
    """The scanned states of one project, each drawn as sheets.

    A state's sheets are built the first time they are asked for and then kept, as building them resolves
    every call of the package. With the project's `root`, a comparison of two states also tells which code
    changed line by line (`touched`), as git does; without it, only what the structure changed.
    """

    def __init__(self, *, results: Results, root: Path | None = None) -> None:
        self._results = results
        self._root = root
        self._sheets: dict[str, Sheets] = {}
        self._touched: dict[tuple[str, str], Touched] = {}

    def index(self) -> StateList:
        states: list[State] = []
        if self._results.has_scan():
            scanned = datetime.fromtimestamp(self._results.scan_file.stat().st_mtime, tz=UTC)
            states.append(
                State(
                    id=WORKING,
                    label="working tree",
                    subject="",
                    date=scanned.isoformat(timespec="seconds"),
                    flows=self._results.has_recording(),
                )
            )
        states.extend(
            State(id=found.sha, label=found.label, subject=found.subject, date=found.date, flows=False)
            for found in self._results.revisions()
        )
        if not states:
            raise MissingResultError("no scan yet: run `schematic scan`")
        return StateList(current=states[0].id, states=tuple(states))

    def sheets(self, state_id: str) -> Sheets:
        found = self._sheets.get(state_id)
        if found is None:
            found = self._load(state_id)
            self._sheets[state_id] = found
        return found

    def touched(self, base: str, head: str) -> Touched | None:
        """The names whose code changed from one state to the other, line by line; None without the project.

        Two commits are compared once; a comparison with the working tree each time, as it changes without a scan.
        """
        root = self._root
        if root is None:
            return None
        found = self._touched.get((base, head))
        if found is None:
            found = Changes(root=root).touched(self._side(base, root), self._side(head, root))
            if WORKING not in (base, head):
                self._touched[(base, head)] = found
        return found

    def _side(self, state_id: str, root: Path) -> tuple[str | None, StaticScan, Path]:
        """A state as a comparison of lines takes it: its commit (none for the working tree), its scan, its folder."""
        scan = self.sheets(state_id).scan
        if state_id == WORKING:
            return None, scan, root
        return state_id, scan, self._results.directory / "exports" / state_id

    def _load(self, state_id: str) -> Sheets:
        if state_id == WORKING:
            scan = self._results.scan()
            recording = self._results.recording() if self._results.has_recording() else None
        elif state_id in {found.sha for found in self._results.revisions()}:
            scan = self._results.revision_scan(state_id)
            recording = None
        else:
            raise UnknownNameError(f"no state {state_id!r}")
        return Sheets(board=Board(scan=scan, routes=Routes(scan=scan)), recording=recording)
