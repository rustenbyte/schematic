import io
import json
import os
import socket
import sys
import tempfile
import threading
from collections.abc import Iterator
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import quote

import pytest

# Windows has no Unix socket: conftest.py leaves this file out there, and test_engine_loopback.py tests the engine.
assert sys.platform != "win32"

from schematic.engine import Engine, EngineServer, stop_at_end_of  # noqa: E402 - after the platform is known
from schematic.target import Results  # noqa: E402


class UnixConnection(HTTPConnection):
    def __init__(self, path: Path) -> None:
        super().__init__("engine")
        self._path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(str(self._path))


@pytest.fixture
def engine_socket() -> Iterator[Path]:
    # A socket's path must be short: the folder of a test's tmp_path may be too deep for one.
    with tempfile.TemporaryDirectory(prefix="se") as folder:
        yield Path(folder) / "engine.sock"


@pytest.fixture
def served(results: Results, engine_socket: Path) -> Iterator[EngineServer]:
    server = EngineServer(engine=Engine(), path=engine_socket)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    yield server
    server.close()
    thread.join()


def get(server: EngineServer, path: str) -> tuple[int, dict[str, object]]:
    connection = UnixConnection(server.path)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        body: dict[str, object] = json.loads(response.read())
        return response.status, body
    finally:
        connection.close()


def test_the_states_of_a_project_are_served_for_its_folder(served: EngineServer, sample: Path) -> None:
    status, body = get(served, f"/states?project={quote(str(sample))}")
    assert (status, body["current"]) == (200, "working")


def test_a_sheet_is_served_as_serve_serves_it_below_api(served: EngineServer, sample: Path) -> None:
    status, body = get(served, f"/states/working/sheets/shop?level=context&project={quote(str(sample))}")
    assert (status, body["level"]) == (200, "context")


def test_a_project_without_a_scan_answers_missing(served: EngineServer, tmp_path: Path) -> None:
    status, body = get(served, f"/states?project={quote(str(tmp_path / 'elsewhere'))}")
    assert (status, body["kind"]) == (404, "missing")


def test_an_unknown_sheet_answers_unknown(served: EngineServer, sample: Path) -> None:
    status, body = get(served, f"/states/working/sheets/basket?project={quote(str(sample))}")
    assert (status, body) == (404, {"detail": "no sheet 'basket'", "kind": "unknown"})


def test_the_results_tell_when_the_scan_was_written(served: EngineServer, results: Results, sample: Path) -> None:
    status, body = get(served, f"/results?project={quote(str(sample))}")
    assert (status, body["scanned_at"]) == (200, results.scan_file.stat().st_mtime_ns // 1_000_000)
    assert body["recorded_at"] is not None


def test_the_results_of_a_project_never_scanned_are_none(served: EngineServer, tmp_path: Path) -> None:
    status, body = get(served, f"/results?project={quote(str(tmp_path))}")
    assert (status, body) == (200, {"scanned_at": None, "recorded_at": None})


def test_a_request_names_one_project_by_its_whole_path(served: EngineServer) -> None:
    assert get(served, "/states")[0] == 400
    assert get(served, "/states?project=shop")[0] == 400


def test_only_its_user_may_open_the_socket(served: EngineServer) -> None:
    assert served.path.stat().st_mode & 0o777 == 0o600


def test_a_new_scan_is_read_again_and_an_unchanged_one_is_kept(results: Results, sample: Path) -> None:
    engine = Engine()
    first = engine.states(sample)
    assert engine.states(sample) is first
    stat = results.scan_file.stat()
    os.utime(results.scan_file, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
    assert engine.states(sample) is not first


def test_the_projects_asked_for_least_recently_are_let_go(results: Results, sample: Path, tmp_path: Path) -> None:
    engine = Engine(kept=1)
    first = engine.states(sample)
    engine.states(tmp_path)
    assert engine.states(sample) is not first


def test_the_engine_stops_when_its_input_ends() -> None:
    stopped = threading.Event()
    stop_at_end_of(io.StringIO("still here\n"), stopped.set).join(timeout=5)
    assert stopped.is_set()
