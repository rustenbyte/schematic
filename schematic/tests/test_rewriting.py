"""How a served script is rewritten to tell what it runs, tried without a browser: the script runs in Node."""

import json
import subprocess
from importlib.resources import as_file, files
from typing import NamedTuple

import pytest
from storefront import INSTALLED, node, write

from schematic.target import Package, Target

STEPS = {
    "steps/tsconfig.json": """
{
  "compilerOptions": { "strict": true, "target": "ES2022", "module": "preserve", "skipLibCheck": true },
  "include": ["src/**/*.ts"]
}
""",
    "steps/src/steps.ts": """
/** No more is taken. */
class Refused extends Error {}

/** Counts up from where it starts. */
class Counter {
  private count = start();
  private readonly step = one();

  add(): number {
    this.count += this.step;
    return twice(this.count);
  }
}

/** An item that is kept. */
class Kept {
  constructor(readonly item: string) {
    note(item);
  }
}

function start(): number {
  return 0;
}

function one(): number {
  return 1;
}

function twice(count: number): number {
  return count * 2;
}

function note(text: string): string {
  return text;
}

async function later(count: number): Promise<number> {
  return count;
}

async function waits(): Promise<number> {
  const first = await later(1);
  return twice(first);
}

function* counts(): Generator<number> {
  yield twice(1);
  yield twice(2);
}

function sums(): number {
  let sum = 0;
  for (const count of counts()) {
    sum += count;
  }
  return sum;
}

async function* stream(): AsyncGenerator<number> {
  yield 1;
  yield 2;
}

async function drains(): Promise<number> {
  let sum = 0;
  for await (const count of stream()) {
    sum += twice(count);
  }
  return twice(sum);
}

function fails(): never {
  throw new Refused('no');
}

function passes(): void {
  fails();
}

function catches(): string {
  try {
    passes();
    return 'fine';
  } catch (error) {
    return note(String(error));
  }
}

async function rejects(): Promise<void> {
  await later(1);
  throw new Refused('late');
}

async function recovers(): Promise<number> {
  try {
    await rejects();
    return 0;
  } catch {
    return twice(4);
  } finally {
    note('done');
  }
}

const short = (count: number): number => twice(count);

function maps(): number[] {
  return [1, 2].map((count) => twice(count));
}

async function main(): Promise<void> {
  'use strict';
  new Counter().add();
  new Kept('tea');
  await waits();
  sums();
  await drains();
  catches();
  await recovers();
  short(1);
  maps();
}
""",
}

# Rewrites the sample as the hook rewrites a served script, runs it in Node, and prints what its recorder kept.
RUN = """
import fs from 'node:fs';
import { createRequire, SourceMap } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const [probes, scanFile, sourceFile] = process.argv.slice(2);
const require = createRequire(path.join(process.cwd(), 'package.json'));
const ts = require('typescript');
const { Table, instrument, page, RECORDER } = require(path.join(probes, 'browser_hook.cjs'));
const { indexOf } = await import(pathToFileURL(path.join(probes, 'browser_recorder.mjs')).href);

const table = new Table(indexOf(JSON.parse(fs.readFileSync(scanFile, 'utf8'))));
const built = ts.transpileModule(fs.readFileSync(sourceFile, 'utf8'), {
  fileName: sourceFile,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
});
const rewritten = instrument(ts, built.outputText, new SourceMap(JSON.parse(built.sourceMapText)), table);
const context = vm.createContext({ setTimeout });
const kinds = JSON.stringify(table.kinds.join(''));
vm.runInContext(`(${page})(${kinds}, ${JSON.stringify(RECORDER)}, 'send', 5)`, context);
vm.runInContext(rewritten, context);
await vm.runInContext('main()', context);
const taken = context[RECORDER].take();
const name = (id) => (Number(id) < 0 ? null : table.names[Number(id)]);
const parts = (key, count) => [...key.split(',').slice(0, count - 1), key.split(',').slice(count - 1).join(',')];
process.stdout.write(
  JSON.stringify({
    edges: taken.edges
      .sort((one, other) => one[3] - other[3])
      .map(([from, to, times]) => [name(from), name(to), times]),
    raised: taken.raised.map(([key, times]) => {
      const [id, origin, error] = parts(key, 3);
      return [name(id), table.classes[error] ?? error, origin === '1', times];
    }),
    handled: taken.handled.map(([key, times]) => {
      const [id, error] = parts(key, 2);
      return [name(id), table.classes[error] ?? error, times];
    }),
    lines: [built.outputText.split('\\n').length, rewritten.split('\\n').length],
  }),
);
"""


class Ran(NamedTuple):
    """What the rewritten sample told of its run."""

    edges: list[tuple[str | None, str, int]]
    raised: set[tuple[str, str, bool, int]]
    handled: set[tuple[str, str, int]]
    lines: tuple[int, int]

    def called_by(self, caller: str | None) -> list[tuple[str, int]]:
        return [(callee, times) for found, callee, times in self.edges if found == caller]


def short(name: str | None) -> str | None:
    return None if name is None else name.removeprefix("steps.steps.")


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> Ran:
    root = tmp_path_factory.mktemp("steps")
    write(root, {**STEPS, "run.mjs": RUN})
    (root / "steps" / "node_modules").symlink_to(INSTALLED, target_is_directory=True)
    sources = root / "steps" / "src"
    target = Target(root=root, packages=(Package.typescript("steps", sources),), interpreter=None, node=node())
    scan = root / "scan.json"
    target.scan(output=scan)
    with as_file(files("schematic.probes")) as probes:
        command = [str(node()), str(root / "run.mjs"), str(probes), str(scan), str(sources / "steps.ts")]
        done = subprocess.run(command, cwd=root / "steps", capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    told = json.loads(done.stdout)
    return Ran(
        edges=[(short(caller), str(short(callee)), times) for caller, callee, times in told["edges"]],
        raised={(str(short(name)), str(short(error)), origin, times) for name, error, origin, times in told["raised"]},
        handled={(str(short(name)), str(short(error)), times) for name, error, times in told["handled"]},
        lines=(told["lines"][0], told["lines"][1]),
    )


def test_a_rewritten_script_keeps_its_lines(ran: Ran) -> None:
    assert ran.lines[0] == ran.lines[1]


def test_a_function_is_entered_from_the_one_that_runs(ran: Ran) -> None:
    assert ran.called_by(None) == [("main", 1)]
    assert ran.called_by("short") == [("twice", 1)]
    assert ("short", 1) in ran.called_by("main")


def test_a_callback_counts_for_the_function_that_holds_it(ran: Ran) -> None:
    assert ran.called_by("maps") == [("twice", 2)]


def test_the_fields_of_a_class_are_filled_by_its_constructor_once(ran: Ran) -> None:
    assert ("Counter.constructor", 1) in ran.called_by("main")
    # A field whose value is made by code is a member of its own, which the constructor runs.
    assert ran.called_by("Counter.constructor") == [("Counter.count", 1), ("Counter.step", 1)]
    assert ran.called_by("Counter.count") == [("start", 1)]
    assert ran.called_by("Counter.add") == [("twice", 1)]
    assert ("Kept.constructor", 1) in ran.called_by("main")
    assert ran.called_by("Kept.constructor") == [("note", 1)]


def test_a_function_runs_on_as_itself_after_it_waited(ran: Ran) -> None:
    assert ran.called_by("waits") == [("later", 1), ("twice", 1)]


def test_a_generator_steps_aside_at_each_value_it_gives(ran: Ran) -> None:
    assert ran.called_by("sums") == [("counts", 1)]
    assert ran.called_by("counts") == [("twice", 2)]


def test_a_loop_that_waits_for_each_turn_runs_on_as_itself(ran: Ran) -> None:
    assert ran.called_by("drains") == [("stream", 1), ("twice", 3)]
    assert ran.called_by("stream") == []


def test_an_error_is_told_where_it_is_thrown_passed_on_and_caught(ran: Ran) -> None:
    assert {found for found in ran.raised if found[0] in {"fails", "passes", "catches"}} == {
        ("fails", "Refused", True, 1),
        ("passes", "Refused", False, 1),
        ("catches", "Refused", False, 1),
    }
    assert ("catches", "Refused", 1) in ran.handled
    assert ran.called_by("catches") == [("passes", 1), ("note", 1)]


def test_an_error_after_a_wait_is_caught_by_the_function_that_waited_for_it(ran: Ran) -> None:
    assert {found for found in ran.raised if found[0] in {"rejects", "recovers"}} == {
        ("rejects", "Refused", True, 1),
        ("recovers", "Refused", False, 1),
    }
    assert ("recovers", "Refused", 1) in ran.handled
    assert ran.called_by("recovers") == [("rejects", 1), ("twice", 1), ("note", 1)]
