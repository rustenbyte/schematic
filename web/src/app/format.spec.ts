import { describe, expect, it } from 'vitest';
import { atWork, modelName, needsYou, sideState, stateOf, waitsFor } from './format';

describe('modelName', () => {
  it('names a model as people say it', () => {
    expect(modelName('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelName('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5 (1M)');
    expect(modelName('claude-sonnet-4-20250514')).toBe('Sonnet 4');
    expect(modelName('claude-opus-4-1-20250805')).toBe('Opus 4.1');
    expect(modelName('haiku')).toBe('Haiku');
  });

  it('leaves a name it does not know as given', () => {
    expect(modelName('claude-3-5-sonnet-20241022')).toBe('claude-3-5-sonnet-20241022');
    expect(modelName('my-gateway/model')).toBe('my-gateway/model');
  });
});

describe('waitsFor', () => {
  it('says what a chat waits for: a question, a tool, or the terminal', () => {
    expect(waitsFor({ asks: ['a1'], asking: { tool: 'AskUserQuestion', questions: 1 } })).toBe('Asks you a question');
    expect(waitsFor({ asks: ['a1'], asking: { tool: 'AskUserQuestion', questions: 3 } })).toBe('Asks you 3 questions');
    expect(waitsFor({ asks: ['a1'], asking: { tool: 'Bash', questions: 0 } })).toBe('Wants to use Bash');
    expect(waitsFor({ asks: ['a1'], asking: { tool: 'ExitPlanMode', questions: 0 } })).toBe('A plan to approve');
    expect(waitsFor({ asks: ['a1'] })).toBe('Wants your permission');
    expect(waitsFor({ asks: [], waitingFor: 'Trust this folder?' })).toBe('Trust this folder?');
    expect(waitsFor({ asks: [] })).toBe('Waiting in the terminal');
    expect(waitsFor({ asks: [], review: { workId: 'w1', title: 'Passkeys', at: 1 } })).toBe('Work to accept');
  });

  it('counts work to accept as needing the person, beside a request and the terminal', () => {
    const work = { workId: 'w1', title: 'Passkeys', at: 1 };
    expect(needsYou({ status: 'idle', asks: [], review: work })).toBe(true);
    expect(needsYou({ status: 'idle', asks: ['a1'], review: null })).toBe(true);
    expect(needsYou({ status: 'waiting', asks: [] })).toBe(true);
    expect(needsYou({ status: 'idle', asks: [], review: null })).toBe(false);
  });

  it('counts a workflow as waiting while a side chat of it is, and says where', () => {
    const side = { id: 's', title: 'S', status: 'waiting', closed: false, waiting: true, asking: { tool: 'Bash', questions: 0 }, lastText: '', createdAt: 0, updatedAt: 0 } as const;
    expect(needsYou({ status: 'idle', asks: [], sides: [side] })).toBe(true);
    expect(waitsFor({ status: 'idle', asks: [], sides: [side] })).toBe('In a side chat: Wants to use Bash');
    expect(waitsFor({ status: 'idle', asks: [], sides: [{ ...side, asking: null, waitingFor: 'Trust this folder?' }] })).toBe('In a side chat: Trust this folder?');
    expect(needsYou({ status: 'idle', asks: [], sides: [{ ...side, closed: true, waiting: false }] })).toBe(false);
  });
});

describe('stateOf', () => {
  const side = { id: 's', title: 'S', status: 'busy', phase: 'working', closed: false, waiting: false, asking: null, lastText: '', createdAt: 0, updatedAt: 0 } as const;
  const label = (chat: Parameters<typeof stateOf>[0]) => stateOf(chat).label;

  it('says where the work stands, not whether its claude runs', () => {
    for (const status of ['idle', 'stopped'] as const) {
      expect(label({ status, phase: 'done', asks: [] })).toBe('Done');
      expect(label({ status, phase: 'answered', asks: [] })).toBe('Answered');
      expect(label({ status, phase: 'interrupted', asks: [] })).toBe('Interrupted');
    }
    expect(stateOf({ status: 'idle', phase: 'background', background: ['shell: npm test'], asks: [] }).title).toContain('shell: npm test');
  });

  it('puts a side chat that asks or works before a main chat at rest', () => {
    expect(stateOf({ status: 'idle', phase: 'done', asks: [], sides: [side] })).toMatchObject({ label: 'Working', title: 'Claude is working in a side chat' });
    expect(label({ status: 'busy', phase: 'working', asks: [], sides: [{ ...side, phase: 'asking', waiting: true }] })).toBe('Needs you');
    expect(atWork({ status: 'stopped', phase: 'done', asks: [], sides: [side] })).toBe(true);
    expect(atWork({ status: 'idle', phase: 'answered', asks: [], sides: [{ ...side, closed: true }] })).toBe(false);
  });

  it('has work to accept wait while Claude is at work on what was written since', () => {
    const review = { workId: 'w1', title: 'Passkeys', at: 1 };
    expect(label({ status: 'idle', phase: 'presented', asks: [], review })).toBe('Work to accept');
    expect(needsYou({ status: 'busy', phase: 'working', asks: [], review })).toBe(false);
  });

  it('says that a step paused in its chain, and needs the person only where it paused by itself', () => {
    const held = { status: 'stopped', phase: 'paused', asks: [], paused: { reason: 'step 2 ended its turn: “See **the screens**”' } } as const;
    expect(stateOf({ ...held, asks: [] })).toEqual({ label: 'Paused', dot: 'waiting', title: 'Paused in its chain: step 2 ended its turn: “See the screens”' });
    expect(needsYou({ ...held, asks: [] })).toBe(true);
    const byYou = { status: 'idle', phase: 'paused', asks: [], paused: { reason: null } } as const;
    expect(stateOf({ ...byYou, asks: [] })).toMatchObject({ label: 'Paused', dot: 'stopped' });
    expect(needsYou({ ...byYou, asks: [] })).toBe(false);
    expect(stateOf({ ...held, asks: [], phase: 'working', status: 'busy' }).label).toBe('Working');
    expect(needsYou({ ...held, asks: [], phase: 'working', status: 'busy' })).toBe(false);
  });

  it('reads a hub from before phases by its status', () => {
    expect(label({ status: 'stopped', asks: [], lastText: 'Hi' })).toBe('Answered');
    expect(label({ status: 'stopped', asks: [], lastText: '' })).toBe('New');
    expect(sideState({ ...side, closed: true }).label).toBe('Archived');
  });
});
