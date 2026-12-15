import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('keeps a short name in inline code whole on its line', () => {
    expect(renderMarkdown('See `chat-model.ts` here')).toContain('<code class="whole">chat-model.ts</code>');
  });

  it('lets long inline code break', () => {
    const long = 'web/src/app/chat/question-card.spec.ts';
    expect(renderMarkdown(`At \`${long}\``)).toContain(`<code>${long}</code>`);
  });

  it('shows HTML in inline code as text', () => {
    const html = renderMarkdown('Try `<img src=x onerror=alert(1)>` and `a && b`');
    expect(html).not.toContain('<img');
    expect(html).toContain('&#60;img src=x onerror=alert(1)&#62;');
    expect(html).toContain('a &#38;&#38; b');
  });
});
