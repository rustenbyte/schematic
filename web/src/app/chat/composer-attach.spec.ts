import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { Api, ApiError, type Attached } from '../api';
import { attachedKey } from '../drafts';
import { Layout } from '../layout';
import { Composer, type Outgoing } from './composer';

/** A file the hub keeps, as it answers for one attached. */
const kept = (name: string, image = false): Attached => ({ name: `20261217-101530-123-${name}`, size: 4, image: image ? { type: 'image/png', width: 2, height: 2 } : null });

async function mount(attach: (id: string, file: Blob, name: string) => Promise<Attached>) {
  TestBed.configureTestingModule({
    imports: [Composer],
    providers: [
      { provide: Api, useValue: { commands: async () => [], attach: vi.fn(attach), attachedUrl: (id: string, name: string) => `/api/chats/${id}/attached?name=${name}` } },
      { provide: Layout, useValue: { desktop: signal(true), wide: signal(true) } },
    ],
  });
  localStorage.clear();
  const fixture = TestBed.createComponent(Composer);
  fixture.componentRef.setInput('chatId', 'c');
  const sent: Outgoing[] = [];
  const failed: string[] = [];
  fixture.componentInstance.send.subscribe((message) => sent.push(message));
  fixture.componentInstance.failed.subscribe((message) => failed.push(message));
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const area = element.querySelector('textarea') as HTMLTextAreaElement;
  const enter = () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
  const type = (text: string) => {
    area.value = text;
    area.dispatchEvent(new Event('input'));
  };
  return { fixture, element, area, sent, failed, enter, type };
}

/** A paste as the browser makes it: its files, and the kinds of what is on the clipboard. */
function paste(files: File[], types = ['Files']): ClipboardEvent {
  const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: { files, types } });
  return event;
}

describe('Composer: files attached', () => {
  it('a screenshot pasted goes to the hub at once, shows small in the box, and goes with the message', async () => {
    let done: (value: Attached) => void = () => undefined;
    const { fixture, element, area, sent, enter, type } = await mount((_id, _file, name) => new Promise((resolve) => (done = () => resolve(kept(name, true)))));
    const pasted = paste([new File(['png!'], 'image.png', { type: 'image/png' })]);
    area.dispatchEvent(pasted);
    expect(pasted.defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(element.querySelector('.file .why')?.textContent).toBe('Uploading…');
    // On its way, the message waits for it.
    type('Why is this button grey?');
    enter();
    expect(sent).toEqual([]);
    expect((element.querySelector('button.send') as HTMLButtonElement).disabled).toBe(true);

    done(kept('image.png', true));
    await fixture.whenStable();
    expect(element.querySelector<HTMLImageElement>('.file.picture img')?.getAttribute('src')).toBe('/api/chats/c/attached?name=20261217-101530-123-image.png');
    // Kept for the chat beside its draft, until it is sent.
    expect(JSON.parse(localStorage.getItem(attachedKey('c')) ?? '[]')).toEqual([{ name: '20261217-101530-123-image.png', label: 'image.png', size: 4, image: true }]);
    enter();
    expect(sent).toEqual([{ text: 'Why is this button grey?', files: ['20261217-101530-123-image.png'] }]);
    await fixture.whenStable();
    expect(element.querySelector('.attached')).toBeNull();
    expect(localStorage.getItem(attachedKey('c'))).toBeNull();
  });

  it('a paste with text stays text, and files alone are a message', async () => {
    const { fixture, element, area, sent, enter } = await mount(async (_id, _file, name) => kept(name));
    // An office program puts a picture of what was copied beside its text.
    const words = paste([new File(['png!'], 'image.png', { type: 'image/png' })], ['text/plain', 'text/html', 'Files']);
    area.dispatchEvent(words);
    expect(words.defaultPrevented).toBe(false);
    area.dispatchEvent(paste([new File(['log'], 'build.log')]));
    await fixture.whenStable();
    expect(element.querySelector('.file .name')?.textContent).toBe('build.log');
    expect(element.querySelector('.file .why')?.textContent).toBe('4 B');
    expect((element.querySelector('button.send') as HTMLButtonElement).disabled).toBe(false);
    enter();
    expect(sent).toEqual([{ text: '', files: ['20261217-101530-123-build.log'] }]);
  });

  it('says what the hub refused, takes a file out by its ×, and keeps files away from a command', async () => {
    const { fixture, element, sent, failed, enter, type } = await mount(async (_id, _file, name) => {
      if (name === 'secret.bin') throw new ApiError('the file is too large: 25 MiB at most');
      return kept(name);
    });
    fixture.componentInstance.attach([new File(['x'], 'secret.bin'), new File(['y'], 'notes.txt'), new File([], 'empty.txt')]);
    await fixture.whenStable();
    const files = Array.from(element.querySelectorAll('.file'));
    expect(files.map((file) => file.querySelector('.why')?.textContent)).toEqual(['the file is too large: 25 MiB at most', '4 B', 'Empty']);
    expect(files[0]?.classList.contains('failed')).toBe(true);
    (files[0]?.querySelector('button.remove') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(element.querySelectorAll('.file').length).toBe(2);

    type('/compact');
    enter();
    expect(sent).toEqual([]);
    expect(failed).toEqual(['Files go with a message, not with a command.']);
  });

  it('takes ten files at most for one message', async () => {
    const { fixture, element, failed } = await mount(async (_id, _file, name) => kept(name));
    fixture.componentInstance.attach(Array.from({ length: 12 }, (_, index) => new File(['a'], `f${index}.txt`)));
    await fixture.whenStable();
    expect(element.querySelectorAll('.file').length).toBe(10);
    expect(failed).toEqual(['At most 10 files go with one message.']);
  });

  it('shows how many files a queued message names, beside its words', async () => {
    const { fixture, element } = await mount(async (_id, _file, name) => kept(name));
    fixture.componentRef.setInput('queue', ['look\n\nAttached: /d/shots/c/attached/20261217-101530-123-a.png\nAttached: C:\\d\\shots\\c\\attached\\20261217-101530-124-b.log']);
    await fixture.whenStable();
    expect(element.querySelector('.queued .grow')?.textContent).toBe('look');
    expect(element.querySelector('.queued .files-count')?.textContent?.trim()).toBe('2');
  });
});
