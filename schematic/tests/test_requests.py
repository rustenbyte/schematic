from pathlib import Path

import pytest
from storefront import INSTALLED, node, write

from schematic.scan import CallKind, StaticScan
from schematic.target import Package, Target

CLIENT = {
    "client/tsconfig.json": """
{
  "compilerOptions": {
    "strict": true,
    "noImplicitOverride": true,
    "target": "ES2022",
    "module": "preserve",
    "lib": ["ES2022", "DOM"],
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
""",
    "client/src/api.ts": """
import { HttpClient, httpResource, type HttpResourceRef } from '@angular/common/http';
import { inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

/** The paths of the shop that are read. */
export type ReadPath = '/orders' | '/baskets/{basket}';

/** The shop, asked by the paths it answers. */
export abstract class Api {
  abstract read(path: ReadPath): Promise<unknown>;

  abstract write(method: 'post' | 'put', path: string, body: unknown): Promise<unknown>;

  abstract loaded(path: ReadPath, when: () => boolean): HttpResourceRef<unknown>;
}

/** The shop over HTTP, under the address it is served at. */
export class HttpApi extends Api {
  private readonly http = inject(HttpClient);
  private readonly base: string = document.baseURI;

  override read(path: ReadPath): Promise<unknown> {
    return this.sent('GET', path, null);
  }

  override write(method: 'post' | 'put', path: string, body: unknown): Promise<unknown> {
    return this.sent(method.toUpperCase(), path, body);
  }

  override loaded(path: ReadPath, when: () => boolean): HttpResourceRef<unknown> {
    return httpResource(() => (when() ? { url: this.url(path) } : undefined));
  }

  private sent(method: string, path: string, body: unknown): Promise<unknown> {
    const call = { method, url: this.url(path) };
    return firstValueFrom(this.http.request(call.method, call.url, { body }));
  }

  private url(path: string): string {
    return this.base + path;
  }
}
""",
    "client/src/pages.ts": """
import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';

import { Api, type ReadPath } from './api';

const HEALTH = '/health';

export class Pages {
  private readonly api = inject(Api);
  private readonly http = inject(HttpClient);

  readonly orders = this.api.loaded('/orders', () => true);

  basket(): Promise<unknown> {
    return this.api.read('/baskets/{basket}');
  }

  either(path: ReadPath): Promise<unknown> {
    return this.api.read(path);
  }

  place(item: string): Promise<unknown> {
    return this.api.write('post', `/orders/${encodeURIComponent(item)}`, null);
  }

  replace(how: 'post' | 'put'): Promise<unknown> {
    return this.api.write(how, '/orders', null);
  }

  well(): unknown {
    return this.http.get(HEALTH);
  }

  open(): unknown {
    return this.http.get('/orders?open=true');
  }

  drop(order: number): Promise<Response> {
    return fetch(`/orders/${order}`, { method: 'DELETE' });
  }

  send(how: RequestInit): Promise<Response> {
    return fetch('/orders', how);
  }

  anywhere(url: string): unknown {
    return this.http.get(url);
  }

  wanted: string = '';

  club(): unknown {
    const club = new URLSearchParams(location.search).get('club');
    return this.http.get(`/clubs/${club}`);
  }

  latest(): unknown {
    const id = this.wanted || '';
    if (!id) {
      return null;
    }
    return this.http.get(`/orders/${id}`);
  }
}
""",
}

PAGES = "client.pages.Pages"
HTTP_API = "client.api.HttpApi"


@pytest.fixture(scope="module")
def client(tmp_path_factory: pytest.TempPathFactory) -> StaticScan:
    """The scan of a folder of TypeScript that sends requests in each way the probe reads."""
    root = tmp_path_factory.mktemp("client")
    write(root, CLIENT)
    (root / "client" / "node_modules").symlink_to(INSTALLED, target_is_directory=True)
    package = Package.typescript("client", root / "client" / "src")
    target = Target(root=root, packages=(package,), interpreter=None, node=node())
    return target.scan(output=Path(root / "results" / "scan.json"))


def requests_from(scan: StaticScan, caller: str) -> list[str]:
    return [request.label for call in scan.calls if call.caller == caller for request in call.requests]


def test_the_sample_reads_without_an_error(client: StaticScan) -> None:
    assert client.type_errors == 0


def test_a_call_of_the_client_sends_a_request_to_the_url_it_is_given(client: StaticScan) -> None:
    # A constant is read as the text it holds, and a URL without what is asked of what is at its path.
    assert requests_from(client, f"{PAGES}.well") == ["GET /health"]
    assert requests_from(client, f"{PAGES}.open") == ["GET /orders"]


def test_a_function_that_sends_on_the_path_it_is_given_leaves_the_request_to_the_call_that_names_it(
    client: StaticScan,
) -> None:
    (basket,) = (call for call in client.calls if call.caller == f"{PAGES}.basket")
    assert (basket.kind, basket.target) == (CallKind.PROTOCOL, "client.api.Api.read")
    assert [request.label for request in basket.requests] == ["GET ⟨base⟩/baskets/{basket}"]
    for sender in ("read", "write", "loaded", "sent", "url"):
        assert requests_from(client, f"{HTTP_API}.{sender}") == []


def test_a_path_that_is_one_of_a_few_is_a_request_for_each(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.either") == ["GET ⟨base⟩/orders", "GET ⟨base⟩/baskets/{basket}"]


def test_a_part_of_a_path_that_is_known_only_where_it_runs_is_named_in_its_place(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.place") == ["POST ⟨base⟩/orders/⟨item⟩"]
    assert requests_from(client, f"{PAGES}.drop") == ["DELETE /orders/⟨order⟩"]


def test_a_value_looked_up_by_a_key_is_known_only_where_it_runs(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.club") == ["GET /clubs/⟨club⟩"]


def test_an_empty_text_in_place_of_a_missing_value_is_no_part_of_a_path(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.latest") == ["GET /orders/⟨wanted⟩"]


def test_a_method_is_read_as_a_path_is(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.replace") == ["POST ⟨base⟩/orders", "PUT ⟨base⟩/orders"]
    # A method that is known only where it runs may be any.
    assert requests_from(client, f"{PAGES}.send") == ["ANY /orders"]


def test_a_resource_requests_what_its_function_comes_to(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.orders") == ["GET ⟨base⟩/orders"]


def test_a_url_of_which_nothing_is_written_names_no_request(client: StaticScan) -> None:
    assert requests_from(client, f"{PAGES}.anywhere") == []
