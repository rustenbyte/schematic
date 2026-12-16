# schematic

Reads an application and maps its architecture: components, the wires between them, the HTTP routes, every path a
call may take, and the path each test actually takes. The application is a Python package, an Angular frontend, or
both as one system: the frontend asking the API. The API may also be a Rust crate, alone or beside its Angular
frontends, without flows.

The code is read by what the target itself is built with, never by schematic itself, so the probes see exactly the
types and tests the target sees:

- `static_scan.py` resolves every call of a Python package with the target's own mypy, in its virtual environment
  (the target must have mypy installed). It does not import or run the application.
- `typescript_scan.mjs` resolves every call of an Angular project with the target's own TypeScript and Angular
  compiler, under Node.js. It does not build or run the application. See [Angular](#angular).
- `flow_recorder.py` runs the target's tests under `sys.monitoring` and records, per test, which functions of the
  package called which, and where exceptions were raised and handled.
- `browser_recorder.mjs` runs the Playwright tests of a frontend with the target's own Playwright and records, per
  test, which functions of the Angular project called which in the browser, and which routes of the API they asked.
  See [Flows in the browser](#flows-in-the-browser).

A Python package needs a `.venv` in the root of the target. With no `--package`, the `pyproject.toml` at the root says
where it stands: the packages it gives its build backend (hatch's or poetry's `packages`), else the package by the
project's name (`my-app` is `my_app`) in the folder it gives for them (setuptools' `package-dir` or `where`, uv's
`module-root`, pdm's `package-dir`, maturin's `python-source`), in `src/<name>`, in `<name>`, or in a folder one or two
below the root. Nothing is written into the target: results are kept in `~/.cache/schematic/<project path>/`.

A Rust crate is read through the rust-analyzer of its own toolchain: see [Rust](#rust).

## Use

```bash
uv sync                                   # once, in this folder
cd <project>                              # or pass --project <path>
schematic scan                            # find the packages (--package <name or folder> where it finds none)
schematic scan --package server/api --package server/backend   # several packages, by name or folder, as one
schematic routes                          # every FastAPI route and its handler
schematic trace "GET /orders/{item}"      # every path a route or a function may take
schematic chip MemoryOrders               # one component: wires, pins, holders, callers
schematic record -- -m flow tests         # run tests (pytest arguments after --) and record their paths
schematic record --browser -- e2e/orders  # run Playwright tests (its arguments after --) and record them in the browser
schematic flows                           # the recorded flows
schematic flow "place an order"           # the path one flow took, against the paths it may take
```

`schematic` is `.venv/bin/schematic` of this folder.

## Angular

An Angular project is one more package on the same sheets. Its folder stands beside the Python packages under the top
sheet, which is then the C4 container drawing of the whole system: the application in the browser, the API it asks,
and the routes it asks for on the wire between them.

```bash
schematic scan --package server --package frontend           # a folder with an angular.json: each project in it
schematic scan --package server --package web=frontend/src   # or a folder of TypeScript, named before the `=`
schematic routes                                             # the pages of the router beside the routes of the API
schematic trace "PAGE /orders"                               # from a page through its requests into the API
```

The scan needs `node` on the PATH and the project's `node_modules` installed, for its `typescript` and its
`@angular/compiler`; a target of TypeScript only needs no `.venv`. A revision is scanned against what the working tree
has installed. What is read is what the build reaches from the entry that `angular.json` names, with the project's
own `tsconfig`, so specs and test helpers stay out, and path aliases and barrels resolve to the files they stand for.

- **Names.** A file is a module named by its path: `app/orders/order-line.ts` is `<project>.app.orders.order-line`,
  with a dash for each dot in a file name (`app.routes.ts` is `app-routes`); a sheet titles it as on disk.
- **Parts.** A component, a directive and a pipe are views, and an injectable is a service. An interface with methods
  and a class of abstract members are contracts, bound to a class by `implements`, `extends` or a provider
  (`provide` with `useExisting` or `useClass`). What a class asks for with `inject()` is what it is built with.
- **Members.** Methods, and the properties that hold code: a signal, a computed value, a resource, a function. A read
  of one counts as a call of it. The template of a component is its member `<template>`: it builds the views it uses,
  calls the pipes it names and reads the members it shows, with what a view takes as inputs on the wire.
- **Pages.** Each path of the table given to `provideRouter` that shows a component is a route with the method
  `PAGE`, through `children`, tables that functions build and tables loaded when their path is first visited. Its
  guards are what must pass before it.
- **Requests.** A call of `HttpClient`, `httpResource` or `fetch` sends a request, read where its path is written: a
  function that hands on the path it is given leaves the request to each call that names one, also through a contract,
  so a page that asks a typed client for `/tasks` is what requests it. A path that is one of a few is a request for
  each, and a part known only where the code runs stands in it as `⟨name⟩`.
- **Routes.** A request is joined to the route of its method that names its whole path, and becomes a wire into the
  handler. The API may stand under a path that only a setting names, as `/api`, or behind one a proxy takes off: the
  base is the one under which most requests of a project name a route.
- **Libraries.** The npm packages a project calls stand on the rail with their versions, and the language's own
  (`Array`, `Promise`, the DOM) count as built in.

Not read: the templates of components that an NgModule declares (standalone components are), `host` bindings, and a
contract that only an object literal implements.
## Rust

```bash
rustup component add rust-analyzer rust-src   # once, for the toolchain of the crate
schematic scan                                # the crate here or a folder below, with the Angular projects beside it
schematic scan --package backend              # the crate alone, by its folder
schematic scan --package backend --package frontend   # the crate and the projects of an Angular workspace
schematic routes                              # every axum route and its handler
```

`schematic scan` runs `rust-analyzer scip` on the crate and reads the index it writes together with the crate's
sources. The analyser builds what the crate's macros and build scripts need, as `cargo check` does, so a first
scan takes as long as a first build. What it builds, the index and what the analyser said are kept in `work/` of
the results folder: nothing is written into the crate.

With no `--package`, a project without a `pyproject.toml` is the crate at its root, or the only crate a folder below
it, together with the Angular projects at the root and a folder below: the backend and its frontends as one system,
as a Python API and its frontend are (see [Angular](#angular)). A `pyproject.toml` at the root makes a project
Python, with the same Angular projects, also beside a crate; name the crate's folder with `--package` then, alone or
with the other packages. One
crate is scanned at a time. A project with neither is its Angular projects at the root, else the TypeScript a folder
below it: the projects of each `angular.json`, and each folder with a `tsconfig.json`, read from its `src` if it has
one.

How a crate is drawn:

- A source file is a module, and a folder of them a folder: `mod.rs`, `main.rs` and `lib.rs` are a folder's own.
- A struct with methods of its own is a part. An enum, a trait, and a struct that only holds values are data: a
  struct is one when it derives a trait of serde or Diesel, or has no method of its own.
- A method is named under the type its impl is for, in the module of that impl. Several impls of one trait for a
  type, as of `From`, have the trait in the name: `AppError.from[From<io::Error>]`.
- A call through a trait counts for the trait, and reaches every type the crate implements it for.
- A type named in a function counts as used there, for the layers: a model, an error, a column of a Diesel table.
- The routes are axum's: `.route` with its method routers, under every `.nest` above it, and beside a `.merge`. A
  handler depends on its extractors: the parameters whose type the crate implements `FromRequestParts` or
  `FromRequest` for.
- Tests are left out, and so is code behind a feature that is off by default.
- A crate may serve several routers, each on a port of its own, as an API and an admin console beside it. The router
  of a route is the function at the top of the `.nest` and `.merge` calls it is served under. Each frontend asks the
  router of which most of its requests name a route, so a path that two routers serve is joined to the handler of
  the one that frontend asks.

What a drawing of a crate lacks:

- Flows: `schematic record` runs the tests of a Python project only, and `record --browser` is not yet tried
  against an API of Rust.
- What a call sends: its arguments, its receiver, and what it raises. A library on the rail lists the functions
  called, without what they take and return.
- Calls the compiler writes: the conversion of an error at a `?`, `into_response` on what a handler returns, `drop`.
- A call the analyser does not resolve counts as unresolved. Most of these are methods at the end of a long
  builder chain, as of a Diesel query.
- Not tried: a workspace of several crates, and a crate that is both a library and a binary.

## Draw

The sheets are drawn by the schematic app this folder is part of, on the Map of each project (`web/src/app/map/`).
Its hub runs the engine and scans the project from there:

```bash
schematic engine --socket <path> --until-eof   # the sheets of any project as JSON, on a Unix socket
```

The engine answers `GET /<path>?project=<folder>` on a socket only its user can open, for any project with results:
`/states`, a state's `/sheets` and each sheet, a part's details, and `/compare/<base>/<head>`, as `schematic.api`
answers them. `/results` tells when the project's scan and recordings were written. It reads a project again once
its scan or recording is written anew, and keeps the six it read last. With `--until-eof` it stops when its input
ends, as when the hub stops.

Every folder has a sheet, from the folder that holds the scanned packages down, and every sheet is drawn at the
four C4 levels:

| Level | Inside the folder |
| --- | --- |
| Context | the folder as one box |
| Container | its subfolders and its own files |
| Component | every class with behaviour and module of functions in it and below |
| Code | the components, with their methods as rows |

Above Context the folder is a boundary round what is inside it. Outside it stand the nearest folders or files out
there that its calls reach or come from. A request over HTTP goes from one program into another, so at the Component
and Code levels its end out there stands as the component that sends it, or the one that answers it: a service of
the frontend on a sheet of the API, a module of handlers on a sheet of the frontend. A folder's box names under its
title what it is made with: its languages, then FastAPI, axum or Angular where its code is built on them.

A view is drawn as a screen, with a bezel inside its edge, and a wire of requests over HTTP as a chain line: select it
for the routes it asks for.

The subfolders and files of a folder stand in layers: each stands above every one its code calls, builds, raises or
hands off, and those that name each other share a layer. A call through a Protocol counts for the Protocol, so a wire
to the class bound at run time can go up a layer; it is dotted. At the Container level the layers stand as columns
inside the boundary, the top layer at the left, unless the parts are grouped. The rail lists the folders of a folder
by layer, with a rule above the first folder of each lower layer.

The libraries it calls stand on a rail along the top of the sheet, each with the distribution and version that own
it. A library is not where a flow ends: a call into it runs there and comes back to the part that made it. So a part
that calls a library has a detour on its top edge, a short loop tagged with the library, and its full wire up to the
rail shows when the part, the library or the detour is in focus. A selected detour lists the library functions it
calls, what each sends, and what it returns for that caller: `Order.model_validate(raw)` returns `Order`.

A click selects a part or a wire and shows its details; it never opens anything. A right-click offers what can be
done with a part: **Go there** opens the sheet it stands for (a folder its own, a file or a component the folder that
holds it, or the same folder a level deeper), **Open beside** opens that sheet next to this one, and **Show methods**
shows its methods as rows. Open beside from the sheet beside walks on: it becomes the open sheet and the next one opens
beside it. A selection stays lit when its sheet changes level: a level up as the part that holds it, a level down as
the parts it holds. The rail lists the folders down to the open one, and Backspace opens the folder above. Select a
flow to see the methods and calls that test ran, on both sheets, so a flow can be followed from one into the next.
Each sheet and level opened is a step in the browser's history, and the address keeps the sheet, the level, the grouping, the expanded parts and the flow, so a view can be
shared as a link.

## Flows

A flow is a test. Mark it with the use case it plays, and give it the input data that picks the branch:

```python
@pytest.mark.flow("place an order")
def test_an_order_is_placed() -> None: ...
```

An unmarked test records under its test id. Only the call phase of a test is recorded, not its fixtures.

A flow also measures each call from the packages into a library: how often, how long until it came back (with any
callbacks into the packages), the types of what came back, and any exception that came out instead. A library is a
module of an installed distribution outside the project; the standard library is not one. A flow lights the detours
it took, with their count and time, and lists its library calls slowest first. A test that
stands in fakes for services records only up to the fake: a flow shows the real path only when the test runs the real
composition.

### Flows in the browser

A Playwright test is a flow too. `schematic record --browser` runs the tests of the frontend with the workspace's own
Playwright, from the folder of its `playwright.config`, and keeps the path each test took in the browser. The tests
and their configuration stay as they are: Node loads a hook into the run, which rewrites the scripts of the
application on their way to the page, so each function says when it runs.

```ts
test('places an order', { annotation: { type: 'flow', description: 'place an order' } }, async ({ page }) => {
  // the test as it was
});
```

A test without the annotation records under its file and titles, behind the name of its Playwright project where it
has one. A test that opens no page records nothing.

- **Calls.** A function is known by where its code was written, through the source maps of the served scripts, so
  the application must be served as it is built for development. A callback counts for the function that holds it,
  and the template of a component for its `<template>`. A function that waits steps aside until it runs on: what
  the page runs meanwhile is not taken for a call of it.
- **Requests.** Each request the page sends is a call into the handler of the route that answers it, from the
  function whose code names that request. So a flow lights the wire from the frontend to the API, and shows on the
  sheets of the API where it came in. The flow ends there: what the handler runs is not recorded. A request that
  Angular sends on its own, as for an `httpResource`, comes from each function the flow ran whose code names its
  route: where two of them name one route, both are taken to have sent it.
- **Libraries.** The calls the scan found to go into npm packages are counted and timed, as the detours of the flow.
- **Errors.** An error is told where it is thrown, passed on and caught.

The flows of the browser are kept beside those of pytest, and `flows`, `flow` and the sheets show both; each
`record` replaces the flows of its own runner. Playwright runs as it does without schematic: it starts the servers
its configuration names, and keeps its results in its own output folder (`test-results`), which it empties first.

Not recorded: the code of a module that runs as it loads, the read of a signal that no code computes, a script a test
answers itself or passes on with `route.continue()`, and what runs in a worker of the browser.

## Trace symbols

| Symbol | Meaning |
| --- | --- |
| `⇐ P` | dispatch through Protocol or trait `P` to the class wired to it, or the types that implement it |
| `◇` | a FastAPI dependency (`Depends`, also on the router), or an axum extractor |
| `⇢ GET /orders` | a request over HTTP, into the handler of the route that answers it |
| `↪` | a function handed off as a value |
| `new` / `raises` | a class built, or built and raised |
| `⏚ module:` | calls that leave the package, by top-level module |
| `?` | a call to a callable passed as a value, which the types do not resolve |
| `↑` | expanded above, or a cycle |
| `← module` | a flow entered from outside the package, through that module |

## Checks

```bash
npm ci --prefix tests/angular             # once: what the Angular samples of the tests are scanned and run with
npx --prefix tests/angular playwright install chromium   # once: the browser their Playwright tests run in
uv run ruff check src tests && uv run ruff format --check src tests && uv run mypy && uv run pytest
```

The drawing is checked with the web app's: `cd ../web && npx ng test --watch=false`.
