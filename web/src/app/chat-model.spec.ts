import { describe, expect, it } from 'vitest';
import type { ChatEvent } from './api';
import { branchAt, ChatModel, isShow, quiet, summarize, toolSummary, type Entry, type Item } from './chat-model';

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

  it('marks a message the person spoke in voice mode', () => {
    const items = new ChatModel().apply([event('prompt', { text: 'getypt', origin: { kind: 'composer' } }), event('prompt', { text: 'gezegd', origin: { kind: 'composer' }, spoken: true })]);
    expect(items.map((item) => item.kind === 'prompt' && item.spoken)).toEqual([false, true]);
  });

  it('shows the files a message names as attached under its words, not as lines of it', () => {
    const [item] = new ChatModel().apply([event('prompt', { text: 'Why grey?\n\nAttached: /d/shots/c/attached/20261217-101530-123-shot.png', origin: { kind: 'composer' } })]);
    expect(item?.kind === 'prompt' && { text: item.text, files: item.files }).toEqual({ text: 'Why grey?', files: [{ name: '20261217-101530-123-shot.png', label: 'shot.png', image: true }] });
  });

  it('marks the turns a side chat can branch off, those it did, and what was moved out', () => {
    const model = new ChatModel();
    model.apply([event('prompt', { text: 'a', origin: { kind: 'composer' } }), event('turn.end', { turnId: 't0', reason: 'end_turn' })]);
    const first = event('turn.end', { turnId: 't1', reason: 'end_turn', row: 'r1' });
    const items = model.apply([first, event('side', { side: 's1', turn: first.seq, how: 'branched' }), event('side', { side: 's2', turn: first.seq, how: 'moved', turns: 3 })]);
    expect(items.flatMap((item) => (item.kind === 'end' ? [{ holds: item.holds, sides: item.sides }] : []))).toEqual([
      { holds: true, sides: [] },
      { holds: true, sides: [{ id: 's1', how: 'branched', turns: 0 }, { id: 's2', how: 'moved', turns: 3 }] },
    ]);
    // Summarized, Claude has none of it as it was.
    const after = model.apply([event('compacted', {}), event('turn.end', { turnId: 't2', reason: 'end_turn', row: 'r2' })]);
    expect(after.filter((item) => item.kind === 'cleared')).toMatchObject([{ summary: true }]);
    expect(after.flatMap((item) => (item.kind === 'end' ? [item.holds] : []))).toEqual([false, false, true]);
  });

  it('knows where a side chat branches off for what is pointed at: before a message, after an answer', () => {
    const says = (text: string) => event('prompt', { text, origin: { kind: 'composer' } });
    const answers = (id: string) => [event('text', { turnId: id, step: 0, index: 0, text: id }), event('turn.end', { turnId: id, reason: 'end_turn' })];
    const model = new ChatModel();
    const items = model.apply([says('one'), ...answers('t1'), says('two'), says('sent meanwhile'), ...answers('t2'), says('three'), event('text', { turnId: 't3', step: 0, index: 0, text: 'at it' })]);
    const [one, first, end1, two, meanwhile, second, end2, three, running] = items.map((item) => item.key) as [string, string, string, string, string, string, string, string, string];
    const at = (key: string) => {
      const found = branchAt(items, key);
      return found && [found.end.key, found.before];
    };
    expect([one, first, end1].map(at)).toEqual([[end1, false], [end1, false], [end1, false]]);
    expect([two, meanwhile, second].map(at)).toEqual([[end1, true], [end2, false], [end2, false]]);
    expect([three, running, 'nothing'].map(at)).toEqual([[end2, true], null, null]);
    const summarized = model.apply([event('compacted', {})]);
    expect([one, first, two, three].map((key) => branchAt(summarized, key))).toEqual([null, null, null, null]);
  });

  it('shows a longer message as the person wrote it, not as Claude Code marks a paste', () => {
    const pasted = '\n\n<pasted_content id="a952">\nConclusion of the side chat “A” (s1):\n\nWe take it.\n</pasted_content id="a952">\n';
    const [item, other] = new ChatModel().apply([event('prompt', { text: pasted, origin: { kind: 'composer' } }), event('prompt', { text: 'Look: <pasted_content id="1">', origin: { kind: 'composer' } })]);
    expect(item?.kind === 'prompt' && [item.text, item.conclusion?.text]).toEqual(['', 'We take it.']);
    expect(other).toMatchObject({ text: 'Look: <pasted_content id="1">' });
  });

  it('leaves out Claude Code telling Claude that a background task ended: the person never said it', () => {
    const items = new ChatModel().apply([
      event('prompt', { text: 'install the dependencies', origin: { kind: 'composer' } }),
      event('turn.end', { turnId: 't1', reason: 'end_turn' }),
      event('prompt', { text: '<task-notification>\n<status>completed</status>\n</task-notification>', origin: { kind: 'task-notification' } }),
      event('text', { turnId: 't2', step: 0, index: 0, text: 'Installed.' }),
      event('prompt', { text: '<agent-message from="a1">report</agent-message>', origin: { kind: 'peer' } }),
    ]);
    expect(items.map((item) => (item.kind === 'prompt' ? `${item.origin}: ${item.text}` : item.kind))).toEqual([
      'composer: install the dependencies',
      'end',
      'text',
      'peer: <agent-message from="a1">report</agent-message>',
    ]);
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

  it('tells a request nobody answered from one the terminal answered: Claude stopped, or the app restarted', () => {
    const model = new ChatModel();
    const items = model.apply([
      event('permission.ask', { askId: 'a', tool: 'Bash', input: {} }),
      event('permission.ask', { askId: 'b', tool: 'Bash', input: {} }),
      event('permission.closed', { askId: 'a', reason: 'ended' }),
      event('permission.closed', { askId: 'b', reason: 'restart' }),
    ]);
    expect(items.map((item) => (item.kind === 'ask' ? item.state : item.kind))).toEqual(['ended', 'left']);
  });

  it('shows Claude’s questions once: the call, the chat’s request it names, and what was answered', () => {
    const model = new ChatModel();
    const input = {
      questions: [
        { question: 'Which database?', header: 'Database', options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres' }], multiSelect: false },
        { question: 'How many workers?', header: 'Workers', kind: 'number', min: 1, max: 8, options: [], multiSelect: false },
      ],
    };
    let items = model.apply([
      event('tool', { id: 'q1', tool: 'AskUserQuestion', input }),
      event('permission.ask', { askId: 'k', tool: 'AskUserQuestion', input, canAlways: false, toolUseId: 'q1' }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'question', id: 'q1', askId: 'k', ask: 'open', done: false });
    const question = items[0] as Extract<Item, { kind: 'question' }>;
    expect(question.questions[0]).toMatchObject({ header: 'Database', free: null, options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: '' }] });
    expect(question.questions[1]).toMatchObject({ free: 'number', options: [], min: 1, max: 8 });
    items = model.apply([event('permission.answer', { askId: 'k', allow: true, always: false, answers: ['SQLite', '4'] })]);
    expect(items[0]).toMatchObject({ ask: 'allowed', answers: ['SQLite', '4'], done: false });
    items = model.apply([event('tool.result', { id: 'q1', tool: 'AskUserQuestion', ok: true, text: 'answered', answers: ['SQLite', '4'] })]);
    expect(items[0]).toMatchObject({ done: true, failed: false, text: 'answered' });
  });

  it('joins a request that names no call to the question still waiting, and takes answers given in the terminal', () => {
    const model = new ChatModel();
    const input = { questions: [{ question: 'Go?', header: 'Go', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }] };
    const items = model.apply([
      event('tool', { id: 'q1', tool: 'AskUserQuestion', input }),
      event('permission.ask', { askId: 'k', tool: 'AskUserQuestion', input, canAlways: false }),
      event('permission.closed', { askId: 'k' }),
      event('tool.result', { id: 'q1', tool: 'AskUserQuestion', ok: true, text: 'answered', answers: ['No'] }),
    ]);
    expect(items).toEqual([expect.objectContaining({ kind: 'question', askId: 'k', ask: 'closed', answers: ['No'], done: true })]);
  });

  it('shows a request for questions whose call is not loaded on its own, and a declined one as such', () => {
    const model = new ChatModel();
    const input = { questions: [{ question: 'Go?', header: 'Go', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }] };
    const items = model.apply([
      event('permission.ask', { askId: 'k', tool: 'AskUserQuestion', input, canAlways: false, toolUseId: 'gone' }),
      event('permission.answer', { askId: 'k', allow: false, always: false }),
    ]);
    expect(items).toEqual([expect.objectContaining({ kind: 'question', key: 'ask:k', askId: 'k', ask: 'denied' })]);
  });

  it('makes Claude’s plan a plan card, whole from its request, with what it showed on the map while planning', () => {
    const model = new ChatModel();
    const plan = '# Plans on the map\n\nThe whole plan.';
    let items = model.apply([
      event('tool', { id: 's1', tool: 'mcp__hub-link__map_show', input: { parts: ['hub'] } }),
      event('tool.result', { id: 's1', tool: 'mcp__hub-link__map_show', ok: true, text: 'Shown', show: { sheet: 'hub' } }),
      event('tool', { id: 'b1', tool: 'Bash', input: { command: 'ls' } }),
      event('tool', { id: 'p1', tool: 'ExitPlanMode', input: { plan: '# Plans on the map… (cut)' } }),
      event('permission.ask', { askId: 'k', tool: 'ExitPlanMode', input: { plan }, canAlways: false, toolUseId: 'p1' }),
    ]);
    const card = items.at(-1);
    expect(card).toMatchObject({ kind: 'plan', key: 'tool:p1', id: 'p1', askId: 'k', ask: 'open', plan, done: false });
    expect(card?.kind === 'plan' && card.steps.map((step) => step.id)).toEqual(['s1']);
    items = model.apply([
      event('permission.answer', { askId: 'k', allow: false, always: false, message: 'Walk it on the map.' }),
      event('tool.result', { id: 'p1', tool: 'ExitPlanMode', ok: false, text: 'The person wants to keep planning' }),
    ]);
    expect(items.at(-1)).toMatchObject({ kind: 'plan', ask: 'denied', note: 'Walk it on the map.', done: true, failed: true });
  });

  it('starts each plan’s walk after the plan before it, and keeps a plan the terminal approved', () => {
    const model = new ChatModel();
    const items = model.apply([
      event('tool', { id: 's1', tool: 'mcp__hub-link__map_show', input: {} }),
      event('tool.result', { id: 's1', tool: 'mcp__hub-link__map_show', ok: true, text: 'Shown' }),
      event('tool', { id: 'p1', tool: 'ExitPlanMode', input: { plan: 'First' } }),
      event('tool.result', { id: 'p1', tool: 'ExitPlanMode', ok: true, text: 'User has approved your plan.' }),
      event('tool', { id: 's2', tool: 'mcp__hub-link__map_show', input: {} }),
      event('tool.result', { id: 's2', tool: 'mcp__hub-link__map_show', ok: true, text: 'Shown' }),
      event('tool', { id: 's3', tool: 'mcp__hub-link__map_show', input: {} }),
      event('tool.result', { id: 's3', tool: 'mcp__hub-link__map_show', ok: false, text: 'Not on the map' }),
      event('tool', { id: 'p2', tool: 'ExitPlanMode', input: { plan: 'Second' } }),
    ]);
    const plans = items.filter((item) => item.kind === 'plan');
    expect(plans.map((plan) => plan.steps.map((step) => step.id))).toEqual([['s1'], ['s2']]);
    expect(plans[0]).toMatchObject({ askId: null, ask: null, done: true, failed: false });
  });

  it('shows a plan request with no call in sight on its own card, and closes it when the terminal answers', () => {
    const model = new ChatModel();
    const items = model.apply([
      event('permission.ask', { askId: 'k', tool: 'ExitPlanMode', input: { plan: '# Plan' }, canAlways: false, toolUseId: 'gone' }),
      event('permission.closed', { askId: 'k' }),
    ]);
    expect(items).toEqual([expect.objectContaining({ kind: 'plan', key: 'ask:k', askId: 'k', ask: 'closed', plan: '# Plan' })]);
  });

  it('makes work Claude presented a card in the place of its call, with what it showed since the person last wrote', () => {
    const model = new ChatModel();
    const shown = (id: string, tool: string) => [
      event('tool', { id, tool: `mcp__hub-link__${tool}`, input: {} }),
      event('tool.result', { id, ok: true, text: 'Shown', show: { chatId: 'c' } }),
    ];
    const ready = { workId: 'w1', toolUseId: 'u9', title: 'Passkeys', summary: 'Adds **passkeys**.', branch: 'chat/passkeys', into: 'main', base: 'b'.repeat(40), head: 'h'.repeat(40), pull: { number: 7, url: 'https://github.com/acme/shop/pull/7', title: 'Passkeys' }, commits: [{ sha: 'h'.repeat(40), subject: 'Add passkeys' }], files: [{ path: 'src/a.ts', status: 'modified', added: 3, removed: 1 }], more: { commits: 0, files: 2 } };
    let items = model.apply([
      ...shown('u1', 'files_show'),
      event('prompt', { text: 'Make it so', origin: { kind: 'composer' } }),
      ...shown('u2', 'app_show'),
      event('tool', { id: 'u3', tool: 'Bash', input: { command: 'gh pr create' } }),
      ...shown('u4', 'files_show'),
      event('tool', { id: 'u9', tool: 'mcp__hub-link__work_ready', input: { title: 'Passkeys', summary: 'Adds **passkeys**.' } }),
      event('work.ready', ready),
      event('tool.result', { id: 'u9', ok: true, text: 'Put to the person.' }),
    ]);
    const work = items.at(-1);
    expect(work).toMatchObject({ kind: 'work', key: 'work:w1', toolId: 'u9', title: 'Passkeys', state: 'open', map: null, more: { commits: 0, files: 2 } });
    expect(work?.kind === 'work' && work.steps.map((step) => step.id)).toEqual(['u2', 'u4']);
    expect(items.some((item) => item.key === 'tool:u9')).toBe(false);

    items = model.apply([event('work.map', { workId: 'w1', base: 'b', head: 'h', top: 'shop', focus: 'shop.cart', sheets: [] })]);
    expect(items.at(-1)).toMatchObject({ map: { focus: 'shop.cart' } });
    items = model.apply([event('work.failed', { workId: 'w1', error: 'GitHub did not merge it: checks' })]);
    expect(items.at(-1)).toMatchObject({ state: 'open', error: 'GitHub did not merge it: checks' });
    items = model.apply([event('work.accepted', { workId: 'w1', merged: 'm'.repeat(40), deleted: true, checkout: { updated: false, reason: 'it is on experiment, not main' } })]);
    expect(items.at(-1)).toMatchObject({ state: 'accepted', merged: 'm'.repeat(40), deleted: true, error: '', checkout: { updated: false }, live: null });
    // schematic's own work goes live: each step is the card's latest.
    items = model.apply([event('work.live', { workId: 'w1', state: 'building' })]);
    expect(items.at(-1)).toMatchObject({ live: { state: 'building' } });
    items = model.apply([event('work.live', { workId: 'w1', state: 'live', built: true, head: 'm'.repeat(40) })]);
    expect(items.at(-1)).toMatchObject({ state: 'accepted', live: { state: 'live', built: true, head: 'm'.repeat(40) } });
  });

  it('marks work sent back with its note, and work presented again as such; a refused call stays a step', () => {
    const model = new ChatModel();
    const ready = (workId: string, toolUseId: string) => event('work.ready', { workId, toolUseId, title: 'T', summary: '', branch: 'b', into: 'main', base: '', head: '', pull: { number: 1, url: '', title: '' }, commits: [], files: [], more: {} });
    const items = model.apply([
      event('tool', { id: 'r0', tool: 'mcp__hub-link__work_ready', input: {} }),
      event('tool.result', { id: 'r0', ok: false, text: 'is not pushed: push it' }),
      event('tool', { id: 'r1', tool: 'mcp__hub-link__work_ready', input: {} }),
      ready('w1', 'r1'),
      event('work.returned', { workId: 'w1', note: 'Rename the button' }),
      event('tool', { id: 'r2', tool: 'mcp__hub-link__work_ready', input: {} }),
      event('work.superseded', { workId: 'w1', by: 'w2' }),
      ready('w2', 'r2'),
    ]);
    expect(items.map((item) => (item.kind === 'work' ? `${item.workId} ${item.state}` : item.kind))).toEqual(['tool', 'w1 returned', 'w2 open']);
    expect(items[1]).toMatchObject({ note: 'Rename the button', conflicts: null });
    expect(quiet(items).map((entry) => entry.kind)).toEqual(['steps', 'work', 'work']);
  });

  it('tells work schematic sent back for its conflicts from work the person did', () => {
    const items = new ChatModel().apply([
      event('work.ready', { workId: 'w1', title: 'Passkeys', into: 'main' }),
      event('work.returned', { workId: 'w1', note: 'pull request #7 conflicts with main', conflicts: ['cart.py'] }),
    ]);
    expect(items[0]).toMatchObject({ kind: 'work', state: 'returned', conflicts: ['cart.py'] });
  });

  it('ends a turn, ending text that was still streaming', () => {
    const model = new ChatModel();
    model.stream({ chatId: 'c', turnId: 't', step: 0, index: 0, text: 'cut' });
    const items = model.apply([event('turn.end', { turnId: 't', reason: 'aborted', durationMs: 10, usage: { output_tokens: 3 } })]);
    expect(items[0]).toMatchObject({ kind: 'text', streaming: false });
    expect(items[1]).toMatchObject({ kind: 'end', reason: 'aborted', outputTokens: 3 });
  });
});

/** A turn as the plugin tells it: a prompt, then each of `steps` (a text, or a tool call with its result). */
function turn(id: string, steps: (string | { tool: string; input?: Record<string, unknown> })[], end = true): ChatEvent[] {
  const events = [event('prompt', { text: 'go', origin: { kind: 'composer' } }), event('turn.start', { turnId: id })];
  steps.forEach((step, at) => {
    if (typeof step === 'string') {
      events.push(event('text', { turnId: id, step: at, index: 0, text: step }));
    } else {
      events.push(event('tool', { id: `${id}${at}`, tool: step.tool, input: step.input ?? {} }));
      events.push(event('tool.result', { id: `${id}${at}`, tool: step.tool, ok: true, text: '' }));
    }
  });
  if (end) events.push(event('turn.end', { turnId: id, reason: 'answer', durationMs: 1000, usage: {} }));
  return events;
}

/** The entries as short words: `p` a prompt, `say:<text>`, `steps(<n>)`, `tool`, `end`, … */
function outline(entries: readonly Entry[]): string[] {
  return entries.map((entry) => {
    if (entry.kind === 'steps') return `steps(${entry.items.length}${entry.live ? ', live' : ''}${entry.open ? ', open' : ''})`;
    if (entry.kind === 'text') return `say:${entry.text}`;
    if (entry.kind === 'prompt') return 'p';
    return entry.kind;
  });
}

describe('quiet', () => {
  it('folds a turn’s work into one line and keeps what Claude says at the end', () => {
    const items = new ChatModel().apply(
      turn('t', ['Let me look.', { tool: 'Read', input: { file_path: '/p/a.ts' } }, { tool: 'Bash', input: { command: 'ls' } }, 'Here it is.']),
    );
    const entries = quiet(items);
    expect(outline(entries)).toEqual(['p', 'steps(3)', 'say:Here it is.', 'end']);
    expect(entries[1]).toMatchObject({ summary: '1 command · 1 file read' });
  });

  it('shows what Claude shows you on the map among what it says, not folded with its work', () => {
    const items = new ChatModel().apply(
      turn('t', [
        { tool: 'Read', input: { file_path: '/p/a.ts' } },
        'This is where it goes.',
        { tool: 'mcp__hub-link__map_show', input: { parts: ['hub.chats'] } },
        { tool: 'mcp__hub-link__map_view' },
        'Done.',
      ]),
    );
    expect(outline(quiet(items))).toEqual(['p', 'steps(1)', 'say:This is where it goes.', 'tool', 'steps(1)', 'say:Done.', 'end']);
    expect(['mcp__hub-link__map_show', 'map_show', 'mcp__hub-link__files_show', 'mcp__hub-link__github_show', 'mcp__hub-link__app_show', 'mcp__hub-link__map_view', 'github_view', 'app_view', 'xmap_show'].map(isShow)).toEqual([
      'map',
      'map',
      'files',
      'github',
      'app',
      null,
      null,
      null,
      null,
    ]);
  });

  it('keeps what map_show showed with its result', () => {
    const show = { chatId: 'c', state: 'working', sheet: 'hub', level: 'container', parts: ['hub.chats'], wires: [], note: '', elements: [], at: 1 };
    const items = new ChatModel().apply([
      event('tool', { id: 'm', tool: 'mcp__hub-link__map_show', input: { parts: ['chats'] } }),
      event('tool.result', { id: 'm', tool: 'mcp__hub-link__map_show', ok: true, text: 'Shown.', show }),
    ]);
    expect(items[0]).toMatchObject({ kind: 'tool', result: { ok: true, show } });
  });

  it('unfolds a line in place, and every item is still there', () => {
    const items = new ChatModel().apply(turn('t', ['Looking.', { tool: 'Grep' }, 'Done.']));
    const key = (quiet(items)[1] as Entry).key;
    const entries = quiet(items, new Set([key]));
    expect(outline(entries)).toEqual(['p', 'steps(2, open)', 'say:Looking.', 'tool', 'say:Done.', 'end']);
    expect(entries.filter((entry) => entry.kind !== 'steps')).toEqual(items);
  });

  it('keeps the line’s key while a running turn grows, so an unfolded line stays unfolded', () => {
    const model = new ChatModel();
    model.apply(turn('t', [{ tool: 'Bash' }], false));
    const first = quiet(model.items, new Set(), true);
    expect(outline(first)).toEqual(['p', 'steps(1, live)']);
    model.apply([event('text', { turnId: 't', step: 5, index: 0, text: 'Now the tests.' })]);
    expect(outline(quiet(model.items, new Set(), true))).toEqual(['p', 'steps(1)', 'say:Now the tests.']);
    model.apply([event('tool', { id: 'x', tool: 'Bash', input: {} })]);
    const later = quiet(model.items, new Set(), true);
    expect(outline(later)).toEqual(['p', 'steps(3, live)']);
    expect(later[1]?.key).toBe(first[1]?.key);
  });

  it('shows a streaming answer as it comes', () => {
    const model = new ChatModel();
    model.apply(turn('t', [{ tool: 'Read' }], false));
    const items = model.stream({ chatId: 'c', turnId: 't', step: 9, index: 0, text: 'The answ' });
    expect(outline(quiet(items, new Set(), true))).toEqual(['p', 'steps(1)', 'say:The answ']);
  });

  it('keeps an open permission request in sight, and folds it in once answered', () => {
    const model = new ChatModel();
    model.apply(turn('t', [{ tool: 'Read' }], false));
    model.apply([event('tool', { id: 'w', tool: 'Write', input: {} }), event('permission.ask', { askId: 'k', tool: 'Write', input: {} })]);
    expect(outline(quiet(model.items, new Set(), true))).toEqual(['p', 'steps(2)', 'ask']);
    model.apply([event('permission.answer', { askId: 'k', allow: true })]);
    expect(outline(quiet(model.items, new Set(), true))).toEqual(['p', 'steps(3, live)']);
  });

  it('keeps a question or a plan for you in sight, and a subagent’s text folded', () => {
    const items = new ChatModel().apply([
      ...turn('t', [{ tool: 'Agent' }, { tool: 'AskUserQuestion' }], false),
      event('text', { turnId: 's', step: 0, index: 0, text: 'sub', agentId: 'a1' }),
      event('tool', { id: 'p', tool: 'ExitPlanMode', input: { plan: 'x' } }),
    ]);
    expect(outline(quiet(items))).toEqual(['p', 'steps(1)', 'question', 'steps(1)', 'plan']);
  });

  it('shows what a turn said last when it ended on a step', () => {
    const items = new ChatModel().apply(turn('t', [{ tool: 'Edit' }, 'All done, committing.', { tool: 'Bash' }]));
    expect(outline(quiet(items))).toEqual(['p', 'steps(1)', 'say:All done, committing.', 'steps(1)', 'end']);
  });

  it('keeps a screenshot in sight, and folds the work around it', () => {
    const items = new ChatModel().apply([
      ...turn('t', [{ tool: 'Bash', input: { command: 'npx playwright screenshot' } }, { tool: 'Read', input: { file_path: '/tmp/shot.png' } }], false),
      event('tool.result', { id: 't1', tool: 'Read', ok: true, text: '', images: [{ id: 'abc', type: 'image/png', width: 1280, height: 800 }] }),
      event('tool', { id: 'b', tool: 'Bash', input: { command: 'rm /tmp/shot.png' } }),
      event('tool.result', { id: 'b', tool: 'Bash', ok: true, text: '' }),
      event('text', { turnId: 't', step: 9, index: 0, text: 'Here is the page.' }),
      event('turn.end', { turnId: 't', reason: 'answer', durationMs: 1, usage: {} }),
    ]);
    const entries = quiet(items);
    expect(outline(entries)).toEqual(['p', 'steps(1)', 'tool', 'steps(1)', 'say:Here is the page.', 'end']);
    expect(entries[2]).toMatchObject({ kind: 'tool', tool: 'Read', result: { images: [{ id: 'abc' }] } });
  });

  it('leaves a chat without steps as it is', () => {
    const items = new ChatModel().apply(turn('t', ['Hi.']));
    expect(quiet(items)).toEqual(items);
  });
});

describe('summarize', () => {
  const tool = (name: string, input: Record<string, unknown> = {}, agent = false): Item => ({ kind: 'tool', key: name, id: name, tool: name, input, agent });

  it('counts each file once, and a subagent’s tools as its agent', () => {
    const steps = [
      tool('Read', { file_path: '/a' }),
      tool('Read', { file_path: '/a' }),
      tool('Read', { file_path: '/b' }),
      tool('Edit', { file_path: '/a' }),
      tool('Agent'),
      tool('Bash', {}, true),
      tool('WebSearch'),
      tool('Glob'),
    ];
    expect(summarize(steps)).toBe('2 files read · 1 file edited · 2 searches · 1 agent');
  });

  it('says what it can when there is no tool to count', () => {
    expect(summarize([{ kind: 'thinking', key: 't', text: '', agent: false }])).toBe('Thinking');
    expect(summarize([tool('TodoWrite'), tool('mcp__x__y')])).toBe('2 steps');
  });
});

describe('toolSummary', () => {
  it('names the file relative to the project and the command as typed', () => {
    expect(toolSummary('Edit', { file_path: '/p/src/a.ts' }, '/p')).toBe('src/a.ts');
    expect(toolSummary('Bash', { command: 'npm test' }, '/p')).toBe('npm test');
  });
});
