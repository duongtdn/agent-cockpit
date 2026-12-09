import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkOneShot } from '../../src/server/one-shot.ts';
import { type CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';

/** The issues `checkOneShot` refuses the arguments with; it must refuse them. */
function issuesOf(prompt: unknown, options: unknown): CockpitError<'invalid-options'>['issues'] {
  try {
    checkOneShot(prompt, options);
  } catch (error) {
    if (isCockpitError(error, 'invalid-options')) return error.issues;
    throw error;
  }
  throw new Error('The arguments were taken.');
}

/** The paths of the issues, each once, sorted. */
function pathsOf(prompt: unknown, options: unknown): string[][] {
  const paths = issuesOf(prompt, options).map((issue) => issue.path.map(String));
  return [...new Map(paths.map((path) => [JSON.stringify(path), path])).values()].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );
}

describe("a one-shot call's arguments", () => {
  it('refuses every ill-typed argument at once, each with its path, an unknown option among them', () => {
    expect(pathsOf(3, { model: '', system: 4, output: 'x', signal: {}, budget: 1 })).toEqual([
      ['budget'],
      ['model'],
      ['output'],
      ['prompt'],
      ['signal'],
      ['system'],
    ]);
  });

  it('refuses a prompt that is empty or only whitespace', () => {
    for (const prompt of ['', ' \n\t']) {
      expect(pathsOf(prompt, { model: 'haiku' }), JSON.stringify(prompt)).toEqual([['prompt']]);
    }
  });

  it('refuses a model that is missing, not a string or empty; takes a name as given', () => {
    for (const options of [{}, { model: 3 }, { model: '' }]) {
      expect(pathsOf('Hello', options), JSON.stringify(options)).toEqual([['model']]);
    }
    for (const model of ['haiku', 'claude-fake-9']) {
      expect(checkOneShot('Hello', { model })).toMatchObject({ prompt: 'Hello', model });
    }
  });

  it('takes an empty system prompt as given; refuses one that is not a string', () => {
    expect(checkOneShot('Hello', { model: 'haiku', system: '' })).toMatchObject({ system: '' });
    expect(pathsOf('Hello', { model: 'haiku', system: null })).toEqual([['system']]);
  });

  it('refuses an output schema JSON Schema cannot describe, with zod’s message', () => {
    const [issue, ...others] = issuesOf('Hello', {
      model: 'haiku',
      output: z.object({ at: z.date() }),
    });

    expect(others).toEqual([]);
    expect(issue?.path).toEqual(['output']);
    expect(issue?.message).toMatch(/Date cannot be represented in JSON Schema/);
  });

  it('refuses an output schema whose top is not an object; takes an object, its defaults optional', () => {
    for (const output of [
      z.string(),
      z.array(z.string()),
      z.union([z.object({ a: z.string() }), z.string()]),
    ]) {
      expect(pathsOf('Hello', { model: 'haiku', output })).toEqual([['output']]);
    }
    const defaulted = checkOneShot('Hello', {
      model: 'haiku',
      output: z.object({ n: z.number().default(1) }),
    });
    expect(checkOneShot('Hello', { model: 'haiku', output: z.object({}) })).toMatchObject({
      schema: { type: 'object' },
    });
    expect(defaulted.schema).toMatchObject({ type: 'object', properties: { n: {} } });
    expect(defaulted.schema?.required ?? []).not.toContain('n');
  });

  it('refuses a signal that only looks like one', () => {
    expect(pathsOf('Hello', { model: 'haiku', signal: { aborted: false } })).toEqual([['signal']]);
    expect(
      checkOneShot('Hello', { model: 'haiku', signal: new AbortController().signal }),
    ).toMatchObject({ signal: expect.any(AbortSignal) });
  });

  it('refuses options that are not an object', () => {
    for (const options of [null, 'haiku']) {
      expect(pathsOf('Hello', options), JSON.stringify(options)).toEqual([[]]);
    }
  });
});
