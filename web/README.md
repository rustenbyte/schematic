# The web app

schematic's web app, for the desktop and the phone: Angular 22 with signals, no zone.js and standalone components,
tested with Vitest. The hub serves the build from `dist/`.

```sh
npm ci
npm start -- --proxy-config proxy.conf.mjs     # the dev server; /api goes to a hub on port 4401
npx ng test --watch=false
npx ng build
```

`node ../hub/src/dev.ts --port 4401` starts such a hub, with data of its own. What each folder holds is in
[CLAUDE.md](../CLAUDE.md), and how the app fits in the whole in [docs/architecture.md](../docs/architecture.md).
