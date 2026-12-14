import { describe, expect, it } from 'vitest';
import type { ChatEvent } from './api';
import { ChatModel, toolSummary } from './chat-model';

let seq = 0;
const event = (type: string, data: Record<string, unknown>): ChatEvent => ({ seq: ++seq, chatId: 'c', at: 0, type, data });

describe('ChatModel', () => {
  it('streams text, then takes the whole block in its place', () => {
    const model = new ChatModel();
    model.apply([event('prompt', { text: 'hi', origin: { kind: 'composer' } }), event('turn.start', { turnId: 't' })]);
    model.stream({ chatId: 'c', turnId: 't', step: 0, index: 0, text: 'Hel' });
    let items = model.stream({ chatId: 'c', turnId: 't', step: 0, index: 0, text: 'lo' });
    expect(items.at(-1)).toMatchObject({ kind: 'text', text: 'Hello', streaming: true });
    items = model.apply([event('text', { turnId: 't', step: 0, index: 0, text: 'Hello!' })]);
    expect(items.filter((item) => item.kind === 'text')).toEqual([{ kind: 'text', key: 't:0:0', text: 'Hello!', streaming: false, agent: false }]);
    // a late delta does not change a block that is whole
    items = model.stream({ chatId: 'c', turnId: 't', step: 0, index: 0, text: 'x' });
    expect(items.filter((item) => item.kind === 'text')[0]).toMatchObject({ text: 'Hello!' });
  });

  it('joins a tool result to its call, and a permission answer to its request', () => {
    const model = new ChatModel();
    const items = model.apply([
      event('tool', { id: 'u1', tool: 'Write', input: { file_path: '/p/a.txt', content: 'x' } }),
      event('permission.ask', { askId: 'k', tool: 'Write', input: {}, canAlways: true }),
      event('permission.answer', { askId: 'k', allow: true, always: false }),
      event('tool.result', { id: 'u1', tool: 'Write', ok: true, text: 'done', filePath: '/p/a.txt', kind: 'create', patch: [] }),
    ]);
    expect(items[0]).toMatchObject({ kind: 'tool', result: { ok: true, kind: 'create' } });
    expect(items[1]).toMatchObject({ kind: 'ask', state: 'allowed' });
  });

  it('marks a request the terminal answered as closed, and ignores events it already has', () => {
    const model = new ChatModel();
    const ask = event('permission.ask', { askId: 'k', tool: 'Bash', input: {} });
    model.apply([ask, event('permission.closed', { askId: 'k' })]);
    const items = model.apply([ask]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ state: 'closed' });
  });

  it('ends a turn, ending text that was still streaming', () => {
    const model = new ChatModel();
    model.stream({ chatId: 'c', turnId: 't', step: 0, index: 0, text: 'cut' });
    const items = model.apply([event('turn.end', { turnId: 't', reason: 'aborted', durationMs: 10, usage: { output_tokens: 3 } })]);
    expect(items[0]).toMatchObject({ kind: 'text', streaming: false });
    expect(items[1]).toMatchObject({ kind: 'end', reason: 'aborted', outputTokens: 3 });
  });
});

describe('toolSummary', () => {
  it('names the file relative to the project and the command as typed', () => {
    expect(toolSummary('Edit', { file_path: '/p/src/a.ts' }, '/p')).toBe('src/a.ts');
    expect(toolSummary('Bash', { command: 'npm test' }, '/p')).toBe('npm test');
  });
});
