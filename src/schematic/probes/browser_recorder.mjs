/**
 * Run the Playwright tests of a frontend and record, per test, which functions of the scanned TypeScript call which
 * in the browser.
 *
 * Runs in the folder the tests are run from, with the workspace's own Playwright:
 * `node browser_recorder.mjs <output file> <scan file> <project root> [playwright args...]`.
 * It tells the scan's functions of TypeScript to browser_hook.cjs, which Node loads into every process of the run,
 * and joins what that wrote for each test into one recording. The tests and their configuration stay as they are.
 * A test annotated `{ type: 'flow', description: '<use case>' }` records under that name, any other test under its
 * file and titles. A test that opens no page in a browser records nothing.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('./browser_hook.cjs', import.meta.url));

/** What the hook looks a function up by: the lines of each function of TypeScript, by the file of its code. */
export function indexOf(scan) {
  const packages = scan.packages.filter((_, at) => (scan.languages ?? [])[at] === 'typescript');
  const scanned = (name) => packages.includes(name.split('.', 1)[0]);
  const files = {};
  const byModule = new Map();
  for (const module of scan.modules) {
    if (scanned(module.name)) {
      files[module.path] = { module: module.name, spans: [] };
      byModule.set(module.name, files[module.path]);
    }
  }
  const templates = {};
  for (const found of scan.functions) {
    if (!scanned(found.fullname)) continue;
    if (found.source) templates[found.source] = found.fullname;
    else byModule.get(found.module)?.spans.push([found.line, found.end ?? found.line, found.fullname]);
  }
  // An exception is told by the name of its class: the one class of that name, where there is one.
  const classes = {};
  for (const found of scan.classes) {
    if (!scanned(found.fullname)) continue;
    const name = found.fullname.slice(found.fullname.lastIndexOf('.') + 1);
    classes[name] = name in classes ? null : found.fullname;
  }
  // A call into a library is known where it stands: by its line in its caller, and the name it calls.
  const calls = {};
  for (const call of scan.calls) {
    if (!call.external || !scanned(call.caller)) continue;
    const module = call.external.module;
    const called = call.target.startsWith(`${module}.`) ? call.target.slice(module.length + 1) : call.target;
    (calls[call.caller] ??= []).push([call.line, called.slice(called.lastIndexOf('.') + 1), module, called]);
  }
  return { packages, files, templates, classes, calls };
}

/** What stops the recording, with what to tell of it. */
/**
 * The flows of a run, in the order their tests started. A test that is tried again starts its flow anew, in
 * whichever worker tries it: its last try is its flow.
 */
export function flowsOf(written) {
  const last = new Map();
  for (const flow of [...written].sort((one, other) => one.started - other.started)) last.set(flow.test, flow);
  return [...last.values()].map(({ started, ...flow }) => flow);
}

class Stopped extends Error {}

function fail(message) {
  throw new Stopped(message);
}

function main() {
  const [output, scanFile, root, ...given] = process.argv.slice(2);
  const index = indexOf(JSON.parse(fs.readFileSync(scanFile, 'utf8')));
  let playwright;
  try {
    const found = createRequire(path.join(process.cwd(), 'package.json')).resolve('@playwright/test/package.json');
    playwright = path.join(path.dirname(found), 'cli.js');
  } catch {
    fail(`no @playwright/test is installed in ${process.cwd()}: the flows are recorded with the workspace's own Playwright`);
  }
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'schematic-flows-'));
  try {
    const settings = path.join(kept, 'settings.json');
    const out = path.join(kept, 'flows');
    fs.writeFileSync(settings, JSON.stringify({ ...index, root, out }));
    // Node reads the option as a command line: a path with a space in it is quoted, with its slashes forward.
    const required = `--require "${HOOK.split(path.sep).join('/')}"`;
    const options = [process.env.NODE_OPTIONS, required].filter(Boolean).join(' ');
    // What Playwright keeps of a failed test is kept with the flows, not in the folder of the tests.
    const asked = given.some((argument) => argument === '--output' || argument.startsWith('--output='));
    const results = asked ? [] : [`--output=${path.join(kept, 'test-results')}`];
    const ran = spawnSync(process.execPath, [playwright, 'test', ...results, ...given], {
      stdio: 'inherit',
      env: { ...process.env, NODE_OPTIONS: options, SCHEMATIC_FLOWS: settings },
    });
    if (ran.error !== undefined) fail(`Playwright did not start: ${ran.error.message}`);
    const written = fs.existsSync(out) ? fs.readdirSync(out) : [];
    const read = (name) => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
    const flows = written.filter((name) => name.endsWith('.flow.json')).map(read);
    const workers = written.filter((name) => name.endsWith('.worker.json')).map(read);
    for (const problem of new Set(workers.flatMap((worker) => worker.problems))) {
      process.stderr.write(`schematic: ${problem}\n`);
    }
    if (workers.length > 0 && workers.every((worker) => worker.scripts === 0)) {
      process.stderr.write(
        'schematic: no script that was served to the browser maps back to the scanned sources: ' +
          'serve the application as it is built for development, with source maps\n',
      );
    }
    const recording = { packages: index.packages, exit_code: ran.status ?? 1, runner: 'Playwright', flows: flowsOf(flows) };
    fs.writeFileSync(output, JSON.stringify(recording));
  } finally {
    fs.rmSync(kept, { recursive: true, force: true });
  }
}

// Run as the probe it is, and not where its index is read by another script.
if (process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    process.stderr.write(`schematic: ${error.message}\n`);
    process.exitCode = 2;
  }
}
