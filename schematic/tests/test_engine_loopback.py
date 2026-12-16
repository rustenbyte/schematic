import json
import threading
from collections.abc import Iterator
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import quote

import pytest

from schematic.engine import TOKEN_VARIABLE, Engine, LoopbackEngineServer, serve_engine_on_loopback
from schematic.errors import SchematicError
from schematic.target import Results

TOKEN = "the-hub's-token"  # noqa: S105 - a stand-in


@pytest.fixture
def served(results: Results) -> Iterator[LoopbackEngineServer]:
    server = LoopbackEngineServer(engine=Engine(), token=TOKEN)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    yield server
    server.close()
    thread.join()


def get(
    server: LoopbackEngineServer, path: str, *, given: str | None = TOKEN, host: str | None = None
) -> tuple[int, dict[str, object]]:
    connection = HTTPConnection("127.0.0.1", server.port)
    headers = {} if given is None else {"x-engine-token": given}
    try:
        connection.putrequest("GET", path, skip_host=host is not None)
        if host is not None:
            connection.putheader("Host", host)
        for name, value in headers.items():
            connection.putheader(name, value)
        connection.endheaders()
        response = connection.getresponse()
        body: dict[str, object] = json.loads(response.read())
        return response.status, body
    finally:
        connection.close()


def test_the_states_of_a_project_are_served_on_a_port_of_this_machine(
    served: LoopbackEngineServer, sample: Path
) -> None:
    status, body = get(served, f"/states?project={quote(str(sample))}")
    assert (status, body["current"]) == (200, "working")


def test_a_request_without_the_hubs_token_is_refused(served: LoopbackEngineServer, sample: Path) -> None:
    path = f"/states?project={quote(str(sample))}"
    assert get(served, path, given=None) == (403, {"detail": "not the hub", "kind": "forbidden"})
    assert get(served, path, given="another")[0] == 403
    assert get(served, path, given="tökén")[0] == 403


def test_a_request_for_another_host_is_refused(served: LoopbackEngineServer, sample: Path) -> None:
    # A web page that made its own name mean 127.0.0.1 asks for that name, not for this address.
    path = f"/states?project={quote(str(sample))}"
    assert get(served, path, host=f"evil.example:{served.port}")[0] == 403
    assert get(served, path, host=f"127.0.0.1:{served.port}")[0] == 200


def test_an_engine_on_a_port_is_not_started_without_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(TOKEN_VARIABLE, raising=False)
    with pytest.raises(SchematicError, match=TOKEN_VARIABLE):
        serve_engine_on_loopback(until_eof=False)
    with pytest.raises(ValueError, match="needs a token"):
        LoopbackEngineServer(engine=Engine(), token="")
