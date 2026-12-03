import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/claude-code.ts';
import { projectFolderName } from '../../src/claude-code/conversations.ts';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import {
  type ActivityHistory,
  createActivityHistory,
  type HistoryRecord,
} from '../../src/server/activity/history.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { HistoryItem } from '../../src/shared/activity.ts';
import type { HistoryEntry } from '../../src/shared/session.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/**
 * A key's history over the pinned agent's kept transcripts, read through
 * the real driver: a conversation boundary, a conversation the agent no
 * longer keeps, a background task, a prompt's source.
 */

const KEPT = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));
const KEY = 'chapter-1';
const WORK = '/work/app';
const T = '2026-12-03T05:00:00.000Z';

let files: string;
let asks: Asks;
let activity: Activity;
let record: HistoryRecord;
let appTurns: Set<string>;
let history: ActivityHistory;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'cockpit-history-'));
  asks = createTestAsks();
  appTurns = new Set();
  activity = createActivity({
    session: () => undefined,
    conversationOf: () => record.conversationId,
    asks,
  });
  const driver = claudeCode();
  history = createActivityHistory({
    records: { get: (key) => (key === KEY ? record : undefined) },
    sessions: { session: () => undefined, conversationOf: () => undefined },
    appTurnsOf: () => appTurns,
    activity,
    readRecord: ({ conversation, task }) =>
      driver.readRecord(
        {
          conversationId: conversation,
          directory: WORK,
          environment: { HOME: '/home/someone', CLAUDE_CONFIG_DIR: files },
        },
        task === undefined ? undefined : { task },
      ),
  });
});

afterEach(() => {
  activity.close();
  asks.close();
  rmSync(files, { recursive: true, force: true });
});

function project(): string {
  const folder = join(files, 'projects', projectFolderName(WORK) as string);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** Places a kept transcript as a conversation's record. */
function place(name: string, conversation: string): void {
  copyFileSync(`${KEPT}${name}.jsonl`, join(project(), `${conversation}.jsonl`));
}

function placeTask(name: string, task: string, conversation: string): void {
  const folder = join(project(), conversation, 'subagents');
  mkdirSync(folder, { recursive: true });
  copyFileSync(`${KEPT}${name}.jsonl`, join(folder, `agent-${task}.jsonl`));
}

function keyRecord(conversations: readonly string[], entries: readonly HistoryEntry[]): void {
  record = {
    conversationId: conversations.at(-1) as string,
    earlierConversations: conversations.slice(0, -1),
    history: entries,
    directory: '.',
  };
}

const started = (
  conversationId: string,
  at: string,
  reason?: HistoryEntry['reason'],
): HistoryEntry => ({
  operation: 'run',
  jobId: 'say',
  args: {},
  at,
  action: 'started',
  ...(reason === undefined ? {} : { reason }),
  conversationId,
});

const kinds = (items: readonly HistoryItem[]) =>
  items.map((item) =>
    item.type === 'conversation-began'
      ? `began ${item.conversation} ${item.reason}`
      : item.type === 'conversation-gone'
        ? `gone ${item.conversation}`
        : `${item.type} ${item.conversation}`,
  );

/** The kept transcript's first time of an entry: what the agent recorded first. */
function firstTime(name: string): string {
  return readFileSync(`${KEPT}${name}.jsonl`, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { timestamp?: string })
    .find((entry) => entry.timestamp !== undefined)?.timestamp as string;
}

describe("a key's history over the agent's own record", () => {
  it('a fresh start: the first conversation, its marker with the reason and time the key recorded, the second', async () => {
    place('launch-turn', 'c1');
    place('turn-failed', 'c2');
    keyRecord(
      ['c1', 'c2'],
      [started('c1', '2026-12-03T03:50:13.000Z'), started('c2', T, 'fresh-on-request')],
    );

    const page = await history(KEY);

    expect(kinds(page.items)).toEqual([
      'prompt c1',
      'message c1',
      'tool-started c1',
      'tool-finished c1',
      'message c1',
      'tool-started c1',
      'tool-finished c1',
      'message c1',
      'turn-ended c1',
      'began c2 fresh-on-request',
      'prompt c2',
      'turn-ended c2',
    ]);
    expect(page.items.find((item) => item.type === 'conversation-began')).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      reason: 'fresh-on-request',
      at: T,
    });
    expect(page.items.at(-1)).toMatchObject({ type: 'turn-ended', error: { kind: 'server' } });
  });

  it('a conversation the agent moved to by itself (a /clear): cleared, at its first recorded time', async () => {
    place('launch-turn', 'c1');
    place('launch-clear', 'c2');
    keyRecord(['c1', 'c2'], [started('c1', '2026-12-03T03:50:13.000Z')]);

    const page = await history(KEY);

    expect(page.items.find((item) => item.type === 'conversation-began')).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      reason: 'cleared',
      at: firstTime('launch-clear'),
    });
  });

  it('a conversation the agent no longer keeps: gone, with the times of its history entries, then the next one', async () => {
    place('turn-failed', 'c2');
    keyRecord(
      ['c1', 'c2'],
      [
        started('c1', '2026-12-01T09:00:00.000Z'),
        { ...started('c1', '2026-12-01T10:00:00.000Z'), action: 'resumed' },
        started('c2', T, 'conversation-gone'),
      ],
    );

    const page = await history(KEY);

    expect(kinds(page.items)).toEqual([
      'gone c1',
      'began c2 conversation-gone',
      'prompt c2',
      'turn-ended c2',
    ]);
    expect(page.items[0]).toEqual({
      type: 'conversation-gone',
      key: KEY,
      conversation: 'c1',
      from: '2026-12-01T09:00:00.000Z',
      to: '2026-12-01T10:00:00.000Z',
    });
  });

  it("a background task: its start and finish in the key's line, the notification's prompt the agent's; its own activity on request", async () => {
    place('task-launched', 'c1');
    placeTask('task-launched/subagents/agent-ac1605e45f0155b86', 'ac1605e45f0155b86', 'c1');
    keyRecord(['c1'], [started('c1', '2026-12-03T03:50:24.000Z')]);

    const line = await history(KEY);
    const own = await history(KEY, { task: 'ac1605e45f0155b86' });

    expect(line.items.filter((item) => item.type.startsWith('task-'))).toEqual([
      expect.objectContaining({
        type: 'task-started',
        task: { id: 'ac1605e45f0155b86', type: 'general-purpose', description: 'Count files' },
      }),
      expect.objectContaining({
        type: 'task-finished',
        task: { id: 'ac1605e45f0155b86', type: 'general-purpose', description: 'Count files' },
        lastMessage: 'Counted.',
      }),
    ]);
    const prompts = line.items.filter((item) => item.type === 'prompt');
    expect(prompts.map((item) => item.type === 'prompt' && item.source)).toEqual([
      'terminal',
      'agent',
    ]);
    expect(prompts[1]).not.toHaveProperty('text');
    expect(own.items.map((item) => item.type)).toEqual([
      'message',
      'tool-started',
      'tool-finished',
      'message',
    ]);
    for (const item of own.items) {
      expect(item).toMatchObject({ key: KEY, conversation: 'c1' });
      expect(item).not.toHaveProperty('turn');
    }
  });

  it("a shell task: its start and finish in the key's line; no activity of its own", async () => {
    place('shell-task', 'c1');
    keyRecord(['c1'], [started('c1', '2026-12-03T08:26:18.000Z')]);

    const line = await history(KEY);

    expect(
      line.items.filter((item) => item.type.startsWith('task-')).map((item) => item.type),
    ).toEqual(['task-started', 'task-finished']);
    expect(await history(KEY, { task: 'bdlu3bbn2' })).toEqual({ items: [] });
  });

  it("a prompt's source: the app's for a turn the key recorded as the app's, else the terminal's; never the transcript's", async () => {
    place('launch-turn', 'c1');
    keyRecord(['c1'], [started('c1', '2026-12-03T03:50:13.000Z')]);
    const promptId = (
      JSON.parse(readFileSync(`${KEPT}launch-turn.jsonl`, 'utf8').split('\n')[0] as string) as {
        promptId: string;
      }
    ).promptId;

    const source = async () => (await history(KEY)).items.find((item) => item.type === 'prompt');

    expect(await source()).toMatchObject({ source: 'terminal' });
    appTurns.add(promptId);
    expect(await source()).toMatchObject({ source: 'app', turn: promptId });
  });
});
