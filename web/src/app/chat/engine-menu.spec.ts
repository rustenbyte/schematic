import { describe, expect, it } from 'vitest';
import type { MenuItem } from '../context-menu';
import { engineMenu } from './engine-menu';

const fresh = { auto: true, model: null, effort: null, launched: false, parent: null };

function menu(chat: Parameters<typeof engineMenu>[0]) {
  const ran: string[] = [];
  const items = engineMenu(chat, (command) => ran.push(command)).filter((entry): entry is MenuItem => entry !== 'separator');
  return {
    labels: items.map((item) => item.label),
    ticked: items.filter((item) => item.checked).map((item) => item.label),
    pick: (label: string) => {
      items.find((item) => item.label === label)?.run();
      return ran.at(-1);
    },
  };
}

describe('engineMenu', () => {
  it('ticks auto alone while the first message is to choose', () => {
    expect(menu(fresh).ticked).toEqual(['Auto, by your first message']);
  });

  it('ticks what is set, the defaults where nothing is, a version by its family', () => {
    expect(menu({ ...fresh, auto: false }).ticked).toEqual(['Default model', 'Default effort']);
    expect(menu({ ...fresh, auto: false, model: 'opus', effort: 'xhigh' }).ticked).toEqual(['Opus', 'Extra high effort']);
    expect(menu({ ...fresh, auto: false, model: 'claude-sonnet-5-6' }).ticked).toEqual(['Sonnet', 'Default effort']);
  });

  it('offers auto until the first message was sent, and never in a side chat', () => {
    const auto = 'Auto, by your first message';
    expect(menu({ ...fresh, auto: false, model: 'haiku' }).labels).toContain(auto);
    expect(menu({ ...fresh, auto: false, launched: true }).labels).not.toContain(auto);
    expect(menu({ ...fresh, auto: false, parent: 'main' }).labels).not.toContain(auto);
  });

  it('sends the hub\u2019s own command for what is picked', () => {
    const { pick } = menu(fresh);
    expect(pick('Auto, by your first message')).toBe('/model auto');
    expect(pick('Default model')).toBe('/model default');
    expect(pick('Fable')).toBe('/model fable');
    expect(pick('Default effort')).toBe('/effort default');
    expect(pick('Extra high effort')).toBe('/effort xhigh');
  });
});
