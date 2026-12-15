import { describe, expect, it } from 'vitest';
import type { Project } from '../api';
import { gitHubTarget, projectFor } from './links';

describe('gitHubTarget', () => {
  it('finds a pull request, an issue and a milestone', () => {
    expect(gitHubTarget('https://github.com/rustenbyte/schematic/pull/31')).toEqual({ repo: 'rustenbyte/schematic', item: 31 });
    expect(gitHubTarget('https://github.com/rustenbyte/schematic/issues/12')).toEqual({ repo: 'rustenbyte/schematic', item: 12 });
    expect(gitHubTarget('https://github.com/rustenbyte/schematic/milestone/3')).toEqual({ repo: 'rustenbyte/schematic', milestone: 3 });
  });

  it('takes a pull request’s files, a comment, a query, and any case', () => {
    expect(gitHubTarget('https://github.com/rustenbyte/schematic/pull/31/files')).toEqual({ repo: 'rustenbyte/schematic', item: 31 });
    expect(gitHubTarget('https://github.com/rustenbyte/schematic/issues/12#issuecomment-99')).toEqual({ repo: 'rustenbyte/schematic', item: 12 });
    expect(gitHubTarget('http://www.github.com/Rustenbyte/Schematic/pull/31?w=1')).toEqual({ repo: 'rustenbyte/schematic', item: 31 });
  });

  it('leaves the rest to github.com', () => {
    for (const href of [
      'https://github.com/rustenbyte/schematic',
      'https://github.com/rustenbyte/schematic/pulls',
      'https://github.com/rustenbyte/schematic/issues/new',
      'https://github.com/rustenbyte/schematic/pull/31x',
      'https://github.com/rustenbyte/schematic/pull/0',
      'https://gist.github.com/rustenbyte/schematic/pull/31',
      'https://github.com.evil.example/rustenbyte/schematic/pull/31',
      'https://example.com/?https://github.com/rustenbyte/schematic/pull/31',
    ]) {
      expect(gitHubTarget(href), href).toBeNull();
    }
  });
});

describe('projectFor', () => {
  const project = (id: string, github: string | null) => ({ id, github }) as Project;
  const projects = [project('a', null), project('b', 'Rustenbyte/schematic'), project('c', 'rustenbyte/schematic')];

  it('is the project on that repository, the one in sight first', () => {
    expect(projectFor(projects, 'rustenbyte/schematic', null)?.id).toBe('b');
    expect(projectFor(projects, 'rustenbyte/schematic', 'c')?.id).toBe('c');
    expect(projectFor(projects, 'rustenbyte/schematic', 'a')?.id).toBe('b');
  });

  it('is none for a repository no project is on', () => {
    expect(projectFor(projects, 'anthropics/claude-code', 'b')).toBeNull();
  });
});
