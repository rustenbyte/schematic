import assert from "node:assert/strict";
import { test } from "node:test";
import { childrenOf, nearestSheet, parentOf, pathTo } from "../src/tree.ts";

const NODES = [
  { id: "*", parent: null },
  { id: "api", parent: "*" },
  { id: "backend", parent: "*" },
  { id: "backend.controllers", parent: "backend" },
  { id: "backend.controllers.importing", parent: "backend.controllers" },
  { id: "backend.services", parent: "backend" },
] as const;

test("each folder holds its own subfolders, in the order given", () => {
  const children = childrenOf(NODES);
  assert.deepEqual(children.get(null)?.map((node) => node.id), ["*"]);
  assert.deepEqual(children.get("*")?.map((node) => node.id), ["api", "backend"]);
  assert.deepEqual(children.get("backend")?.map((node) => node.id), ["backend.controllers", "backend.services"]);
  assert.equal(children.get("api"), undefined);
});

test("the path to a sheet runs from the top sheet down to it", () => {
  assert.deepEqual(pathTo(NODES, "backend.controllers.importing").map((node) => node.id), ["*", "backend", "backend.controllers", "backend.controllers.importing"]);
  assert.deepEqual(pathTo(NODES, "*").map((node) => node.id), ["*"]);
  assert.deepEqual(pathTo(NODES, "backend.vocabulary"), []);
});

test("a flag that names a file opens the nearest folder that holds it", () => {
  assert.equal(nearestSheet(NODES, "backend.services"), "backend.services");
  assert.equal(nearestSheet(NODES, "backend.vocabulary"), "backend");
  assert.equal(nearestSheet(NODES, "backend.controllers.importing.single_run"), "backend.controllers.importing");
  assert.equal(nearestSheet(NODES, "common"), "*");
});

test("the sheet above is the parent, and the top sheet has none", () => {
  assert.equal(parentOf(NODES, "backend.services"), "backend");
  assert.equal(parentOf(NODES, "backend"), "*");
  assert.equal(parentOf(NODES, "*"), null);
});
