"""The sheets of every project, as JSON, for the hub of the schematic app.

The hub starts one engine and asks it on a Unix socket in its private run folder, naming the project of each request
with `?project=`. Only the hub's user can open the socket; the hub decides which projects are asked for.

Windows has no such socket: there the engine listens on a port of 127.0.0.1 and answers the requests that carry the
token the hub started it with.
"""

import json
import os
import secrets
import socket
import sys
import threading
import traceback
from collections import OrderedDict
from collections.abc import Callable
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import BaseServer, ThreadingMixIn, ThreadingTCPServer
from typing import TextIO
from urllib.parse import parse_qs, unquote, urlsplit

from pydantic import BaseModel

from schematic.api import answer
from schematic.errors import AmbiguousNameError, MissingResultError, SchematicError, UnknownNameError
from schematic.scan import FROZEN
from schematic.states import States
from schematic.target import Results

if sys.platform != "win32":
    from socketserver import UnixStreamServer

JSON = "application/json"
KEPT_PROJECTS = 6


class Kept(BaseModel):
    """When a project's scan and its recordings were last written, in milliseconds since the epoch; None if never."""

    model_config = FROZEN

    scanned_at: int | None
    recorded_at: int | None


def kept(results: Results) -> Kept:
    def written(*paths: Path) -> int | None:
        times = [path.stat().st_mtime_ns // 1_000_000 for path in paths if path.is_file()]
        return max(times) if times else None

    return Kept(
        scanned_at=written(results.scan_file),
        recorded_at=written(results.recording_file, results.browser_recording_file),
    )


class Engine:
    """The states of the projects asked for, kept while their results stay as they are.

    A scan or a recording written since a project was last asked for drops what was built from the one before. The
    projects asked for most recently are kept; the others are built again when they are next asked for.
    """

    def __init__(self, *, kept: int = KEPT_PROJECTS) -> None:
        self._kept = kept
        self._lock = threading.Lock()
        self._projects: OrderedDict[Path, tuple[tuple[int, ...], States]] = OrderedDict()

    def states(self, project: Path) -> States:
        results = Results.of(project)
        stamp = results.stamp()
        with self._lock:
            found = self._projects.get(project)
            if found is None or found[0] != stamp:
                found = (stamp, States(results=results, root=project))
                self._projects[project] = found
            self._projects.move_to_end(project)
            while len(self._projects) > self._kept:
                self._projects.popitem(last=False)
            return found[1]


if sys.platform != "win32":

    class _UnixHttpServer(ThreadingMixIn, UnixStreamServer):
        daemon_threads = True

    class EngineServer:
        """Serves an engine on a Unix socket that only this user may open."""

        def __init__(self, *, engine: Engine, path: Path) -> None:
            path.unlink(missing_ok=True)
            self.path = path
            self._server = _UnixHttpServer(str(path), partial(EngineRequests, engine=engine))
            path.chmod(0o600)

        def serve_forever(self) -> None:
            self._server.serve_forever()

        def stop(self) -> None:
            """Ends `serve_forever`, from another thread."""
            self._server.shutdown()

        def close(self) -> None:
            self._server.shutdown()
            self._server.server_close()
            self.path.unlink(missing_ok=True)


class _LoopbackHttpServer(ThreadingTCPServer):
    daemon_threads = True
    # Windows gives a port that may be used again to a second program that asks for it: this one stays the engine's.
    allow_reuse_address = False


class LoopbackEngineServer:
    """Serves an engine on a port of 127.0.0.1, where there is no Unix socket to serve it on (Windows).

    Any program on the machine can open the port, so what a Unix socket's mode does is done by a token: each request
    carries the one the hub started the engine with (`x-engine-token`), and names this address as its host, which a
    web page's request to a name that was made to mean 127.0.0.1 does not.
    """

    def __init__(self, *, engine: Engine, token: str) -> None:
        if token == "":
            raise ValueError("an engine on a port needs a token")
        self._server = _LoopbackHttpServer(("127.0.0.1", 0), partial(EngineRequests, engine=engine, token=token))
        self.port: int = self._server.server_address[1]

    def serve_forever(self) -> None:
        self._server.serve_forever()

    def stop(self) -> None:
        """Ends `serve_forever`, from another thread."""
        self._server.shutdown()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


class EngineRequests(BaseHTTPRequestHandler):
    """`GET /<path>?project=<folder>&…`: what `answer` gives at that path, for that project.

    `GET /results?project=<folder>` tells when its scan and recordings were last written.
    """

    def __init__(
        self,
        request: socket.socket | tuple[bytes, socket.socket],
        client_address: str | tuple[str, int],
        server: BaseServer,
        *,
        engine: Engine,
        token: str | None = None,
    ) -> None:
        self._engine = engine
        self._token = token
        super().__init__(request, client_address, server)

    def address_string(self) -> str:
        # A Unix socket has no client address.
        return "hub"

    def _from_the_hub(self, token: str) -> bool:
        port: int = self.connection.getsockname()[1]
        named = self.headers.get("host", "") == f"127.0.0.1:{port}"
        return named and secrets.compare_digest(self.headers.get("x-engine-token", "").encode(), token.encode())

    def do_GET(self) -> None:
        if self._token is not None and not self._from_the_hub(self._token):
            self._fail(HTTPStatus.FORBIDDEN, "forbidden", "not the hub")
            return
        address = urlsplit(self.path)
        query = parse_qs(address.query)
        projects = query.pop("project", [])
        if len(projects) != 1 or not Path(projects[0]).is_absolute():
            self._fail(HTTPStatus.BAD_REQUEST, "bad", "name one project folder, as an absolute path, with ?project=")
            return
        parts = [unquote(part) for part in address.path.strip("/").split("/")]
        project = Path(projects[0])
        try:
            if parts == ["results"]:
                body: BaseModel | None = kept(Results.of(project))
            else:
                body = answer(self._engine.states(project), parts, query)
        except MissingResultError as error:
            self._fail(HTTPStatus.NOT_FOUND, "missing", str(error))
        except (UnknownNameError, AmbiguousNameError) as error:
            self._fail(HTTPStatus.NOT_FOUND, "unknown", str(error))
        except SchematicError as error:
            self._fail(HTTPStatus.UNPROCESSABLE_ENTITY, "failed", str(error))
        except Exception as error:  # one request failing must not end the engine
            traceback.print_exc(file=sys.stderr)
            self._fail(HTTPStatus.INTERNAL_SERVER_ERROR, "failed", f"{type(error).__name__}: {error}")
        else:
            if body is None:
                self._fail(HTTPStatus.NOT_FOUND, "unknown", f"nothing at {address.path}")
            else:
                self._send(HTTPStatus.OK, body.model_dump_json().encode())

    def log_message(self, format: str, *args: object) -> None:
        return

    def _fail(self, status: HTTPStatus, kind: str, detail: str) -> None:
        self._send(status, json.dumps({"detail": detail, "kind": kind}).encode())

    def _send(self, status: HTTPStatus, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", JSON)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def stop_at_end_of(stream: TextIO, stop: Callable[[], None]) -> threading.Thread:
    """Calls `stop` once the stream ends: the hub holds the engine's standard input open for as long as it runs."""

    def wait() -> None:
        while stream.read(4096):
            pass
        stop()

    thread = threading.Thread(target=wait, daemon=True)
    thread.start()
    return thread


TOKEN_VARIABLE = "SCHEMATIC_ENGINE_TOKEN"  # noqa: S105 - the variable's name, not a token


def serve_engine_on_loopback(*, until_eof: bool) -> None:
    """Serves on a free port of 127.0.0.1 and says which, to the token in the environment (never a command line)."""
    token = os.environ.get(TOKEN_VARIABLE, "")
    if token == "":
        raise SchematicError(f"`schematic engine --tcp` takes the token its requests carry from {TOKEN_VARIABLE}")
    server = LoopbackEngineServer(engine=Engine(), token=token)
    if until_eof:
        stop_at_end_of(sys.stdin, server.stop)
    sys.stdout.write(f"schematic engine on http://127.0.0.1:{server.port} (pid {os.getpid()})\n")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()


if sys.platform != "win32":

    def serve_engine(path: Path, *, until_eof: bool) -> None:
        server = EngineServer(engine=Engine(), path=path)
        if until_eof:
            stop_at_end_of(sys.stdin, server.stop)
        sys.stdout.write(f"schematic engine on {path} (pid {os.getpid()})\n")
        sys.stdout.flush()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.close()

else:

    def serve_engine(path: Path, *, until_eof: bool) -> None:
        raise SchematicError("Windows has no Unix socket to serve on: `schematic engine --tcp` serves on a port")
