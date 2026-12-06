"""Sheets of a project in two languages: a Python package and a TypeScript one, in folders apart."""

from pathlib import Path

import pytest
from drawn import call, function, module, scan, sheets_of

from schematic.scan import Language
from schematic.sheets import ROOT, Level, PartKind, Sheets

PROJECT = Path("/project")
SHOP = PROJECT / "src" / "shop"
STOREFRONT = PROJECT / "web" / "src"


@pytest.fixture(scope="module")
def sheets() -> Sheets:
    """`shop` is named by its folder; `storefront` is in `web/src`, and names its files as TypeScript does."""
    return sheets_of(
        scan(
            packages=("shop", "storefront"),
            languages=(Language.PYTHON, Language.TYPESCRIPT),
            modules=(
                module("shop.app", str(SHOP / "app.py")),
                module("storefront.main", str(STOREFRONT / "main.ts")),
                module("storefront.app.app-routes", str(STOREFRONT / "app" / "app.routes.ts")),
                module("storefront.orders", str(STOREFRONT / "orders.ts")),
                module("storefront.orders.list", str(STOREFRONT / "orders" / "list.ts")),
            ),
            functions=(
                function("shop.app", "place"),
                function("storefront.main", "start"),
                function("storefront.app.app-routes", "pages"),
                function("storefront.orders", "orders"),
                function("storefront.orders.list", "listed"),
            ),
            calls=(
                call("storefront.main.start", "storefront.app.app-routes.pages"),
                call("storefront.app.app-routes.pages", "storefront.orders.orders"),
                call("storefront.orders.orders", "storefront.orders.list.listed"),
            ),
        )
    )


def test_the_root_is_the_folder_that_holds_every_package(sheets: Sheets) -> None:
    assert Path(sheets.index().root) == PROJECT
    assert Path(sheets.detail(ROOT).path) == PROJECT
    assert [found.id for found in sheets.index().sheets] == [
        ROOT,
        "shop",
        "storefront",
        "storefront.app",
        "storefront.orders",
    ]


def test_a_package_named_apart_from_its_folder_keeps_its_folders_path(sheets: Sheets) -> None:
    storefront = sheets.detail("storefront", folder=True)
    assert (storefront.title, Path(storefront.path)) == ("storefront", STOREFRONT)
    assert Path(sheets.detail("storefront.app", folder=True).path) == STOREFRONT / "app"


def test_a_file_with_dots_in_its_name_is_one_element_titled_as_on_disk(sheets: Sheets) -> None:
    for level in (Level.CONTAINER, Level.COMPONENT):
        (routes,) = (part for part in sheets.sheet("storefront.app", level).parts if not part.outside)
        assert (routes.id, routes.title, routes.file) == ("storefront.app.app-routes", "app.routes", "app.routes.ts")
    assert sheets.detail("storefront.app.app-routes").title == "app.routes"


def test_a_file_beside_a_folder_of_its_name_is_that_folders_own_file(sheets: Sheets) -> None:
    above = [(part.id, part.kind) for part in sheets.sheet("storefront", Level.CONTAINER).parts]
    assert above == [
        ("storefront.app", PartKind.PACKAGE),
        ("storefront.main", PartKind.MODULE),
        ("storefront.orders", PartKind.PACKAGE),
    ]
    inside = [(part.id, part.title, part.kind) for part in sheets.sheet("storefront.orders", Level.CONTAINER).parts]
    assert inside[:2] == [
        ("storefront.orders", "orders", PartKind.MODULE),
        ("storefront.orders.list", "list", PartKind.MODULE),
    ]
