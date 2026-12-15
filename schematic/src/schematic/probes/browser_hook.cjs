'use strict';
/**
 * Records, per Playwright test, which functions of the scanned TypeScript call which in the browser.
 *
 * browser_recorder.mjs has Node load this file into every process of a Playwright run, with
 * `NODE_OPTIONS=--require`, so the tests and their configuration stay as they are. In a worker it reaches every
 * browser context a test opens. The scripts the application is served as are rewritten on their way to the page:
 * each function that their source map places in a scanned function says when it is entered and left. The page keeps
 * who called whom, and hands it over to the worker, which writes one file per test.
 *
 * A function is known by where its code was written: the file and the line that the source map gives for it, looked
 * up in the lines each scanned function runs from and to. A callback counts for the function that holds it, as in
 * the scan. Two things of an Angular build are known by their shape, because their own code is not in the sources:
 * the factory of a class builds it, and the template function of a component is its `<template>`.
 *
 * Who called whom is kept as the function that is running now. A function that waits, at an `await` or a `yield`,
 * steps aside until it runs on, so what runs meanwhile is not taken for a call of it.
 *
 * A call the scan found to go into a library is counted and timed where it stands: it is known by its caller, its
 * line and the name it calls.
 *
 * It needs only what Node and the target's own `node_modules` hold: `typescript` reads the served scripts.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { SourceMap } = require('node:module');

/** What a scanned function is: the page counts an entry of a constructor or a template from itself once. */
const FUNCTION = 0;
const CONSTRUCTOR = 1;
const TEMPLATE = 2;
const MODULE = 3;

/** The names the rewritten code goes by: the recorder of the page, and the token of the function that runs. */
const RECORDER = '__schematicFlows';
const SEND = '__schematicFlowsSend';
/** What a script calls when the page has no recorder, as in a worker of the browser: nothing is recorded there. */
const SILENT = '{e(){},c(){},l(){},x(){},h(){},t(t,v){return v},a(t,v){return v},b(t,v){return v},f(i,n,m,k){return k()},w(t,v){return v},o(i,k){return k()}}';
const PRELUDE = `var __sF=globalThis.${RECORDER}||${SILENT};`;
/** The static members an Angular build gives a class: its factory, and what it is as a component. */
const FACTORY = 'ɵfac';
const COMPONENT = 'ɵcmp';
const SCRIPTS = /\.m?js(\?[^#]*)?$/;
const MAPPED = '//# sourceMappingURL=';
const FLUSH_MS = 200;
const DRAIN_MS = 2000;

function kindOf(name) {
  if (name.endsWith('.constructor')) return CONSTRUCTOR;
  return name.endsWith('.<template>') ? TEMPLATE : FUNCTION;
}

/** The scanned functions, by the file and the lines of their code. */
class Table {
  constructor(index) {
    this.names = [];
    this.kinds = [];
    this.ids = new Map();
    this.files = new Map();
    this.templates = new Map();
    this.named = new Map();
    this.sources = new Map();
    this.classes = index.classes ?? {};
    /** The calls into libraries: `[caller, module, function]` each, and where each stands, by its caller. */
    this.library = [];
    this.calls = new Map();
    for (const [file, found] of Object.entries(index.files)) {
      const spans = found.spans.map(([line, end, name]) => ({ line, end, id: this.add(name, kindOf(name)) }));
      this.files.set(file, { module: this.add(found.module, MODULE), spans });
      this.note(file);
    }
    for (const [file, name] of Object.entries(index.templates)) {
      this.templates.set(file, this.add(name, TEMPLATE));
      this.note(file);
    }
    const keys = new Map();
    for (const [caller, sites] of Object.entries(index.calls ?? {})) {
      const id = this.ids.get(caller);
      if (id === undefined) continue;
      for (const [line, name, module, called] of sites) {
        const told = `${id},${module},${called}`;
        if (!keys.has(told)) {
          keys.set(told, this.library.length);
          this.library.push([id, module, called]);
        }
        this.calls.set(id, [...(this.calls.get(id) ?? []), { line, name, key: keys.get(told) }]);
      }
    }
  }

  add(name, kind) {
    let id = this.ids.get(name);
    if (id === undefined) {
      id = this.names.length;
      this.names.push(name);
      this.kinds.push(kind);
      this.ids.set(name, id);
    }
    return id;
  }

  note(file) {
    const name = path.basename(file);
    this.named.set(name, [...(this.named.get(name) ?? []), file.split(path.sep).join('/')]);
  }

  /**
   * The scanned file a source of a source map is, or null. A map names its sources as its builder saw them, from
   * a folder the map does not tell, so a source is the one scanned file whose path ends as it does.
   */
  file(source) {
    let found = this.sources.get(source);
    if (found === undefined) {
      found = this.ending(source);
      this.sources.set(source, found);
    }
    return found;
  }

  ending(source) {
    if (source.includes('node_modules')) return null;
    const parts = source
      .replace(/[?#].*$/, '')
      .split(/[\\/]+/)
      .filter((part) => part !== '' && part !== '.' && part !== '..' && !part.endsWith(':'));
    const candidates = this.named.get(parts.at(-1) ?? '') ?? [];
    for (let from = 0; from < parts.length; from++) {
      const tail = `/${parts.slice(from).join('/')}`;
      const fitting = candidates.filter((file) => file.endsWith(tail) || `/${file}` === tail);
      if (fitting.length > 0) return fitting.length === 1 ? fitting[0].split('/').join(path.sep) : null;
    }
    return null;
  }

  /** The function whose code holds a line of a file: the innermost, else the module the file is. */
  at(file, line) {
    const template = this.templates.get(file);
    if (template !== undefined) return template;
    const found = this.files.get(file);
    if (found === undefined) return -1;
    let best = null;
    for (const span of found.spans) {
      if (span.line <= line && line <= span.end && (best === null || span.end - span.line <= best.end - best.line)) {
        best = span;
      }
    }
    return best === null ? found.module : best.id;
  }
}

/**
 * A served script with its functions saying when they run, or null when none of it is a scanned function.
 *
 * Nothing is added but on the lines that are there, so a line of the script stays the line it was.
 */
function instrument(ts, text, map, table) {
  const file = ts.createSourceFile('served.js', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const edits = [];
  const insert = (at, added) => edits.push({ at, added, order: edits.length });

  /** Where a position of the script was written: its scanned function and its line, undefined when the map does not place it. */
  const written = (position) => {
    const { line, character } = file.getLineAndCharacterOfPosition(position);
    const entry = map.findEntry(line, character);
    if (entry.originalSource === undefined || entry.generatedLine !== line || entry.generatedColumn !== character) {
      return undefined;
    }
    const source = table.file(entry.originalSource);
    return { id: source === null ? -1 : table.at(source, entry.originalLine + 1), line: entry.originalLine + 1 };
  };
  const origin = (position) => written(position)?.id;
  const placed = (...nodes) => {
    for (const node of nodes) {
      const found = node === undefined ? undefined : origin(node.getStart(file));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const has = (node, kind) => node.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
  /** Where the directives end that a script or a function starts with, as "use strict": they stay first. */
  const directives = (statements) => {
    let end = -1;
    for (const statement of statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
      end = statement.end;
    }
    return end;
  };

  /** The template the first placed code inside a function was written in: what an embedded view is drawn from. */
  const templateBelow = (node) => {
    let found;
    const look = (child) => {
      found = origin(child.getStart(file));
      return found !== undefined || ts.forEachChild(child, look);
    };
    ts.forEachChild(node.body, look);
    return found !== undefined && found >= 0 && table.kinds[found] === TEMPLATE ? found : -1;
  };
  const draws = (node) =>
    node.parameters.length === 2 && node.parameters.every((given, at) => given.name.getText(file) === ['rf', 'ctx'][at]);

  /** What a class is built by: its constructor in the scan, its template, and the field that says it is built. */
  const classOf = (node) => {
    const written = node.members.find((member) => ts.isConstructorDeclaration(member) && member.body !== undefined);
    const found = placed(written ?? node, node.name);
    const builder = found !== undefined && found >= 0 && table.kinds[found] === CONSTRUCTOR ? found : -1;
    const made = { builder, template: -1, first: null };
    if (builder >= 0) {
      made.template = table.ids.get(table.names[builder].replace(/constructor$/, '<template>')) ?? -1;
      if (written === undefined) made.first = node.members.find((member) => filled(member, made) !== undefined) ?? null;
    }
    return made;
  };
  /**
   * What the constructor of a class runs to fill a field: the member the field is in the scan, where its value is
   * made by code that runs then, else -1. Undefined for what is no field that the constructor fills.
   */
  const filled = (member, made) => {
    if (!ts.isPropertyDeclaration(member) || member.initializer === undefined) return undefined;
    if (has(member, ts.SyntaxKind.StaticKeyword) || made.builder < 0) return undefined;
    const found = placed(member);
    if (found === undefined || found < 0) return undefined;
    if (found === made.builder || table.kinds[found] === MODULE) return -1;
    if (table.kinds[found] !== FUNCTION) return undefined;
    // A function kept in a field is the member itself: it runs when it is called, not when the class is built.
    return ts.isFunctionLike(ts.skipParentheses(member.initializer)) ? -1 : found;
  };

  const field = (node, at) => {
    const inside = { ...at, runs: null, part: '', draws: false };
    const member = at.made === null ? undefined : filled(node, at.made);
    if (has(node, ts.SyntaxKind.StaticKeyword)) {
      visit(node.initializer, { ...inside, part: node.name.text ?? '' }, node);
    } else if (member !== undefined) {
      const id = at.made.builder;
      insert(node.initializer.getStart(file), `__sF.f(${id},${at.made.first === node ? 1 : 0},${member},()=>(`);
      visit(node.initializer, { ...inside, owners: [...at.owners, id] }, node);
      insert(node.initializer.end, '))');
    } else {
      visit(node.initializer, inside, node);
    }
  };

  const functionOf = (node, at) => {
    if (at.part === FACTORY && ts.isFunctionExpression(node)) return at.made?.builder ?? -1;
    if (at.draws) return (at.made?.template ?? -1) >= 0 ? at.made.template : templateBelow(node);
    if (ts.isConstructorDeclaration(node)) return at.made?.builder ?? -1;
    const found = placed(node, node.name, node.body);
    if (found === undefined) return draws(node) ? templateBelow(node) : -1;
    // Code in the lines of a class that is no function of its own, as an accessor, is not its constructor.
    return found >= 0 && table.kinds[found] === CONSTRUCTOR && !at.owners.includes(found) ? -1 : found;
  };

  const callable = (node, at) => {
    const id = functionOf(node, at);
    const outside = { ...at, runs: null, draws: false };
    for (const given of node.parameters) visit(given, outside, node);
    if (id < 0) {
      visit(node.body, outside, node);
      return;
    }
    const enters = table.kinds[id] !== MODULE && !at.owners.includes(id);
    const waits = has(node, ts.SyntaxKind.AsyncKeyword) || node.asteriskToken !== undefined;
    const inside = { ...at, runs: { waits }, owners: [...at.owners, id], part: '', draws: false };
    const open = `const __sT=__sF.${enters ? 'e' : 'c'}(${id});try{`;
    const close = '}catch(__sE){__sF.x(__sT,__sE);throw __sE}finally{__sF.l(__sT)}';
    if (ts.isBlock(node.body)) {
      const said = directives(node.body.statements);
      insert(said < 0 ? node.body.getStart(file) + 1 : said, open);
      ts.forEachChild(node.body, (child) => visit(child, inside, node.body));
      insert(node.body.end - 1, close);
    } else {
      insert(node.body.getStart(file), `{${open}return(`);
      visit(node.body, inside, node);
      insert(node.body.end, `)${close}}`);
    }
  };

  /**
   * The call into a library that a call of the script is, as the scan found it: by the function it stands in, its
   * line and the name it calls, which a bundler may have numbered. -1 for any other call.
   */
  const libraryCall = (node) => {
    const callee = ts.skipParentheses(node.expression);
    const named = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : undefined;
    if (named === undefined || (node.flags & ts.NodeFlags.OptionalChain) !== 0) return -1;
    const places = [written(named.getStart(file)), written(node.getStart(file))].filter((place) => place !== undefined);
    const sites = places.length === 0 ? undefined : table.calls.get(places[0].id);
    if (sites === undefined) return -1;
    const name = named.text;
    const lines = places.map((place) => place.line);
    const keys = new Set(
      sites
        .filter((site) => lines.includes(site.line) && (site.name === name || site.name === name.replace(/\d+$/, '')))
        .map((site) => site.key),
    );
    return keys.size === 1 ? [...keys][0] : -1;
  };
  /** Whether code waits where it stands, not in a function of its own: such code cannot be put in one. */
  const waitsIn = (node) =>
    ts.forEachChild(node, (child) => {
      if (ts.isFunctionLike(child) || ts.isClassLike(child)) return false;
      return ts.isAwaitExpression(child) || ts.isYieldExpression(child) || waitsIn(child);
    }) === true;

  /** What a function does where it waits or fails, so the page knows when it runs and when it does not. */
  const steps = (node, at, parent) => {
    if (ts.isAwaitExpression(node) || (ts.isYieldExpression(node) && node.asteriskToken === undefined)) {
      insert(node.getStart(file), '__sF.b(__sT,');
      if (node.expression === undefined) {
        insert(node.end, ' __sF.a(__sT))');
      } else {
        insert(node.expression.getStart(file), '__sF.a(__sT,');
        visit(node.expression, at, node);
        insert(node.end, '))');
      }
      return true;
    }
    if (ts.isThrowStatement(node) && node.expression !== undefined) {
      insert(node.expression.getStart(file), '__sF.t(__sT,');
      visit(node.expression, at, node);
      insert(node.expression.end, ')');
      return true;
    }
    if (ts.isCatchClause(node)) {
      // What is caught is told by its name: a clause that names nothing is given a name to tell it by.
      const named = node.variableDeclaration?.name;
      if (named === undefined) insert(node.block.getStart(file), '(__sC)');
      const caught = named === undefined ? ',__sC' : ts.isIdentifier(named) ? `,${named.getText(file)}` : '';
      insert(node.block.getStart(file) + 1, `__sF.h(__sT${caught});`);
    } else if (ts.isTryStatement(node) && node.finallyBlock !== undefined && at.runs.waits) {
      insert(node.finallyBlock.getStart(file) + 1, '__sF.b(__sT);');
    } else if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) {
      // Each turn of the loop waits for what comes next: it steps aside there, and runs on in the body.
      insert(node.expression.getStart(file), '__sF.w(__sT,');
      visit(node.expression, at, node);
      insert(node.expression.end, ')');
      if (ts.isBlock(node.statement)) insert(node.statement.getStart(file) + 1, '__sF.b(__sT);');
      visit(node.initializer, at, node);
      visit(node.statement, at, node);
      if (ts.isBlock(parent) || ts.isSourceFile(parent)) insert(node.end, '__sF.b(__sT);');
      return true;
    }
    return false;
  };

  function visit(node, at, parent) {
    if (ts.isClassLike(node)) {
      const made = classOf(node);
      ts.forEachChild(node, (child) => visit(child, { ...at, made, part: '', draws: false }, node));
    } else if (ts.isPropertyDeclaration(node) && node.initializer !== undefined) {
      field(node, at);
    } else if (ts.isFunctionLike(node) && node.body !== undefined) {
      callable(node, at);
    } else if (at.runs !== null && steps(node, at, parent)) {
      // Rewritten with what is inside it.
    } else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && libraryCall(node) >= 0 && !waitsIn(node)) {
      insert(node.getStart(file), `__sF.o(${libraryCall(node)},()=>`);
      ts.forEachChild(node, (child) => visit(child, at, node));
      insert(node.end, ')');
    } else if (at.part === COMPONENT && ts.isPropertyAssignment(node) && node.name.getText(file) === 'template') {
      visit(node.initializer, { ...at, draws: true }, node);
    } else {
      const below = at.draws ? { ...at, draws: false } : at;
      ts.forEachChild(node, (child) => visit(child, below, node));
    }
  }

  visit(file, { runs: null, owners: [], made: null, part: '', draws: false }, file);
  if (edits.length === 0) return null;
  const said = directives(file.statements);
  edits.push({ at: Math.max(said, 0), added: said < 0 ? PRELUDE : `;${PRELUDE}`, order: -1 });
  edits.sort((one, other) => one.at - other.at || one.order - other.order);
  const pieces = [];
  let from = 0;
  for (const edit of edits) {
    pieces.push(text.slice(from, edit.at), edit.added);
    from = edit.at;
  }
  pieces.push(text.slice(from));
  const rewritten = pieces.join('');
  const checked = ts.createSourceFile('checked.js', rewritten, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  if (checked.parseDiagnostics.length > 0) {
    const problem = checked.parseDiagnostics[0];
    throw new SyntaxError(`${ts.flattenDiagnosticMessageText(problem.messageText, ' ')} at ${problem.start}`);
  }
  return rewritten;
}

/**
 * The recorder of a page. It runs in the browser before the scripts of the page, so it is written to stand on its
 * own: it is sent there as its text.
 */
function page(kinds, recorder, sender, wait) {
  if (globalThis[recorder] !== undefined) return;
  const edges = new Map();
  const raised = new Map();
  const handled = new Map();
  const asked = new Map();
  const library = new Map();
  const thrown = new WeakSet();
  const clock = globalThis.performance ?? Date;
  const later = globalThis.setTimeout.bind(globalThis);
  let current = null;
  let order = 0;
  let waiting = false;
  let throwing = null;

  const take = () => {
    const taken = {
      edges: [...edges].map(([key, [times, first]]) => [...key.split(',').map(Number), times, first]),
      raised: [...raised],
      handled: [...handled],
      asked: [...asked],
      library: [...library].map(([key, kept]) => [key, kept.count, kept.ms, [...kept.returns], [...kept.raises]]),
    };
    edges.clear();
    raised.clear();
    handled.clear();
    asked.clear();
    library.clear();
    return taken;
  };
  const flush = () => {
    waiting = false;
    const send = globalThis[sender];
    if (send !== undefined) Promise.resolve(send(JSON.stringify(take()))).catch(() => undefined);
  };
  const stir = () => {
    if (!waiting && globalThis[sender] !== undefined) {
      waiting = true;
      later(flush, wait);
    }
  };
  const count = (kept, key) => {
    kept.set(key, (kept.get(key) ?? 0) + 1);
    stir();
  };

  const enter = (id, counts) => {
    const from = current;
    // What builds a class, or draws a template, in several pieces of code enters it once.
    if (counts && (from === null || from.id !== id || kinds[id] === '0')) {
      const key = `${from === null ? -1 : from.id},${id}`;
      const found = edges.get(key);
      if (found === undefined) edges.set(key, [1, order++]);
      else found[0] += 1;
      stir();
    }
    current = { id, caller: from, before: from };
    return current;
  };
  /** Whether a function runs, or waits for one it called: what an error passed through without leaving is above it. */
  const runs = (token) => {
    for (let found = current; found !== null; found = found.before) {
      if (found === token) return true;
    }
    return false;
  };
  const leave = (token) => {
    if (runs(token)) current = token.before;
  };
  const away = (token, value) => {
    leave(token);
    return value;
  };
  const back = (token, value) => {
    if (current !== token) {
      if (!runs(token)) token.before = current;
      current = token;
    }
    return value;
  };
  /** What a value is, by the name of its class: a bundler puts a `_` before the name of a class that names itself. */
  const nameOf = (value) => {
    try {
      const name = (typeof value === 'object' && value !== null ? value.constructor?.name || value.name : typeof value) || 'Error';
      return String(name).replace(/^_(?=[A-Z])/, '');
    } catch {
      return 'Error';
    }
  };
  const known = (error) => (typeof error === 'object' && error !== null) || typeof error === 'function';
  /** What came back from a call, by the name of its kind: `void` for nothing. */
  const kindOf = (value) => {
    if (value === undefined) return 'void';
    return value === null ? 'null' : nameOf(value);
  };
  /** A call into a library came back: how long it took, and what came back or came out of it. */
  const came = (key, started, returned, failed) => {
    let kept = library.get(key);
    if (kept === undefined) {
      kept = { count: 0, ms: 0, returns: new Set(), raises: new Set() };
      library.set(key, kept);
    }
    kept.count += 1;
    kept.ms += clock.now() - started;
    if (returned !== null && kept.returns.size < 8) kept.returns.add(returned);
    if (failed !== null) kept.raises.add(failed);
    stir();
  };
  const raise = (token, error, origin) => {
    if (known(error)) thrown.add(error);
    count(raised, `${token.id},${origin ? 1 : 0},${nameOf(error)}`);
  };
  /** Whether the function of a token has said already that this error is on its way out of it. */
  const told = (token, error) => {
    const found = throwing !== null && throwing[0] === token && throwing[1] === error;
    throwing = null;
    return found;
  };

  globalThis[recorder] = {
    take,
    e: (id) => enter(id, true),
    c: (id) => enter(id, false),
    l: leave,
    a: away,
    b: back,
    t: (token, error) => {
      raise(token, error, !(known(error) && thrown.has(error)));
      throwing = [token, error];
      return error;
    },
    x: (token, error) => {
      back(token);
      if (!told(token, error)) raise(token, error, false);
    },
    h: (...given) => {
      const [token, error] = given;
      back(token);
      if (given.length < 2) return;
      if (!told(token, error)) raise(token, error, false);
      count(handled, `${token.id},${nameOf(error)}`);
    },
    o: (key, call) => {
      const started = clock.now();
      let value;
      try {
        value = call();
      } catch (error) {
        came(key, started, null, nameOf(error));
        throw error;
      }
      came(key, started, kindOf(value), null);
      return value;
    },
    f: (builder, first, member, made) => {
      // The constructor fills the field, by the member the field is where code makes its value.
      const building = enter(builder, first === 1);
      const token = member < 0 ? building : enter(member, true);
      try {
        return made();
      } catch (error) {
        if (!told(token, error)) raise(token, error, false);
        throw error;
      } finally {
        leave(building);
      }
    },
    w: (token, turns) => ({
      [Symbol.asyncIterator]() {
        const lasting = turns[Symbol.asyncIterator] !== undefined;
        const inner = (lasting ? turns[Symbol.asyncIterator] : turns[Symbol.iterator]).call(turns);
        // What gives the next turn starts while the loop still runs, and the loop steps aside to wait for it.
        const step = (name) => async (...given) => {
          const asked = inner[name](...given);
          away(token);
          const turn = await asked;
          return lasting ? turn : { done: turn.done, value: await turn.value };
        };
        return {
          next: step('next'),
          ...(inner.return === undefined ? {} : { return: step('return') }),
          ...(inner.throw === undefined ? {} : { throw: step('throw') }),
        };
      },
    }),
  };
  /**
   * A request over HTTP, with the functions that send it: the one that runs, then the one that called it, and so on
   * up. A function that waited is still called by the one that called it then.
   */
  const ask = (method, target) => {
    let url;
    try {
      url = new URL(String(target), globalThis.location?.href);
    } catch {
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    const callers = [];
    for (let token = current; token !== null && callers.length < 16; token = token.caller) {
      if (!callers.includes(token.id)) callers.push(token.id);
    }
    count(asked, JSON.stringify([String(method).toUpperCase(), url.pathname, callers]));
  };
  if (typeof globalThis.XMLHttpRequest === 'function') {
    const open = globalThis.XMLHttpRequest.prototype.open;
    globalThis.XMLHttpRequest.prototype.open = function (...given) {
      ask(given[0], given[1]);
      return open.apply(this, given);
    };
  }
  if (typeof globalThis.fetch === 'function') {
    const fetch = globalThis.fetch;
    globalThis.fetch = function (...given) {
      const [target, how] = given;
      ask(how?.method ?? target?.method ?? 'GET', target?.url ?? target);
      return fetch.apply(this, given);
    };
  }
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('pagehide', flush);
}

/** What the flows of the tests of one worker ran, a file for each test. */
class Flows {
  constructor(settings, table) {
    this.settings = settings;
    this.table = table;
    this.byTest = new Map();
    fs.mkdirSync(settings.out, { recursive: true });
  }

  /** The flow of a test, as it runs now: a test that is tried again starts its flow anew. */
  of(info) {
    let found = this.byTest.get(info.testId);
    if (found === undefined || found.retry !== info.retry) {
      const file = found?.file ?? path.join(this.settings.out, `${process.pid}-${this.byTest.size}.flow.json`);
      const kept = { edges: new Map(), raised: new Map(), handled: new Map(), asked: new Map(), library: new Map() };
      found = { info, retry: info.retry, file, started: Date.now(), ended: Date.now(), ...kept };
      this.byTest.set(info.testId, found);
    }
    return found;
  }

  /** What a page of a flow told since it last did: the flow lasted until now at least. */
  add(flow, taken) {
    flow.ended = Date.now();
    for (const [from, to, times] of [...taken.edges].sort((one, other) => one[3] - other[3])) {
      const key = `${from},${to}`;
      const found = flow.edges.get(key);
      if (found === undefined) flow.edges.set(key, [times, flow.edges.size]);
      else found[0] += times;
    }
    for (const [key, times] of taken.raised) flow.raised.set(key, (flow.raised.get(key) ?? 0) + times);
    for (const [key, times] of taken.handled) flow.handled.set(key, (flow.handled.get(key) ?? 0) + times);
    for (const [key, times] of taken.asked ?? []) flow.asked.set(key, (flow.asked.get(key) ?? 0) + times);
    for (const [key, times, ms, returns, raises] of taken.library ?? []) {
      const kept = flow.library.get(key) ?? { count: 0, ms: 0, returns: new Set(), raises: new Set() };
      kept.count += times;
      kept.ms += ms;
      for (const returned of returns) kept.returns.add(returned);
      for (const failed of raises) kept.raises.add(failed);
      flow.library.set(key, kept);
    }
  }

  write() {
    for (const flow of this.byTest.values()) fs.writeFileSync(flow.file, JSON.stringify(this.json(flow)));
  }

  json(flow) {
    const { names } = this.table;
    const exception = (name) => this.table.classes[name] ?? name;
    const info = flow.info;
    const file = path.relative(real(this.settings.root), real(info.file)).split(path.sep).join('/');
    const titles = [info.project?.name ?? '', ...info.titlePath.slice(1)].filter((title) => title !== '');
    const test = `${file}::${titles.join(' › ')}`;
    const named = (info.annotations ?? []).find((note) => note.type === 'flow' && note.description);
    // Playwright tells how long a test took once it is over; until then it took as long as its pages were heard.
    const took = info.duration > 0 ? info.duration : flow.ended - flow.started;
    return {
      name: named === undefined ? test : named.description,
      test,
      outcome: { passed: 'passed', skipped: 'skipped' }[info.status] ?? (info.status === undefined ? 'unknown' : 'failed'),
      seconds: Math.round(took) / 1000,
      started: flow.started,
      edges: [...flow.edges].map(([key, [count, order]]) => {
        const [from, to] = key.split(',').map(Number);
        return { caller: from < 0 ? null : names[from], callee: names[to], via: null, count, order };
      }),
      raises: [...flow.raised].map(([key, count]) => {
        const [id, origin, name] = split(key, 3);
        return { function: names[Number(id)], exception: exception(name), origin: origin === '1', count };
      }),
      handled: [...flow.handled].map(([key, count]) => {
        const [id, name] = split(key, 2);
        return { function: names[Number(id)], exception: exception(name), count };
      }),
      requests: [...flow.asked].map(([key, count]) => {
        const [method, sent, callers] = JSON.parse(key);
        return { method, path: sent, callers: callers.map((id) => names[id]), count };
      }),
      library_calls: [...flow.library].map(([key, kept]) => {
        const [caller, module, called] = this.table.library[key];
        return {
          caller: names[caller],
          module,
          function: called,
          count: kept.count,
          seconds: Math.round(kept.ms * 1000) / 1e6,
          returns: [...kept.returns].map(exception),
          raises: [...kept.raises].map(exception),
        };
      }),
    };
  }
}

/** The first parts of a key between commas, and all that is left as the last. */
function split(key, parts) {
  const found = key.split(',');
  return [...found.slice(0, parts - 1), found.slice(parts - 1).join(',')];
}

function real(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

function resolved(name) {
  try {
    return require.resolve(name, { paths: [process.cwd()] });
  } catch {
    return null;
  }
}

/** Reaches the browser contexts of the tests of this worker: rewrites their scripts, and keeps what their pages tell. */
class Recorder {
  constructor(settings, runner) {
    this.settings = settings;
    this.runner = runner;
    this.table = new Table(settings);
    this.flows = new Flows(settings, this.table);
    this.script = `(${page})(${JSON.stringify(this.table.kinds.join(''))},${JSON.stringify(RECORDER)},${JSON.stringify(SEND)},${FLUSH_MS});`;
    this.rewritten = new Map();
    this.adopted = new WeakSet();
    this.problems = new Set();
    this.scripts = 0;
    this.typescript = undefined;
    process.on('exit', () => this.finish());
  }

  running() {
    try {
      return this.flows.of(require(this.runner).test.info());
    } catch {
      return null;
    }
  }

  browser(found) {
    const made = Object.getPrototypeOf(found);
    if (!Object.hasOwn(made, RECORDER)) {
      Object.defineProperty(made, RECORDER, { value: true });
      const recorder = this;
      for (const name of ['newContext', '_newContextForReuse']) {
        const opens = made[name];
        if (typeof opens !== 'function') continue;
        made[name] = async function (...given) {
          const context = await opens.apply(this, given);
          await recorder.adopt(context);
          return context;
        };
      }
    }
    return Promise.all(found.contexts().map((context) => this.adopt(context)));
  }

  async adopt(context) {
    if (this.adopted.has(context) || process.env.TEST_WORKER_INDEX === undefined) return;
    this.adopted.add(context);
    const opener = this.running();
    const keep = (text) => {
      const flow = this.running() ?? opener;
      if (flow !== null && text) this.flows.add(flow, JSON.parse(text));
    };
    try {
      await context.exposeBinding(SEND, (_source, text) => keep(text));
      await context.addInitScript({ content: this.script });
      await context.route(SCRIPTS, (route) => this.serve(context, route));
    } catch (error) {
      this.problems.add(`a browser context could not be recorded: ${error.message}`);
      return;
    }
    const close = context.close;
    context.close = async (...given) => {
      await this.drain(context, keep);
      this.flows.write();
      return close.apply(context, given);
    };
    context.on('close', () => this.flows.write());
  }

  /** Take what the pages of a context still hold, before it closes. */
  async drain(context, keep) {
    const taking = `globalThis.${RECORDER} === undefined ? '' : JSON.stringify(globalThis.${RECORDER}.take())`;
    const late = new Promise((resolve) => setTimeout(resolve, DRAIN_MS).unref());
    const taken = context.pages().map((open) => open.evaluate(taking).then(keep, () => undefined));
    await Promise.race([Promise.all(taken), late]);
  }

  async serve(context, route) {
    let response;
    try {
      response = await route.fetch();
    } catch {
      await route.fallback().catch(() => undefined);
      return;
    }
    let body;
    try {
      const type = response.headers()['content-type'] ?? '';
      if (response.status() === 200 && /javascript|ecmascript/.test(type)) {
        body = await this.rewrite(context, route.request().url(), await response.text());
      }
    } catch (error) {
      this.problems.add(`${route.request().url()} is served as it is: ${error.message}`);
    }
    await route.fulfill(body === undefined || body === null ? { response } : { response, body }).catch(() => undefined);
  }

  /** A script as the page gets it: rewritten once, however many tests ask for it. */
  async rewrite(context, url, text) {
    const key = crypto.createHash('sha1').update(text).digest('hex');
    if (!this.rewritten.has(key)) {
      this.rewritten.set(key, null);
      const map = await this.mapOf(context, url, text);
      const ts = this.reader();
      if (map !== null && ts !== null) {
        const found = instrument(ts, text, map, this.table);
        this.rewritten.set(key, found);
        this.scripts += found === null ? 0 : 1;
      }
    }
    return this.rewritten.get(key);
  }

  reader() {
    if (this.typescript === undefined) {
      const found = resolved('typescript');
      this.typescript = found === null ? null : require(found);
      if (found === null) this.problems.add(`no typescript is installed in ${process.cwd()} to read the served scripts with`);
    }
    return this.typescript;
  }

  /** The source map a script names in its last lines: in the name itself, or beside the script. */
  async mapOf(context, url, text) {
    const marked = text.lastIndexOf(MAPPED);
    if (marked < 0) return null;
    const named = text.slice(marked + MAPPED.length).split(/\s/, 1)[0];
    try {
      const inline = /^data:[^,]*?(;base64)?,(.*)$/s.exec(named);
      if (inline !== null) {
        const written = inline[1] ? Buffer.from(inline[2], 'base64').toString('utf8') : decodeURIComponent(inline[2]);
        return new SourceMap(JSON.parse(written));
      }
      const beside = await context.request.get(new URL(named, url).href);
      return beside.ok() ? new SourceMap(JSON.parse(await beside.text())) : null;
    } catch {
      return null;
    }
  }

  finish() {
    this.flows.write();
    const file = path.join(this.settings.out, `${process.pid}.worker.json`);
    fs.writeFileSync(file, JSON.stringify({ scripts: this.scripts, problems: [...this.problems] }));
  }
}

/** In a process of Playwright, have every browser it opens tell the recorder of its contexts. */
function reach(settings) {
  const core = resolved('playwright-core');
  const runner = resolved('@playwright/test');
  if (core === null || runner === null || globalThis[RECORDER] !== undefined) return;
  const folder = path.dirname(core) + path.sep;
  if (!Object.keys(require.cache).some((file) => file.startsWith(folder))) return;
  globalThis[RECORDER] = true;
  const types = Object.getPrototypeOf(require(core).chromium);
  let recorder = null;
  const recording = () => (recorder ??= new Recorder(settings, runner));
  for (const name of ['launch', 'connect', 'connectOverCDP']) {
    const opens = types[name];
    if (typeof opens !== 'function') continue;
    types[name] = async function (...given) {
      const found = await opens.apply(this, given);
      if (process.env.TEST_WORKER_INDEX !== undefined) await recording().browser(found);
      return found;
    };
  }
  const lasting = types.launchPersistentContext;
  if (typeof lasting === 'function') {
    types.launchPersistentContext = async function (...given) {
      const context = await lasting.apply(this, given);
      if (process.env.TEST_WORKER_INDEX !== undefined) await recording().adopt(context);
      return context;
    };
  }
}

if (process.env.SCHEMATIC_FLOWS !== undefined) {
  // Once the script of this process has loaded what it needs: a process of Playwright has its core by then.
  setImmediate(() => {
    try {
      reach(JSON.parse(fs.readFileSync(process.env.SCHEMATIC_FLOWS, 'utf8')));
    } catch (error) {
      process.stderr.write(`schematic: the browser is not recorded: ${error.message}\n`);
    }
  });
}

module.exports = { Table, Flows, instrument, page, RECORDER };
