import { describe, expect, it } from 'vitest';
import { splitConclusion } from './side-note';

const told = 'Conclusion of the side chat “Which “store”?” (s1-a):\n\nWe take Postgres.\n\n- for its JSON\n\nFiles it changed: `db/schema.sql`, `db/seed.ts`, and 3 more';

describe('a side chat’s conclusion in a message', () => {
  it('is read back as the hub words it: the side chat, what it came to, its files', () => {
    expect(splitConclusion(told)).toEqual({
      text: '',
      conclusion: { side: 's1-a', title: 'Which “store”?', text: 'We take Postgres.\n\n- for its JSON', files: ['db/schema.sql', 'db/seed.ts'], more: 3 },
    });
    expect(splitConclusion('Conclusion of the side chat “A” (s2):\n\nNo.').conclusion).toEqual({ side: 's2', title: 'A', text: 'No.', files: [], more: 0 });
  });

  it('leaves the person’s own words beside it, which Send now joined to it', () => {
    expect(splitConclusion(`And look at this.\n\n${told}\n\nThen go on.`).text).toBe('And look at this.\n\nThen go on.');
    expect(splitConclusion('What was the conclusion?')).toEqual({ text: 'What was the conclusion?', conclusion: null });
  });
});
