import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type CockpitError, createHostedCockpit } from '../../src/hosted/index.ts';
import { QUEST } from '../support/channel-client.ts';

const ORIGIN = 'https://quest.example';

const valid = () => ({
  name: 'quest',
  channel: QUEST,
  authenticate: () => 'ann',
  browserUser: () => 'ann',
  origins: [ORIGIN],
});

/** The words an app's own origin is refused with, those of a cockpit of sessions. */
const AN_ORIGIN = /^Expected an origin as a browser sends it: http: or https:/;

/** The issues options are refused with; none when they are taken. */
function issuesOf(options: unknown): CockpitError<'invalid-options'>['issues'] {
  try {
    createHostedCockpit(options as ReturnType<typeof valid>);
    return [];
  } catch (error) {
    expect(error).toMatchObject({ code: 'invalid-options' });
    return (error as CockpitError<'invalid-options'>).issues;
  }
}

const without = (name: string) =>
  Object.fromEntries(Object.entries(valid()).filter(([each]) => each !== name));

/** A notice that declares no description. */
const misdeclared = { say: { kind: 'notice', input: z.object({}) } };

describe('the options of a hosted cockpit', () => {
  it.each<[string, unknown, readonly PropertyKey[], RegExp?]>([
    ['no name', without('name'), ['name']],
    ['an empty name', { ...valid(), name: '' }, ['name']],
    ['a name with a space', { ...valid(), name: 'a b' }, ['name']],
    ['no channel', without('channel'), ['channel']],
    [
      'a declaration that does not fit',
      { ...valid(), channel: misdeclared },
      ['channel', 'say', 'description'],
    ],
    ['no authenticate', without('authenticate'), ['authenticate']],
    ['an authenticate that is no function', { ...valid(), authenticate: 'ann' }, ['authenticate']],
    ['no browserUser', without('browserUser'), ['browserUser']],
    ['a browserUser that is no function', { ...valid(), browserUser: 'ann' }, ['browserUser']],
    ['no origins', without('origins'), ['origins']],
    ['an origin that is not in a list', { ...valid(), origins: ORIGIN }, ['origins']],
    ['a list of no origin', { ...valid(), origins: [] }, ['origins']],
    ['an origin with a path', origins(ORIGIN, `${ORIGIN}/app`), ['origins', 1], AN_ORIGIN],
    ['any origin', origins('*'), ['origins', 0], AN_ORIGIN],
    ['an origin that is no text', origins(8765), ['origins', 0]],
    ['a body under 1,024 bytes', limits({ callBytes: 1023 }), ['limits', 'callBytes']],
    ['a body of no whole number', limits({ callBytes: 1500.5 }), ['limits', 'callBytes']],
    ['a body given as a text', limits({ callBytes: '2048' }), ['limits', 'callBytes']],
    ['no key for a user', limits({ keysPerUser: 0 }), ['limits', 'keysPerUser']],
    ['no call for a user', limits({ callsPerUser: 0 }), ['limits', 'callsPerUser']],
    ['a line under 0', loop({ lineLimit: -1 }), ['assignments', 'lineLimit']],
    ['a grace that is no duration', loop({ grace: 'soon' }), ['assignments', 'grace']],
    ['no silence limit', loop({ silenceLimit: false }), ['assignments', 'silenceLimit']],
    ['a name it does not know', { ...valid(), directory: '.' }, ['directory']],
    ['a limit it does not know', limits({ users: 3 }), ['limits', 'users']],
    ['a limit of the loop it does not know', loop({ line: 3 }), ['assignments', 'line']],
    ['no object', 'quest', []],
  ])('are refused with the issue at its path: %s', (_name, options, path, words = /./) => {
    expect(issuesOf(options)).toEqual([{ path, message: expect.stringMatching(words) }]);
  });

  it('are refused with every issue at once', () => {
    const issues = issuesOf({
      ...valid(),
      name: 'a b',
      channel: misdeclared,
      origins: [],
      limits: { callsPerUser: 0 },
    });

    expect(issues.map(({ path }) => path.join('.')).toSorted()).toEqual([
      'channel.say.description',
      'limits.callsPerUser',
      'name',
      'origins',
    ]);
  });
});

function origins(...given: unknown[]) {
  return { ...valid(), origins: given };
}

function limits(given: Record<string, unknown>) {
  return { ...valid(), limits: given };
}

function loop(given: Record<string, unknown>) {
  return { ...valid(), assignments: given };
}
