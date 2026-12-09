import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Ask } from '../../src/shared/ask.ts';
import { filesHolding, liveAskAnswer, liveSettings, liveToken } from '../live/live-harness.ts';

const folder = mkdtempSync(join(tmpdir(), 'cockpit-live-harness-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const SINCE = '2026-12-09T00:00:00.000Z';
const ASKS: Record<Ask['kind'], Ask> = {
  permission: {
    id: 'a1',
    key: 'k',
    kind: 'permission',
    tool: 'Bash',
    input: { command: 'rm -rf x' },
    answerable: 'app',
    since: SINCE,
  },
  question: {
    id: 'a2',
    key: 'k',
    kind: 'question',
    questions: [{ text: 'Which?', options: [{ label: 'One' }], multiple: false }],
    answerable: 'app',
    since: SINCE,
  },
  plan: { id: 'a3', key: 'k', kind: 'plan', plan: '# Plan', answerable: 'app', since: SINCE },
  input: {
    id: 'a4',
    key: 'k',
    kind: 'input',
    server: 's',
    message: 'Fill it',
    answerable: 'app',
    since: SINCE,
  },
};

describe("the live suite's token", () => {
  it.each([{}, { COCKPIT_LIVE_TOKEN: '' }])(
    'is refused at once when not given (%j), saying how to make one',
    (environment) => {
      expect(() => liveToken(environment)).toThrow(/COCKPIT_LIVE_TOKEN.*claude setup-token/s);
    },
  );

  it('is the one given for the run', () => {
    expect(liveToken({ COCKPIT_LIVE_TOKEN: 't' })).toBe('t');
  });
});

describe("the live suite's sessions", () => {
  it('run in the sandbox, or do not start', () => {
    expect(liveSettings()).toMatchObject({ sandbox: { enabled: true, failIfUnavailable: true } });
  });

  it.each(Object.values(ASKS))('deny an ask of kind $kind the check does not expect', (ask) => {
    const answer = liveAskAnswer(ask, () => false);

    expect(answer).toEqual(
      {
        permission: { allow: false, message: expect.any(String) },
        question: { answers: [{ text: expect.any(String) }] },
        plan: { approve: false, message: expect.any(String) },
        input: { action: 'decline' },
      }[ask.kind],
    );
  });

  it('leave the ask the check expects to the check', () => {
    expect(liveAskAnswer(ASKS.question, (ask) => ask.kind === 'question')).toBeUndefined();
  });
});

describe("the live suite's teardown", () => {
  it('finds every file that holds the token, however deep, and names it by its path alone', () => {
    const token = 'sk-ant-oat01-secret';
    const deep = join(folder, 'a', 'b');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'leak.json'), `{"value":"${token}"}`);
    writeFileSync(join(folder, 'clean.txt'), 'nothing here');

    const found = filesHolding(folder, token);

    expect(found).toEqual([join(deep, 'leak.json')]);
    expect(JSON.stringify(found)).not.toContain(token);
    expect(filesHolding(folder, 'sk-ant-oat01-absent')).toEqual([]);
  });

  it('finds none under a folder that does not exist', () => {
    expect(filesHolding(join(folder, 'absent'), 'sk-ant-oat01-secret')).toEqual([]);
  });
});
