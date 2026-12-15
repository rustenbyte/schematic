/**
 * Scan TypeScript packages with the target's own compiler and write what it resolves as JSON.
 *
 * Usage: node typescript_scan.mjs <output.json> <name>=<folder>... [--installed <name>=<folder>]...
 *
 * It runs with the `typescript` of the target's node_modules, so it reads the code as the target's own build does:
 * with its tsconfig, its path aliases and the types of its libraries. It only reads the sources: it never runs or
 * bundles the application. What it writes is what static_scan.py writes for Python packages.
 *
 * `--installed` names the folder a package has in the working tree, for a package given as an export of its
 * sources: what the export lacks, its node_modules, is found from there.
 *
 * A package is named apart from its folder. A module is a file the build reaches from the project's entry, named
 * `<package>.<folder>.<file>`; a dot in the name of a file or a folder is written `-`, so each stays one part.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const SOURCE = /\.(?:ts|tsx|mts|cts)$/;
const DECLARATION = /\.d\.(?:ts|mts|cts)$/;
const TEST = /\.(?:spec|test)\.(?:ts|tsx|mts|cts)$/;
const MODULES = "/node_modules/";
const BUILTINS = "builtins";
const CONSTRUCTOR = "constructor";
// The member a component's template is: what it shows is code that runs, in a language of its own.
const TEMPLATE = "<template>";
const ANGULAR = "@angular/core";
const ROUTER = "@angular/router";
// What a table of routes is given to, to be the pages of the application.
const ROUTED = new Set(["provideRouter", "RouterModule.forRoot"]);
// What a route names to let a page be shown, or left.
const GUARDS = ["canMatch", "canActivate", "canActivateChild", "canDeactivate"];
// Where Angular's HTTP client is, and the methods of it that send a request by the verb they are named for.
const HTTP = "@angular/common";
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
// How many texts a name may stand for before it is one that is known only where it runs, and how far a text is
// followed through the constants and the functions that make it.
const ALTERNATIVES = 12;
const DEPTH = 12;
// What a decorator of Angular makes of the class it stands on.
const DECORATED = new Map([
  ["Component", "component"],
  ["Directive", "directive"],
  ["Pipe", "pipe"],
  ["Injectable", "injectable"],
  ["Service", "injectable"],
  ["NgModule", "ngmodule"],
]);
// The methods Angular calls on a class it has built, as its state changes.
const HOOKS = new Set([
  "ngOnChanges",
  "ngOnInit",
  "ngDoCheck",
  "ngAfterContentInit",
  "ngAfterContentChecked",
  "ngAfterViewInit",
  "ngAfterViewChecked",
  "ngOnDestroy",
]);

function fail(message) {
  process.stderr.write(`typescript_scan: ${message}\n`);
  process.exit(1);
}

/** A path as TypeScript writes one: with forward slashes. */
function slashed(found) {
  return found.split(path.sep).join("/");
}

function isUnder(file, folder) {
  return file === folder || file.startsWith(`${folder}/`);
}

/** The `typescript` the target itself builds with. */
function loadTypescript(from) {
  const require = createRequire(path.join(from, "package.json"));
  try {
    return require("typescript");
  } catch {
    return fail(`no typescript in the node_modules of ${from}: install the project's packages first`);
  }
}

/**
 * Angular's compiler, of the target's node_modules: it parses a template as the build does. A target without
 * Angular has none, and one whose compiler lacks what is used here is read without its templates.
 */
async function loadAngular(from) {
  const require = createRequire(path.join(from, "package.json"));
  let entry;
  try {
    entry = require.resolve("@angular/compiler");
  } catch {
    return undefined;
  }
  const found = await import(pathToFileURL(entry).href);
  const needed = ["parseTemplate", "SelectorMatcher", "CssSelector", "AST", "ASTWithSource", "ImplicitReceiver"];
  const reads = ["PropertyRead", "Call", "BindingPipe", "TmplAstElement", "TmplAstTemplate"];
  return [...needed, ...reads].every((name) => typeof found[name] === "function") ? found : undefined;
}

/** The Angular project of a workspace's `angular.json` whose sources are in a folder. */
function angularProject(folder) {
  for (let workspace = folder; ; workspace = path.dirname(workspace)) {
    const file = path.join(workspace, "angular.json");
    if (existsSync(file)) {
      const projects = JSON.parse(readFileSync(file, "utf8")).projects ?? {};
      for (const project of Object.values(projects)) {
        const root = path.resolve(workspace, project.root ?? "");
        const sources = path.resolve(workspace, project.sourceRoot ?? path.join(project.root ?? "", "src"));
        if (sources !== folder && root !== folder) {
          continue;
        }
        const options = (project.architect ?? project.targets)?.build?.options ?? {};
        const entry = options.browser ?? options.main;
        return {
          entry: entry === undefined ? undefined : path.resolve(workspace, entry),
          config: options.tsConfig === undefined ? undefined : path.resolve(workspace, options.tsConfig),
        };
      }
      return undefined;
    }
    if (path.dirname(workspace) === workspace) {
      return undefined;
    }
  }
}

/** Every source file in a folder and below, but declarations, tests and installed packages. */
function sourcesIn(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) {
        found.push(...sourcesIn(file));
      }
    } else if (SOURCE.test(entry.name) && !DECLARATION.test(entry.name) && !TEST.test(entry.name)) {
      found.push(file);
    }
  }
  return found.sort();
}

/**
 * The program of one package: the files its build reaches from its entry, read with its own compiler options.
 * A package without an Angular entry is every source file of its folder.
 */
function programOf(ts, pkg) {
  const angular = angularProject(pkg.folder);
  const config =
    angular?.config ??
    ts.findConfigFile(pkg.folder, ts.sys.fileExists, "tsconfig.app.json") ??
    ts.findConfigFile(pkg.folder, ts.sys.fileExists, "tsconfig.json");
  let options = {};
  let declared = [];
  if (config !== undefined) {
    const read = ts.readConfigFile(config, ts.sys.readFile);
    if (read.error !== undefined) {
      fail(`${config}: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`);
    }
    // Named with its file, so the `types` it lists are looked up from its folder and not from where this runs.
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(config), undefined, config);
    options = parsed.options;
    // Declarations the configuration includes name what no import does: globals, ambient modules.
    declared = parsed.fileNames.filter((file) => DECLARATION.test(file));
  }
  const roots = angular?.entry === undefined ? sourcesIn(pkg.folder) : [angular.entry];
  if (roots.length === 0) {
    fail(`no TypeScript in ${pkg.folder}`);
  }
  options = { ...options, noEmit: true };
  const host = ts.createCompilerHost(options);
  if (pkg.installed !== undefined) {
    findInstalled(ts, host, options, pkg.installed);
  }
  return ts.createProgram({ rootNames: [...roots, ...declared], options, host });
}

/**
 * Let a host find the packages that are installed in the working tree, for sources that stand elsewhere: a name
 * that no folder above the file that imports it resolves is looked up again from `installed`.
 */
function findInstalled(ts, host, options, installed) {
  const from = path.join(installed, "__schematic__.ts");
  const cache = ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    (name) => host.getCanonicalFileName(name),
    options,
  );
  host.resolveModuleNameLiterals = (literals, containing, redirected, _options, file) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(file, literal, options);
      const found = ts.resolveModuleName(literal.text, containing, options, host, cache, redirected, mode);
      // A file of the sources is named from where it stands only: one that is gone stays gone.
      return found.resolvedModule !== undefined || literal.text.startsWith(".")
        ? found
        : ts.resolveModuleName(literal.text, from, options, host, cache, redirected, mode);
    });
  host.resolveTypeReferenceDirectiveReferences = (references, containing, redirected) =>
    references.map((reference) => {
      const name = typeof reference === "string" ? reference : reference.fileName;
      const found = ts.resolveTypeReferenceDirective(name, containing, options, host, redirected);
      return found.resolvedTypeReferenceDirective !== undefined
        ? found
        : ts.resolveTypeReferenceDirective(name, from, options, host, redirected);
    });
}

/** Where every file stands: in a package, as a module with a name; in a library; or in the language's own. */
class Places {
  constructor(ts, packages) {
    this._ts = ts;
    this._packages = packages.map((pkg) => ({ ...pkg, real: this.real(pkg.folder) }));
    this._modules = new Map();
    this._libraries = new Map();
    this._taken = new Map();
  }

  real(file) {
    return slashed(this._ts.sys.realpath?.(file) ?? file);
  }

  /** The name of the module a file is, when it is a source file of a package. */
  moduleOf(file) {
    if (this._modules.has(file)) {
      return this._modules.get(file);
    }
    const found = this._named(file);
    this._modules.set(file, found);
    return found;
  }

  _named(file) {
    const real = this.real(file);
    if (!SOURCE.test(real) || DECLARATION.test(real) || TEST.test(real) || real.includes(MODULES)) {
      return undefined;
    }
    const pkg = this._packages.find((candidate) => isUnder(real, candidate.real));
    if (pkg === undefined) {
      return undefined;
    }
    const inside = real.slice(pkg.real.length + 1).replace(SOURCE, "");
    const name = [pkg.name, ...inside.split("/").map((part) => part.replaceAll(".", "-"))].join(".");
    const other = this._taken.get(name);
    if (other !== undefined && other !== real) {
      fail(`${other} and ${real} would both be the module ${name}`);
    }
    this._taken.set(name, real);
    return { name, path: path.join(pkg.folder, real.slice(pkg.real.length + 1)) };
  }

  /** The installed package a file of node_modules belongs to. */
  libraryOf(file) {
    const real = this.real(file);
    const at = real.lastIndexOf(MODULES);
    if (at < 0) {
      return undefined;
    }
    const parts = real.slice(at + MODULES.length).split("/");
    const installed = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
    // Types published apart from their package stand for it: `@types/three` for `three`.
    const typed = installed.startsWith("@types/") ? installed.slice("@types/".length) : undefined;
    const distribution = typed === undefined ? installed : typed.includes("__") ? `@${typed.replace("__", "/")}` : typed;
    let found = this._libraries.get(distribution);
    if (found === undefined) {
      const manifest = [distribution, installed]
        .map((name) => path.join(real.slice(0, at + MODULES.length), name, "package.json"))
        .find((file) => existsSync(file));
      const version = manifest === undefined ? "" : (JSON.parse(readFileSync(manifest, "utf8")).version ?? "");
      // The targets of its calls start with its name, so the name holds no dot.
      found = { name: distribution.replaceAll(".", "-"), distribution, version: String(version) };
      this._libraries.set(distribution, found);
    }
    return found;
  }
}

/** The text of a documentation comment, without its markers. */
function commentText(raw) {
  return raw
    .replace(/^\/\*\*+/, "")
    .replace(/\*+\/$/, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*? ?/, "").trimEnd())
    .join("\n")
    .trim();
}

class Scan {
  constructor(ts, places, ng) {
    this.ts = ts;
    this.places = places;
    this.ng = ng;
    this.templates = new Map();
    this.modules = [];
    this.classes = [];
    this.functions = [];
    this.calls = [];
    this.references = [];
    this.bindings = [];
    this.pages = [];
    this.tables = new Set();
    this.shapes = new Map();
    this.libraries = new Map();
    this.typeErrors = 0;
    this.decorations = new Map();
    this.injections = new Map();
  }

  /** Scan the modules of one package. */
  scan(pkg) {
    const ts = this.ts;
    this.program = programOf(ts, pkg);
    this.checker = this.program.getTypeChecker();
    this.sinks = [];
    this.sites = [];
    const real = this.places.real(pkg.folder);
    for (const file of this.program.getSourceFiles()) {
      const module = this.places.moduleOf(file.fileName);
      if (module === undefined || !isUnder(this.places.real(file.fileName), real)) {
        continue;
      }
      this.module = module.name;
      this.file = file;
      this.modules.push({ name: module.name, path: module.path, doc: this.moduleDoc(file) });
      this.typeErrors +=
        this.program.getSyntacticDiagnostics(file).length + this.program.getSemanticDiagnostics(file).length;
      for (const statement of file.statements) {
        this.declare(statement);
      }
      this.visit(file, module.name);
    }
    this.readRequests();
  }

  result(packages) {
    const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    return {
      packages: packages.map((pkg) => pkg.name),
      modules: this.modules.sort(byName),
      classes: this.classes,
      functions: this.functions,
      calls: this.calls,
      references: this.references,
      bindings: this.bindings,
      constructions: [],
      pages: this.pages,
      libraries: [...this.libraries.values()].sort(byName),
      type_errors: this.typeErrors,
    };
  }

  // ---- names -------------------------------------------------------------------------------------------------

  line(node) {
    const file = node.getSourceFile();
    return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  }

  end(node) {
    return node.getSourceFile().getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  }

  isTopLevel(node) {
    return this.ts.isSourceFile(node.parent);
  }

  /** A `const` or `let` declared by a statement of the file itself. */
  isTopLevelVariable(node) {
    const ts = this.ts;
    return (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ts.isVariableDeclarationList(node.parent) &&
      ts.isVariableStatement(node.parent.parent) &&
      ts.isSourceFile(node.parent.parent.parent)
    );
  }

  isFunctionValue(node) {
    return node !== undefined && (this.ts.isArrowFunction(node) || this.ts.isFunctionExpression(node));
  }

  memberName(member) {
    const ts = this.ts;
    const name = member.name;
    if (name === undefined) {
      return undefined;
    }
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name)) {
      return name.text;
    }
    return ts.isNumericLiteral(name) ? name.text : undefined;
  }

  has(node, kind) {
    return (this.ts.getCombinedModifierFlags(node) & kind) !== 0;
  }

  /** Whether an initialiser holds code to run: a function, or an expression that calls or builds something. */
  holdsCode(node) {
    const ts = this.ts;
    if (node === undefined) {
      return false;
    }
    if (this.isFunctionValue(node) || ts.isCallExpression(node) || ts.isNewExpression(node)) {
      return true;
    }
    return ts.forEachChild(node, (child) => this.holdsCode(child)) === true;
  }

  /**
   * Whether a property of a class is a member of its own, as a method is: one that holds code. A signal, a
   * computed value or a function kept in a property is called and read by name as a method is.
   */
  isMemberProperty(node) {
    const ts = this.ts;
    return (
      ts.isPropertyDeclaration(node) &&
      !this.has(node, ts.ModifierFlags.Static) &&
      this.memberName(node) !== undefined &&
      this.holdsCode(node.initializer) &&
      !this.isInjection(this.bare(node.initializer))
    );
  }

  // ---- Angular -----------------------------------------------------------------------------------------------

  /** The name an expression has in Angular's core, when it names something of it: `inject`, `Component`. */
  coreName(expression) {
    const symbol = this.symbolAt(this.named(expression));
    const declaration = symbol?.declarations?.[0];
    if (declaration === undefined || this.place(declaration).library?.name !== ANGULAR) {
      return undefined;
    }
    return symbol.getName();
  }

  /** Whether an expression asks the injector for something: `inject(Orders)`. What it is given, it is built with. */
  isInjection(node) {
    if (!this.ts.isCallExpression(node)) {
      return false;
    }
    let found = this.injections.get(node);
    if (found === undefined) {
      found = this.coreName(this.bare(node.expression)) === "inject";
      this.injections.set(node, found);
    }
    return found;
  }

  /** What Angular makes of a class, by its decorator, with the settings the decorator is given. */
  decoration(node) {
    const ts = this.ts;
    if (this.decorations.has(node)) {
      return this.decorations.get(node);
    }
    let found;
    for (const decorator of (ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined) ?? []) {
      const called = ts.isCallExpression(decorator.expression) ? decorator.expression : undefined;
      const kind = DECORATED.get(this.coreName(called?.expression ?? decorator.expression) ?? "");
      if (kind !== undefined) {
        const settings = called?.arguments[0];
        found = { kind, settings: settings !== undefined && ts.isObjectLiteralExpression(settings) ? settings : undefined };
      }
    }
    this.decorations.set(node, found);
    return found;
  }

  /** The class of the packages an expression names. */
  classAt(node) {
    const ts = this.ts;
    const named = this.bare(node);
    if (!ts.isIdentifier(named) && !ts.isPropertyAccessExpression(named)) {
      return undefined;
    }
    for (const declaration of this.symbolAt(this.named(named))?.declarations ?? []) {
      if (ts.isClassDeclaration(declaration) && this.typeName(declaration) !== undefined) {
        return declaration;
      }
    }
    return undefined;
  }

  /** The injections in the code that runs where a class is built: its fields and its constructor. */
  injected(node) {
    const ts = this.ts;
    const found = [];
    const collect = (within, field) => {
      if (this.isInjection(within)) {
        const token = within.arguments[0];
        const bare = field !== undefined && this.bare(field.initializer) === within;
        const named = token !== undefined && ts.isIdentifier(token) ? token.text : "injected";
        found.push({
          name: bare ? this.memberName(field) : `${named.charAt(0).toLowerCase()}${named.slice(1)}`,
          kind: "positional",
          type: this.typeOf(bare ? field : within),
        });
      }
      ts.forEachChild(within, (child) => collect(child, field));
    };
    for (const member of node.members) {
      if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
        if (!this.has(member, ts.ModifierFlags.Static)) {
          collect(member.initializer, member);
        }
      } else if (ts.isConstructorDeclaration(member) && member.body !== undefined) {
        collect(member.body, undefined);
      }
    }
    return found;
  }

  /** The value a decorator's settings give a key. */
  setting(settings, key) {
    const ts = this.ts;
    const found = settings?.properties.find((entry) => ts.isPropertyAssignment(entry) && this.memberName(entry) === key);
    return found?.initializer;
  }

  /** The text a decorator's settings give a key, when they give it as a plain string. */
  settingText(settings, key) {
    const found = this.setting(settings, key);
    return found !== undefined && this.ts.isStringLiteralLike(found) ? found.text : undefined;
  }

  /**
   * The template of a component: written in its decorator, or in a file of its own that the decorator names.
   * `path` is that file; a template in the decorator has its lines in the module.
   */
  templateOf(node) {
    const ts = this.ts;
    if (this.templates.has(node)) {
      return this.templates.get(node);
    }
    let found;
    const decoration = this.decoration(node);
    if (this.ng !== undefined && decoration?.kind === "component") {
      const written = this.setting(decoration.settings, "template");
      const named = this.settingText(decoration.settings, "templateUrl");
      if (written !== undefined && ts.isStringLiteralLike(written)) {
        found = { property: written.parent, line: this.line(written.parent), inline: written };
      } else if (named !== undefined) {
        const file = path.resolve(path.dirname(node.getSourceFile().fileName), named);
        if (existsSync(file)) {
          const property = this.setting(decoration.settings, "templateUrl").parent;
          found = { property, line: this.line(property), path: file, text: readFileSync(file, "utf8") };
        }
      }
    }
    this.templates.set(node, found);
    return found;
  }

  /** What a template sets on a view it builds: the inputs the view declares. */
  inputs(node) {
    const ts = this.ts;
    const found = [];
    for (const member of node.members) {
      const name = this.memberName(member);
      if (!ts.isPropertyDeclaration(member) || name === undefined) {
        continue;
      }
      const decorated = (ts.getDecorators(member) ?? []).some((decorator) => {
        const called = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
        return this.coreName(called) === "Input";
      });
      const made = member.initializer === undefined ? undefined : this.bare(member.initializer);
      let signal = false;
      if (made !== undefined && ts.isCallExpression(made)) {
        const callee = this.bare(made.expression);
        const asked = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
        signal = ["input", "model"].includes(this.coreName(asked) ?? "");
      }
      if (decorated) {
        found.push({ name, kind: "positional", type: this.typeOf(member) });
      } else if (signal) {
        // A signal input is typed by what it reads: `InputSignal<Order>` is set with an `Order`.
        const type = this.checker.getTypeAtLocation(member);
        const read = type.getCallSignatures()[0]?.getReturnType() ?? type;
        found.push({ name, kind: "positional", type: this.typeText(read) });
      }
    }
    return found;
  }

  /** The classes an expression of a decorator's settings names: a list, a constant that holds one, a class. */
  classesIn(expression, found = [], depth = 0) {
    const ts = this.ts;
    const named = this.bare(expression);
    if (depth > 8) {
      return found;
    }
    if (ts.isArrayLiteralExpression(named)) {
      for (const element of named.elements) {
        this.classesIn(ts.isSpreadElement(element) ? element.expression : element, found, depth + 1);
      }
    } else if (ts.isIdentifier(named) || ts.isPropertyAccessExpression(named)) {
      for (const declaration of this.symbolAt(this.named(named))?.declarations ?? []) {
        if (ts.isClassDeclaration(declaration)) {
          found.push(declaration);
        } else if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
          this.classesIn(declaration.initializer, found, depth + 1);
        } else if (ts.isVariableDeclaration(declaration) && declaration.type !== undefined) {
          this.classesOfType(declaration.type, found, depth + 1);
        }
      }
    } else if (ts.isCallExpression(named) && this.isFunctionValue(named.arguments[0])) {
      // `forwardRef(() => Later)`
      const body = named.arguments[0].body;
      if (!ts.isBlock(body)) {
        this.classesIn(body, found, depth + 1);
      }
    }
    return found;
  }

  /** The classes a type of a library's declarations names: `[typeof A, typeof B]`. */
  classesOfType(type, found, depth) {
    const ts = this.ts;
    if (ts.isTupleTypeNode(type)) {
      type.elements.forEach((element) => this.classesOfType(element, found, depth));
    } else if (ts.isTypeOperatorNode(type) || ts.isParenthesizedTypeNode(type)) {
      this.classesOfType(type.type, found, depth);
    } else if (ts.isTypeQueryNode(type)) {
      for (const declaration of this.symbolAt(type.exprName)?.declarations ?? []) {
        if (ts.isClassDeclaration(declaration)) {
          found.push(declaration);
        } else if (ts.isVariableDeclaration(declaration) && declaration.type !== undefined && depth < 8) {
          this.classesOfType(declaration.type, found, depth + 1);
        }
      }
    }
  }

  /**
   * What a class is for a template: a view with its selector, a pipe with its name, or a module with the
   * classes it exports. A class of the packages says so in its decorator; one of a library, in what Angular's
   * compiler wrote into its declarations.
   */
  shown(declaration) {
    const ts = this.ts;
    if (this.typeName(declaration) !== undefined) {
      const decoration = this.decoration(declaration);
      const settings = decoration?.settings;
      if (decoration?.kind === "pipe") {
        return { pipe: this.settingText(settings, "name") };
      }
      if (decoration?.kind === "ngmodule") {
        const exported = this.setting(settings, "exports");
        return { classes: exported === undefined ? [] : this.classesIn(exported) };
      }
      return decoration === undefined ? {} : { selector: this.settingText(settings, "selector") };
    }
    for (const member of declaration.members) {
      const written = ts.isPropertyDeclaration(member) ? this.memberName(member) : undefined;
      const given = member.type !== undefined && ts.isTypeReferenceNode(member.type) ? member.type.typeArguments : undefined;
      const text = (node) =>
        node !== undefined && ts.isLiteralTypeNode(node) && ts.isStringLiteralLike(node.literal) ? node.literal.text : undefined;
      if (given === undefined) {
        continue;
      }
      if (written === "ɵcmp" || written === "ɵdir") {
        return { selector: text(given[1]) };
      }
      if (written === "ɵpipe") {
        return { pipe: text(given[1]) };
      }
      if (written === "ɵmod") {
        const classes = [];
        if (given[3] !== undefined) {
          this.classesOfType(given[3], classes, 0);
        }
        return { classes };
      }
    }
    return {};
  }

  /** What the template of a component can use: the views and the pipes of its `imports`, by selector and name. */
  usable(node) {
    const ng = this.ng;
    const views = new ng.SelectorMatcher();
    const pipes = new Map();
    const imports = this.setting(this.decoration(node)?.settings, "imports");
    const pending = imports === undefined ? [] : this.classesIn(imports);
    const seen = new Set();
    while (pending.length > 0) {
      const declaration = pending.shift();
      if (seen.has(declaration)) {
        continue;
      }
      seen.add(declaration);
      const shown = this.shown(declaration);
      if (shown.classes !== undefined) {
        pending.push(...shown.classes);
      } else if (shown.pipe !== undefined) {
        pipes.set(shown.pipe, declaration);
      } else if (shown.selector !== undefined) {
        try {
          views.addSelectables(ng.CssSelector.parse(shown.selector), declaration);
        } catch {
          // A selector the compiler does not read matches nothing.
        }
      }
    }
    return { views, pipes };
  }

  /** The selector an element of a template is matched by: its name, its attributes, its bindings. */
  selectorOf(node) {
    const ng = this.ng;
    if (typeof ng.createCssSelectorFromNode === "function") {
      return ng.createCssSelectorFromNode(node);
    }
    const selector = new ng.CssSelector();
    selector.setElement(node instanceof ng.TmplAstTemplate ? "ng-template" : node.name.replace(/^:[^:]+:/, ""));
    for (const attribute of [...node.attributes, ...(node.templateAttrs ?? [])]) {
      selector.addAttribute(attribute.name, typeof attribute.value === "string" ? attribute.value : "");
    }
    for (const bound of [...node.inputs, ...node.outputs]) {
      selector.addAttribute(bound.name, "");
    }
    return selector;
  }

  /**
   * Read a template as the code of its component: it builds the views it uses, calls the pipes it names, and
   * calls the members of its component that it reads. A call stands at its line in the module where the
   * template is written there, and at the line that names the file of a template of its own.
   */
  readTemplate(node, scope, template) {
    const ng = this.ng;
    const file = node.getSourceFile();
    let parsed;
    try {
      parsed =
        template.inline === undefined
          ? ng.parseTemplate(template.text, template.path, {})
          : ng.parseTemplate(file.text, file.fileName, { range: this.rangeOf(template.inline), escapedString: true });
    } catch {
      return;
    }
    const said = new Set();
    const context = {
      scope,
      self: this.checker.getDeclaredTypeOfSymbol(this.checker.getSymbolAtLocation(node.name)),
      uses: this.usable(node),
      // What the whole template names for itself: `#field`.
      references: new Set(),
      line: (span) => {
        if (template.inline === undefined) {
          return template.line;
        }
        const start = typeof span.start === "number" ? span.start : span.start.offset;
        return file.getLineAndCharacterOfPosition(start).line + 1;
      },
      say: (call) => {
        // A template of its own stands at one line: there, what it does twice is said once.
        const key = `${call.kind} ${call.target}`;
        if (template.inline !== undefined || !said.has(key)) {
          said.add(key);
          this.calls.push(call);
        }
      },
    };
    this.eachTemplateNode(parsed.nodes, (found) => {
      for (const reference of found.references ?? []) {
        context.references.add(reference.name);
      }
    });
    for (const child of parsed.nodes) {
      this.readTemplateNode(child, new Set(), context);
    }
  }

  rangeOf(literal) {
    const file = literal.getSourceFile();
    const startPos = literal.getStart(file) + 1;
    const start = file.getLineAndCharacterOfPosition(startPos);
    return { startPos, startLine: start.line, startCol: start.character, endPos: literal.getEnd() - 1 };
  }

  /** The nodes a value of a template node holds: a node, a list of them, or a plain record of them. */
  templateNodes(value) {
    const isNode = (found) =>
      found !== null && typeof found === "object" && found.sourceSpan !== undefined && !(found instanceof this.ng.AST);
    if (Array.isArray(value)) {
      return value.filter(isNode);
    }
    if (isNode(value)) {
      return [value];
    }
    const plain = value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
    return plain ? Object.values(value).filter(isNode) : [];
  }

  eachTemplateNode(nodes, visit) {
    for (const node of nodes) {
      visit(node);
      for (const [key, value] of Object.entries(node)) {
        if (key !== "i18n") {
          this.eachTemplateNode(this.templateNodes(value), visit);
        }
      }
    }
  }

  /** One node of a template, and what it holds. `names` are the variables the template declared around it. */
  readTemplateNode(node, names, context) {
    const ng = this.ng;
    if (node instanceof ng.TmplAstElement || node instanceof ng.TmplAstTemplate) {
      context.uses.views.match(this.selectorOf(node), (_, declaration) => {
        this.sayBuilt(declaration, node, context);
      });
    }
    // What a node declares is known to what it holds, and not to the expression it is declared from.
    const declared = [node.item, node.expressionAlias, ...(node.contextVariables ?? []), ...(node.variables ?? [])];
    const inner = new Set([...names, ...declared.filter((found) => found?.name !== undefined).map((found) => found.name)]);
    const outer = new Set(["expression", "inputs", "templateAttrs", "attributes", "outputs"]);
    const declares = inner.size > names.size;
    for (const [key, value] of Object.entries(node)) {
      if (key === "i18n") {
        continue;
      }
      const known = declares && outer.has(key) ? names : inner;
      if (value instanceof ng.AST) {
        this.readExpression(value, { ...context, names: known });
      }
      for (const child of this.templateNodes(value)) {
        this.readTemplateNode(child, known, context);
      }
    }
    if (typeof ng.TmplAstLetDeclaration === "function" && node instanceof ng.TmplAstLetDeclaration) {
      // `@let` names a value for what follows it.
      names.add(node.name);
    }
  }

  sayBuilt(declaration, node, context) {
    const line = context.line(node.sourceSpan);
    const name = this.typeName(declaration);
    if (name !== undefined) {
      context.say({ caller: context.scope, line, kind: "constructor", target: name, receiver: null, arguments: [], raised: false });
      return;
    }
    const library = this.places.libraryOf(declaration.getSourceFile().fileName);
    if (library !== undefined && declaration.name !== undefined) {
      this.libraries.set(library.name, library);
      const external = { module: library.name, params: [], returns: { text: declaration.name.text, refs: [] } };
      const target = `${library.name}.${declaration.name.text}`;
      context.say({ caller: context.scope, line, kind: "constructor", target, receiver: null, arguments: [], raised: false, external });
    }
  }

  sayPipe(name, expression, context) {
    const ts = this.ts;
    const declaration = context.uses.pipes.get(name);
    const transform = declaration?.members.find((member) => ts.isMethodDeclaration(member) && this.memberName(member) === "transform");
    if (transform === undefined) {
      return;
    }
    const line = context.line(expression.sourceSpan);
    const target = this.functionName(transform);
    if (target !== undefined) {
      context.say({ caller: context.scope, line, kind: "function", target, receiver: null, arguments: [], raised: false });
      return;
    }
    const library = this.places.libraryOf(declaration.getSourceFile().fileName);
    if (library !== undefined) {
      this.libraries.set(library.name, library);
      const external = { module: library.name, params: [], returns: this.returns(transform) };
      const called = `${library.name}.${declaration.name.text}.transform`;
      context.say({ caller: context.scope, line, kind: "function", target: called, receiver: null, arguments: [], raised: false, external });
    }
  }

  /**
   * An expression of a template: a read or a call of a member of the packages is a call of it, the component's
   * own or one further along. What it comes to is typed as far as the checker tells, so the next name is found.
   */
  readExpression(expression, context) {
    const ng = this.ng;
    if (expression instanceof ng.ASTWithSource) {
      return this.readExpression(expression.ast, context);
    }
    if (expression instanceof ng.ImplicitReceiver || (ng.ThisReceiver !== undefined && expression instanceof ng.ThisReceiver)) {
      return context.self;
    }
    const reads = [ng.PropertyRead, ng.SafePropertyRead].filter((kind) => kind !== undefined);
    if (reads.some((kind) => expression instanceof kind)) {
      const own = expression.receiver instanceof ng.ImplicitReceiver;
      if (own && (context.names.has(expression.name) || context.references.has(expression.name))) {
        return undefined;
      }
      return this.readMember(this.readExpression(expression.receiver, context), expression, context);
    }
    const calls = [ng.Call, ng.SafeCall].filter((kind) => kind !== undefined);
    if (calls.some((kind) => expression instanceof kind)) {
      expression.args.forEach((argument) => this.readExpression(argument, context));
      const called = this.readExpression(expression.receiver, context);
      return called === undefined ? undefined : this.checker.getNonNullableType(called).getCallSignatures()[0]?.getReturnType();
    }
    if (expression instanceof ng.BindingPipe) {
      this.readExpression(expression.exp, context);
      expression.args.forEach((argument) => this.readExpression(argument, context));
      this.sayPipe(expression.name, expression, context);
      return undefined;
    }
    for (const value of Object.values(expression)) {
      for (const part of Array.isArray(value) ? value : [value]) {
        if (part instanceof ng.AST) {
          this.readExpression(part, context);
        }
      }
    }
    return undefined;
  }

  readMember(owner, expression, context) {
    if (owner === undefined) {
      return undefined;
    }
    const type = this.checker.getApparentType(this.checker.getNonNullableType(owner));
    const symbol = this.checker.getPropertyOfType(type, expression.name);
    if (symbol === undefined) {
      return undefined;
    }
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    const found = declaration === undefined ? undefined : this.internalTarget(declaration);
    if (found !== undefined) {
      context.say({
        caller: context.scope,
        line: context.line(expression.sourceSpan),
        kind: found.kind,
        target: found.target,
        receiver: null,
        arguments: [],
        raised: false,
      });
    }
    return this.checker.getTypeOfSymbol(symbol);
  }

  // ---- pages --------------------------------------------------------------------------------------------------

  /** The function, or the module, whose code a node is. */
  scopeOf(node) {
    const ts = this.ts;
    for (let outer = node.parent; outer !== undefined; outer = outer.parent) {
      if (ts.isSourceFile(outer)) {
        return this.places.moduleOf(outer.fileName)?.name;
      }
      const holds =
        ts.isFunctionDeclaration(outer) ||
        ts.isVariableDeclaration(outer) ||
        ts.isMethodDeclaration(outer) ||
        ts.isConstructorDeclaration(outer);
      const name = holds ? this.functionName(outer) : undefined;
      if (name !== undefined) {
        return name;
      }
    }
    return undefined;
  }

  /** What a function comes to: the expression of an arrow, or what its body returns. */
  returned(fn) {
    const ts = this.ts;
    if (fn.body === undefined) {
      return [];
    }
    if (!ts.isBlock(fn.body)) {
      return [fn.body];
    }
    const found = [];
    const collect = (node) => {
      if (ts.isReturnStatement(node) && node.expression !== undefined) {
        found.push(node.expression);
      } else if (!ts.isFunctionLike(node)) {
        ts.forEachChild(node, collect);
      }
    };
    collect(fn.body);
    return found;
  }

  /** The function of the packages a call calls, as the node that holds its parameters and its body. */
  calledFunction(call) {
    const declaration = this.callable(this.bare(call.expression));
    if (declaration === undefined || this.places.moduleOf(declaration.getSourceFile().fileName) === undefined) {
      return undefined;
    }
    return this.functionOf(declaration);
  }

  /** The node that holds the parameters and the body of a declaration, when it is a function with code. */
  functionOf(declaration) {
    const ts = this.ts;
    if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) {
      return declaration.body === undefined ? undefined : declaration;
    }
    const kept = ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration);
    const value = kept && declaration.initializer !== undefined ? this.bare(declaration.initializer) : undefined;
    return this.isFunctionValue(value) ? value : undefined;
  }

  /**
   * What a route loads when it is first visited: the declaration its function comes to, as in
   * `() => import('./basket').then((found) => found.BasketPage)`, or the default export of the file it imports.
   */
  lazy(expression) {
    const ts = this.ts;
    const fn = this.bare(expression);
    const loaded = this.isFunctionValue(fn) ? this.returned(fn)[0] : undefined;
    if (loaded === undefined) {
      return undefined;
    }
    let load = this.bare(loaded);
    if (ts.isAwaitExpression(load)) {
      load = this.bare(load.expression);
    }
    if (!ts.isCallExpression(load)) {
      return undefined;
    }
    if (load.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const file = load.arguments[0] === undefined ? undefined : this.checker.getSymbolAtLocation(load.arguments[0]);
      const exported = file?.exports?.get("default");
      const found = exported === undefined ? undefined : this.checker.getAliasedSymbol(exported).declarations?.[0];
      return found !== undefined && ts.isExportAssignment(found)
        ? this.symbolAt(this.bare(found.expression))?.declarations?.[0]
        : found;
    }
    const then = this.bare(load.expression);
    const picks = load.arguments[0];
    if (ts.isPropertyAccessExpression(then) && then.name.text === "then" && this.isFunctionValue(picks)) {
      const picked = this.returned(picks)[0];
      const named = picked === undefined ? undefined : this.bare(picked);
      if (named !== undefined && (ts.isPropertyAccessExpression(named) || ts.isIdentifier(named))) {
        return this.symbolAt(this.named(named))?.declarations?.[0];
      }
    }
    return undefined;
  }

  /** The text of a path as far as the source tells it: what is only known where it runs is written `⟨name⟩`. */
  pathText(node, values) {
    const ts = this.ts;
    const written = this.bare(node);
    if (ts.isStringLiteralLike(written)) {
      return written.text;
    }
    const part = (expression) => {
      const named = this.bare(expression);
      if (ts.isIdentifier(named) && values.has(named.text)) {
        return values.get(named.text);
      }
      const type = this.checker.getTypeAtLocation(named);
      return type.isStringLiteral() ? type.value : `⟨${named.getText()}⟩`;
    };
    if (ts.isTemplateExpression(written)) {
      return written.templateSpans.reduce((text, span) => text + part(span.expression) + span.literal.text, written.head.text);
    }
    return part(written);
  }

  /** Step into a table that is written elsewhere: the code that names it there calls on the code that holds it. */
  crossing(table, from, at) {
    const scope = this.scopeOf(table);
    if (scope === undefined || scope === at.scope) {
      return at;
    }
    this.calls.push(this.call(at.scope, from, "function", scope, null));
    return { ...at, scope };
  }

  /**
   * Read a table of routes: a list, a constant that holds one, or a call of a function that builds one. Each
   * route under it is a page at its path below `at.prefix`, behind the guards of the routes it is under.
   */
  readRoutes(expression, at) {
    const ts = this.ts;
    const table = this.bare(expression);
    if (at.depth > 24) {
      return;
    }
    const deeper = { ...at, depth: at.depth + 1 };
    if (ts.isArrayLiteralExpression(table)) {
      for (const element of table.elements) {
        this.readRoutes(ts.isSpreadElement(element) ? element.expression : element, deeper);
      }
    } else if (ts.isObjectLiteralExpression(table)) {
      this.readRoute(table, deeper);
    } else if (ts.isConditionalExpression(table)) {
      this.readRoutes(table.whenTrue, deeper);
      this.readRoutes(table.whenFalse, deeper);
    } else if (ts.isIdentifier(table) || ts.isPropertyAccessExpression(table)) {
      const declaration = this.symbolAt(this.named(table))?.declarations?.find(
        (found) => ts.isVariableDeclaration(found) && found.initializer !== undefined,
      );
      if (declaration !== undefined) {
        this.readRoutes(declaration.initializer, this.crossing(declaration.initializer, table, deeper));
      }
    } else if (ts.isCallExpression(table)) {
      const fn = this.calledFunction(table);
      if (fn !== undefined) {
        // A function that builds a table: what it returns, with the strings this call gives its parameters.
        const values = new Map();
        fn.parameters.forEach((parameter, index) => {
          const given = table.arguments[index] === undefined ? undefined : this.bare(table.arguments[index]);
          if (given !== undefined && ts.isIdentifier(parameter.name)) {
            const type = this.checker.getTypeAtLocation(given);
            if (type.isStringLiteral()) {
              values.set(parameter.name.text, type.value);
            }
          }
        });
        const scope = this.functionName(ts.isFunctionLike(fn.parent) ? fn : (fn.parent ?? fn)) ?? this.functionName(fn);
        for (const built of this.returned(fn)) {
          this.readRoutes(built, { ...deeper, values, scope: scope ?? deeper.scope });
        }
      }
    }
  }

  /** One route: the page it shows, and the routes under it. */
  readRoute(route, at) {
    const ts = this.ts;
    const key = `${at.prefix} ${route.getSourceFile().fileName} ${route.pos} ${[...at.values].join()}`;
    if (this.tables.has(key)) {
      return;
    }
    this.tables.add(key);
    const written = this.setting(route, "path");
    const own = written === undefined ? "" : this.pathText(written, at.values);
    const path = [at.prefix, own].map((part) => part.replace(/^\/+|\/+$/g, "")).filter((part) => part !== "").join("/");
    const guards = [...at.guards];
    for (const kind of GUARDS) {
      const named = this.setting(route, kind);
      const list = named === undefined ? undefined : this.bare(named);
      for (const guard of list !== undefined && ts.isArrayLiteralExpression(list) ? list.elements : []) {
        const asked = this.bare(guard);
        const by = ts.isCallExpression(asked) ? this.bare(asked.expression) : asked;
        const shown = this.classAt(by);
        const name = this.functionAt(by) ?? (shown === undefined ? undefined : this.typeName(shown));
        if (name !== undefined && !guards.includes(name)) {
          guards.push(name);
        }
      }
    }
    const scope = this.scopeOf(route) ?? at.scope;
    const below = { ...at, scope, prefix: path, guards };
    const component = this.setting(route, "component");
    const loaded = this.setting(route, "loadComponent");
    const shown = component !== undefined ? this.classAt(component) : loaded !== undefined ? this.lazy(loaded) : undefined;
    const name = shown !== undefined && ts.isClassDeclaration(shown) ? this.typeName(shown) : undefined;
    if (name !== undefined) {
      // The table builds the page where its path is visited.
      this.pages.push({ path: `/${path}`, component: name, guards, table: scope, line: this.line(route) });
      this.calls.push(this.call(scope, (component ?? loaded).parent, "constructor", name, null));
    }
    const children = this.setting(route, "children");
    if (children !== undefined) {
      this.readRoutes(children, below);
    }
    const lazy = this.setting(route, "loadChildren");
    const table = lazy === undefined ? undefined : this.lazy(lazy);
    if (table !== undefined && ts.isVariableDeclaration(table) && table.initializer !== undefined) {
      this.readRoutes(table.initializer, this.crossing(table.initializer, lazy.parent, below));
    }
  }

  // ---- requests -----------------------------------------------------------------------------------------------
  //
  // A text is read as far as the source tells it, in pieces: `{ text }` as it is written, `{ param, name }` for
  // what a parameter of the function it is read in gives, and `{ unknown }` for what is known only where it runs.
  // A name that may stand for one of a few texts is read as each of them, so a text is read as a list of texts.

  /** The function a node is code of: the one whose parameters its names may be. */
  holder(node) {
    const ts = this.ts;
    for (let outer = node.parent; outer !== undefined; outer = outer.parent) {
      const named =
        ts.isFunctionLike(outer) &&
        (this.functionName(outer) !== undefined || this.functionName(outer.parent) !== undefined);
      if (named) {
        return outer;
      }
    }
    return undefined;
  }

  /** How a call of a library sends a request, when it does: by the verb it is named for, or as it is told. */
  sender(library, qualified) {
    if (library !== HTTP) {
      return undefined;
    }
    const [owner, name] = qualified.split(".");
    if (owner === "HttpClient") {
      return VERBS.has(name) || name === "request" ? name : undefined;
    }
    return qualified === "httpResource" || owner === "HttpResourceFn" ? "resource" : undefined;
  }

  noteSink(node, record, by) {
    if (by !== undefined) {
      this.sinks.push({ node, record, by, fn: this.holder(node) });
    }
  }

  /** The parts of a type, without `null` and `undefined`, with what a type parameter must be in its place. */
  known(type) {
    const found = this.checker.getNonNullableType(this.checker.getBaseConstraintOfType(type) ?? type);
    return found.isUnion() ? found.types : [found];
  }

  /** Whether a node holds a text. */
  isText(node) {
    const ts = this.ts;
    return this.known(this.checker.getTypeAtLocation(node)).every(
      (part) => (part.flags & ts.TypeFlags.StringLike) !== 0,
    );
  }

  /** The texts a type holds, when it is one of a few that are written out: `'/orders' | '/baskets'`. */
  literals(type) {
    const parts = this.known(type);
    return parts.length <= ALTERNATIVES && parts.every((part) => part.isStringLiteral())
      ? parts.map((part) => part.value)
      : undefined;
  }

  /** What a name stands for when it is given once: the value of its `const`. */
  constant(symbol) {
    const ts = this.ts;
    const declaration = symbol?.valueDeclaration;
    const once =
      declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
    return once ? declaration.initializer : undefined;
  }

  /** The name a value goes by where it is written. */
  written(node) {
    const ts = this.ts;
    const found = this.bare(node);
    if (ts.isIdentifier(found)) {
      return found.text;
    }
    if (ts.isPropertyAccessExpression(found)) {
      return found.name.text;
    }
    if (ts.isElementAccessExpression(found) || ts.isAwaitExpression(found)) {
      return this.written(found.expression);
    }
    if (ts.isCallExpression(found)) {
      const callee = this.bare(found.expression);
      const wraps = ts.isIdentifier(callee) && found.arguments.length === 1;
      // A value looked up by a key goes by the key: `params.get('id')` is the id.
      const [key] = found.arguments;
      if (!wraps && found.arguments.length === 1 && ts.isStringLiteralLike(key) && /^\w+$/.test(key.text)) {
        return key.text;
      }
      return this.written(wraps ? found.arguments[0] : callee);
    }
    return "value";
  }

  /** What the type of a node tells of its text: the few texts it may be, or that it is known where it runs. */
  typed(node) {
    const texts = this.literals(this.checker.getTypeAtLocation(node));
    return texts === undefined ? [[{ unknown: this.written(node) }]] : texts.map((text) => [{ text }]);
  }

  /**
   * The texts an expression may come to, read in the function `at.fn`: through the constants it names, the texts
   * it is put together from, and the functions of the packages that make it.
   */
  texts(node, at) {
    const ts = this.ts;
    const found = this.bare(node);
    if (at.depth > DEPTH) {
      return this.typed(found);
    }
    const deeper = { ...at, depth: at.depth + 1 };
    if (ts.isStringLiteralLike(found)) {
      return [[{ text: found.text }]];
    }
    if (ts.isTemplateExpression(found)) {
      return found.templateSpans.reduce(
        (texts, span) =>
          followed(followed(texts, this.texts(span.expression, deeper)), [[{ text: span.literal.text }]]),
        [[{ text: found.head.text }]],
      );
    }
    if (ts.isBinaryExpression(found)) {
      const operator = found.operatorToken.kind;
      if (operator === ts.SyntaxKind.PlusToken) {
        return followed(this.texts(found.left, deeper), this.texts(found.right, deeper));
      }
      if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) {
        // An empty text in place of a value that is not there is no part of a path: the code asks first whether
        // there is a value before it sends one, as `const id = given || ''; if (!id) return;` does.
        const instead = this.texts(found.right, deeper).filter((text) => text.some((piece) => piece.text !== ""));
        return few([...this.texts(found.left, deeper), ...instead]);
      }
    }
    if (ts.isConditionalExpression(found)) {
      return few([...this.texts(found.whenTrue, deeper), ...this.texts(found.whenFalse, deeper)]);
    }
    if (ts.isAwaitExpression(found)) {
      return this.texts(found.expression, deeper);
    }
    if (ts.isIdentifier(found)) {
      return this.namedTexts(this.symbolAt(found), found, deeper);
    }
    if (ts.isPropertyAccessExpression(found)) {
      const held = this.memberTexts(found.expression, found.name.text, deeper);
      return held === undefined || held.length === 0 ? this.typed(found) : held;
    }
    if (ts.isCallExpression(found)) {
      return this.madeTexts(found, deeper);
    }
    if (this.isFunctionValue(found)) {
      const made = few(this.returned(found).flatMap((value) => this.texts(value, deeper)));
      return made.length === 0 ? this.typed(found) : made;
    }
    return this.typed(found);
  }

  /** What a name stands for: a parameter of the function it is read in, the value of a constant, or its type. */
  namedTexts(symbol, node, at) {
    const ts = this.ts;
    const declaration = symbol?.valueDeclaration;
    if (declaration !== undefined && ts.isParameter(declaration)) {
      const own = declaration.parent === at.fn && ts.isIdentifier(declaration.name) && this.isText(declaration);
      return own
        ? [[{ param: at.fn.parameters.indexOf(declaration), name: declaration.name.text }]]
        : this.typed(node);
    }
    const value = this.constant(symbol);
    const told = value === undefined || this.literals(this.checker.getTypeAtLocation(node)) !== undefined;
    return told ? this.typed(node) : this.texts(value, at);
  }

  /**
   * The texts a member of an object may come to, when the source shows the object: none when it has no such
   * member, and `undefined` when what it holds is not written where it can be read.
   */
  memberTexts(node, name, at) {
    const ts = this.ts;
    const found = this.bare(node);
    if (at.depth > DEPTH) {
      return undefined;
    }
    const deeper = { ...at, depth: at.depth + 1 };
    if (ts.isObjectLiteralExpression(found)) {
      for (const property of found.properties) {
        const key = property.name;
        const named = key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === name;
        if (named && ts.isPropertyAssignment(property)) {
          return this.texts(property.initializer, deeper);
        }
        if (named && ts.isShorthandPropertyAssignment(property)) {
          return this.namedTexts(this.checker.getShorthandAssignmentValueSymbol(property), key, deeper);
        }
      }
      return found.properties.some((property) => ts.isSpreadAssignment(property)) ? undefined : [];
    }
    if (ts.isConditionalExpression(found)) {
      const sides = [found.whenTrue, found.whenFalse].map((side) => this.memberTexts(side, name, deeper));
      return sides.includes(undefined) ? undefined : few(sides.flat());
    }
    if (ts.isAwaitExpression(found)) {
      return this.memberTexts(found.expression, name, deeper);
    }
    if (ts.isIdentifier(found)) {
      const value = this.constant(this.symbolAt(found));
      return value === undefined ? undefined : this.memberTexts(value, name, deeper);
    }
    if (ts.isCallExpression(found)) {
      const fn = this.calledFunction(found);
      if (fn === undefined) {
        return undefined;
      }
      const sides = this.returned(fn).map((value) => this.memberTexts(value, name, { fn, depth: deeper.depth }));
      return sides.includes(undefined) ? undefined : this.given(few(sides.flat()), found, deeper);
    }
    return undefined;
  }

  /** The texts a call may come to: what a function of the packages returns, or the text another is made of. */
  madeTexts(call, at) {
    const ts = this.ts;
    const callee = this.bare(call.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      const on = this.bare(callee.expression);
      if (ts.isArrayLiteralExpression(on) && callee.name.text === "join") {
        const between = call.arguments[0] === undefined ? [[{ text: "," }]] : this.texts(call.arguments[0], at);
        return on.elements.reduce(
          (texts, part, index) => followed(index === 0 ? texts : followed(texts, between), this.texts(part, at)),
          [[]],
        );
      }
      if (this.isText(on)) {
        // A text made of another, as `path.replace(...)` is of `path`, stands where the other would.
        return this.texts(on, at);
      }
    }
    const fn = this.calledFunction(call);
    if (fn !== undefined) {
      const made = few(this.returned(fn).flatMap((value) => this.texts(value, { fn, depth: at.depth })));
      if (made.length > 0) {
        return this.given(made, call, at);
      }
    }
    // So does what a function of a library makes of the one text it is given: `encodeURIComponent(item)`. A method
    // of an object given a text looks up what the text names, as `params.get('id')` does: known where it runs.
    const sent = call.arguments.filter((argument) => !ts.isSpreadElement(argument) && this.isText(argument));
    return ts.isIdentifier(callee) && sent.length === 1
      ? this.texts(sent[0], at)
      : [[{ unknown: this.written(call) }]];
  }

  /** What a call gives in place of one piece of a text that was read in the function it calls. */
  givenPiece(piece, call, at) {
    if (piece.param === undefined) {
      return [[piece]];
    }
    const sent = call.arguments[piece.param];
    return sent === undefined || this.ts.isSpreadElement(sent) ? [[{ unknown: piece.name }]] : this.texts(sent, at);
  }

  /** Texts read in a function, with what a call of it gives in place of its parameters. */
  given(texts, call, at) {
    const filled = (text) => text.reduce((made, piece) => followed(made, this.givenPiece(piece, call, at)), [[]]);
    return few(texts.flatMap(filled));
  }

  /** The requests for each of the URLs by each of the methods: a request that names no method is a GET. */
  asked(urls, methods) {
    const by = methods.length === 0 ? [[{ text: "GET" }]] : methods;
    return urls.flatMap((url) => by.map((method) => ({ method, url })));
  }

  /** A request read in a function, with what a call of it gives in place of its parameters. */
  givenTo(spec, call, at) {
    return this.asked(this.given([spec.url], call, at), this.given([spec.method], call, at));
  }

  /** The requests a value asks for where a resource is told what to load: a URL, or an object that holds one. */
  askedBy(node, at) {
    const ts = this.ts;
    const found = this.bare(node);
    if (at.depth > DEPTH) {
      return [];
    }
    const deeper = { ...at, depth: at.depth + 1 };
    if (this.isFunctionValue(found)) {
      return this.returned(found).flatMap((value) => this.askedBy(value, deeper));
    }
    if (ts.isConditionalExpression(found)) {
      return [found.whenTrue, found.whenFalse].flatMap((side) => this.askedBy(side, deeper));
    }
    if (ts.isObjectLiteralExpression(found)) {
      const urls = this.memberTexts(found, "url", deeper) ?? [];
      return this.asked(urls, this.memberTexts(found, "method", deeper) ?? []);
    }
    if (this.isText(found)) {
      return this.asked(this.texts(found, deeper), []);
    }
    if (ts.isIdentifier(found)) {
      const value = this.constant(this.symbolAt(found));
      return value === undefined ? [] : this.askedBy(value, deeper);
    }
    if (ts.isCallExpression(found)) {
      const fn = this.calledFunction(found);
      const asked = fn === undefined ? [] : this.returned(fn).flatMap((value) => this.askedBy(value, { ...deeper, fn }));
      return asked.flatMap((spec) => this.givenTo(spec, found, deeper));
    }
    return [];
  }

  /** The requests a call of an HTTP client sends, each a method and a URL as texts in pieces. */
  sunk(sink, at) {
    const [first, second] = sink.node.arguments;
    if (first === undefined) {
      return [];
    }
    if (sink.by === "fetch") {
      const told = second === undefined ? [] : this.memberTexts(second, "method", at);
      return this.asked(this.texts(first, at), told ?? [[{ unknown: "method" }]]);
    }
    if (sink.by === "request") {
      const named = second !== undefined && this.isText(first);
      return named ? this.asked(this.texts(second, at), this.texts(first, at)) : [];
    }
    if (sink.by === "resource") {
      return this.askedBy(first, at);
    }
    return this.asked(this.texts(first, at), [[{ text: sink.by }]]);
  }

  /** The functions a call may run: the one it names, or what the classes bound to a contract have in its place. */
  ran(declaration) {
    const fn = this.functionOf(declaration);
    if (fn !== undefined) {
      return [fn];
    }
    const contract = this.typeName(declaration.parent);
    const name = this.memberName(declaration);
    const found = new Set();
    for (const binding of contract === undefined || name === undefined ? [] : this.bindings) {
      const members = binding.protocol === contract ? this.shapes.get(binding.implementation)?.members : undefined;
      const member = members?.find((entry) => this.memberName(entry) === name);
      const bound = member === undefined ? undefined : this.functionOf(member);
      if (bound !== undefined) {
        found.add(bound);
      }
    }
    return [...found];
  }

  /** The requests a method and a URL in pieces come to, with `⟨name⟩` for each part that is not written. */
  requestsOf(spec, fn) {
    const spelled = (text) =>
      text.reduce(
        (made, piece) => {
          let parts = [piece.text ?? `⟨${(piece.unknown ?? piece.name).replace(/\W/g, "_")}⟩`];
          if (piece.param !== undefined) {
            parts = this.literals(this.checker.getTypeAtLocation(fn.parameters[piece.param])) ?? parts;
          }
          return made.flatMap((left) => parts.map((part) => left + part)).slice(0, ALTERNATIVES);
        },
        [""],
      );
    const found = [];
    for (const url of spelled(spec.url)) {
      const path = url.replace(/[?#].*$/, "");
      // A URL of which nothing is written names no request.
      if (path.replace(/⟨\w+⟩/g, "").replace(/\//g, "") === "") {
        continue;
      }
      for (const method of spelled(spec.method)) {
        found.push({ method: method.includes("⟨") ? "ANY" : method.toUpperCase(), path });
      }
    }
    return found;
  }

  /**
   * Say which calls send a request. A call of an HTTP client does, to the URL it is given. A function that hands
   * a parameter of its own on as that URL names no request: each call of it does, with the path it gives, through
   * as many functions as pass the path on, and through a contract to the classes bound to it. But a function
   * that no call gives a text of its own names its request where it writes it, with the parameter as a part
   * that is known only where it runs: `/orders/⟨item⟩`.
   */
  readRequests() {
    const sent = new Map();
    const open = new Map();
    const ids = new Map();
    const id = (fn) => ids.get(fn) ?? ids.set(fn, ids.size + 1).get(fn);
    const isOpen = (spec) => spec.url.some((piece) => piece.param !== undefined);
    let changed = false;
    const keep = (site, specs, through, told) => {
      if (specs.length === 0) {
        return;
      }
      const found = sent.get(site.node) ?? { record: site.record, fn: site.fn, specs: new Map() };
      sent.set(site.node, found);
      for (const spec of specs) {
        const own = JSON.stringify([spec.method, spec.url]);
        const key = `${through === undefined ? 0 : id(through)} ${own}`;
        if (found.specs.has(key)) {
          continue;
        }
        found.specs.set(key, { ...spec, through, ...told });
        if (site.fn !== undefined && isOpen(spec)) {
          const held = open.get(site.fn) ?? new Map();
          open.set(site.fn, held);
          if (!held.has(own)) {
            held.set(own, spec);
            changed = true;
          }
        }
      }
    };
    for (const sink of this.sinks) {
      keep(sink, this.sunk(sink, { fn: sink.fn, depth: 0 }), undefined, {});
    }
    while (changed) {
      changed = false;
      for (const site of this.sites) {
        site.targets ??= this.ran(site.declaration);
        site.read ??= new Set();
        for (const target of site.targets) {
          for (const [own, spec] of open.get(target) ?? []) {
            const key = `${id(target)} ${own}`;
            if (site.read.has(key)) {
              continue;
            }
            site.read.add(key);
            const at = { fn: site.fn, depth: 0 };
            // What the call gives as the path: a text of its own, or a parameter of the function it is in.
            const path = spec.url
              .filter((piece) => piece.param !== undefined)
              .flatMap((piece) => this.givenPiece(piece, site.node, at))
              .flat();
            const told = {
              names: path.some((piece) => piece.text !== undefined && piece.text !== ""),
              passes: path.some((piece) => piece.param !== undefined),
            };
            keep(site, this.givenTo(spec, site.node, at), target, told);
          }
        }
      }
    }
    // A function leaves its request to the calls of it when one of them names the path, or passes on a path that
    // the calls of its own function name.
    const left = new Set();
    for (let more = true; more; ) {
      more = false;
      for (const found of sent.values()) {
        for (const spec of found.specs.values()) {
          const named = spec.names === true || (spec.passes === true && left.has(found.fn));
          if (spec.through !== undefined && !left.has(spec.through) && named) {
            left.add(spec.through);
            more = true;
          }
        }
      }
    }
    for (const found of sent.values()) {
      const requests = new Map();
      for (const spec of found.specs.values()) {
        const elsewhere =
          (spec.through !== undefined && !left.has(spec.through)) || (isOpen(spec) && left.has(found.fn));
        for (const request of elsewhere ? [] : this.requestsOf(spec, found.fn)) {
          requests.set(`${request.method} ${request.path}`, request);
        }
      }
      if (requests.size > 0) {
        found.record.requests = [...requests.values()];
      }
    }
  }

  /** A provider says which class stands for a token: `{ provide: Orders, useExisting: HttpOrders }`. */
  noteProvider(node, scope) {
    const ts = this.ts;
    const named = (key) => {
      const property = node.properties.find((entry) => ts.isPropertyAssignment(entry) && this.memberName(entry) === key);
      const found = property === undefined ? undefined : this.classAt(property.initializer);
      return found === undefined ? undefined : this.typeName(found);
    };
    const token = named("provide");
    const given = named("useExisting") ?? named("useClass");
    if (token !== undefined && given !== undefined && given !== token) {
      this.bindings.push({ protocol: token, implementation: given, site: scope, line: this.line(node) });
    }
  }

  /**
   * A component handed to a library is built by it there: `bootstrapApplication(App)`, `dialog.open(Confirm)`.
   * Angular's core builds one where it is asked to; a query for one, or an injection of one, builds nothing.
   */
  noteBuilt(node, library, qualified, scope) {
    if (library.name === ANGULAR && !qualified.endsWith("createComponent")) {
      return;
    }
    for (const argument of node.arguments ?? []) {
      const found = this.classAt(argument);
      if (found !== undefined && this.decoration(found)?.kind === "component") {
        this.calls.push(this.call(scope, node, "constructor", this.typeName(found), null));
      }
    }
  }

  /**
   * Whether a member declared without a value is one to call: a function, or a signal, that an interface or an
   * abstract class asks of the classes written for it.
   */
  isCallableField(node) {
    const ts = this.ts;
    const asked = ts.isPropertySignature(node) || (ts.isPropertyDeclaration(node) && this.isAbstractMember(node));
    if (!asked || node.type === undefined || this.memberName(node) === undefined) {
      return false;
    }
    return ts.isFunctionTypeNode(node.type) || this.checker.getTypeFromTypeNode(node.type).getCallSignatures().length > 0;
  }

  /** The name of a class, an interface, an enum or a type declared by a statement of a module. */
  typeName(node) {
    const ts = this.ts;
    const named =
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isTypeAliasDeclaration(node);
    if (!named || node.name === undefined || !this.isTopLevel(node)) {
      return undefined;
    }
    const module = this.places.moduleOf(node.getSourceFile().fileName);
    return module === undefined ? undefined : `${module.name}.${node.name.text}`;
  }

  /**
   * The name of the function a declaration is, when it is one a package names: a function or a function kept in
   * a `const` of a module, or a member of a class or an interface of a module.
   */
  functionName(node) {
    const ts = this.ts;
    const module = this.places.moduleOf(node.getSourceFile().fileName);
    if (module === undefined) {
      return undefined;
    }
    if (ts.isFunctionDeclaration(node)) {
      return node.name !== undefined && this.isTopLevel(node) ? `${module.name}.${node.name.text}` : undefined;
    }
    if (ts.isVariableDeclaration(node)) {
      return this.isTopLevelVariable(node) && this.isFunctionValue(node.initializer)
        ? `${module.name}.${node.name.text}`
        : undefined;
    }
    if (ts.isConstructorDeclaration(node)) {
      const owner = this.typeName(node.parent);
      return owner === undefined ? undefined : `${owner}.${CONSTRUCTOR}`;
    }
    const member =
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      (ts.isPropertyDeclaration(node) && this.isMemberProperty(node)) ||
      this.isCallableField(node);
    if (!member) {
      return undefined;
    }
    const owner = this.typeName(node.parent);
    const name = this.memberName(node);
    return owner === undefined || name === undefined ? undefined : `${owner}.${name}`;
  }

  // ---- documentation -----------------------------------------------------------------------------------------

  doc(node) {
    const found = this.ts.getJSDocCommentsAndTags(node).find((entry) => this.ts.isJSDoc(entry));
    if (found === undefined) {
      return null;
    }
    const text = commentText(found.getText()).split(/\n@/)[0].trim();
    return text === "" ? null : text;
  }

  /** The comment a file opens with, when it stands apart from the first statement. */
  moduleDoc(file) {
    const text = file.getFullText();
    const first = (this.ts.getLeadingCommentRanges(text, 0) ?? [])[0];
    if (first === undefined || !text.startsWith("/**", first.pos)) {
      return null;
    }
    const statement = file.statements[0];
    const apart =
      statement === undefined ||
      this.ts.isImportDeclaration(statement) ||
      /\n\s*\n/.test(text.slice(first.end, statement.getStart(file)));
    return apart ? commentText(text.slice(first.pos, first.end)) || null : null;
  }

  // ---- types -------------------------------------------------------------------------------------------------

  typeText(type) {
    const ts = this.ts;
    // Cut short as the compiler cuts it in its messages: a shape written out in full can run to pages.
    const flags = ts.TypeFormatFlags.UseFullyQualifiedType;
    const text = this.checker
      .typeToString(type, undefined, flags)
      .replace(/import\("([^"]+)"\)\./g, (_, file) => {
        const module = [".ts", ".tsx", ".mts", ".cts", "/index.ts"]
          .filter((ending) => this.program.getSourceFile(`${file}${ending}`) !== undefined)
          .map((ending) => this.places.moduleOf(`${file}${ending}`))
          .find((found) => found !== undefined);
        return module === undefined ? "" : `${module.name}.`;
      });
    return { text, refs: this.typeRefs(type) };
  }

  /** The classes, interfaces, enums and types of the packages that a type names. */
  typeRefs(type) {
    const found = new Set();
    const seen = new Set();
    const collect = (current, depth) => {
      if (current === undefined || seen.has(current) || depth > 4) {
        return;
      }
      seen.add(current);
      for (const symbol of [current.aliasSymbol, current.getSymbol()]) {
        for (const declaration of symbol?.declarations ?? []) {
          const name = this.typeName(declaration);
          if (name !== undefined) {
            found.add(name);
          }
        }
      }
      if (current.isUnionOrIntersection()) {
        current.types.forEach((member) => collect(member, depth + 1));
      }
      for (const argument of current.aliasTypeArguments ?? []) {
        collect(argument, depth + 1);
      }
      if ((current.flags & this.ts.TypeFlags.Object) !== 0 && (current.objectFlags & this.ts.ObjectFlags.Reference) !== 0) {
        this.checker.getTypeArguments(current).forEach((argument) => collect(argument, depth + 1));
      }
    };
    collect(type, 0);
    return [...found];
  }

  typeOf(node) {
    return this.typeText(this.checker.getTypeAtLocation(node));
  }

  params(parameters) {
    return parameters
      .filter((parameter) => this.ts.isIdentifier(parameter.name) && parameter.name.text !== "this")
      .map((parameter) => ({
        name: parameter.name.text,
        kind: parameter.dotDotDotToken === undefined ? "positional" : "var-positional",
        type: this.typeOf(parameter),
      }));
  }

  /** The parameters of a signature of a library, as its declarations name them. */
  signatureParams(signature) {
    return signature.getParameters().map((symbol) => {
      const declaration = symbol.valueDeclaration;
      const rest = declaration !== undefined && this.ts.isParameter(declaration) && declaration.dotDotDotToken !== undefined;
      return {
        name: symbol.getName(),
        kind: rest ? "var-positional" : "positional",
        type: this.typeText(this.checker.getTypeOfSymbol(symbol)),
      };
    });
  }

  /** What a function returns; of a property that holds a value, what it holds. */
  returns(node) {
    if (!this.ts.isFunctionLike(node)) {
      return this.typeOf(node);
    }
    const signature = this.checker.getSignatureFromDeclaration(node);
    return signature === undefined ? { text: "", refs: [] } : this.typeText(signature.getReturnType());
  }

  // ---- declarations ------------------------------------------------------------------------------------------

  declare(statement) {
    const ts = this.ts;
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
      this.declareFunction(statement, statement, `${this.module}.${statement.name.text}`);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && this.isFunctionValue(declaration.initializer)) {
          this.declareFunction(statement, declaration.initializer, `${this.module}.${declaration.name.text}`);
        }
      }
    } else if (ts.isClassDeclaration(statement) && statement.name !== undefined) {
      this.declareClass(statement);
    } else if (ts.isInterfaceDeclaration(statement)) {
      this.declareShape(statement, statement.members, statement.heritageClauses);
    } else if (ts.isTypeAliasDeclaration(statement) && ts.isTypeLiteralNode(statement.type)) {
      this.declareShape(statement, statement.type.members, undefined);
    } else if (ts.isEnumDeclaration(statement)) {
      this.classes.push({
        fullname: `${this.module}.${statement.name.text}`,
        module: this.module,
        line: this.line(statement),
        kinds: ["enum"],
        bases: [],
        methods: [],
        init: [],
        doc: this.doc(statement),
      });
    }
  }

  /** A function: `documented` is the node its comment stands at, `signed` the one with its parameters. */
  declareFunction(documented, signed, fullname, line = this.line(documented)) {
    this.functions.push({
      fullname,
      module: this.module,
      line,
      end: this.end(documented),
      is_async: this.has(signed, this.ts.ModifierFlags.Async),
      params: this.params(signed.parameters ?? []),
      returns: this.returns(signed),
      annotation_calls: [],
      decorators: [],
      doc: this.doc(documented),
    });
    return fullname;
  }

  /** The classes of the packages a class extends, and the interfaces of the packages it implements. */
  heritage(node) {
    const ts = this.ts;
    const found = { extends: [], implements: [] };
    for (const clause of node.heritageClauses ?? []) {
      for (const type of clause.types) {
        const symbol = this.symbolAt(type.expression);
        const declaration = symbol?.declarations?.find((entry) => this.typeName(entry) !== undefined);
        if (declaration !== undefined) {
          const kind = clause.token === ts.SyntaxKind.ExtendsKeyword ? "extends" : "implements";
          found[kind].push(declaration);
        }
      }
    }
    return found;
  }

  /** Whether a class is, or extends, the language's own `Error`. */
  isError(node, seen = new Set()) {
    const ts = this.ts;
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) {
        continue;
      }
      for (const type of clause.types) {
        const symbol = this.symbolAt(type.expression);
        for (const declaration of symbol?.declarations ?? []) {
          if (this.program.isSourceFileDefaultLibrary(declaration.getSourceFile())) {
            return symbol.getName() === "Error" || symbol.getName().endsWith("Error");
          }
          if (ts.isClassDeclaration(declaration) && !seen.has(declaration)) {
            seen.add(declaration);
            if (this.isError(declaration, seen)) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  /** Whether a member of a class is declared without a body, for the classes below it to write. */
  isAbstractMember(member) {
    return this.has(member, this.ts.ModifierFlags.Abstract);
  }

  /** The node that holds the parameters of a member to call: the function type of a field, else the member. */
  signed(member) {
    return member.type !== undefined && this.ts.isFunctionTypeNode(member.type) ? member.type : member;
  }

  /**
   * What a class is. An abstract class of abstract members only is a contract, as an interface of methods is: a
   * `protocol`, which the classes below it are bound to.
   */
  classKinds(node) {
    const ts = this.ts;
    const kinds = [];
    if (this.has(node, ts.ModifierFlags.Abstract)) {
      const written = node.members.some(
        (member) =>
          !this.isAbstractMember(member) &&
          !ts.isIndexSignatureDeclaration(member) &&
          !(ts.isPropertyDeclaration(member) && member.initializer === undefined),
      );
      kinds.push(written ? "abstract" : "protocol");
    }
    if (this.isError(node)) {
      kinds.push("exception");
    }
    const decoration = this.decoration(node);
    if (decoration !== undefined) {
      kinds.push(decoration.kind);
    }
    return kinds;
  }

  /** Whether an interface or an object type holds a method: then it is a contract, else a shape of fields. */
  holdsMethods(members) {
    const ts = this.ts;
    return members.some((member) => ts.isMethodSignature(member) || this.isCallableField(member));
  }

  shapeKinds(node) {
    const members = this.ts.isInterfaceDeclaration(node) ? node.members : node.type.members;
    return [this.holdsMethods(members) ? "protocol" : "interface"];
  }

  /** What a declared type is: the kinds of a class, an interface or an object type of the packages. */
  kindsOf(declaration) {
    const ts = this.ts;
    if (ts.isClassDeclaration(declaration)) {
      return this.classKinds(declaration);
    }
    if (ts.isInterfaceDeclaration(declaration)) {
      return this.shapeKinds(declaration);
    }
    if (ts.isTypeAliasDeclaration(declaration) && ts.isTypeLiteralNode(declaration.type)) {
      return this.shapeKinds(declaration);
    }
    return ts.isEnumDeclaration(declaration) ? ["enum"] : [];
  }

  declareClass(node) {
    const ts = this.ts;
    const fullname = `${this.module}.${node.name.text}`;
    this.shapes.set(fullname, node);
    const methods = [];
    let init = [];
    let built = false;
    let runs = false;
    for (const member of node.members) {
      const name = this.memberName(member);
      if (ts.isConstructorDeclaration(member)) {
        if (member.body !== undefined) {
          built = true;
          init = this.params(member.parameters);
          methods.push(this.declareFunction(member, member, `${fullname}.${CONSTRUCTOR}`));
        }
      } else if (ts.isMethodDeclaration(member) && name !== undefined) {
        const declared = `${fullname}.${name}`;
        if (!methods.includes(declared)) {
          methods.push(this.declareFunction(member, member, declared));
        }
        // Angular calls the hooks of a class it has built.
        runs ||= HOOKS.has(name) && member.body !== undefined && this.decoration(node) !== undefined;
      } else if ((ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) && name !== undefined) {
        const declared = `${fullname}.${name}`;
        if (!methods.includes(declared)) {
          methods.push(this.declareFunction(member, member, declared));
        }
      } else if (this.isCallableField(member)) {
        methods.push(this.declareFunction(member, this.signed(member), `${fullname}.${name}`));
      } else if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
        if (this.isMemberProperty(member)) {
          const signed = this.isFunctionValue(member.initializer) ? member.initializer : member;
          methods.push(this.declareFunction(member, signed, `${fullname}.${name}`));
          runs ||= signed === member;
        } else if (!this.has(member, ts.ModifierFlags.Static) && this.holdsCode(member.initializer)) {
          runs ||= !this.isInjection(this.bare(member.initializer));
        }
      }
    }
    // What a class asks the injector for, it is built with, as with a parameter of its constructor.
    for (const injected of this.injected(node)) {
      if (!init.some((param) => param.name === injected.name)) {
        init.push(injected);
      }
    }
    const template = this.templateOf(node);
    if (template !== undefined) {
      // A component shows its template where it is built.
      runs = true;
      methods.push(`${fullname}.${TEMPLATE}`);
      this.functions.push({
        fullname: `${fullname}.${TEMPLATE}`,
        module: this.module,
        line: template.line,
        end: this.end(template.property),
        is_async: false,
        params: [],
        returns: { text: "", refs: [] },
        annotation_calls: [],
        decorators: [],
        doc: null,
        source: template.path ?? null,
      });
    }
    if (!built && runs) {
      // The fields of a class without a constructor are still set where it is built.
      methods.unshift(`${fullname}.${CONSTRUCTOR}`);
      this.functions.push({
        fullname: `${fullname}.${CONSTRUCTOR}`,
        module: this.module,
        line: this.line(node),
        end: this.end(node),
        is_async: false,
        params: [],
        returns: { text: fullname, refs: [fullname] },
        annotation_calls: [],
        decorators: [],
        doc: null,
      });
    }
    const heritage = this.heritage(node);
    this.classes.push({
      fullname,
      module: this.module,
      line: this.line(node),
      kinds: this.classKinds(node),
      bases: heritage.extends.map((base) => this.typeName(base)),
      methods,
      init,
      inputs: this.inputs(node),
      doc: this.doc(node),
    });
    // A class is bound to each contract of the packages it is written for.
    for (const contract of [...heritage.extends, ...heritage.implements]) {
      const kinds = this.kindsOf(contract);
      if (kinds.includes("protocol") || kinds.includes("abstract")) {
        this.bindings.push({
          protocol: this.typeName(contract),
          implementation: fullname,
          site: this.module,
          line: this.line(node),
        });
      }
    }
  }

  /** An interface or an object type: a contract with its methods, or a shape with its fields. */
  declareShape(node, members, heritageClauses) {
    const ts = this.ts;
    const fullname = `${this.module}.${node.name.text}`;
    const contract = this.holdsMethods(members);
    const methods = [];
    const fields = [];
    for (const member of members) {
      const name = this.memberName(member);
      if (name === undefined) {
        continue;
      }
      if (ts.isMethodSignature(member)) {
        const declared = `${fullname}.${name}`;
        if (!methods.includes(declared)) {
          methods.push(this.declareFunction(member, member, declared));
        }
      } else if (this.isCallableField(member)) {
        methods.push(this.declareFunction(member, this.signed(member), `${fullname}.${name}`));
      } else if (ts.isPropertySignature(member)) {
        fields.push({ name, kind: "positional", type: this.typeOf(member) });
      }
    }
    const bases = [];
    for (const clause of heritageClauses ?? []) {
      for (const type of clause.types) {
        const symbol = this.symbolAt(type.expression);
        const name = symbol?.declarations?.map((entry) => this.typeName(entry)).find((found) => found !== undefined);
        if (name !== undefined) {
          bases.push(name);
        }
      }
    }
    this.classes.push({
      fullname,
      module: this.module,
      line: this.line(node),
      kinds: [contract ? "protocol" : "interface"],
      bases,
      methods,
      init: contract ? [] : fields,
      doc: this.doc(node),
    });
  }

  // ---- calls -------------------------------------------------------------------------------------------------

  symbolAt(node) {
    const symbol = this.checker.getSymbolAtLocation(node);
    if (symbol === undefined) {
      return undefined;
    }
    return (symbol.flags & this.ts.SymbolFlags.Alias) !== 0 ? this.checker.getAliasedSymbol(symbol) : symbol;
  }

  /** An expression without what only its type is told by: parentheses, `!`, `as`, `satisfies`. */
  bare(node) {
    const ts = this.ts;
    let found = node;
    while (
      ts.isParenthesizedExpression(found) ||
      ts.isNonNullExpression(found) ||
      ts.isAsExpression(found) ||
      ts.isSatisfiesExpression(found) ||
      ts.isTypeAssertionExpression(found)
    ) {
      found = found.expression;
    }
    return found;
  }

  /** The part of a callee that names what is called. */
  named(callee) {
    const ts = this.ts;
    return ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  }

  /** Walk a module: `scope` is the function, or the module, whose code a node is. */
  visit(node, scope) {
    const ts = this.ts;
    if (ts.isClassDeclaration(node) && node.name !== undefined && this.isTopLevel(node)) {
      this.visitClass(node, scope);
      return;
    }
    let inner = scope;
    const named = this.functionName(node);
    if (named !== undefined && (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node))) {
      inner = named;
    }
    this.note(node, scope);
    ts.forEachChild(node, (child) => this.visit(child, inner));
  }

  visitClass(node, scope) {
    const ts = this.ts;
    const fullname = `${this.module}.${node.name.text}`;
    const built = `${fullname}.${CONSTRUCTOR}`;
    for (const part of [...(node.modifiers ?? []), ...(node.heritageClauses ?? [])]) {
      this.visit(part, scope);
    }
    for (const member of node.members) {
      const name = this.memberName(member);
      let inner = scope;
      if (ts.isConstructorDeclaration(member)) {
        inner = built;
      } else if (ts.isPropertyDeclaration(member)) {
        if (this.isMemberProperty(member)) {
          inner = `${fullname}.${name}`;
          if (!this.isFunctionValue(member.initializer)) {
            // The value is made where the class is built.
            this.calls.push(this.call(built, member, "function", inner, null));
          }
        } else if (!this.has(member, ts.ModifierFlags.Static)) {
          inner = built;
        }
      } else if (name !== undefined && !ts.isClassStaticBlockDeclaration(member)) {
        inner = `${fullname}.${name}`;
        const hook = ts.isMethodDeclaration(member) && HOOKS.has(name) && member.body !== undefined;
        if (hook && this.decoration(node) !== undefined) {
          this.calls.push(this.call(built, member, "function", inner, null));
        }
      }
      ts.forEachChild(member, (child) => this.visit(child, inner));
    }
    const template = this.templateOf(node);
    if (template !== undefined) {
      this.calls.push(this.call(built, template.property, "function", `${fullname}.${TEMPLATE}`, null));
      this.readTemplate(node, `${fullname}.${TEMPLATE}`, template);
    }
  }

  call(caller, node, kind, target, receiver, extra = {}) {
    return { caller, line: this.line(node), kind, target, receiver, arguments: [], raised: false, ...extra };
  }

  /** What a node does, for the function whose code it is: a call, a construction, a read of a member. */
  note(node, scope) {
    const ts = this.ts;
    if (ts.isCallExpression(node)) {
      // A decorator says what a class or a member is; it is no call of the code it stands on. Nor is an
      // injection: what is asked for there is what the class is built with.
      const called = node.expression.kind !== ts.SyntaxKind.ImportKeyword && !ts.isDecorator(node.parent);
      if (called && !this.isInjection(node)) {
        this.noteCall(node, scope);
      }
    } else if (ts.isNewExpression(node)) {
      this.noteNew(node, scope);
    } else if (ts.isObjectLiteralExpression(node)) {
      this.noteProvider(node, scope);
    } else if (ts.isPropertyAccessExpression(node)) {
      this.noteRead(node, scope);
    } else if (ts.isIdentifier(node)) {
      this.noteHandOff(node, scope);
    }
  }

  /** Where a declaration stands: in a module of the packages, in a library, or in the language's own. */
  place(declaration) {
    const file = declaration.getSourceFile();
    if (this.program.isSourceFileDefaultLibrary(file)) {
      return { builtin: true };
    }
    const module = this.places.moduleOf(file.fileName);
    if (module !== undefined) {
      return { module: module.name };
    }
    const library = this.places.libraryOf(file.fileName);
    return library === undefined ? {} : { library };
  }

  /** The name of a declaration within its library: its own, after those of what declares it. */
  qualified(declaration) {
    const ts = this.ts;
    const parts = [];
    for (let node = declaration; node !== undefined && !ts.isSourceFile(node); node = node.parent) {
      if (ts.isConstructorDeclaration(node) || ts.isConstructSignatureDeclaration(node)) {
        continue;
      }
      if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
        continue;
      }
      const name = node.name;
      const holds =
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isModuleDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isTypeAliasDeclaration(node);
      if (holds && name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
        parts.unshift(name.text);
      }
    }
    return parts.join(".");
  }

  external(library, signature, node) {
    this.libraries.set(library.name, library);
    return {
      module: library.name,
      params: signature === undefined ? [] : this.signatureParams(signature),
      returns: this.typeOf(node),
    };
  }

  /** The declaration a callee names, when it is something that can be called. */
  callable(callee) {
    const ts = this.ts;
    const symbol = this.symbolAt(this.named(callee));
    for (const declaration of symbol?.declarations ?? []) {
      const calls =
        ts.isFunctionDeclaration(declaration) ||
        ts.isMethodDeclaration(declaration) ||
        ts.isMethodSignature(declaration) ||
        ts.isPropertyDeclaration(declaration) ||
        ts.isPropertySignature(declaration) ||
        ts.isVariableDeclaration(declaration) ||
        ts.isGetAccessorDeclaration(declaration);
      if (calls) {
        return declaration;
      }
    }
    return undefined;
  }

  receiver(callee) {
    if (!this.ts.isPropertyAccessExpression(callee)) {
      return null;
    }
    return { path: callee.expression.getText(this.file), type: this.typeOf(callee.expression) };
  }

  /** The target of a call to a declaration of the packages, and how it is called. */
  internalTarget(declaration) {
    const ts = this.ts;
    const name = this.functionName(declaration);
    if (name === undefined) {
      return undefined;
    }
    const contract =
      ts.isMethodSignature(declaration) || ts.isPropertySignature(declaration) || this.isAbstractMember(declaration);
    return { kind: contract ? "protocol" : "function", target: name };
  }

  noteCall(node, scope) {
    const ts = this.ts;
    const callee = this.bare(node.expression);
    const signature = this.checker.getResolvedSignature(node);
    const receiver = this.receiver(callee);
    const text = callee.getText(this.file);
    if (callee.kind === ts.SyntaxKind.SuperKeyword) {
      const base = signature?.declaration === undefined ? undefined : this.typeName(signature.declaration.parent);
      if (base !== undefined) {
        this.calls.push(this.call(scope, node, "function", `${base}.${CONSTRUCTOR}`, null));
      }
      return;
    }
    const declaration = this.callable(callee) ?? signature?.declaration;
    if (declaration === undefined || ts.isJSDocSignature(declaration)) {
      this.calls.push(this.call(scope, node, "unresolved", text, receiver));
      return;
    }
    const place = this.place(declaration);
    const sent = this.sent(node, signature, scope);
    if (place.module !== undefined) {
      const found = this.internalTarget(declaration);
      if (found === undefined) {
        // A function held in a parameter, a variable or a field: what is called is told where it runs only.
        this.calls.push(this.call(scope, node, "value", text, receiver));
      } else {
        const record = this.call(scope, node, found.kind, found.target, receiver, { arguments: sent });
        this.calls.push(record);
        if (node.arguments.length > 0) {
          this.sites.push({ node, record, declaration, fn: this.holder(node) });
        }
      }
    } else if (place.library !== undefined) {
      const qualified = this.qualified(declaration);
      const target = `${place.library.name}.${qualified}`;
      const external = this.external(place.library, signature, node);
      const record = this.call(scope, node, "function", target, receiver, { arguments: sent, external });
      this.calls.push(record);
      this.noteSink(node, record, this.sender(place.library.name, qualified));
      this.noteBuilt(node, place.library, qualified, scope);
      if (place.library.name === ROUTER && ROUTED.has(qualified) && node.arguments[0] !== undefined) {
        this.readRoutes(node.arguments[0], { prefix: "", guards: [], scope, values: new Map(), depth: 0 });
      }
    } else if (place.builtin === true) {
      const qualified = this.qualified(declaration);
      const record = this.call(scope, node, "function", `${BUILTINS}.${qualified}`, receiver);
      this.calls.push(record);
      this.noteSink(node, record, qualified.split(".").pop() === "fetch" ? "fetch" : undefined);
    } else {
      this.calls.push(this.call(scope, node, "unresolved", text, receiver));
    }
  }

  noteNew(node, scope) {
    const ts = this.ts;
    const callee = this.bare(node.expression);
    const symbol = this.symbolAt(this.named(callee));
    const declaration = symbol?.declarations?.find(
      (entry) => ts.isClassDeclaration(entry) || ts.isInterfaceDeclaration(entry) || ts.isVariableDeclaration(entry),
    );
    const raised = ts.isThrowStatement(node.parent);
    if (declaration === undefined) {
      this.calls.push(this.call(scope, node, "unresolved", callee.getText(this.file), null, { raised }));
      return;
    }
    const place = this.place(declaration);
    const signature = this.checker.getResolvedSignature(node);
    if (place.module !== undefined) {
      const target = this.typeName(declaration);
      if (target !== undefined) {
        const sent = this.sent(node, signature, scope);
        this.calls.push(this.call(scope, node, "constructor", target, null, { raised, arguments: sent }));
      }
    } else if (place.library !== undefined) {
      const qualified = this.qualified(declaration);
      const external = this.external(place.library, signature, node);
      this.calls.push(
        this.call(scope, node, "constructor", `${place.library.name}.${qualified}`, null, { raised, external }),
      );
      this.noteBuilt(node, place.library, qualified, scope);
    } else if (place.builtin === true) {
      const target = `${BUILTINS}.${this.qualified(declaration)}`;
      this.calls.push(this.call(scope, node, "constructor", target, null, { raised }));
    }
  }

  /** A read of a member that holds code counts as a call of it: `this.total` as `this.total()`. */
  noteRead(node, scope) {
    const ts = this.ts;
    const parent = node.parent;
    if (ts.isCallExpression(parent) && this.bare(parent.expression) === node) {
      return;
    }
    const assigned =
      ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    if (assigned) {
      return;
    }
    const declaration = this.symbolAt(node.name)?.declarations?.find(
      (entry) => this.isMemberProperty(entry) || this.isCallableField(entry),
    );
    const found = declaration === undefined ? undefined : this.internalTarget(declaration);
    if (found !== undefined) {
      const receiver = { path: node.expression.getText(this.file), type: this.typeOf(node.expression) };
      this.calls.push(this.call(scope, node, found.kind, found.target, receiver));
    }
  }

  /** The function of the packages an expression names, when it names one without calling it. */
  functionAt(node) {
    const ts = this.ts;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) {
      return undefined;
    }
    const symbol = this.symbolAt(this.named(node));
    for (const declaration of symbol?.declarations ?? []) {
      const names =
        ts.isFunctionDeclaration(declaration) ||
        ts.isMethodDeclaration(declaration) ||
        (ts.isVariableDeclaration(declaration) && this.isFunctionValue(declaration.initializer));
      const name = names ? this.functionName(declaration) : undefined;
      if (name !== undefined) {
        return name;
      }
    }
    return undefined;
  }

  /** The class or the `const` of a module that an expression names. */
  valueAt(node) {
    const ts = this.ts;
    if (!ts.isIdentifier(node)) {
      return undefined;
    }
    for (const declaration of this.symbolAt(node)?.declarations ?? []) {
      if (ts.isClassDeclaration(declaration)) {
        return this.typeName(declaration);
      }
      if (this.isTopLevelVariable(declaration)) {
        const module = this.places.moduleOf(declaration.getSourceFile().fileName);
        if (module !== undefined) {
          return `${module.name}.${declaration.name.text}`;
        }
      }
    }
    return undefined;
  }

  /** The parameters of the function whose code a node is, by name. */
  ownParameters(node) {
    const ts = this.ts;
    const found = new Set();
    for (let outer = node.parent; outer !== undefined; outer = outer.parent) {
      if (ts.isFunctionLike(outer)) {
        for (const parameter of outer.parameters) {
          if (ts.isIdentifier(parameter.name)) {
            found.add(parameter.name.text);
          }
        }
        if (this.functionName(outer) !== undefined || this.functionName(outer.parent) !== undefined) {
          break;
        }
      }
    }
    return found;
  }

  /** The declaration of the packages a type is named by, when it is of one of the kinds asked for. */
  declared(type, wanted) {
    for (const declaration of type.getSymbol()?.declarations ?? []) {
      if (this.typeName(declaration) !== undefined && wanted(this.kindsOf(declaration), declaration)) {
        return this.typeName(declaration);
      }
    }
    return undefined;
  }

  /** A class of the packages given where a contract of the packages is asked for is bound to it there. */
  bind(formal, argument, node, scope) {
    const ts = this.ts;
    const contract = this.declared(this.checker.getTypeOfSymbolAtLocation(formal, node), (kinds) =>
      kinds.includes("protocol"),
    );
    if (contract === undefined) {
      return;
    }
    const given = this.declared(
      this.checker.getTypeAtLocation(argument),
      (kinds, declaration) => ts.isClassDeclaration(declaration) && !kinds.includes("protocol"),
    );
    if (given !== undefined) {
      this.bindings.push({ protocol: contract, implementation: given, site: scope, line: this.line(node) });
    }
  }

  /** What each parameter receives where the source says it plainly: a string, a name, a parameter passed on. */
  sent(node, signature, scope) {
    const ts = this.ts;
    const formals = signature?.getParameters() ?? [];
    const own = scope === this.module ? new Set() : this.ownParameters(node);
    const rows = [];
    (node.arguments ?? []).forEach((argument, index) => {
      const formal = formals[Math.min(index, formals.length - 1)];
      const value = this.bare(argument);
      if (formal !== undefined) {
        this.bind(formal, value, node, scope);
      }
      const row = {
        literal: ts.isStringLiteralLike(value) ? value.text : null,
        ref: this.functionAt(value) ?? this.valueAt(value) ?? null,
        from_param: ts.isIdentifier(value) && own.has(value.text) ? value.text : null,
      };
      if (formal !== undefined && Object.values(row).some((found) => found !== null)) {
        rows.push({ param: formal.getName(), ...row });
      }
    });
    return rows;
  }

  /** A function of the packages named without being called: handed to whatever call it is an argument of. */
  noteHandOff(node, scope) {
    const ts = this.ts;
    const parent = node.parent;
    const top = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
    const user = top.parent;
    const declares =
      (ts.isFunctionDeclaration(user) ||
        ts.isVariableDeclaration(user) ||
        ts.isMethodDeclaration(user) ||
        ts.isPropertyDeclaration(user) ||
        ts.isParameter(user) ||
        ts.isImportSpecifier(user) ||
        ts.isImportClause(user) ||
        ts.isExportSpecifier(user) ||
        ts.isBindingElement(user) ||
        ts.isPropertyAssignment(user)) &&
      user.name === top;
    if (declares || ts.isTypeNode(user) || ts.isPropertyAccessExpression(user)) {
      return;
    }
    if ((ts.isCallExpression(user) || ts.isNewExpression(user)) && this.bare(user.expression) === top) {
      return;
    }
    const target = this.functionAt(top);
    if (target === undefined) {
      return;
    }
    let via = "";
    for (let outer = user; outer !== undefined && !ts.isFunctionLike(outer); outer = outer.parent) {
      if (ts.isCallExpression(outer) || ts.isNewExpression(outer)) {
        via = this.targetOf(outer);
        break;
      }
    }
    this.references.push({ caller: scope, line: this.line(node), target, via });
  }

  /** The name of what a call calls, as a call of it is recorded. */
  targetOf(node) {
    const ts = this.ts;
    const callee = this.bare(node.expression);
    const declaration = ts.isNewExpression(node)
      ? this.symbolAt(this.named(callee))?.declarations?.[0]
      : (this.callable(callee) ?? this.checker.getResolvedSignature(node)?.declaration);
    if (declaration === undefined) {
      return callee.getText(this.file);
    }
    const place = this.place(declaration);
    if (place.module !== undefined) {
      return this.functionName(declaration) ?? this.typeName(declaration) ?? callee.getText(this.file);
    }
    const prefix = place.library?.name ?? (place.builtin === true ? BUILTINS : undefined);
    return prefix === undefined ? callee.getText(this.file) : `${prefix}.${this.qualified(declaration)}`;
  }
}

/** A package as an argument names it: `<name>=<folder>`. */
/** The first few of the texts that differ. */
function few(texts) {
  const found = new Map(texts.map((text) => [JSON.stringify(text), text]));
  return [...found.values()].slice(0, ALTERNATIVES);
}

/** Every text that is one of `lefts` with one of `rights` after it. */
function followed(lefts, rights) {
  return few(lefts.flatMap((left) => rights.map((right) => [...left, ...right])));
}

function named(argument) {
  const at = argument.indexOf("=");
  if (at < 1) {
    fail(`a package is given as <name>=<folder>, not ${argument}`);
  }
  return { name: argument.slice(0, at), folder: path.resolve(argument.slice(at + 1)) };
}

async function main(argv) {
  const [output, ...rest] = argv;
  const packages = [];
  const installed = new Map();
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === "--installed") {
      const found = named(rest[(index += 1)] ?? "");
      installed.set(found.name, found.folder);
    } else {
      packages.push(named(rest[index]));
    }
  }
  if (output === undefined || packages.length === 0) {
    fail("usage: typescript_scan.mjs <output.json> <name>=<folder>... [--installed <name>=<folder>]...");
  }
  for (const pkg of packages) {
    pkg.installed = installed.get(pkg.name);
  }
  const installedAt = packages[0].installed ?? packages[0].folder;
  const ts = loadTypescript(installedAt);
  const scan = new Scan(ts, new Places(ts, packages), await loadAngular(installedAt));
  for (const pkg of packages) {
    scan.scan(pkg);
  }
  writeFileSync(output, JSON.stringify(scan.result(packages)));
}

await main(process.argv.slice(2));
