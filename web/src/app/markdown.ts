import { ChangeDetectionStrategy, Component, computed, inject, input, ViewEncapsulation } from '@angular/core';
import { Marked, type Tokens } from 'marked';
import { GitHubLinks } from './github/links';

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Inline code up to this long is kept on one line. */
const SHORT_CODE = 32;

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
    // A short name stays whole on its line; a long one may break, and each piece keeps its box.
    codespan({ text }: Tokens.Codespan) {
      return `<code${text.length <= SHORT_CODE ? ' class="whole"' : ''}>${escape(text)}</code>`;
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

/**
 * Markdown, shown: Claude's, and GitHub's in an item. A link to a project's own issue, pull request or milestone opens
 * on its GitHub surface; with ⌘ or Ctrl, Shift or the middle button it opens on github.com, as every other link does.
 */
@Component({
  selector: 'app-markdown',
  // The HTML comes in through innerHTML, which emulated encapsulation can't reach: the rules are scoped by hand.
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'follow($event)' },
  template: `<div class="md" [innerHTML]="html()"></div>`,
  styles: `
    app-markdown { display: block; min-width: 0; }
    app-markdown .md { overflow-wrap: anywhere; }
    app-markdown .md > :first-child { margin-top: 0; }
    app-markdown .md > :last-child { margin-bottom: 0; }
    app-markdown .md p, app-markdown .md ul, app-markdown .md ol, app-markdown .md pre, app-markdown .md blockquote, app-markdown .md table { margin: 0 0 0.85em; }
    app-markdown .md ul, app-markdown .md ol { padding-left: 1.4em; }
    app-markdown .md li { padding-left: 0.2em; }
    app-markdown .md li + li { margin-top: 0.3em; }
    app-markdown .md li::marker { color: var(--faint); }
    app-markdown .md strong { font-weight: 600; color: var(--text-strong); }
    app-markdown .md h1, app-markdown .md h2, app-markdown .md h3, app-markdown .md h4 { margin: 1.4em 0 0.5em; line-height: 1.3; font-weight: 650; letter-spacing: -0.01em; color: var(--text-strong); }
    app-markdown .md h1 { font-size: 1.35em; } .md h2 { font-size: 1.18em; } .md h3 { font-size: 1.03em; } .md h4 { font-size: 1em; color: var(--muted); }
    app-markdown .md a { color: var(--accent); text-decoration: underline; text-decoration-color: var(--accent-line); text-underline-offset: 2px; }
    app-markdown .md a:hover { text-decoration-color: currentColor; }
    app-markdown .md code { background: var(--code-bg); border: 1px solid var(--border); padding: 0.08em 0.3em; border-radius: 5px; font-size: 0.86em; color: var(--text-strong); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    app-markdown .md code.whole { white-space: nowrap; }
    app-markdown .md pre { position: relative; background: var(--code-bg); border: 1px solid var(--border); padding: var(--s3) var(--s4); border-radius: var(--r); overflow-x: auto; line-height: 1.55; }
    app-markdown .md pre code { background: none; border: 0; padding: 0; font-size: var(--fs-sm); color: var(--text); }
    app-markdown .md blockquote { border-left: 3px solid var(--border-strong); margin-left: 0; padding: 0.1em 0 0.1em var(--s3); color: var(--muted); }
    app-markdown .md table { border-collapse: separate; border-spacing: 0; display: block; width: max-content; max-width: 100%; overflow-x: auto; font-size: 0.92em; border: 1px solid var(--border); border-radius: var(--r); }
    app-markdown .md th, app-markdown .md td { padding: 6px var(--s3); text-align: left; border-bottom: 1px solid var(--border); }
    app-markdown .md th + th, app-markdown .md td + td { border-left: 1px solid var(--border); }
    app-markdown .md tr:last-child td { border-bottom: 0; }
    app-markdown .md th { background: var(--surface-2); font-weight: 600; font-size: 0.95em; color: var(--text-strong); }
    app-markdown .md hr { border: 0; border-top: 1px solid var(--border); margin: 1.4em 0; }
  `,
})
export class Markdown {
  readonly text = input.required<string>();
  protected readonly html = computed(() => renderMarkdown(this.text()));
  private readonly github = inject(GitHubLinks);

  protected follow(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link instanceof HTMLAnchorElement && this.github.open(link.href)) event.preventDefault();
  }
}
