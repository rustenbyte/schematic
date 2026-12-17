import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api, type FileText, type Listing } from '../api';
import { ContextMenu } from '../context-menu';
import { firstChange } from '../diff';
import { Desktop } from './desktop';
import { highlight, languageOf } from './highlight';
import { ancestors, bytes, inProject, marked, recentFiles, rememberFile } from './paths';
import { splitLine } from './quick-open';
import { around, matchRuns, searchPattern } from './search';
import { FileTree } from './tree';
import { FileView, markedLabel, visibleLines } from './viewer';

describe('paths', () => {
  it('lists the folders that hold a file, outermost first', () => {
    expect(ancestors('src/app/api.ts')).toEqual(['src', 'src/app']);
    expect(ancestors('README.md')).toEqual([]);
  });

  it("turns Claude's absolute paths into the project's own, and refuses others", () => {
    expect(inProject('/work/repo/src/a.ts', '/work/repo')).toBe('src/a.ts');
    expect(inProject('/work/repo-other/a.ts', '/work/repo')).toBeNull();
    expect(inProject('/etc/hosts', '/work/repo')).toBeNull();
    expect(inProject('./src/a.ts', '/work/repo')).toBe('src/a.ts');
  });

  it('marks the matched letters as runs', () => {
    expect(marked('api.ts', new Set([8, 9, 10]), 8)).toEqual([
      { text: 'api', hit: true },
      { text: '.ts', hit: false },
    ]);
  });

  it('sizes files for people', () => {
    expect(bytes(512)).toBe('512 B');
    expect(bytes(2048)).toBe('2.0 KB');
    expect(bytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });

  it('remembers recent files, the latest first, once each', () => {
    localStorage.removeItem('ci.files.recent.p');
    rememberFile('p', 'a.ts');
    rememberFile('p', 'b.ts');
    rememberFile('p', 'a.ts');
    expect(recentFiles('p')).toEqual(['a.ts', 'b.ts']);
  });
});

describe('Go to file', () => {
  it('reads a line number after a colon', () => {
    expect(splitLine('src/api.ts:42')).toEqual({ query: 'src/api.ts', line: 42 });
    expect(splitLine(':7')).toEqual({ query: '', line: 7 });
    expect(splitLine('api')).toEqual({ query: 'api', line: null });
  });
});

describe('search', () => {
  it('marks every match in a line, as the hub searched for it', () => {
    const pattern = searchPattern('api', { regex: false, caseSensitive: false });
    expect(matchRuns('const API = api()', pattern)).toEqual([
      { text: 'const ', hit: false },
      { text: 'API', hit: true },
      { text: ' = ', hit: false },
      { text: 'api', hit: true },
      { text: '()', hit: false },
    ]);
    expect(searchPattern('a.b', { regex: false, caseSensitive: true })?.test('axb')).toBe(false);
    expect(searchPattern('(', { regex: true, caseSensitive: false })).toBeNull();
    expect(matchRuns('x', null)).toEqual([{ text: 'x', hit: false }]);
  });

  it('shows a long line from a little before its match, without its indent', () => {
    const pattern = searchPattern('needle', { regex: false, caseSensitive: false });
    expect(around('    short needle', pattern)).toBe('short needle');
    expect(around(`${'x'.repeat(60)} needle`, pattern)).toBe(`…${'x'.repeat(15)} needle`);
  });
});

describe('firstChange', () => {
  it('finds the first line a patch changes, past its context', () => {
    expect(firstChange([{ oldStart: 10, oldLines: 4, newStart: 10, newLines: 4, lines: [' a', ' b', '-c', '+d'] }])).toBe(12);
    expect(firstChange([])).toBeNull();
  });
});

describe('highlight', () => {
  it('knows languages by extension and by name', () => {
    expect(languageOf('src/app.component.ts')).toBe('typescript');
    expect(languageOf('Dockerfile')).toBe('dockerfile');
    expect(languageOf('.env.local')).toBe('ini');
    expect(languageOf('LICENSE')).toBeNull();
  });

  it('escapes what it colours, so a file never adds markup', async () => {
    const html = await highlight('const x = "<img src=x onerror=alert(1)>";', 'typescript');
    expect(html).toContain('hljs-keyword');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(await highlight('plain', null)).toBeNull();
  });
});

function fakeApi(listings: Record<string, Listing>, files: Record<string, FileText> = {}) {
  const opened: { path: string; reveal: boolean }[] = [];
  return {
    opened,
    openFile: async (_project: string, path: string, reveal: boolean) => {
      opened.push({ path, reveal });
      return { way: reveal ? 'reveal' : 'open' };
    },
    tree: async (_project: string, path: string) => {
      const listing = listings[path];
      if (listing === undefined) throw new Error(`${path} is not there`);
      return listing;
    },
    file: async (_project: string, path: string) => files[path],
    rawUrl: (_project: string, path: string) => `/raw/${path}`,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('FileTree', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView ??= () => undefined; // jsdom has none
  });

  async function mount(selected: string | null = null, at: string | null = null) {
    const api = fakeApi({
      '': { path: '', entries: [{ name: 'src', kind: 'dir' }, { name: 'dist', kind: 'dir', ignored: true }, { name: 'README.md', kind: 'file' }] },
      src: { path: 'src', entries: [{ name: 'main.ts', kind: 'file' }] },
    });
    TestBed.configureTestingModule({ imports: [FileTree], providers: [{ provide: Api, useValue: api }] });
    const fixture = TestBed.createComponent(FileTree);
    fixture.componentRef.setInput('projectId', 'p');
    fixture.componentRef.setInput('selected', selected);
    fixture.componentRef.setInput('at', at);
    const opened: string[] = [];
    fixture.componentInstance.open.subscribe((path) => opened.push(path));
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const names = () => [...element.querySelectorAll('[role=treeitem]')].map((row) => row.textContent?.trim());
    const press = async (key: string) => {
      const target = element.querySelector('[role=treeitem][tabindex="0"]') as HTMLElement;
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await fixture.whenStable();
      await settle();
      await fixture.whenStable();
    };
    /** The menu a row opens from the keyboard (Shift+F10), by its items' labels. */
    const menuOf = async (path: string) => {
      await fixture.whenStable();
      const row = element.querySelector(`[data-path="${path}"]`) as HTMLElement;
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
      await fixture.whenStable();
      const menu = TestBed.inject(ContextMenu);
      const items = (menu.shown()?.items ?? []).flatMap((item) => (item === 'separator' ? [] : [item]));
      menu.close();
      return items;
    };
    return { element, names, press, opened, menuOf, api };
  }

  it('lists folders first, opens them with the arrow keys, and opens a file with Enter', async () => {
    const { element, names, press, opened } = await mount();
    expect(names()).toEqual(['src', 'dist', 'README.md']);
    expect(element.querySelector('[data-path="dist"]')?.classList).toContain('ignored');
    await press('ArrowRight');
    expect(names()).toEqual(['src', 'main.ts', 'dist', 'README.md']);
    await press('ArrowDown');
    await press('Enter');
    expect(opened).toEqual(['src/main.ts']);
    await press('ArrowLeft');
    await press('ArrowLeft');
    expect(names()).toEqual(['src', 'dist', 'README.md']);
  });

  it('on the hub\'s machine, a row\'s menu opens a file in its default app or shows it in Finder; a folder is only shown', async () => {
    const { menuOf, api } = await mount('src/main.ts');
    expect(await menuOf('src/main.ts')).toEqual([]);
    TestBed.inject(Desktop).manager.set('Finder');
    const file = await menuOf('src/main.ts');
    expect(file.map((item) => item.label)).toEqual(['Open in default app', 'Show in Finder']);
    const folder = await menuOf('src');
    expect(folder.map((item) => item.label)).toEqual(['Show in Finder']);
    file[0]!.run();
    folder[0]!.run();
    expect(api.opened).toEqual([
      { path: 'src/main.ts', reveal: false },
      { path: 'src', reveal: true },
    ]);
  });

  it('offers no menu for a branch read at a commit: the folder holds another', async () => {
    const { menuOf } = await mount(null, 'abc123');
    TestBed.inject(Desktop).manager.set('Explorer');
    expect(await menuOf('README.md')).toEqual([]);
  });

  it('opens the folders of the open file, and marks it', async () => {
    const { element, names } = await mount('src/main.ts');
    expect(names()).toEqual(['src', 'main.ts', 'dist', 'README.md']);
    const row = element.querySelector('[data-path="src/main.ts"]');
    expect(row?.getAttribute('aria-selected')).toBe('true');
    expect(row?.getAttribute('tabindex')).toBe('0');
  });
});

describe('FileView', () => {
  async function mount(file: FileText, line: number | null = null, end: number | null = null, manager: 'Finder' | 'Explorer' | null = null) {
    const api = fakeApi({}, { [file.path]: file });
    TestBed.configureTestingModule({ imports: [FileView], providers: [{ provide: Api, useValue: api }] });
    TestBed.inject(Desktop).manager.set(manager);
    const fixture = TestBed.createComponent(FileView);
    fixture.componentRef.setInput('projectId', 'p');
    fixture.componentRef.setInput('path', file.path);
    fixture.componentRef.setInput('line', line);
    fixture.componentRef.setInput('end', end);
    for (let i = 0; i < 4; i++) {
      await fixture.whenStable();
      await settle();
    }
    opened = api.opened;
    return fixture.nativeElement as HTMLElement;
  }
  let opened: { path: string; reveal: boolean }[] = [];

  it('offers to open the file in its default app and show it in Explorer only on the hub\'s machine', async () => {
    const file: FileText = { path: 'src/a.ts', size: 3, modifiedAt: 1, kind: 'text', text: 'a\n' };
    expect((await mount(file)).querySelector('[aria-label="Open in default app"]')).toBeNull();
    TestBed.resetTestingModule();
    const element = await mount(file, null, null, 'Explorer');
    (element.querySelector('[aria-label="Open in default app"]') as HTMLButtonElement).click();
    (element.querySelector('[aria-label="Show in Explorer"]') as HTMLButtonElement).click();
    await settle();
    expect(opened).toEqual([
      { path: 'src/a.ts', reveal: false },
      { path: 'src/a.ts', reveal: true },
    ]);
  });

  it('shows the text with its line numbers, coloured and escaped', async () => {
    const element = await mount({ path: 'src/a.ts', size: 40, modifiedAt: 1, kind: 'text', text: 'const a = "<b>";\nexport { a };\n' }, 2);
    expect(element.querySelector('.gutter')?.textContent).toBe('1\n2');
    expect(element.querySelector('.text code')?.textContent).toBe('const a = "<b>";\nexport { a };\n');
    expect(element.querySelector('.text b')).toBeNull();
    expect(element.querySelector('.hljs-keyword')).not.toBeNull();
    expect(element.querySelector('.mark')).not.toBeNull();
    expect(element.querySelector('.facts .at')?.textContent).toContain('Line 2');
    expect([...element.querySelectorAll('.crumb')].map((crumb) => crumb.textContent)).toEqual(['src']);
  });

  it('marks the lines Claude showed, from the first to the last', async () => {
    const text = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    const element = await mount({ path: 'src/a.ts', size: 90, modifiedAt: 1, kind: 'text', text }, 3, 7);
    expect(element.querySelector('.facts .at')?.textContent).toContain('Lines 3–7');
    expect((element.querySelector('.mark') as HTMLElement).style.height).toBe('100px');
  });

  it('says a binary file has nothing to read, and shows an image', async () => {
    expect((await mount({ path: 'x.bin', size: 2048, modifiedAt: 1, kind: 'binary' })).textContent).toContain('A binary file');
    TestBed.resetTestingModule();
    expect((await mount({ path: 'logo.png', size: 10, modifiedAt: 1, kind: 'image' })).querySelector('img')?.getAttribute('src')).toBe('/raw/logo.png');
  });
});

describe('the lines of a file', () => {
  it('in sight: the first and the last, partly shown, within the file', () => {
    // 20px a line, 12px above the first.
    expect(visibleLines(0, 400, 100)).toEqual([1, 20]);
    expect(visibleLines(212, 400, 100)).toEqual([11, 30]);
    expect(visibleLines(1900, 400, 100)).toEqual([95, 100]);
    expect(visibleLines(0, 400, 5)).toEqual([1, 5]);
    expect(visibleLines(0, 0, 5)).toBeNull();
    expect(visibleLines(0, 400, 0)).toBeNull();
  });

  it('marked: one line, or a range', () => {
    expect(markedLabel(7, null)).toBe('Line 7');
    expect(markedLabel(7, 7)).toBe('Line 7');
    expect(markedLabel(7, 12)).toBe('Lines 7–12');
  });
});
