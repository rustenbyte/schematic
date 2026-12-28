import { afterEach, describe, expect, it } from 'vitest';
import type { Mark, OverlaySelection } from '../../overlay/overlay';
import { briefMark, changeWords, imageIn, Markup, MARKS, markWhat, mergeChanges, numberFor, readTool, SCREENSHOT_BYTES, screenshotBase64 } from './marks';
import { readMark, readOverlayMessage } from './model';
import { stepped, parseNumber } from './scrub-field';
import { clear, toHex } from './properties';
import { pictureSize } from './capture';

afterEach(() => sessionStorage.clear());

const element = (selector: string, given: Partial<OverlaySelection> = {}): OverlaySelection => ({
  tag: 'button',
  id: null,
  classes: ['pay'],
  text: 'Pay now',
  selector,
  box: { x: 10, y: 20, width: 200, height: 40 },
  viewport: { width: 1280, height: 800 },
  styles: { display: 'block' },
  parent: { display: 'flex' },
  html: '<button class="pay">Pay now</button>',
  components: [],
  ...given,
});

const mark = (given: Partial<Mark> = {}): Mark => ({
  id: 'm1',
  n: 1,
  kind: 'element',
  note: 'full width',
  targets: [element('button.pay')],
  changes: { text: null, style: {}, move: null },
  anchor: 'button.pay',
  points: [200, 0],
  box: null,
  shape: null,
  path: '/cart',
  ...given,
});

describe('marks', () => {
  it('are read from the page checked: a mark that is none is dropped, the rest cut to size', () => {
    expect(readMark({ ...mark(), kind: 'blob' })).toBeNull();
    expect(readMark({ ...mark(), n: 0 })).toBeNull();
    const read = readMark({ ...mark(), note: 'x'.repeat(3000), points: Array(500).fill(1.6), shape: 'heart', extra: true });
    expect(read?.note.length).toBe(2000);
    expect(read?.points.length).toBe(200);
    expect(read?.points[0]).toBe(2);
    expect(read?.shape).toBeNull();
    expect(read && 'extra' in read).toBe(false);
    expect(readOverlayMessage({ source: 'schematic', kind: 'mark', mark: { kind: 'blob' } })).toBeNull();
    expect(readOverlayMessage({ source: 'schematic', kind: 'palette', swatches: [{ name: '--accent', value: '#06f' }, { name: 'url(x)', value: 'red' }] })).toEqual({
      source: 'schematic',
      kind: 'palette',
      swatches: [{ name: '--accent', value: '#06f' }],
    });
    expect(readTool('pen')).toBe('pen');
    expect(readTool('eraser')).toBeNull();
  });

  it('say what they are on, and what they change, in a designer’s words', () => {
    const changed = mark({ changes: { text: { before: 'Cart', after: 'Basket' }, style: { 'border-radius': { before: '4px', after: '12px' }, 'background-color': { before: '', after: 'var(--surface-2)' } }, move: { dx: 0, dy: -12, landing: 'before <ul.items>' } } });
    expect(markWhat(changed)).toBe('<button.pay> “Pay now”');
    expect(changeWords(changed)).toEqual(['Text “Cart” → “Basket”', 'Corner 4px → 12px', 'Fill none → var(--surface-2)', 'Moved 0, -12, before <ul.items>']);
    const rows = [element('li:nth-of-type(1)', { tag: 'li', classes: ['row'], text: 'a' }), element('li:nth-of-type(2)', { tag: 'li', classes: ['row'], text: 'b' })];
    expect(markWhat(mark({ kind: 'area', targets: rows }))).toBe('Area over <li.row> ×2');
    expect(markWhat(mark({ kind: 'draw', shape: 'circle' }))).toBe('Circled <button.pay> “Pay now”');
    expect(markWhat(mark({ kind: 'arrow', targets: [rows[0] as OverlaySelection, element('header', { tag: 'header', classes: [], text: '' })] }))).toBe('Arrow from <li.row> “a” to <header>');
    expect(briefMark(mark()).targets[0]).toMatchObject({ styles: {}, html: '' });
  });

  it('merge changes on a mark: each keeps what it was first, and a change back is none', () => {
    const was = { text: { before: 'Cart', after: 'Basket' }, style: { width: { before: '200px', after: '240px' } }, move: null };
    expect(mergeChanges(was, { text: null, style: { width: { before: '240px', after: '280px' } }, move: null }).style).toEqual({ width: { before: '200px', after: '280px' } });
    expect(mergeChanges(was, { text: null, style: { width: { before: '240px', after: '200px' } }, move: null }).style).toEqual({});
    expect(mergeChanges(was, { text: { before: 'Basket', after: 'Cart' }, style: {}, move: null }).text).toBeNull();
    expect(mergeChanges(was, { text: null, style: {}, move: { dx: 0, dy: 0, landing: null } }).move).toBeNull();
    expect(numberFor([mark({ n: 1 }), mark({ n: 4 })], 4)).toBe(5);
    expect(numberFor([mark({ n: 1 })], 3)).toBe(3);
  });
});

describe('Markup', () => {
  it('numbers the marks, changes them, and undoes and redoes as a whole', () => {
    const markup = new Markup();
    markup.load('c1');
    markup.add(mark());
    markup.add(mark({ id: 'm2', n: 1, note: 'second' }));
    expect(markup.drafts().map((one) => one.n)).toEqual([1, 2]);
    markup.note('m2', 'calmer');
    expect(markup.drafts()[1]?.note).toBe('calmer');
    markup.undo();
    expect(markup.drafts()[1]?.note).toBe('second');
    markup.redo();
    expect(markup.drafts()[1]?.note).toBe('calmer');
    markup.remove('m1');
    expect(markup.drafts().map((one) => one.id)).toEqual(['m2']);
    markup.undo();
    markup.undo();
    markup.undo();
    expect(markup.drafts().map((one) => one.id)).toEqual(['m1']);
    expect(markup.canRedo()).toBe(true);
  });

  it("keeps a scrub's changes as one step, on the picked element's own mark, from what it was drawn with", () => {
    const markup = new Markup();
    markup.load('c1');
    markup.picked.set([element('button.pay')]);
    markup.design.set({ 'border-radius': '4px', width: '200px' });
    for (const radius of ['5px', '6px', '9px']) markup.restyle('border-radius', radius, '/cart', 'border-radius');
    markup.settle();
    markup.restyle('width', '240px', '/cart');
    const [made] = markup.drafts();
    expect(markup.drafts().length).toBe(1);
    expect(made?.note).toBe('');
    expect(made?.changes.style).toEqual({ 'border-radius': { before: '4px', after: '9px' }, width: { before: '200px', after: '240px' } });
    expect(markup.pickedMark()?.id).toBe(made?.id);
    markup.undo();
    expect(markup.drafts()[0]?.changes.style).toEqual({ 'border-radius': { before: '4px', after: '9px' } });
    markup.undo();
    expect(markup.drafts()).toEqual([]);
    // A change back to where it was leaves a mark of nothing: it goes.
    markup.restyle('width', '240px', '/cart');
    markup.restyle('width', '200px', '/cart');
    expect(markup.drafts()).toEqual([]);
  });

  it('caps a message at twenty marks, and keeps them for the tab, each workflow its own', () => {
    const markup = new Markup();
    markup.load('c1');
    for (let index = 0; index < MARKS + 1; index++) markup.add(mark({ id: `m${index}`, n: index + 1 }));
    expect(markup.drafts().length).toBe(MARKS);
    expect(markup.fault()).toMatch(/send these first/);
    // Some sent, and the rest not (their workflow could not be reached): those stay to send, with the picture asked for.
    markup.camera.set(true);
    markup.markSent(markup.drafts().slice(0, 2));
    expect(markup.drafts().length).toBe(MARKS - 2);
    expect(markup.camera()).toBe(true);
    markup.markSent(markup.drafts());
    expect(markup.drafts()).toEqual([]);
    expect(markup.camera()).toBe(false);
    expect(markup.canUndo()).toBe(false);
    markup.add(mark({ id: 'n1', n: 3 }));
    // A number a sent mark has is not given again: Claude reads them by number.
    expect(markup.drafts()[0]?.n).toBe(MARKS + 1);

    const again = new Markup();
    again.load('c1');
    expect(again.drafts().map((one) => one.id)).toEqual(['n1']);
    expect(again.sent().length).toBe(MARKS - 2);
    again.load('c2');
    expect(again.drafts()).toEqual([]);
  });
});

describe('Properties', () => {
  it('scrub numbers in their unit, within their bounds; other values are typed', () => {
    expect(parseNumber('12px')).toEqual({ number: 12, unit: 'px' });
    expect(parseNumber('8px 16px')).toBeNull();
    expect(stepped('12px', 10, 0, 100, 'px')).toBe('22px');
    expect(stepped('4px', -10, 0, 100, 'px')).toBe('0px');
    expect(stepped('1.5', 0.25, 0, 10, '')).toBe('1.75');
    expect(stepped('', 3, 0, 100, 'px')).toBe('3px');
    expect(stepped('normal', 1, 0, 100, 'px')).toBeNull();
  });

  it('give the system colour picker a hex colour, and know a colour that is none', () => {
    expect(toHex('rgb(37, 99, 235)')).toBe('#2563eb');
    expect(toHex('rgba(0, 0, 0, 0.5)')).toBe('#000000');
    expect(toHex('#AbC')).toBe('#aabbcc');
    expect(toHex('var(--accent)')).toBeNull();
    expect(clear('rgba(0, 0, 0, 0)')).toBe(true);
    expect(clear('transparent')).toBe(true);
    expect(clear('rgb(0, 0, 0)')).toBe(false);
  });
});

describe('the picture', () => {
  it('is a CSS pixel for a pixel, but for a side longer than 1568', () => {
    expect(pictureSize(1280, 800)).toEqual({ width: 1280, height: 800 });
    expect(pictureSize(2000, 1000)).toEqual({ width: 1568, height: 784 });
  });
});

describe('a screenshot of the person’s own', () => {
  const png = (name = 'Screenshot.png', size = 4) => new File([new Uint8Array(size).fill(7)], name, { type: 'image/png' });

  it('is a PNG, JPEG or WebP up to 8 MB, kept until the marks are sent, cleared, or another workflow is in sight', async () => {
    const markup = new Markup();
    markup.load('c1');
    await markup.giveScreenshot(new File(['GIF89a'], 'a.gif', { type: 'image/gif' }));
    expect(markup.screenshot()).toBeNull();
    expect(markup.fault()).toMatch(/PNG, JPEG or WebP/);
    await markup.giveScreenshot(png('big.png', SCREENSHOT_BYTES + 1));
    expect(markup.fault()).toMatch(/over 8 MB/);

    await markup.giveScreenshot(png());
    expect(markup.fault()).toBe('');
    const shot = markup.screenshot();
    expect(shot?.name).toBe('Screenshot.png');
    expect(shot?.url.startsWith('data:image/png;base64,')).toBe(true);
    expect(screenshotBase64(shot!)).toBe(btoa('\x07\x07\x07\x07'));

    markup.add(mark());
    markup.clear();
    expect(markup.screenshot()).toBeNull();
    await markup.giveScreenshot(png());
    markup.markSent([mark()]);
    expect(markup.screenshot()).toBeNull();
    await markup.giveScreenshot(png());
    markup.load('c2');
    expect(markup.screenshot()).toBeNull();
  });

  it('is the first picture a paste or a drop brings, as a file or as an item', () => {
    const file = png();
    const text = { kind: 'string', type: 'text/plain', getAsFile: () => null };
    expect(imageIn(null)).toBeNull();
    expect(imageIn({ files: [new File(['x'], 'a.txt', { type: 'text/plain' }), file], items: [] } as unknown as DataTransfer)).toBe(file);
    expect(imageIn({ files: [], items: [text, { kind: 'file', type: 'image/png', getAsFile: () => file }] } as unknown as DataTransfer)).toBe(file);
    expect(imageIn({ files: [], items: [text] } as unknown as DataTransfer)).toBeNull();
  });
});
