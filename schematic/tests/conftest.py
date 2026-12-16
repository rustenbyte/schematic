import socket
import sys
from pathlib import Path

import pytest
from storefront import node, write, write_storefront

from schematic.board import Board
from schematic.recording import Recording
from schematic.routes import Routes
from schematic.rust.crate import Crate
from schematic.rust.scan import Reading
from schematic.scan import StaticScan
from schematic.scip import read_index
from schematic.target import Package, Results, Target

RUST_SAMPLE = Path(__file__).parent / "rust_sample"

# The engine on a Unix socket: Windows has none, and test_engine_loopback.py tests the engine there.
collect_ignore = ["test_engine.py"] if sys.platform == "win32" else []

SAMPLE = {
    "pyproject.toml": """
[project]
name = "shop"
version = "0"

[tool.pytest.ini_options]
pythonpath = ["src"]
markers = ["flow(name): the use case a test plays"]
""",
    "src/shop/__init__.py": "",
    "src/shop/ports.py": """
from datetime import datetime
from typing import Protocol


class Clock(Protocol):
    def now(self) -> datetime: ...


class Orders(Protocol):
    def place(self, item: str) -> int: ...
""",
    "src/shop/errors.py": """
\"\"\"What the shop refuses to do.\"\"\"

from dataclasses import dataclass


class ShopError(Exception):
    \"\"\"A refusal, with the reason in its message.\"\"\"

    def __init__(self, message: str) -> None:
        super().__init__(message)


class EmptyItemError(ShopError):
    pass


@dataclass(frozen=True)
class Refusal:
    \"\"\"What a refused order was, and why.\"\"\"

    item: str
    reason: str


def refusal(item: str, reason: str) -> Refusal:
    return Refusal(item=item, reason=reason)
""",
    "src/shop/store.py": """
from datetime import UTC, datetime

from shop.errors import EmptyItemError
from shop.ports import Clock


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


class MemoryOrders:
    def __init__(self, *, clock: Clock) -> None:
        self._clock = clock
        self._placed: list[tuple[str, datetime]] = []

    def place(self, item: str) -> int:
        if not item:
            raise EmptyItemError("an order needs an item")
        self._placed.append((item, self._clock.now()))
        return self._count()

    def _count(self) -> int:
        \"\"\"Count every order placed so far.\"\"\"
        return len(self._placed)
""",
    "src/shop/receipts.py": """
\"\"\"Receipts for placed orders.\"\"\"

from pydantic import BaseModel
from pydantic_core import to_json

from shop.ports import Orders


class Receipt(BaseModel):
    \"\"\"What an order came to.\"\"\"

    item: str
    count: int


def receipt(orders: Orders, item: str) -> Receipt:
    return Receipt.model_validate({"item": item, "count": orders.place(item)})


def receipt_json(found: Receipt) -> bytes:
    return to_json(found)
""",
    "src/shop/app.py": """
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI

from shop.ports import Orders
from shop.store import MemoryOrders, SystemClock


def orders() -> Orders:
    return MemoryOrders(clock=SystemClock())


def caller_name() -> str:
    return "guest"


OrdersDep = Annotated[Orders, Depends(orders)]

router = APIRouter(prefix="/orders", dependencies=[Depends(caller_name)])


@router.post("/{item}", operation_id="placeOrder")
def place(item: str, service: OrdersDep) -> int:
    return service.place(item)


def add_health_routes(router: APIRouter, *, path: str) -> None:
    \"\"\"Add a health route under `path`.\"\"\"

    @router.get(f"{path}/health")
    def health() -> str:
        return "ok"


add_health_routes(router, path="/status")

app = FastAPI()
app.include_router(router)
""",
    "tests/test_orders.py": """
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from shop.app import orders, place
from shop.errors import EmptyItemError
from shop.receipts import receipt, receipt_json
from shop.store import MemoryOrders


class FixedClock:
    def now(self) -> datetime:
        return datetime(2026, 1, 1, tzinfo=UTC)


@pytest.mark.flow("place an order")
def test_an_order_is_placed() -> None:
    assert MemoryOrders(clock=FixedClock()).place("tea") == 1


@pytest.mark.flow("place an empty order")
def test_an_empty_order_is_refused() -> None:
    with pytest.raises(EmptyItemError):
        MemoryOrders(clock=FixedClock()).place("")


@pytest.mark.flow("place an order through the route")
def test_the_route_places_an_order() -> None:
    assert place("tea", orders()) == 1


def test_without_a_flow_name() -> None:
    assert MemoryOrders(clock=FixedClock()).place("coffee") == 1


@pytest.mark.flow("print a receipt")
def test_a_receipt_shows_the_order() -> None:
    found = receipt(MemoryOrders(clock=FixedClock()), "tea")
    assert receipt_json(found) == b'{"item":"tea","count":1}'


@pytest.mark.flow("refuse a receipt")
def test_a_receipt_needs_an_item_name() -> None:
    with pytest.raises(ValidationError):
        receipt(MemoryOrders(clock=FixedClock()), 5)  # type: ignore[arg-type]
""",
}


@pytest.fixture(scope="session")
def sample(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("sample")
    write(root, SAMPLE)
    return root


@pytest.fixture(scope="session")
def shopfront(tmp_path_factory: pytest.TempPathFactory) -> Target:
    """The shop with its Angular application: a Python package and a TypeScript one in one project."""
    root = tmp_path_factory.mktemp("shopfront")
    write(root, SAMPLE)
    storefront = Package.typescript("storefront", write_storefront(root))
    return Target(
        root=root,
        packages=(Package.python(root / "src" / "shop"), storefront),
        interpreter=Path(sys.executable),
        node=node(),
    )


@pytest.fixture(scope="session")
def system_file(shopfront: Target, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Where the scan of the shop and its Angular application is kept."""
    output = tmp_path_factory.mktemp("results") / "scan.json"
    shopfront.scan(output=output)
    return output


@pytest.fixture(scope="session")
def system(system_file: Path) -> StaticScan:
    """The scan of the shop and its Angular application."""
    return StaticScan.model_validate_json(system_file.read_bytes())


@pytest.fixture(scope="session")
def browsed(shopfront: Target, system_file: Path, tmp_path_factory: pytest.TempPathFactory) -> Recording:
    """What the Playwright tests of the Angular application ran in a browser, served as it is built for development."""
    with socket.socket() as found:
        found.bind(("127.0.0.1", 0))
        port = found.getsockname()[1]
    with pytest.MonkeyPatch.context() as environment:
        environment.setenv("STOREFRONT_PORT", str(port))
        environment.setenv("NG_CLI_ANALYTICS", "false")
        environment.setenv("CI", "1")
        output = tmp_path_factory.mktemp("results") / "recording.browser.json"
        recording = shopfront.record_browser((), scan=system_file, output=output)
    if not recording.flows:
        pytest.fail(
            "the Angular sample ran in no browser: install one with "
            "`npx --prefix tests/angular playwright install chromium`"
        )
    return recording


@pytest.fixture(scope="session")
def target(sample: Path) -> Target:
    return Target(root=sample, packages=(Package.python(sample / "src" / "shop"),), interpreter=Path(sys.executable))


@pytest.fixture(scope="session")
def scan(target: Target, tmp_path_factory: pytest.TempPathFactory) -> StaticScan:
    return target.scan(output=tmp_path_factory.mktemp("results") / "scan.json")


@pytest.fixture(scope="session")
def recording(target: Target, tmp_path_factory: pytest.TempPathFactory) -> Recording:
    return target.record(("-q", "tests"), output=tmp_path_factory.mktemp("results") / "recording.json")


@pytest.fixture(scope="session")
def board(scan: StaticScan) -> Board:
    return Board(scan=scan, routes=Routes(scan=scan))


@pytest.fixture(scope="session")
def rust_scan() -> StaticScan:
    """The scan of the Rust sample, from the index rust-analyzer made of it: see tests/rust_sample/README.md."""
    index = read_index((RUST_SAMPLE / "index.scip").read_bytes())
    scan = Reading(Crate(index=index, directory=RUST_SAMPLE, package="rust-sample")).scan()
    return scan.model_copy(update={"project": "rust-sample", "sources": (".",)})


@pytest.fixture(scope="session")
def rust_board(rust_scan: StaticScan) -> Board:
    return Board(scan=rust_scan, routes=Routes(scan=rust_scan))


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))  # Path.home() on Windows
    return tmp_path


@pytest.fixture
def results(home: Path, sample: Path, scan: StaticScan, recording: Recording) -> Results:
    kept = Results.of(sample)
    kept.directory.mkdir(parents=True)
    kept.scan_file.write_text(scan.model_dump_json(), encoding="utf-8")
    kept.recording_file.write_text(recording.model_dump_json(), encoding="utf-8")
    return kept


@pytest.fixture
def broken_target(sample: Path) -> Target:
    return Target(root=sample, packages=(Package.python(sample / "src" / "missing"),), interpreter=Path(sys.executable))
