import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Marked, type Tokens } from 'marked';

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * Claude's markdown. Raw HTML shows as text, and an image shows as a link, so a page never loads what Claude's output
 * points at by itself; Angular's sanitizer still runs over the result.
 */
const marked = new Marked({
  gfm: true,
  breaks: false,
  async: false,
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return escape(text);
    },
    image({ href, text }: Tokens.Image) {
      return `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(text || href)}</a>`;
    },
    link({ href, tokens }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens);
      return /^(https?:|mailto:)/i.test(href)
        ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
        : inner;
    },
  },
});

export function renderMarkdown(text: string): string {
  return marked.parse(text) as string;
}

@Component({
  selector: 'app-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="md" [innerHTML]="html()"></div>`,
  styles: `
    :host { display: block; min-width: 0; }
    .md { overflow-wrap: anywhere; }
    .md :first-child { margin-top: 0; }
    .md :last-child { margin-bottom: 0; }
    .md p, .md ul, .md ol, .md pre, .md blockquote, .md table { margin: 0 0 0.7em; }
    .md ul, .md ol { padding-left: 1.4em; }
    .md li + li { margin-top: 0.15em; }
    .md h1, .md h2, .md h3, .md h4 { margin: 1em 0 0.4em; line-height: 1.3; }
    .md h1 { font-size: 1.3em; } .md h2 { font-size: 1.15em; } .md h3, .md h4 { font-size: 1em; }
    .md code { background: var(--code-bg); padding: 0.1em 0.35em; border-radius: 5px; font-size: 0.88em; }
    .md pre { background: var(--code-bg); padding: 10px 12px; border-radius: 8px; overflow-x: auto; line-height: 1.45; }
    .md pre code { background: none; padding: 0; font-size: 12.5px; }
    .md blockquote { border-left: 3px solid var(--border); margin-left: 0; padding-left: 12px; color: var(--muted); }
    .md table { border-collapse: collapse; display: block; overflow-x: auto; font-size: 0.93em; }
    .md th, .md td { border: 1px solid var(--border); padding: 4px 8px; text-align: left; }
    .md hr { border: 0; border-top: 1px solid var(--border); margin: 1em 0; }
  `,
})
export class Markdown {
  readonly text = input.required<string>();
  protected readonly html = computed(() => renderMarkdown(this.text()));
}
