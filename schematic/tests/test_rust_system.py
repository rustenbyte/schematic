"""A Rust crate and the Angular frontend that asks it, scanned as one system."""

import shutil
import sys
from pathlib import Path

import pytest
from storefront import INSTALLED, node, write

from schematic.board import Board, LinkKind
from schematic.routes import Routes
from schematic.scan import Language, StaticScan
from schematic.sheets import ROOT, Level, Sheets
from schematic.target import Target
from schematic.trace import StaticTrace

SAMPLE = Path(__file__).parent / "rust_sample"
# A stand-in for rust-analyzer that hands out the index recorded of the sample, whatever folder it is asked of.
ANALYSER = """
import shutil
import sys

arguments = sys.argv[1:]
shutil.copy({index!r}, arguments[arguments.index("--output") + 1])
"""
ORDERS = "web.app.orders"
HANDLERS = "rust_sample.orders.handlers"
CLIENT = {
    "web/angular.json": """
{
  "version": 1,
  "projects": {
    "web": {
      "projectType": "application",
      "root": "",
      "sourceRoot": "src",
      "architect": {
        "build": {
          "builder": "@angular/build:application",
          "options": { "browser": "src/main.ts", "tsConfig": "tsconfig.app.json" }
        }
      }
    }
  }
}
""",
    "web/tsconfig.json": """
{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "preserve",
    "experimentalDecorators": true,
    "skipLibCheck": true
  },
  "files": []
}
""",
    "web/tsconfig.app.json": """
{ "extends": "./tsconfig.json", "include": ["src/**/*.ts"] }
""",
    "web/src/main.ts": """
import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';

import { App } from './app/app';
import { routes } from './app/routes';

bootstrapApplication(App, { providers: [provideRouter(routes), provideHttpClient()] }).catch(() => undefined);
""",
    "web/src/app/app.ts": """
import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({ selector: 'shop-root', imports: [RouterOutlet], template: `<router-outlet />` })
export class App {}
""",
    "web/src/app/routes.ts": """
import type { Routes } from '@angular/router';

import { OrdersPage } from './orders/orders-page';

export const routes: Routes = [{ path: 'orders', component: OrdersPage }];
""",
    "web/src/app/orders/orders-service.ts": """
import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import type { Observable } from 'rxjs';

/** The orders of the shop, over HTTP. */
@Injectable({ providedIn: 'root' })
export class OrdersService {
  constructor(private http: HttpClient) {}

  list(): Observable<unknown> {
    return this.http.get('/api/orders');
  }

  place(item: string): Observable<unknown> {
    return this.http.post('/api/orders', { item });
  }

  one(id: number): Observable<unknown> {
    return this.http.get(`/api/orders/${id}`);
  }

  well(): Observable<unknown> {
    return this.http.get('/health');
  }
}
""",
    "web/src/app/orders/orders-page.ts": """
import { Component, inject } from '@angular/core';

import { OrdersService } from './orders-service';

@Component({ selector: 'shop-orders', template: `<button (click)="place('tea')">Place</button>` })
export class OrdersPage {
  private readonly orders = inject(OrdersService);

  constructor() {
    this.orders.list().subscribe();
  }

  place(item: string): void {
    this.orders.place(item).subscribe();
  }
}
""",
}


@pytest.fixture(scope="module")
def project(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The Rust sample as the backend of a project, beside the frontend that asks it."""
    root = tmp_path_factory.mktemp("system")
    shutil.copytree(SAMPLE, root / "backend", ignore=shutil.ignore_patterns("index.scip"))
    write(root, CLIENT)
    (root / "web" / "node_modules").symlink_to(INSTALLED, target_is_directory=True)
    return root


@pytest.fixture(scope="module")
def system(project: Path, tmp_path_factory: pytest.TempPathFactory) -> StaticScan:
    node()
    script = tmp_path_factory.mktemp("analyser") / "analyser.py"
    script.write_text(ANALYSER.format(index=str(SAMPLE / "index.scip")), encoding="utf-8")
    target = Target.at(project, work=project.parent / "work", analyser=(sys.executable, str(script)))
    return target.scan(output=project.parent / "results" / "scan.json")


@pytest.fixture(scope="module")
def board(system: StaticScan) -> Board:
    return Board(scan=system, routes=Routes(scan=system))


def test_a_crate_and_its_frontend_are_found_and_scanned_as_one_project(system: StaticScan, project: Path) -> None:
    assert (system.project, system.packages, system.languages, system.sources) == (
        project.name,
        ("rust_sample", "web"),
        (Language.RUST, Language.TYPESCRIPT),
        ("backend", "web/src"),
    )
    assert system.type_errors == 0


def test_a_request_of_the_frontend_is_a_step_into_the_handler_of_the_crate(board: Board) -> None:
    def sent(caller: str) -> list[tuple[str, str | None]]:
        links = board.links(f"{ORDERS}.orders-service.OrdersService.{caller}")
        return [(link.target, link.via) for link in links if link.kind is LinkKind.REQUEST]

    assert sent("list") == [(f"{HANDLERS}.list_orders", "GET /api/orders")]
    assert sent("place") == [(f"{HANDLERS}.create_order", "POST /api/orders")]
    assert sent("one") == [(f"{HANDLERS}.get_order", "GET /api/orders/{id}")]
    assert sent("well") == [("rust_sample.health", "GET /health")]


def test_the_top_sheet_holds_the_crate_and_the_frontend_with_the_requests_between_them(board: Board) -> None:
    sheet = Sheets(board=board, recording=None).sheet(ROOT, Level.CONTAINER)
    parts = {part.id: part.technology for part in sheet.parts if not part.id.startswith("library:")}
    assert parts == {"rust_sample": "Rust, axum", "web": "TypeScript, Angular"}
    ids = [part.id for part in sheet.parts]
    wires = {(ids[call.source], ids[call.target]): call.requests for call in sheet.calls}
    assert wires[("web", "rust_sample")] == (
        "GET /api/orders",
        "POST /api/orders",
        "GET /api/orders/{id}",
        "GET /health",
    )


def test_a_trace_from_a_page_runs_through_its_request_into_the_handler(board: Board) -> None:
    reached = StaticTrace(board=board).reach(board.routes.find("PAGE /orders").handler)
    assert {
        f"{ORDERS}.orders-service.OrdersService.list",
        f"{HANDLERS}.list_orders",
        f"{HANDLERS}.create_order",
        "rust_sample.orders.service.place",
    } <= reached


def outside(board: Board, sheet_id: str, level: Level) -> dict[str, tuple[str, str]]:
    """The parts out of a sheet's folder, but for the libraries, each with its title and what it is made with."""
    sheet = Sheets(board=board, recording=None).sheet(sheet_id, level)
    return {
        part.id: (part.title, part.technology)
        for part in sheet.parts
        if part.outside and not part.id.startswith("library:")
    }


def test_where_components_are_drawn_a_request_comes_in_from_the_component_that_sends_it(board: Board) -> None:
    service = f"{ORDERS}.orders-service.OrdersService"
    assert outside(board, "rust_sample.orders", Level.COMPONENT) == {
        "rust_sample": ("rust_sample", "Rust, axum"),
        "rust_sample.auth": ("rust_sample.auth", "Rust, axum"),
        "rust_sample.pricing": ("rust_sample.pricing", "Rust"),
        service: ("OrdersService", "TypeScript, Angular"),
    }
    sheet = Sheets(board=board, recording=None).sheet("rust_sample.orders", Level.CODE)
    ids = [part.id for part in sheet.parts]
    assert {(call.target_method, call.requests) for call in sheet.calls if ids[call.source] == service} == {
        ("list_orders", ("GET /api/orders",)),
        ("create_order", ("POST /api/orders",)),
        ("get_order", ("GET /api/orders/{id}",)),
    }


def test_where_components_are_drawn_a_request_goes_out_to_the_component_that_answers_it(board: Board) -> None:
    assert outside(board, "web.app.orders", Level.COMPONENT) == {
        HANDLERS: ("orders.handlers", "Rust"),
        "rust_sample": ("rust_sample", "Rust, axum"),
        "web.app.routes": ("web.app.routes", "TypeScript"),
    }


def test_where_folders_are_drawn_a_request_is_between_the_folders(board: Board) -> None:
    assert outside(board, "rust_sample.orders", Level.CONTAINER) == {
        "rust_sample": ("rust_sample", "Rust, axum"),
        "rust_sample.auth": ("rust_sample.auth", "Rust, axum"),
        "rust_sample.pricing": ("rust_sample.pricing", "Rust"),
        "web": ("web", "TypeScript, Angular"),
    }
