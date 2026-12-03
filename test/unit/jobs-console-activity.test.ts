import { describe, expect, it } from 'vitest';
import { activityLine } from '../../examples/jobs-console/page/activity.js';

/**
 * "Jobs console"'s activity pane, apart from its page: the one line it
 * draws for each event a key's activity gives. Its journey is the
 * end-to-end test's.
 */

const common = {
  key: 'file-src-2f-greet-2e-js',
  conversation: '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11',
  at: '2026-12-03T10:00:00.000Z',
  turn: 'p1',
  cursor: 'e1.4',
};
const snapshot = { key: common.key, at: common.at, asks: [], requests: [], cursor: 'e1.9' };
const ask = {
  id: 'ask-1',
  key: common.key,
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'touch a' },
  answerable: 'app',
  since: common.at,
};
const task = { id: 'a1', type: 'general-purpose', description: 'Count the files' };

describe('the line of each event of the activity pane', () => {
  it.each([
    [
      { type: 'prompt', source: 'app', text: 'Explain greet.js' },
      'prompt · app · Explain greet.js',
    ],
    [{ type: 'prompt', source: 'agent' }, 'prompt · agent'],
    [{ type: 'message', text: 'It greets.' }, 'message · It greets.'],
    [
      { type: 'tool-started', call: 'toolu_1', tool: 'Bash', summary: 'Run the tests' },
      'tool-started · Bash · Run the tests',
    ],
    [
      {
        type: 'tool-finished',
        call: 'toolu_1',
        tool: 'Bash',
        summary: 'Run the tests',
        outcome: 'done',
        durationMs: 27,
      },
      'tool-finished · Bash · done',
    ],
    [
      {
        type: 'tool-finished',
        call: 'toolu_1',
        tool: 'Bash',
        summary: 'Fail',
        outcome: 'failed',
        error: 'Exit code 3',
      },
      'tool-finished · Bash · failed · Exit code 3',
    ],
    [{ type: 'ask-opened', ask }, 'ask-opened · permission · Bash'],
    [{ type: 'ask-settled', id: 'ask-1', by: 'app' }, 'ask-settled · app'],
    [
      { type: 'channel-call', message: 'awaitReview', kind: 'request', input: {}, id: 'c1' },
      'channel-call · awaitReview · request',
    ],
    [{ type: 'task-started', task }, 'task-started · general-purpose · Count the files'],
    [
      { type: 'task-finished', task, lastMessage: 'Counted.' },
      'task-finished · general-purpose · Counted.',
    ],
    [{ type: 'compacted', trigger: 'manual' }, 'compacted · manual'],
    [{ type: 'turn-ended', durationMs: 500 }, 'turn-ended · 0.5 s'],
    [
      { type: 'turn-ended', durationMs: 800, error: { kind: 'server', message: 'API Error: 500' } },
      'turn-ended · failed · server',
    ],
    [{ type: 'interrupted' }, 'interrupted'],
    [
      { type: 'gap', key: common.key, at: common.at, cursor: 'e1.9', snapshot },
      'gap · older events were let go',
    ],
  ])('%j is drawn as %s', (event, line) => {
    expect(activityLine({ ...common, ...event })).toBe(line);
  });
});

describe("the line of each item of a key's history the pane adds", () => {
  const { cursor: _, turn: __, ...item } = common;

  it.each([
    [
      { type: 'conversation-began', reason: 'fresh-on-request', at: common.at },
      'conversation-began · fresh-on-request',
    ],
    [{ type: 'conversation-began', reason: 'cleared' }, 'conversation-began · cleared'],
    [
      {
        type: 'conversation-gone',
        from: '2026-12-01T09:00:00.000Z',
        to: '2026-12-02T18:30:00.000Z',
      },
      'conversation-gone · 2026-12-01T09:00:00.000Z – 2026-12-02T18:30:00.000Z',
    ],
    [{ type: 'conversation-gone' }, 'conversation-gone'],
  ])('%j is drawn as %s', (each, line) => {
    expect(activityLine({ ...item, ...each })).toBe(line);
  });
});
