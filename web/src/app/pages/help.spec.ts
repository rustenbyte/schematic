import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Layout } from '../layout';
import { HelpPage, SECTIONS, SHORTCUTS } from './help';

async function open(url: string) {
  TestBed.configureTestingModule({
    providers: [provideRouter([{ path: 'help', component: HelpPage }]), { provide: Layout, useValue: { wide: signal(true), desktop: signal(true), folded: signal(false) } }],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url, HelpPage);
  return harness.routeNativeElement as HTMLElement;
}

afterEach(() => {
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe('the help', () => {
  it('has a section for each entry of its contents, each linked there', async () => {
    const element = await open('/help');
    const ids = Array.from(element.querySelectorAll('section[id]')).map((section) => section.id);
    expect(ids).toEqual(SECTIONS.map((section) => section.id));
    const links = Array.from(element.querySelectorAll<HTMLAnchorElement>('nav.contents a'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual(SECTIONS.map((section) => `/help#${section.id}`));
  });

  it('lists every shortcut, its keys as keys', async () => {
    const element = await open('/help');
    const rows = element.querySelectorAll('#keys table.keys tr');
    expect(rows.length).toBe(SHORTCUTS.reduce((count, group) => count + group.rows.length, 0));
    expect(element.querySelector('#keys th kbd')?.textContent).toBe('⌘K');
  });

  it('opens at the section its address names, as ? opens it at the keys', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this.id);
    });
    const element = await open('/help#keys');
    await vi.waitFor(() => expect(scrolled).toContain('keys'));
    expect(element.querySelector('nav.contents a.current')?.textContent?.trim()).toBe('Keyboard shortcuts');
  });
});
