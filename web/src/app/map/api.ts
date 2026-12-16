export type PartKind = 'class' | 'module' | 'package' | 'library';
/**
 * What a part is to the folder it is in: a view is what a user sees, as a component of Angular is; a service is
 * what the others are built with.
 */
export type Role = 'view' | 'service' | 'internal' | 'module' | 'package' | 'library';

/** The C4 levels every folder is drawn at; Code is the Component level with every method shown. */
export type Level = 'context' | 'container' | 'component' | 'code';
export const LEVELS: readonly Level[] = ['context', 'container', 'component', 'code'];

export interface Part {
  readonly id: string;
  readonly title: string;
  readonly kind: PartKind;
  readonly role: Role;
  /** Out of the sheet's folder: the nearest folder or file out there, or a library. */
  readonly outside: boolean;
  readonly file: string;
  readonly path: string;
  readonly service: string;
  /** The functions of a library that the folder calls; of any other part, the methods that take part in a call. */
  readonly methods: readonly string[];
  /** The installed distribution, and its version, that provides a library; "" for any other part. */
  readonly owner: string;
  /**
   * The layer of an element inside the folder at the Container level, else null: an element stands above the
   * elements its code names, and shares a layer with those that name it back.
   */
  readonly layer: number | null;
  /**
   * What the part is made with: the languages of its files, then the frameworks their code is built on, such as
   * `TypeScript, Angular`; "" for a library.
   */
  readonly technology: string;
}

export interface Call {
  readonly source: number;
  readonly source_method: string;
  readonly target: number;
  readonly target_method: string;
  readonly count: number;
  readonly lines: readonly number[];
  /**
   * The routes the calls ask for over HTTP, such as `GET /api/tasks`, when they are requests of an API: the
   * target is then what answers them, in a program of its own. Empty for calls within one program.
   */
  readonly requests: readonly string[];
}

/** One folder at one C4 level: the elements inside it and outside it, and the calls between them. */
export interface Sheet {
  readonly id: string;
  readonly title: string;
  readonly level: Level;
  readonly parts: readonly Part[];
  readonly calls: readonly Call[];
}

/**
 * A folder's sheet: `parent` is the sheet of the folder that holds it, `files` the modules in and below it, and
 * `layer` its layer in the folder that holds it.
 */
export interface SheetSummary {
  readonly id: string;
  readonly title: string;
  readonly parent: string | null;
  readonly files: number;
  readonly layer: number | null;
}

export interface SheetIndex {
  readonly project: string;
  readonly root: string;
  readonly top: string;
  /** The kind of a type that others implement, as the project's language names it: `protocol`, `trait`. */
  readonly interface: string;
  readonly sheets: readonly SheetSummary[];
}

export interface Collaborator {
  readonly name: string;
  readonly type: string;
  readonly parts: readonly string[];
}

export interface Member {
  readonly name: string;
  readonly line: number;
  readonly doc: string | null;
}

export interface PartDetail {
  readonly id: string;
  readonly title: string;
  readonly kind: PartKind;
  readonly role: Role;
  readonly path: string;
  readonly line: number | null;
  readonly doc: string | null;
  readonly kinds: readonly string[];
  readonly implements: readonly string[];
  readonly built_with: readonly Collaborator[];
  readonly held_by: readonly string[];
  readonly members: readonly Member[];
  readonly raises: readonly string[];
  readonly types: readonly string[];
}

export interface FunctionRef {
  readonly part: string;
  readonly method: string;
}

export type Status = 'same' | 'added' | 'removed' | 'changed';

export interface State {
  readonly id: string;
  readonly label: string;
  readonly subject: string;
  readonly date: string;
  readonly flows: boolean;
}

export interface StateList {
  readonly current: string;
  readonly states: readonly State[];
}

export interface PartChange {
  readonly status: Status;
  readonly methods: Readonly<Record<string, Status>>;
  readonly doc: boolean;
  readonly changes: number;
}

export interface SheetComparison {
  readonly base: string;
  readonly head: string;
  readonly sheet: Sheet;
  readonly parts: readonly PartChange[];
  readonly calls: readonly Status[];
  /** The sheet's modules whose own code changed where no part stands for the module, only its classes. */
  readonly loose?: readonly string[];
}

export interface SheetChanges {
  readonly id: string;
  readonly title: string;
  readonly parent: string | null;
  readonly status: Status;
  readonly changes: number;
}

export interface ComparisonIndex {
  readonly base: string;
  readonly head: string;
  readonly top: string;
  readonly sheets: readonly SheetChanges[];
}

/**
 * The calls a flow made from one function into one library function, which came back to that function: `caller` is
 * in the function table, `seconds` is null when no return was seen.
 */
export interface Detour {
  readonly caller: number;
  readonly library: string;
  readonly function: string;
  readonly count: number;
  readonly seconds: number | null;
  readonly returns: readonly string[];
  readonly raises: readonly string[];
}

export interface FlowPath {
  readonly test: string;
  readonly name: string;
  readonly outcome: string;
  readonly edges: readonly (readonly [number, number, number])[];
  readonly raises: readonly (readonly [number, string, boolean])[];
  readonly detours: readonly Detour[];
}

export interface SheetFlows {
  readonly functions: readonly FunctionRef[];
  readonly flows: readonly FlowPath[];
}

/** What a name that was searched for names. */
export type FoundKind = 'folder' | 'file' | 'class' | 'function';

/**
 * An element found by a part of its name. `id` is the element a sheet draws for it: the folder, the file, the class;
 * for a class of data its file, and for a function the class or file it belongs to. `name` is what was found, as the
 * code writes it: a file with its extension, a method with its class.
 */
export interface Match {
  readonly id: string;
  readonly name: string;
  readonly kind: FoundKind;
  readonly path: string;
}

/** What a search found: the nearest matches first, and how many there are in all. */
export interface Finding {
  readonly matches: readonly Match[];
  readonly total: number;
}

/**
 * A folder, a file that defines something, or a class, in the outline of the code. `key` names the node and `holder`
 * the node that holds it: a folder is held by the folder above it (the top one by none), a file by its folder and a
 * class by its file. `id` is the element a sheet draws for it: a folder's own sheet goes by it, and a class of data
 * is drawn by its file.
 */
export interface OutlineNode {
  readonly key: string;
  readonly holder: string | null;
  readonly name: string;
  readonly kind: 'folder' | 'file' | 'class';
  readonly id: string;
}

/** The code as a tree: every folder, then the files of each, then the classes of each file. */
export interface Outline {
  readonly nodes: readonly OutlineNode[];
}

/** Where named elements stand: the sheet of the nearest folder that holds them all, at a level that draws them. */
export interface Pointing {
  readonly sheet: string;
  readonly level: Level;
  readonly found: readonly { readonly name: string; readonly id: string }[];
}

/** Reads one of a map's answers, by its path below the map (`states/working/sheets`). */
export type Fetch = <T>(path: string) => Promise<T>;

/**
 * Why a map's request failed, as the hub tells it: `missing` (no scan yet), `unknown` (no such state, sheet or part),
 * `off` (schematic is not set up) or `failed`.
 */
export class MapError extends Error {
  readonly kind: string;

  constructor(message: string, kind: string) {
    super(message);
    this.kind = kind;
  }
}

/** The answers of one project's map, from the hub below `base` (`/api/projects/<id>/map/`). */
export function mapFetch(base: string): Fetch {
  return async <T>(path: string): Promise<T> => {
    const response = await fetch(`${base}${path}`);
    if (!response.ok) {
      const said = (await response.json().catch(() => ({}))) as { error?: string; kind?: string };
      throw new MapError(
        said.error ?? `${path} answered ${response.status}`,
        said.kind ?? 'failed',
      );
    }
    // schematic writes these shapes from its Pydantic models; this is the one place they enter untyped.
    const body: T = await response.json();
    return body;
  };
}

export interface Field {
  readonly name: string;
  readonly type: string;
}

export interface DataType {
  readonly id: string;
  readonly title: string;
  readonly kinds: readonly string[];
  readonly doc: string | null;
  readonly data: boolean;
  readonly fields: readonly Field[];
}

export interface Parameter {
  readonly name: string;
  readonly kind: string;
  readonly type: string;
  readonly types: readonly string[];
}

export interface Signature {
  readonly function: string;
  readonly parameters: readonly Parameter[];
  readonly returns: string;
  readonly return_types: readonly string[];
  readonly doc: string | null;
}

export interface CallData {
  readonly signatures: readonly Signature[];
  readonly types: readonly DataType[];
}
