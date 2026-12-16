import { describe, expect, it } from 'vitest';
import { modelName, needsYou, waitsFor } from './format';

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

  it("leaves a running chain's step's work to the chain, and asks the person once it is paused", () => {
    const work = { workId: 'w1', title: 'Passkeys', at: 1 };
    const chain = { id: 'k1', title: 'Milestone 1', step: 2, of: 3, state: 'running' as const, plannedIn: 'p1', stepState: 'checking' as const };
    expect(needsYou({ status: 'idle', asks: [], review: work, chain })).toBe(false);
    expect(needsYou({ status: 'idle', asks: ['a1'], review: work, chain })).toBe(true);
    expect(needsYou({ status: 'idle', asks: [], review: work, chain: { ...chain, state: 'paused' } })).toBe(true);
    // The workflow that planned it presents its own work to the person.
    expect(needsYou({ status: 'idle', asks: [], review: work, chain: { ...chain, step: null, stepState: null } })).toBe(true);
  });
});
