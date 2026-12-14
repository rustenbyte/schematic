import type {
  CallData,
  Level,
  ComparisonIndex,
  FlowPath,
  PartDetail,
  Sheet,
  SheetComparison,
  SheetFlows,
  SheetIndex,
  State,
  StateList,
} from "./api.ts";
import { LEVELS, fetchJson } from "./api.ts";
import { Inspector } from "./inspector.ts";
import type { PanelContext, WireData } from "./inspector.ts";
import { LayoutEngine } from "./layout.ts";
import { Panels } from "./panels.ts";
import { Menu } from "./menu.ts";
import type { MenuItem } from "./menu.ts";
import type { Drawing, Grouping, Choice, Point, ViewState, Wire } from "./model.ts";
import { at, drawing, elkGraph, highlight, pickPart, pickWire, wireKey } from "./model.ts";
import { readableTest, testFile } from "./names.ts";
import { NO_FLOWS, SidePane, fillTitleBlock, sheetTitle } from "./pane.ts";
import type { Drawn } from "./pane.ts";
import { Theme } from "./theme.ts";
import type { Node, SheetAt } from "./tree.ts";
import { besideOf, childrenOf, nearestSheet, parentOf, pathTo } from "./tree.ts";
import { SheetView } from "./view.ts";
import { Viewport } from "./viewport.ts";

const GROUPINGS: readonly Grouping[] = ["none", "role", "file", "service"];

function byId<T extends Element>(id: string, kind: { new (): T; prototype: T }): T {
  const found = document.getElementById(id);
  if (!(found instanceof kind)) {
    throw new Error(`the page has no #${id}`);
  }
  return found;
}

function html<K extends keyof HTMLElementTagNameMap>(name: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(name);
  node.textContent = text;
  if (className) {
    node.className = className;
  }
  return node;
}

function part(value: string): string {
  return encodeURIComponent(value);
}

/** The open sheet's pane, or the pane beside it. */
type PaneName = "main" | "side";

/** A row of the folder tree in the rail. */
interface TreeRow extends Node {
  readonly title: string;
  readonly count: string;
  readonly status: string;
}

/**
 * The page: picks the states, the sheet, the flow, the grouping and the expanded parts, and has the sheet drawn.
 *
 * Opening another sheet adds a step to the browser's history, so Back and Forward walk the sheets seen; Backspace
 * opens the sheet of the folder above. A click selects a part or a wire and shows its details, and never opens
 * anything; a right-click offers to open the sheet a part stands for in its pane or beside it. The sheet beside is
 * drawn as the open one is. A selection is kept by what it is, so it stays lit when its pane changes level.
 */
class App {
  private readonly svg = byId("drawing", SVGSVGElement);
  private readonly stage = byId("stage", HTMLElement);
  private readonly sheetList = byId("sheets", HTMLOListElement);
  private readonly flowList = byId("flows", HTMLDivElement);
  private readonly filter = byId("filter", HTMLInputElement);
  private readonly crumbs = byId("crumbs", HTMLElement);
  private readonly titleBlock = byId("title-block", HTMLDivElement);
  private readonly sheetControls = byId("sheet-controls", HTMLDivElement);
  private readonly clearFlow = byId("clear-flow", HTMLButtonElement);
  private readonly notice = byId("notice", HTMLParagraphElement);
  private readonly headSelect = byId("head", HTMLSelectElement);
  private readonly baseSelect = byId("base", HTMLSelectElement);
  private readonly engine = new LayoutEngine();
  private readonly viewport = new Viewport(this.svg, this.svg);
  private readonly view = new SheetView(this.svg, {
    part: (index) => this.select("main", this.current === null ? null : pickPart(this.current, index)),
    menu: (index, x, y) => this.showMenu("main", index, x, y),
    wire: (wire) => this.select("main", this.current === null ? null : pickWire(this.current, wire)),
    clear: () => this.select("main", null),
    dragging: () => this.viewport.dragging,
  });
  private readonly menu = new Menu(document.body);
  private readonly inspector = new Inspector(byId("inspector", HTMLDivElement), {
    go: (index) => this.go(this.goThere(this.focused, index)),
    beside: (index) => this.go(this.openBeside(this.focused, index)),
    selectPart: (index) => this.selectPart(this.focused, index),
    toggle: (index) => this.go(this.toggle(this.focused, index)),
    clearFlow: () => this.chooseFlow(null),
  });
  private readonly panels = new Panels(
    document.body,
    {
      buttons: { rail: byId("toggle-rail", HTMLButtonElement), side: byId("toggle-side", HTMLButtonElement) },
      panels: { rail: byId("rail", HTMLElement), side: byId("side", HTMLElement) },
      handles: { rail: byId("resize-rail", HTMLDivElement), side: byId("resize-side", HTMLDivElement) },
    },
    {
      moved: (name, dx) => {
        if (name === "rail") {
          this.viewport.pan(-dx);
        }
      },
    },
  );
  private readonly side = new SidePane(this.stage, () => ({
    head: this.head,
    headLabel: this.state(this.head)?.label ?? this.head,
    base: this.base,
    baseLabel: this.state(this.base)?.label ?? null,
    recorded: this.state(this.head)?.flows ?? false,
    grouping: this.grouping,
    flow: this.flow?.test ?? null,
    project: this.index?.project ?? "",
    nodes: this.nodes,
  }), {
    select: (pick) => this.select("side", pick),
    menu: (index, x, y) => this.showMenu("side", index, x, y),
    close: () => this.closeBeside(),
    level: (level) => this.go(this.besideAt(level)),
    fail: (error) => this.fail(error),
  });
  private size = { width: 0, height: 0 };
  private readonly theme = new Theme(document.documentElement, [...document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")]);
  private readonly expanded = new Set<number>();
  private states: StateList = { current: "", states: [] };
  private head = "";
  private base: string | null = null;
  private index: SheetIndex | null = null;
  private changes: ComparisonIndex | null = null;
  private sheet: Sheet | null = null;
  private comparison: SheetComparison | null = null;
  private flows: SheetFlows = NO_FLOWS;
  private grouping: Grouping = "none";
  private level: Level = "container";
  private flow: FlowPath | null = null;
  private placed = new Map<string, Point>();
  private run = 0;
  private current: Drawing | null = null;
  /** What is selected on the open sheet, and the pane whose selection the details panel shows. */
  private pick: Choice | null = null;
  private focused: PaneName = "main";
  private asked = 0;

  constructor() {
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-grouping]")) {
      button.addEventListener("click", () => {
        this.grouping = GROUPINGS.find((grouping) => grouping === button.dataset["grouping"]) ?? "none";
        this.renderControls();
        void this.relayout(true);
        this.go(this.side.redraw(true));
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
      button.addEventListener("click", () => {
        const level = LEVELS.find((found) => found === button.dataset["level"]) ?? this.level;
        this.go(this.zoom(level));
      });
    }
    byId("expand-all", HTMLButtonElement).addEventListener("click", () => {
      this.sheet?.parts.forEach((_, index) => this.expanded.add(index));
      void this.relayout(true);
    });
    byId("collapse-all", HTMLButtonElement).addEventListener("click", () => {
      this.expanded.clear();
      void this.relayout(true);
    });
    byId("zoom-in", HTMLButtonElement).addEventListener("click", () => this.viewport.zoomBy(1.25));
    byId("zoom-out", HTMLButtonElement).addEventListener("click", () => this.viewport.zoomBy(0.8));
    byId("zoom-fit", HTMLButtonElement).addEventListener("click", () => this.viewport.fit(this.size.width, this.size.height));
    this.clearFlow.addEventListener("click", () => this.chooseFlow(null));
    this.filter.addEventListener("input", () => this.renderFlows());
    this.headSelect.addEventListener("change", () => {
      this.head = this.headSelect.value;
      this.base = this.base === this.head ? null : this.base;
      this.go(this.reload());
    });
    this.baseSelect.addEventListener("change", () => {
      this.base = this.baseSelect.value || null;
      this.go(this.reload());
    });
    document.addEventListener("keydown", (event) => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
      if (typing || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === "Escape") {
        this.select(this.focused, null);
      }
      if (event.key === "[") {
        this.panels.toggle("rail");
      }
      if (event.key === "]") {
        this.panels.toggle("side");
      }
      if (event.key === "Backspace") {
        const up = this.sheet === null ? null : parentOf(this.nodes, this.sheet.id);
        if (up !== null) {
          event.preventDefault();
          this.go(this.navigate(up));
        }
      }
    });
    window.addEventListener("popstate", () => {
      const hash = new URLSearchParams(location.hash.slice(1));
      this.go(this.open(nearestSheet(this.nodes, hash.get("sheet") ?? this.index?.top ?? ""), hash));
    });
  }

  async start(): Promise<void> {
    this.states = await fetchJson<StateList>("/api/states");
    const hash = new URLSearchParams(location.hash.slice(1));
    const known = (id: string | null): string | null => (id !== null && this.states.states.some((s) => s.id === id) ? id : null);
    this.head = known(hash.get("head")) ?? this.states.current;
    this.base = known(hash.get("base"));
    this.renderStates();
    await this.loadIndex();
    await this.open(nearestSheet(this.nodes, hash.get("sheet") ?? this.index?.top ?? ""), hash);
  }

  fail(error: unknown): void {
    this.notice.textContent = error instanceof Error ? error.message : String(error);
    this.notice.hidden = false;
  }

  private go(work: Promise<void>): void {
    work.catch((error: unknown) => this.fail(error));
  }

  /** The folder tree: of both states when comparing, as a folder may be in one only. */
  private get nodes(): readonly Node[] {
    return this.changes?.sheets ?? this.index?.sheets ?? [];
  }

  /** Open a sheet as a new step in the browser's history; a flag naming a file opens the folder that holds it. */
  private async navigate(sheetId: string): Promise<void> {
    const target = nearestSheet(this.nodes, sheetId);
    if (target === this.sheet?.id) {
      return;
    }
    history.pushState(null, "", location.href);
    await this.open(target);
  }

  private state(id: string | null): State | null {
    return this.states.states.find((found) => found.id === id) ?? null;
  }

  private async reload(): Promise<void> {
    this.renderStates();
    const shown = this.sheet?.id;
    await this.loadIndex();
    const sheets = this.changes?.sheets ?? this.index?.sheets ?? [];
    await this.open(shown !== undefined && sheets.some((found) => found.id === shown) ? shown : (this.index?.top ?? ""));
    const beside = this.side.shown;
    if (beside !== null && sheets.some((found) => found.id === beside.sheet)) {
      await this.side.show(beside);
    } else {
      this.closeBeside();
    }
  }

  private async loadIndex(): Promise<void> {
    const head = part(this.head);
    this.index = await fetchJson<SheetIndex>(`/api/states/${head}/sheets`);
    this.changes = this.base === null ? null : await fetchJson<ComparisonIndex>(`/api/compare/${part(this.base)}/${head}`);
  }

  /** Open a folder's sheet at the current level; at the Code level every part shows its methods. */
  private async open(sheetId: string, hash: URLSearchParams | null = null): Promise<void> {
    if (hash !== null) {
      this.level = LEVELS.find((level) => level === hash.get("level")) ?? this.level;
    }
    const head = part(this.head);
    const level = `?level=${this.level}`;
    const inHead = this.index?.sheets.some((found) => found.id === sheetId) ?? false;
    if (this.base === null) {
      this.comparison = null;
      this.sheet = await fetchJson<Sheet>(`/api/states/${head}/sheets/${part(sheetId)}${level}`);
    } else {
      this.comparison = await fetchJson<SheetComparison>(`/api/compare/${part(this.base)}/${head}/sheets/${part(sheetId)}${level}`);
      this.sheet = this.comparison.sheet;
    }
    const recorded = this.state(this.head)?.flows ?? false;
    this.flows = recorded && inHead ? await fetchJson<SheetFlows>(`/api/states/${head}/sheets/${part(sheetId)}/flows${level}`) : NO_FLOWS;
    const sheet = this.sheet;
    this.expanded.clear();
    if (this.level === "code") {
      sheet.parts.forEach((found, index) => {
        if (found.methods.length > 0 && found.kind !== "library") {
          this.expanded.add(index);
        }
      });
    }
    this.flow = null;
    this.placed = new Map();
    if (sheet.id !== this.current?.sheet.id) {
      this.pick = null;
    }
    if (hash !== null) {
      this.grouping = GROUPINGS.find((grouping) => grouping === hash.get("group")) ?? this.grouping;
      for (const title of (hash.get("expand") ?? "").split(",").filter(Boolean)) {
        const index = sheet.parts.findIndex((found) => found.title === title);
        if (index >= 0) {
          this.expanded.add(index);
        }
      }
      const wanted = hash.get("flow");
      this.flow = wanted === null ? null : (this.flows.flows.find((flow) => flow.test.includes(wanted)) ?? null);
    }
    this.renderSheets();
    this.renderCrumbs();
    this.renderControls();
    this.renderFlows();
    if (hash !== null) {
      const beside = hash.get("beside");
      const level = LEVELS.find((found) => found === hash.get("besideLevel")) ?? this.level;
      if (beside === null) {
        this.closeBeside();
      } else {
        await this.side.show({ sheet: nearestSheet(this.nodes, beside), level });
        this.split(true);
      }
    }
    await this.relayout(true);
    await this.side.redraw(false);
  }

  private async relayout(fit: boolean): Promise<void> {
    const sheet = this.sheet;
    if (sheet === null) {
      return;
    }
    const run = ++this.run;
    this.stage.classList.add("busy");
    const state: ViewState = { grouping: this.grouping, expanded: this.expanded, flow: this.flow };
    const d = drawing(sheet, state, this.flows.functions, this.comparison);
    const layout = await this.engine.arrange(elkGraph(d, state, this.placed));
    if (run !== this.run) {
      return;
    }
    this.stage.classList.remove("busy");
    this.viewport.attach(this.view.draw(d, layout, this.placed));
    this.view.select(highlight(this.pick, d));
    this.size = { width: layout.width, height: layout.height };
    if (fit) {
      this.viewport.fit(layout.width, layout.height);
    }
    this.placed = new Map([...layout.parts].map(([index, placed]) => [at(sheet.parts, index).id, { x: placed.x, y: placed.y }]));
    this.current = d;
    this.renderTitleBlock(d, layout.parts.size);
    this.renderPanel();
    this.writeHash();
  }

  /** Select a part or a wire of a pane, or nothing, and show its details. */
  private select(pane: PaneName, pick: Choice | null): void {
    this.focused = pane;
    if (pane === "side") {
      this.side.select(pick);
    } else {
      this.pick = pick;
      this.view.select(this.current === null ? null : highlight(pick, this.current));
    }
    this.renderPanel();
  }

  private selectPart(pane: PaneName, index: number): void {
    const drawn = this.drawn(pane);
    if (drawn !== null) {
      this.select(pane, pickPart(drawn.drawing, index));
    }
  }

  /** Show or hide the methods of a part as rows. */
  private async toggle(pane: PaneName, index: number): Promise<void> {
    if (pane === "side") {
      await this.side.toggle(index);
      this.renderPanel();
      return;
    }
    if (!this.expanded.delete(index)) {
      this.expanded.add(index);
    }
    await this.relayout(false);
  }

  /** A pane's sheet as it is drawn now; null for the pane beside when none is open. */
  private drawn(pane: PaneName): Drawn | null {
    if (pane === "side") {
      return this.side.drawn;
    }
    const sheet = this.sheet;
    const d = this.current;
    if (sheet === null || d === null) {
      return null;
    }
    return {
      sheet,
      drawing: d,
      comparison: this.comparison,
      functions: this.flows.functions,
      flows: this.flows.flows.length,
      flow: this.flow,
      expanded: this.expanded,
      highlight: highlight(this.pick, d),
    };
  }

  /** The details panel: the one part or wire selected in the focused pane, else its flow, else its sheet. */
  private renderPanel(): void {
    const index = this.index;
    const head = this.state(this.head);
    const drawn = this.drawn(this.focused) ?? this.drawn("main");
    if (index === null || head === null || drawn === null) {
      return;
    }
    const context: PanelContext = {
      index,
      sheet: drawn.sheet,
      drawing: drawn.drawing,
      functions: drawn.functions,
      flow: drawn.flow,
      flows: drawn.flows,
      expanded: drawn.expanded,
      comparison: drawn.comparison,
      base: this.state(this.base),
      head,
    };
    const lit = drawn.highlight;
    const asked = ++this.asked;
    const one = lit !== null && lit.parts.length === 1 && lit.wires.length === 0 ? lit.parts[0] : undefined;
    if (one !== undefined) {
      this.inspector.showPart(context, one, null, null);
      this.go(this.details(drawn, one).then(([detail, before]) => {
        if (asked === this.asked) {
          this.inspector.showPart(context, one, detail, before);
        }
      }));
      return;
    }
    const key = lit !== null && lit.wires.length === 1 && lit.parts.length === 0 ? lit.wires[0] : undefined;
    const wire: Wire | undefined = drawn.drawing.wires.find((found) => wireKey(found) === key);
    if (wire !== undefined) {
      this.inspector.showWire(context, wire, null);
      this.go(this.carried(drawn, wire).then((data) => {
        if (asked === this.asked) {
          this.inspector.showWire(context, wire, data);
        }
      }));
      return;
    }
    if (drawn.flow !== null) {
      this.inspector.showFlow(context, drawn.flow);
      return;
    }
    this.inspector.showSheet(context);
  }

  /** The details of a part from the state that has it, and from the base state when it changed there. */
  private async details(drawn: Drawn, index: number): Promise<[PartDetail, PartDetail | null]> {
    const found = at(drawn.sheet.parts, index);
    if (found.kind === "library") {
      const library: PartDetail = { id: found.id, title: found.title, kind: "library", role: "library", path: "", line: null, doc: null, kinds: [], implements: [], built_with: [], held_by: [], members: [], raises: [], types: [] };
      return [library, null];
    }
    // A package's own module and its folder's box share a name; the kind says which one is asked for.
    const id = `${part(found.id)}${found.kind === "package" ? "?kind=package" : ""}`;
    const status = drawn.comparison?.parts[index]?.status ?? "same";
    const shownIn = status === "removed" && this.base !== null ? this.base : this.head;
    const detail = fetchJson<PartDetail>(`/api/states/${part(shownIn)}/parts/${id}`);
    const before = status === "changed" && this.base !== null ? fetchJson<PartDetail>(`/api/states/${part(this.base)}/parts/${id}`) : Promise.resolve(null);
    return Promise.all([detail, before]);
  }

  /** What each call on a wire carries, read from the state that has the call: the base state for a removed one. */
  private async carried(drawn: Drawn, wire: Wire): Promise<WireData> {
    const parts = drawn.sheet.parts;
    // A call into a library names its caller too, as what it returns can depend on the caller.
    const requests = wire.calls.map((call, i) => ({
      index: i,
      call: !call.target_method ? null : wire.detour
        ? [at(parts, call.target).id, call.target_method, at(parts, call.source).id, call.source_method].join("|")
        : `${at(parts, call.target).id}|${call.target_method}`,
      state: wire.statuses[i] === "removed" && this.base !== null ? this.base : this.head,
    }));
    const signatures: WireData["signatures"][number][] = wire.calls.map(() => null);
    const types = new Map<string, CallData["types"][number]>();
    for (const state of new Set(requests.map((request) => request.state))) {
      const asked = requests.filter((request) => request.state === state && request.call !== null);
      if (asked.length === 0) {
        continue;
      }
      const query = asked.map((request) => `call=${encodeURIComponent(request.call ?? "")}`).join("&");
      const data = await fetchJson<CallData>(`/api/states/${part(state)}/data?${query}`);
      asked.forEach((request, n) => { signatures[request.index] = data.signatures[n] ?? null; });
      for (const found of data.types) {
        types.set(found.id, found);
      }
    }
    return { signatures, types: [...types.values()] };
  }

  /** Draw the open folder at another C4 level, as a new step in the browser's history. */
  private async zoom(level: Level): Promise<void> {
    if (this.sheet === null || level === this.level) {
      return;
    }
    history.pushState(null, "", location.href);
    this.level = level;
    await this.open(this.sheet.id);
  }

  private chooseFlow(flow: FlowPath | null): void {
    this.flow = flow;
    this.renderFlows();
    void this.relayout(false);
    this.go(this.side.redraw(false));
  }

  /** Where a pane stands: its sheet and level; null for the pane beside when none is open. */
  private at(pane: PaneName): SheetAt | null {
    if (pane === "side") {
      return this.side.shown;
    }
    return this.sheet === null ? null : { sheet: this.sheet.id, level: this.level };
  }

  /** The sheet a part of a pane stands for, as its menu and its details offer to open it. */
  private target(pane: PaneName, index: number): SheetAt | null {
    const drawn = this.drawn(pane);
    const where = this.at(pane);
    return drawn === null || where === null ? null : besideOf(at(drawn.sheet.parts, index), where, this.nodes);
  }

  /** Select a right-clicked part, and offer what can be done with it. */
  private showMenu(pane: PaneName, index: number, x: number, y: number): void {
    const drawn = this.drawn(pane);
    if (drawn === null) {
      return;
    }
    this.select(pane, pickPart(drawn.drawing, index));
    const found = at(drawn.sheet.parts, index);
    const items: MenuItem[] = [];
    if (this.target(pane, index) !== null) {
      items.push({ label: "Go there", run: () => this.go(this.goThere(pane, index)) });
      items.push({ label: "Open beside", run: () => this.go(this.openBeside(pane, index)) });
    }
    if (found.methods.length > 0 && found.kind !== "library") {
      items.push({ label: drawn.expanded.has(index) ? "Hide methods" : "Show methods", run: () => this.go(this.toggle(pane, index)) });
    }
    this.menu.show(items, x, y);
  }

  /** Open the sheet a part stands for in the part's own pane: the open sheet as a step in the history, or the one beside. */
  private async goThere(pane: PaneName, index: number): Promise<void> {
    const target = this.target(pane, index);
    if (target === null) {
      return;
    }
    if (pane === "side") {
      await this.side.show(target);
      this.writeHash();
      return;
    }
    history.pushState(null, "", location.href);
    this.level = target.level;
    await this.open(target.sheet);
  }

  /**
   * Open the sheet a part stands for beside the part's pane. From the open sheet it opens in the pane beside; from
   * the sheet beside it walks on: that sheet becomes the open one, as a step in the history, with its selection kept.
   */
  private async openBeside(pane: PaneName, index: number): Promise<void> {
    const target = this.target(pane, index);
    const from = this.at(pane);
    if (target === null || from === null) {
      return;
    }
    if (pane === "side") {
      const pick = this.side.drawn === null ? null : pickPart(this.side.drawn.drawing, index);
      history.pushState(null, "", location.href);
      this.level = from.level;
      await this.open(from.sheet);
      this.select("main", pick);
    }
    await this.side.show(target);
    this.split(true);
    this.writeHash();
  }

  private async besideAt(level: Level): Promise<void> {
    const shown = this.side.shown;
    if (shown !== null && shown.level !== level) {
      await this.side.show({ sheet: shown.sheet, level });
      this.writeHash();
    }
  }

  private closeBeside(): void {
    const open = this.side.shown !== null;
    this.side.hide();
    if (this.focused === "side") {
      this.focused = "main";
      this.renderPanel();
    }
    if (open) {
      this.split(false);
      this.writeHash();
    }
  }

  /** Show the sheet beside next to the open one, or the open one alone, and fit the open one to its room. */
  private split(on: boolean): void {
    if (this.stage.classList.contains("split") === on) {
      return;
    }
    this.stage.classList.toggle("split", on);
    this.viewport.fit(this.size.width, this.size.height);
    this.side.fit();
  }

  private renderStates(): void {
    const option = (value: string, label: string, title: string): HTMLOptionElement => {
      const found = html("option", label);
      found.value = value;
      found.title = title;
      return found;
    };
    this.headSelect.replaceChildren(...this.states.states.map((s) => option(s.id, s.label, s.subject)));
    this.headSelect.value = this.head;
    this.baseSelect.replaceChildren(
      option("", "none", ""),
      ...this.states.states.filter((s) => s.id !== this.head).map((s) => option(s.id, s.label, s.subject)),
    );
    this.baseSelect.value = this.base ?? "";
  }

  /**
   * The folder tree as far as it leads to the open sheet: the folders beside each step down to it, and its own
   * subfolders. Each row keeps its sheet's number, as the title block gives it. The folders in a folder come by
   * layer, the top layer first, and a rule stands above the first folder of each lower layer.
   */
  private renderSheets(): void {
    const rows: TreeRow[] = this.changes?.sheets.map((found) => ({ id: found.id, parent: found.parent, title: found.title, count: found.changes ? String(found.changes) : "", status: found.status }))
      ?? (this.index?.sheets ?? []).map((found) => ({ id: found.id, parent: found.parent, title: found.title, count: String(found.files), status: "same" }));
    const numbers = new Map(rows.map((row, n) => [row.id, n + 1]));
    const layers = new Map((this.index?.sheets ?? []).map((found) => [found.id, found.layer]));
    const children = childrenOf(rows);
    const shown = new Set(this.sheet === null ? [] : pathTo(rows, this.sheet.id).map((step) => step.id));
    const branch = (parent: string | null): HTMLLIElement[] =>
      (children.get(parent) ?? []).map((row, n, siblings) => {
        const layer = layers.get(row.id) ?? null;
        const above = n === 0 ? null : (layers.get(at(siblings, n - 1).id) ?? null);
        const button = html("button");
        button.setAttribute("aria-current", String(row.id === this.sheet?.id));
        button.style.setProperty("counter-set", `sheet ${(numbers.get(row.id) ?? 1) - 1}`);
        button.title = layer === null ? row.id : `${row.id}, layer ${layer}`;
        button.append(html("span", row.title, `name ${row.status}`), html("span", row.count, `count ${row.status}`));
        button.addEventListener("click", () => this.go(this.navigate(row.id)));
        const item = html("li", "", layer !== null && above !== null && layer > above ? "layer-start" : "");
        item.append(button);
        if (shown.has(row.id) && children.has(row.id)) {
          const list = html("ol");
          list.append(...branch(row.id));
          item.append(list);
        }
        return item;
      });
    this.sheetList.replaceChildren(...branch(null));
    // The list scrolls in the rail: the open sheet is kept in sight, deep as it may stand.
    this.sheetList.querySelector('button[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }

  /** The path from the top sheet to the open one, each step a way back up. */
  private renderCrumbs(): void {
    this.crumbs.textContent = "";
    const path = this.sheet === null ? [] : pathTo(this.nodes, this.sheet.id);
    path.forEach((step, n) => {
      if (n > 0) {
        this.crumbs.append(html("span", "/", "sep"));
      }
      const title = n === 0 ? (this.index?.project ?? step.id) : step.id.slice(step.id.lastIndexOf(".") + 1);
      if (n === path.length - 1) {
        this.crumbs.append(html("span", title, "here"));
        return;
      }
      const button = html("button", title);
      button.addEventListener("click", () => this.go(this.navigate(step.id)));
      this.crumbs.append(button);
    });
  }

  private renderControls(): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-level]")) {
      button.setAttribute("aria-pressed", String(button.dataset["level"] === this.level));
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-grouping]")) {
      button.setAttribute("aria-pressed", String(button.dataset["grouping"] === this.grouping));
    }
  }

  private renderFlows(): void {
    const query = this.filter.value.trim().toLowerCase();
    this.flowList.textContent = "";
    this.clearFlow.hidden = this.flow === null;
    const files = new Map<string, FlowPath[]>();
    for (const flow of this.flows.flows) {
      const file = testFile(flow.test).file;
      const name = flow.name === flow.test ? readableTest(flow.test).name : flow.name;
      if (query && !`${name} ${file}`.toLowerCase().includes(query)) {
        continue;
      }
      files.set(file, [...(files.get(file) ?? []), flow]);
    }
    for (const [file, flows] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      const details = html("details");
      details.open = query !== "" || flows.some((flow) => flow === this.flow);
      const summary = html("summary");
      const name = html("span", "", "file");
      const named = testFile(file);
      name.append(html("span", named.folder, "folder"), html("span", named.stem, "stem"));
      name.title = file;
      summary.append(name, html("span", String(flows.length), "tally"));
      const list = html("ul");
      for (const flow of flows) {
        const words = flow.name === flow.test ? readableTest(flow.test) : { name: flow.name, param: "" };
        const button = html("button", words.name, flow.outcome);
        if (words.param) {
          button.append(html("span", ` ${words.param}`, "param"));
        }
        button.setAttribute("aria-pressed", String(flow === this.flow));
        button.addEventListener("click", () => this.chooseFlow(flow === this.flow ? null : flow));
        const item = html("li");
        item.append(button);
        list.append(item);
      }
      details.append(summary, list);
      this.flowList.append(details);
    }
    if (this.flows.flows.length === 0) {
      const recorded = this.state(this.head)?.flows ?? false;
      this.flowList.append(html("p", recorded ? "No flow runs on this sheet." : `No flows recorded for ${this.state(this.head)?.label ?? "this state"}.`, "empty"));
    }
  }

  /** The title block: what this sheet is, which states it shows, and what it holds. */
  private renderTitleBlock(d: Drawing, parts: number): void {
    const sheet = this.sheet;
    const head = this.state(this.head);
    if (sheet === null || head === null) {
      return;
    }
    const sheets = this.index?.sheets ?? [];
    const comparison = this.comparison;
    fillTitleBlock(this.titleBlock, {
      level: this.level,
      title: sheetTitle(this.index?.project ?? sheet.title, this.nodes, sheet.id),
      number: Math.max(1, sheets.findIndex((found) => found.id === sheet.id) + 1),
      count: sheets.length,
      head: head.label,
      base: this.state(this.base)?.label ?? null,
      changed: comparison === null ? 0 : [...comparison.parts.map((p) => p.status), ...comparison.calls].filter((status) => status !== "same").length,
      parts,
      wires: d.wires.length,
      flow: this.flow?.test ?? null,
      lit: d.wires.reduce((sum, w) => sum + w.lit, 0),
    });
  }

  private writeHash(): void {
    const sheet = this.sheet;
    if (sheet === null) {
      return;
    }
    const params = new URLSearchParams({ sheet: sheet.id, level: this.level });
    if (this.head !== this.states.current) {
      params.set("head", this.head);
    }
    if (this.base !== null) {
      params.set("base", this.base);
    }
    if (this.grouping !== "none") {
      params.set("group", this.grouping);
    }
    if (this.expanded.size > 0) {
      params.set("expand", [...this.expanded].map((index) => at(sheet.parts, index).title).join(","));
    }
    if (this.flow !== null) {
      params.set("flow", this.flow.test);
    }
    const beside: SheetAt | null = this.side.shown;
    if (beside !== null) {
      params.set("beside", beside.sheet);
      params.set("besideLevel", beside.level);
    }
    history.replaceState(null, "", `#${params.toString()}`);
  }
}

const app = new App();
app.start().catch((error: unknown) => app.fail(error));
