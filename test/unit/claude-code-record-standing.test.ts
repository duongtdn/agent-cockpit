import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/claude-code.ts';
import { projectFolderName } from '../../src/claude-code/conversations.ts';
import type { Conversation, StandingReadOptions } from '../../src/server/driver.ts';

/**
 * Where the agent stands by its own record, as a cockpit started again
 * under a live session reads it: kept transcripts of the pinned agent in
 * each state, whole or cut after a whole entry (the agent only appends, so
 * a prefix is the record as it stood then), found as a resume finds them.
 */

const KEPT = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));
const WORK = '/work/app';
const C = 'c1';
const NOTHING = { offset: 0, tasks: [], standing: { kind: 'nothing' } };

let files: string;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'cockpit-standing-'));
});

afterEach(() => {
  rmSync(files, { recursive: true, force: true });
});

/** A kept transcript's lines, each with its entry parsed and its text. */
function linesOf(name: string): { entry: Record<string, unknown>; text: string }[] {
  return readFileSync(`${KEPT}${name}.jsonl`, 'utf8')
    .split('\n')
    .filter((text) => text !== '')
    .map((text) => ({ entry: JSON.parse(text), text }));
}

/** The text of a kept transcript's lines, from the first up to, not counting, a line's index. */
function cut(name: string, end?: number): string {
  return linesOf(name)
    .slice(0, end)
    .map(({ text }) => `${text}\n`)
    .join('');
}

/** Writes a record as the conversation's, where the agent keeps it. */
function place(record: string): string {
  const folder = join(files, 'projects', projectFolderName(WORK) as string);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${C}.jsonl`);
  writeFileSync(path, record);
  return path;
}

function conversation(): Conversation {
  return {
    conversationId: C,
    directory: WORK,
    environment: { HOME: '/home/someone', CLAUDE_CONFIG_DIR: files },
  };
}

function standing(options?: StandingReadOptions) {
  return claudeCode().readStanding(conversation(), options);
}

/** The index of a kept transcript's last line, before a line's index, whose entry a test tells. */
function indexOf(
  name: string,
  test: (entry: Record<string, unknown>) => boolean,
  end?: number,
): number {
  return linesOf(name)
    .slice(0, end)
    .findLastIndex(({ entry }) => test(entry));
}

/** The time of a kept transcript's last entry, before a line's index, that a test tells, as the driver gives times. */
function timeOf(
  name: string,
  test: (entry: Record<string, unknown>) => boolean,
  end?: number,
): string {
  const line = linesOf(name)[indexOf(name, test, end)];
  return new Date(line?.entry.timestamp as string).toISOString();
}

function blocksOf(entry: Record<string, unknown>): Record<string, unknown>[] {
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
}

const isPrompt = (entry: Record<string, unknown>) =>
  entry.type === 'user' && entry.promptSource !== undefined;
const isTurnEnd = (entry: Record<string, unknown>) =>
  entry.type === 'system' && entry.subtype === 'stop_hook_summary';
const isCall = (ref: string) => (entry: Record<string, unknown>) =>
  entry.type === 'assistant' && blocksOf(entry).some((block) => block.id === ref);
const isResult = (ref: string) => (entry: Record<string, unknown>) =>
  entry.type === 'user' && blocksOf(entry).some((block) => block.tool_use_id === ref);
const isMarker = (entry: Record<string, unknown>) =>
  entry.type === 'user' &&
  blocksOf(entry).some((block) => String(block.text).startsWith('[Request interrupted'));
const isEnqueue = (entry: Record<string, unknown>) =>
  entry.type === 'queue-operation' && entry.operation === 'enqueue';

/** The open call a kept transcript's `tool_use` entry records. */
function openCall(name: string, ref: string) {
  const line = linesOf(name)[indexOf(name, isCall(ref))];
  const block = blocksOf(line?.entry ?? {}).find((each) => each.id === ref);
  return { ref, tool: block?.name, input: block?.input, at: timeOf(name, isCall(ref)) };
}

const size = (record: string) => Buffer.byteLength(record);

describe("the Claude Code driver's reading of where its agent stands", () => {
  it('reads nothing at offset 0 when the agent keeps no record: launched with no prompt', async () => {
    expect(await standing()).toEqual(NOTHING);
  });

  it("reads a turn over as resting: its end's time, its last text; the offset the record's size", async () => {
    const record = cut('standing-b');
    place(record);

    expect(await standing()).toEqual({
      offset: size(record),
      tasks: [],
      standing: { kind: 'resting', at: timeOf('standing-b', isTurnEnd), lastMessage: 'Hello.' },
    });
  });

  it('reads a turn held on the API in its turn, its prompt withdrawable: the bookkeeping after the prompt is no progress', async () => {
    const record = cut('standing-c');
    place(record);

    expect(await standing()).toEqual({
      offset: size(record),
      tasks: [],
      standing: {
        kind: 'in-turn',
        at: timeOf('standing-c', isPrompt),
        withdrawable: 'think',
        calls: [],
      },
    });
  });

  it.each(['standing-d', 'standing-e'])(
    'reads %s (a tool running, a permission dialog) in its turn with the call open, its input',
    async (name) => {
      const record = cut(name);
      place(record);

      expect(await standing()).toEqual({
        offset: size(record),
        tasks: [],
        standing: {
          kind: 'in-turn',
          at: timeOf(name, isPrompt),
          calls: [openCall(name, 'toolu_fake_1_0')],
        },
      });
    },
  );

  it("reads an Esc on a permission dialog as resting at the marker's time, with no last text and no error", async () => {
    const record = cut('standing-e2');
    place(record);

    expect(await standing()).toEqual({
      offset: size(record),
      tasks: [],
      standing: { kind: 'resting', at: timeOf('standing-e2', isMarker) },
    });
  });

  it('reads an Esc on a permission dialog as resting at a marker whose text is reworded', async () => {
    const reworded = linesOf('standing-e2')
      .map(({ entry, text }) =>
        isMarker(entry)
          ? JSON.stringify({
              ...entry,
              message: { role: 'user', content: [{ type: 'text', text: '[Turn stopped]' }] },
            })
          : text,
      )
      .map((text) => `${text}\n`)
      .join('');
    place(reworded);

    expect(await standing()).toEqual({
      offset: size(reworded),
      tasks: [],
      standing: { kind: 'resting', at: timeOf('standing-e2', isMarker) },
    });
  });

  it('reads a call open until its result is recorded', async () => {
    const name = 'turn-with-calls';
    const call = 'toolu_fake_1_1';
    const prompt = { kind: 'in-turn', at: timeOf(name, isPrompt) };
    const untilCall = cut(name, indexOf(name, isCall(call)) + 1);
    place(untilCall);

    expect(await standing()).toEqual({
      offset: size(untilCall),
      tasks: [],
      standing: { ...prompt, calls: [openCall(name, call)] },
    });

    const untilResult = cut(name, indexOf(name, isResult(call)) + 1);
    place(untilResult);

    expect(await standing()).toEqual({
      offset: size(untilResult),
      tasks: [],
      standing: { ...prompt, calls: [] },
    });
  });

  it("reads a failed turn as resting with the API's error", async () => {
    const record = cut('turn-failed');
    const failure = linesOf('turn-failed').find(({ entry }) => entry.isApiErrorMessage === true);
    place(record);

    expect(await standing()).toEqual({
      offset: size(record),
      tasks: [],
      standing: {
        kind: 'resting',
        at: timeOf('turn-failed', (entry) => entry.isApiErrorMessage === true),
        error: { kind: 'server', message: blocksOf(failure?.entry ?? {})[0]?.text },
      },
    });
  });

  it.each([
    ['launch-clear', '2026-11-27T03:49:12.143Z'],
    ['launch-context', '2026-11-27T03:48:20.686Z'],
  ])(
    "reads a local command given as the launch prompt (%s) as resting at its end's first entry",
    async (name, at) => {
      const record = cut(name);
      place(record);

      expect(await standing()).toEqual({
        offset: size(record),
        tasks: [],
        standing: { kind: 'resting', at },
      });
    },
  );

  it('reads a command whose caveat and output are reworded as resting at its first entry', async () => {
    const reworded = linesOf('launch-clear')
      .map(({ entry, text }) => {
        const message = entry.message as { content?: unknown } | undefined;
        const isCaveat = entry.type === 'user' && entry.isMeta === true;
        const isOutput = entry.type === 'system' && entry.subtype === 'local_command';
        if (isCaveat)
          return JSON.stringify({ ...entry, message: { ...message, content: 'Run here.' } });
        return isOutput ? JSON.stringify({ ...entry, content: 'Done.' }) : text;
      })
      .map((text) => `${text}\n`)
      .join('');
    place(reworded);

    expect(await standing()).toEqual({
      offset: size(reworded),
      tasks: [],
      standing: { kind: 'resting', at: '2026-11-27T03:49:12.143Z' },
    });
  });

  it('stands at nothing at a command’s name row, and at its output once that is recorded', async () => {
    const isName = (entry: Record<string, unknown>) =>
      typeof entry.content === 'string' && entry.content.startsWith('<command-name>');
    const named = indexOf('launch-context', isName) + 1;
    const cutAtTheName = cut('launch-context', named);
    place(cutAtTheName);

    expect(await standing()).toEqual({
      offset: size(cutAtTheName),
      tasks: [],
      standing: { kind: 'nothing' },
    });

    const cutAtTheOutput = cut('launch-context', named + 1);
    place(cutAtTheOutput);

    expect(await standing()).toEqual({
      offset: size(cutAtTheOutput),
      tasks: [],
      standing: { kind: 'resting', at: '2026-11-27T03:48:20.686Z' },
    });
  });

  it('reads a compaction, held or done, as the rest of the turn before it', async () => {
    const held = cut('standing-f');
    place(held);

    expect(await standing()).toEqual({
      offset: size(held),
      tasks: [],
      standing: {
        kind: 'resting',
        at: timeOf('standing-f', isTurnEnd),
        lastMessage: 'Something to compact.',
      },
    });

    const done = cut('compact-completes');
    place(done);

    expect(await standing()).toEqual({
      offset: size(done),
      tasks: [],
      standing: {
        kind: 'resting',
        at: timeOf('compact-completes', isTurnEnd),
        lastMessage: 'Something to compact.',
      },
    });
  });

  it("reads only what was recorded since the launch: an earlier launch's turn a kill cut is not this launch's", async () => {
    const cutTurn = cut('launch-turn', 1);
    const since = new Date(Date.parse(timeOf('launch-turn', isPrompt)) + 1).toISOString();
    place(cutTurn);

    expect(await standing({ since })).toEqual({ ...NOTHING, offset: size(cutTurn) });

    const resumed = cutTurn + cut('turn-with-calls');
    place(resumed);

    expect(await standing({ since })).toEqual({
      offset: size(resumed),
      tasks: [],
      standing: {
        kind: 'resting',
        at: timeOf('turn-with-calls', isTurnEnd),
        lastMessage: 'The last text.',
      },
    });
  });

  it('reads the record from its start, counting from the launch: a call made before it is not open; a result after it knows its call', async () => {
    const call = 'toolu_fake_1_1';
    const untilCall = cut('launch-turn', indexOf('launch-turn', isCall(call)) + 1);
    const afterCall = new Date(Date.parse(timeOf('launch-turn', isCall(call))) + 1).toISOString();
    place(untilCall);

    expect(await standing({ since: afterCall })).toEqual({ ...NOTHING, offset: size(untilCall) });

    const name = 'task-launched';
    const started = cut(name, indexOf(name, isEnqueue));
    const afterTheTaskCall = new Date(
      Date.parse(timeOf(name, isCall('toolu_fake_8_1'))) + 1,
    ).toISOString();
    place(started);

    expect(await standing({ since: afterTheTaskCall })).toEqual({
      offset: size(started),
      tasks: [{ id: 'ac1605e45f0155b86', type: 'general-purpose', description: 'Count files' }],
      standing: {
        kind: 'resting',
        at: timeOf(name, isTurnEnd, indexOf(name, isEnqueue)),
        lastMessage: 'Started.',
      },
    });
  });

  describe('the background tasks', () => {
    const subagent = {
      id: 'ac1605e45f0155b86',
      type: 'general-purpose',
      description: 'Count files',
    };
    const shell = { id: 'bdlu3bbn2', type: 'shell', description: 'Wait then say' };

    it.each([
      ['task-launched', subagent],
      ['shell-task', shell],
    ])('lists a task of %s started since the launch and not finished', async (name, task) => {
      const record = cut(name, indexOf(name, isEnqueue));
      place(record);

      expect((await standing()).tasks).toEqual([task]);
    });

    it.each(['task-launched', 'shell-task'])(
      'lists no task of %s once it finished: its notification, then its own turn',
      async (name) => {
        const record = cut(name);
        place(record);

        expect(await standing()).toEqual({
          offset: size(record),
          tasks: [],
          standing: {
            kind: 'resting',
            at: timeOf(name, isTurnEnd),
            lastMessage: name === 'shell-task' ? 'Shell noted.' : 'Noted.',
          },
        });
      },
    );

    it("lists no task started before the launch: an earlier launch's", async () => {
      const name = 'task-launched';
      const record = cut(name, indexOf(name, isEnqueue));
      const afterTheStart = new Date(
        Date.parse(timeOf(name, isResult('toolu_fake_8_1'))) + 1,
      ).toISOString();
      place(record);

      expect((await standing({ since: afterTheStart })).tasks).toEqual([]);
    });

    it("reads the agent's own turn on a task's notification in its turn, with nothing to withdraw", async () => {
      const name = 'task-launched';
      const record = cut(name, indexOf(name, isPrompt) + 1);
      place(record);

      expect(await standing()).toEqual({
        offset: size(record),
        tasks: [],
        standing: { kind: 'in-turn', at: timeOf(name, isPrompt), calls: [] },
      });
    });
  });

  it("tells a call of the app's channel by its message, when the channel is given", async () => {
    const name = 'channel-calls';
    const call = 'toolu_fake_3_0';
    const record = cut(name, indexOf(name, isCall(call)) + 1);
    const server = 'contract-cockpit-0849e857-459b-4644-81ca-fcd16ebb225d';
    const inTurn = { kind: 'in-turn', at: timeOf(name, isPrompt) };
    place(record);

    expect(await standing({ channel: { server, messages: ['publishModel'] } })).toEqual({
      offset: size(record),
      tasks: [],
      standing: { ...inTurn, calls: [{ ...openCall(name, call), channel: 'publishModel' }] },
    });
    expect(await standing()).toEqual({
      offset: size(record),
      tasks: [],
      standing: { ...inTurn, calls: [openCall(name, call)] },
    });
  });

  it('reads an entry longer than a read whole, and leaves a line not yet whole unread', async () => {
    const [prompt] = linesOf('turn-with-calls');
    const long = 'x'.repeat(300_000);
    const answer = {
      type: 'assistant',
      timestamp: '2026-12-03T05:23:18.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: long }] },
    };
    const end = {
      type: 'system',
      subtype: 'stop_hook_summary',
      timestamp: '2026-12-03T05:23:19.000Z',
    };
    const whole = `${prompt?.text}\n${JSON.stringify(answer)}\n${JSON.stringify(end)}\n`;
    const halfWritten = cut('turn-with-calls', 1).slice(0, 40);
    place(whole + halfWritten);

    expect(await standing()).toEqual({
      offset: size(whole),
      tasks: [],
      standing: { kind: 'resting', at: end.timestamp, lastMessage: long },
    });
  });

  it("rejects with the file system's error when the record exists and cannot be read", async () => {
    const path = place(cut('standing-b'));
    chmodSync(path, 0o000);

    await expect(standing()).rejects.toMatchObject({ code: 'EACCES' });
  });
});
