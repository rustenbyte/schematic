import { describe, expect, it } from 'vitest';
import { modelName } from './format';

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
