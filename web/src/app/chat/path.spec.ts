import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Api } from '../api';
import { PathLabel } from './path';
import { ToolRow } from './tool-row';

async function label(path: string, root = '') {
  const fixture = TestBed.createComponent(PathLabel);
  fixture.componentRef.setInput('path', path);
  fixture.componentRef.setInput('root', root);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  return {
    dir: element.querySelector('.dir')?.textContent ?? null,
    base: element.querySelector('.base')?.textContent ?? null,
    title: element.getAttribute('title'),
  };
}

describe('a path label', () => {
  it('shows a path in the project from there: its folder, then its name', async () => {
    expect(await label('/work/app/web/src/main.ts', '/work/app')).toEqual({
      dir: 'web/src/',
      base: 'main.ts',
      title: '/work/app/web/src/main.ts',
    });
  });

  it('has no folder for a file at the top of the project', async () => {
    expect(await label('/work/app/README.md', '/work/app')).toEqual({
      dir: null,
      base: 'README.md',
      title: '/work/app/README.md',
    });
  });

  it('keeps the whole path of a file outside the project', async () => {
    const outside = await label('/tmp/shots/home.png', '/work/app');
    expect([outside.dir, outside.base]).toEqual(['/tmp/shots/', 'home.png']);
  });

  it('is what a file tool shows in its row', async () => {
    TestBed.configureTestingModule({ imports: [ToolRow], providers: [{ provide: Api, useValue: {} }] });
    const fixture = TestBed.createComponent(ToolRow);
    fixture.componentRef.setInput('item', {
      kind: 'tool',
      key: 'tool:r',
      id: 'r',
      tool: 'Read',
      input: { file_path: '/work/app/web/src/main.ts' },
      agent: false,
    });
    fixture.componentRef.setInput('root', '/work/app');
    await fixture.whenStable();
    const path = (fixture.nativeElement as HTMLElement).querySelector('app-path');
    expect(path?.querySelector('.base')?.textContent).toBe('main.ts');
    expect(path?.getAttribute('title')).toBe('/work/app/web/src/main.ts');
  });
});
