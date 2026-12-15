"""The Angular application of the shop: the sources of the `storefront` sample, scanned beside `shop`."""

import shutil
from pathlib import Path

import pytest

# The packages the sample is checked against, installed with `npm ci --prefix tests/angular`.
INSTALLED = Path(__file__).parent / "angular" / "node_modules"

STOREFRONT = {
    "web/angular.json": """
{
  "version": 1,
  "projects": {
    "storefront": {
      "projectType": "application",
      "root": "",
      "sourceRoot": "src",
      "architect": {
        "build": {
          "builder": "@angular/build:application",
          "options": { "browser": "src/main.ts", "index": "src/index.html", "tsConfig": "tsconfig.app.json" },
          "configurations": {
            "development": { "optimization": false, "extractLicenses": false, "sourceMap": true }
          },
          "defaultConfiguration": "development"
        },
        "serve": {
          "builder": "@angular/build:dev-server",
          "options": { "buildTarget": "storefront:build:development", "watch": false, "liveReload": false }
        }
      }
    }
  }
}
""",
    "web/src/index.html": """
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Storefront</title>
    <base href="/" />
  </head>
  <body>
    <shop-root></shop-root>
  </body>
</html>
""",
    "web/playwright.config.ts": """
import { defineConfig } from '@playwright/test';

const port = process.env['STOREFRONT_PORT'] ?? '4200';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  reporter: 'line',
  use: { baseURL: `http://localhost:${port}` },
  webServer: {
    command: `node node_modules/@angular/cli/bin/ng.js serve --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
  },
});
""",
    "web/e2e/orders.spec.ts": """
import { expect, test, type Page } from '@playwright/test';

/** Answers as the API of the shop does, which these tests run without. */
async function shop(page: Page): Promise<void> {
  await page.route('**/orders/status/health', (route) => route.fulfill({ body: 'ok' }));
  await page.route('**/orders/tea', (route) => route.fulfill({ json: 2 }));
}

test.describe('orders', () => {
  test(
    'places an order',
    { annotation: { type: 'flow', description: 'place an order in the browser' } },
    async ({ page }) => {
      await shop(page);
      await page.goto('/orders');
      await page.getByRole('textbox').fill('tea');
      await page.getByRole('button', { name: 'Place' }).click();
      await expect(page.getByText('tea × 2')).toBeVisible();
    },
  );

  test('refuses an empty order', async ({ page }) => {
    await shop(page);
    await page.goto('/orders');
    const refused = page.waitForEvent('pageerror');
    await page.getByRole('button', { name: 'Place' }).click();
    expect((await refused).message).toContain('no order without an item');
  });
});

test('opens the basket', async ({ page }) => {
  await page.goto('/basket');
  await expect(page.getByText('0 in the basket')).toBeVisible();
});
""",
    "web/tsconfig.json": """
{
  "compilerOptions": {
    "strict": true,
    "noImplicitOverride": true,
    "target": "ES2022",
    "module": "preserve",
    "experimentalDecorators": true,
    "skipLibCheck": true,
    "paths": {
      "@shop/orders": ["./src/app/orders/index.ts"],
      "@shop/basket": ["./src/app/basket/index.ts"]
    }
  },
  "files": []
}
""",
    "web/tsconfig.app.json": """
{
  "extends": "./tsconfig.json",
  "include": ["src/**/*.ts"],
  "exclude": ["src/**/*.spec.ts"]
}
""",
    "web/src/main.ts": """
import { bootstrapApplication } from '@angular/platform-browser';

import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((error: unknown) => console.error(error));
""",
    "web/src/app/app.ts": """
import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** The shell every page is shown in. */
@Component({
  selector: 'shop-root',
  imports: [RouterOutlet],
  template: `<main><router-outlet /></main>`,
})
export class App {}
""",
    "web/src/app/app.config.ts": """
/**
 * What the application is started with.
 */

import { provideHttpClient } from '@angular/common/http';
import type { ApplicationConfig } from '@angular/core';
import { provideRouter } from '@angular/router';

import { HttpOrdersApi, OrdersApi } from '@shop/orders';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [provideRouter(routes), provideHttpClient(), { provide: OrdersApi, useExisting: HttpOrdersApi }],
};
""",
    "web/src/app/app.routes.ts": """
import type { Routes } from '@angular/router';

import { OrdersPage, signedIn } from '@shop/orders';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'orders' },
  { path: 'orders', component: OrdersPage, canActivate: [signedIn] },
  { path: 'basket', loadChildren: () => import('@shop/basket').then((found) => found.basketRoutes) },
];
""",
    "web/src/app/orders/index.ts": """
export { HttpOrdersApi } from './http-orders-api';
export type { Order } from './order';
export { OrdersApi } from './orders-api';
export { OrdersPage } from './orders-page';
export { signedIn } from './signed-in';
""",
    "web/src/app/orders/order.ts": """
/** What an order came to. */
export interface Order {
  readonly item: string;
  readonly count: number;
}
""",
    "web/src/app/orders/errors.ts": """
/** An order the shop refuses. */
export class RefusedOrderError extends Error {
  constructor(readonly item: string) {
    super(`no order without an item: ${item}`);
  }
}
""",
    "web/src/app/orders/orders-api.ts": """
import type { Signal } from '@angular/core';

import type { Order } from './order';

/** Where orders are placed. */
export abstract class OrdersApi {
  /** Every order placed so far. */
  abstract readonly placed: Signal<readonly Order[]>;

  abstract place(item: string): Promise<Order>;

  /** What the shop answers at one of the paths that tell how it is doing. */
  abstract status(path: StatusPath): Promise<string>;
}

export type StatusPath = '/orders/status/health';
""",
    "web/src/app/orders/http-orders-api.ts": """
import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { RefusedOrderError } from './errors';
import type { Order } from './order';
import { OrdersApi, type StatusPath } from './orders-api';

/** Places orders with the API of the shop. */
@Injectable({ providedIn: 'root' })
export class HttpOrdersApi extends OrdersApi {
  private readonly http = inject(HttpClient);

  override readonly placed = signal<readonly Order[]>([]);

  override async place(item: string): Promise<Order> {
    if (item === '') {
      throw new RefusedOrderError(item);
    }
    const count = await firstValueFrom(this.http.post<number>(`/orders/${item}`, null));
    return this.keep({ item, count });
  }

  override status(path: StatusPath): Promise<string> {
    return this.read(path);
  }

  private read(path: string): Promise<string> {
    return firstValueFrom(this.http.get(path, { responseType: 'text' }));
  }

  private keep(order: Order): Order {
    this.placed.update((placed) => [...placed, order]);
    return order;
  }
}
""",
    "web/src/app/orders/signed-in.ts": """
import { inject } from '@angular/core';
import type { CanActivateFn } from '@angular/router';

import { OrdersApi } from './orders-api';

/** Lets everyone through while the shop is well: it has no accounts yet. */
export const signedIn: CanActivateFn = async () =>
  (await inject(OrdersApi).status('/orders/status/health')) === 'ok';
""",
    "web/src/app/orders/totals.ts": """
import type { Order } from './order';

/** How many items the orders hold together. */
export function total(orders: readonly Order[]): number {
  return orders.reduce((sum, order) => sum + order.count, 0);
}

/** What words a count is told in. */
export interface Wording {
  of(count: number): string;
}

/** A count in the words of a shop. */
export class ItemWording {
  of(count: number): string {
    return count === 1 ? '1 item' : `${count} items`;
  }
}

/** A count as a customer reads it. */
export function worded(count: number, wording: Wording): string {
  return wording.of(count);
}
""",
    "web/src/app/orders/totals.spec.ts": """
import { expect, it } from 'vitest';

import { total } from './totals';

it('adds the counts', () => {
  expect(total([{ item: 'tea', count: 2 }])).toBe(2);
});
""",
    "web/src/app/orders/amount.pipe.ts": """
import { Pipe, type PipeTransform } from '@angular/core';

import { ItemWording, worded } from './totals';

/** A count as the words a customer reads. */
@Pipe({ name: 'amount' })
export class AmountPipe implements PipeTransform {
  transform(count: number): string {
    return worded(count, new ItemWording());
  }
}
""",
    "web/src/app/orders/order-line.ts": """
import { Component, input } from '@angular/core';

import type { Order } from './order';

/** One order, as a line of the list. */
@Component({
  selector: 'shop-order-line',
  template: `<span>{{ order().item }} × {{ order().count }}</span>`,
})
export class OrderLine {
  readonly order = input.required<Order>();
}
""",
    "web/src/app/orders/orders-page.ts": """
import { Component, computed, inject, signal } from '@angular/core';

import { AmountPipe } from './amount.pipe';
import type { Order } from './order';
import { OrderLine } from './order-line';
import { OrdersApi } from './orders-api';
import { total } from './totals';

/** The orders placed so far, and a field to place one more. */
@Component({
  selector: 'shop-orders-page',
  imports: [AmountPipe, OrderLine],
  templateUrl: './orders-page.html',
})
export class OrdersPage {
  private readonly api = inject(OrdersApi);

  protected readonly item = signal('');
  protected readonly count = computed(() => total(this.api.placed()));

  protected orders(): readonly Order[] {
    return this.api.placed();
  }

  protected async place(): Promise<void> {
    await this.api.place(this.item());
    this.item.set('');
  }
}
""",
    "web/src/app/orders/orders-page.html": """
<h1>Orders</h1>
<input #name [value]="item()" (input)="item.set(name.value)" />
<button type="button" (click)="place()">Place</button>
@for (order of orders(); track order.item) {
  <shop-order-line [order]="order" />
}
<p>{{ count() | amount }}</p>
""",
    "web/src/app/basket/index.ts": """
export { basketRoutes } from './basket.routes';
""",
    "web/src/app/basket/basket.routes.ts": """
import type { Routes } from '@angular/router';

import { BasketPage } from './basket-page';

/** The pages of a basket that is kept under `kept`. */
export function basketRoutesOf(kept: string): Routes {
  return [{ path: `${kept}/items`, loadComponent: () => import('./basket-page').then((found) => found.BasketPage) }];
}

export const basketRoutes: Routes = [{ path: '', component: BasketPage }, ...basketRoutesOf('saved')];
""",
    "web/src/app/basket/basket-page.ts": """
import { Component, inject, type OnInit, signal } from '@angular/core';

import { OrdersApi } from '@shop/orders';

/** What is about to be ordered. */
@Component({
  selector: 'shop-basket-page',
  template: `<p>{{ placed().length }} in the basket</p>`,
})
export class BasketPage implements OnInit {
  protected readonly placed = inject(OrdersApi).placed;
  protected readonly opened = signal(false);

  ngOnInit(): void {
    this.opened.set(true);
  }
}
""",
    "web/src/testing/fake-orders-api.ts": """
import { signal } from '@angular/core';

import { type Order, OrdersApi } from '@shop/orders';

/** Orders kept in memory, for the specs. */
export class FakeOrdersApi extends OrdersApi {
  override readonly placed = signal<readonly Order[]>([]);

  override async place(item: string): Promise<Order> {
    return { item, count: 1 };
  }

  override async status(): Promise<string> {
    return 'ok';
  }
}
""",
}


def node() -> Path:
    """Node.js, which scans the sample with the packages installed for it."""
    found = shutil.which("node")
    if found is None or not (INSTALLED / "typescript").is_dir():
        pytest.fail(
            "the Angular samples are scanned with Node.js: install it, then run `npm ci --prefix tests/angular`"
        )
    return Path(found)


def write(root: Path, files: dict[str, str]) -> None:
    """Write the files of a sample under `root`."""
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text.lstrip(), encoding="utf-8")


def write_storefront(root: Path) -> Path:
    """Write the sample under `root`, with the installed packages as its `node_modules`, and return its sources."""
    write(root, STOREFRONT)
    (root / "web" / "node_modules").symlink_to(INSTALLED, target_is_directory=True)
    return root / "web" / "src"
