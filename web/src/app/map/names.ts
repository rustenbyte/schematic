export interface TestName {
  readonly name: string;
  readonly param: string;
}

/**
 * A test as a reader would say it. A test is named by its file, then `::`, then what it is called there: pytest
 * calls it `test_an_order_is_kept[tea]`, which reads as a sentence and what it is tried with; Playwright calls it
 * by its titles, as `orders › places an order`, which read as they are.
 */
export function readableTest(test: string): TestName {
  const name = test.split('::').pop() ?? test;
  const match = /^test_(.*?)(\[(.*)\])?$/.exec(name);
  if (match === null) {
    return { name, param: '' };
  }
  return {
    name: (match[1] ?? name).replace(/_/g, ' '),
    param: (match[3] ?? '').replace(/_/g, ' '),
  };
}

export interface TestFile {
  /** The file as the flows are grouped by it, without the folder every test is in. */
  readonly file: string;
  readonly folder: string;
  /** The name of the file without what marks it a file of tests: `test_`, `.py`, `.spec.ts`. */
  readonly stem: string;
}

export function testFile(test: string): TestFile {
  const file = (test.split('::')[0] ?? test).replace(/^tests\//, '');
  const slash = file.lastIndexOf('/');
  const stem = file
    .slice(slash + 1)
    .replace(/^test_/, '')
    .replace(/\.py$/, '')
    .replace(/\.(spec|test|e2e)\.[cm]?[jt]sx?$/, '');
  return { file, folder: file.slice(0, slash + 1), stem };
}

export function shortName(project: string, name: string): string {
  return name.startsWith(`${project}.`) ? name.slice(project.length + 1) : name;
}

export function relativePath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

/**
 * A qualified name inside a type, such as `cdtwee.cm.commits.Change` in `tuple[cdtwee.cm.commits.Change, ...]`. A
 * file of TypeScript may be named with a dash, as `orders.order-line.OrderLine` is in `order-line.ts`.
 */
export const QUALIFIED = /(?<![\w.-])(?:[A-Za-z_][\w-]*\.)+[A-Za-z_]\w*\b/g;

/** Whether the type a call returns is that it returns nothing: `None` in Python, `void` in TypeScript. */
export function isNothing(type: string): boolean {
  return type === 'None' || type === 'void' || type === 'undefined';
}

export function lastName(qualified: string): string {
  return qualified.slice(qualified.lastIndexOf('.') + 1);
}
