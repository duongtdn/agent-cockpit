import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/claude-code.ts';
import { projectFolderName } from '../../src/claude-code/conversations.ts';
import { toolSummary } from '../../src/claude-code/tool-summary.ts';
import type {
  Conversation,
  DriverEvent,
  RecordEntry,
  RecordReadOptions,
} from '../../src/server/driver.ts';

/**
 * The agent's record read for history: each entry of a kept transcript,
 * with its bytes, its time and the facts it tells, by the same entry rules
 * as the live reading; a task's own record; the record found as a resume
 * finds it.
 */

const KEPT = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));
const WORK = '/work/app';
const C = 'c1';

let files: string;

beforeEach(() => {
  files = mkdtempSync(join(tmpdir(), 'cockpit-record-'));
});

afterEach(() => {
  rmSync(files, { recursive: true, force: true });
});

/** The project folder the agent names after the work folder, in the test's configuration folder. */
function project(): string {
  const folder = join(files, 'projects', projectFolderName(WORK) as string);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** Places a kept transcript as the conversation's, and a task's beside it. */
function place(name: string, conversation = C): string {
  const path = join(project(), `${conversation}.jsonl`);
  copyFileSync(`${KEPT}${name}.jsonl`, path);
  return path;
}

function placeTask(name: string, task: string, conversation = C): void {
  const folder = join(project(), conversation, 'subagents');
  mkdirSync(folder, { recursive: true });
  copyFileSync(`${KEPT}${name}.jsonl`, join(folder, `agent-${task}.jsonl`));
}

function conversation(conversationId = C): Conversation {
  return {
    conversationId,
    directory: WORK,
    environment: { HOME: '/home/someone', CLAUDE_CONFIG_DIR: files },
  };
}

/** Every entry of the conversation's record, read through the driver. */
async function entries(
  options?: RecordReadOptions,
  conversationId = C,
): Promise<RecordEntry[] | undefined> {
  const reading = await claudeCode().readRecord(conversation(conversationId), options);
  if (reading === undefined) return undefined;
  const read: RecordEntry[] = [];
  for await (const entry of reading) read.push(entry);
  return read;
}

/** The kept transcript's lines, parsed, with their byte offsets. */
function lines(name: string) {
  const text = readFileSync(`${KEPT}${name}.jsonl`, 'utf8');
  let from = 0;
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const at = from;
      from += Buffer.byteLength(line) + 1;
      return { from: at, to: from, entry: JSON.parse(line) as Record<string, unknown> };
    });
}

/** The facts of the entries whose facts are some, each with its line's index. */
function factful(read: readonly RecordEntry[], name: string): [number, DriverEvent[]][] {
  const offsets = lines(name).map((line) => line.from);
  return read
    .filter((entry) => entry.facts.length > 0)
    .map((entry) => [offsets.indexOf(entry.from), [...entry.facts]]);
}

const promptIdOf = (name: string, index: number) => lines(name)[index]?.entry.promptId as string;
const timeOf = (name: string, index: number) => lines(name)[index]?.entry.timestamp as string;

describe("a conversation's entries", () => {
  it('a turn: its prompt, texts, calls and their results, and its end, each entry with its bytes and time', async () => {
    place('launch-turn');

    const read = (await entries()) as RecordEntry[];

    const kept = lines('launch-turn');
    expect(read.map(({ from, to }) => ({ from, to }))).toEqual(
      kept.map(({ from, to }) => ({ from, to })),
    );
    expect(read[16]?.at).toBe(timeOf('launch-turn', 16));
    const turn = promptIdOf('launch-turn', 0);
    expect(factful(read, 'launch-turn')).toEqual([
      [0, [{ type: 'prompt-taken', prompt: 'look\tthen', turn }]],
      [
        16,
        [
          {
            type: 'message',
            text: expect.stringMatching(/^I look first/),
            recordedAt: timeOf('launch-turn', 16),
            turn,
          },
        ],
      ],
      [
        17,
        [
          {
            type: 'call-started',
            ref: 'toolu_fake_1_1',
            tool: 'Bash',
            summary: toolSummary('Bash', { command: 'true', description: 'Nothing' }),
          },
        ],
      ],
      [19, [{ type: 'call-ended', ref: 'toolu_fake_1_1', outcome: 'done' }]],
      [
        24,
        [{ type: 'message', text: 'Now it fails.', recordedAt: timeOf('launch-turn', 24), turn }],
      ],
      [
        25,
        [
          {
            type: 'call-started',
            ref: 'toolu_fake_2_1',
            tool: 'Bash',
            summary: toolSummary('Bash', { command: 'exit 3', description: 'Fail on purpose' }),
          },
        ],
      ],
      [
        32,
        [{ type: 'call-ended', ref: 'toolu_fake_2_1', outcome: 'failed', error: 'Exit code 3' }],
      ],
      [36, [{ type: 'message', text: 'Done.', recordedAt: timeOf('launch-turn', 36), turn }]],
      [38, [{ type: 'turn-ended' }]],
    ]);
  });

  it("a failed turn: the error's kind by the hooks' table and its text, and no message of it", async () => {
    place('turn-failed');

    const read = (await entries()) as RecordEntry[];

    const error = lines('turn-failed')[1]?.entry.message as { content: { text: string }[] };
    expect(factful(read, 'turn-failed')).toEqual([
      [0, [{ type: 'prompt-taken', prompt: 'fail now', turn: promptIdOf('turn-failed', 0) }]],
      [1, [{ type: 'turn-failed', error: { kind: 'server', message: error.content[0]?.text } }]],
    ]);
  });

  it('an interruption: the cut text, then the marker, in its turn', async () => {
    place('interrupted-mid-stream');

    const read = (await entries()) as RecordEntry[];

    const turn = promptIdOf('interrupted-mid-stream', 0);
    expect(
      factful(read, 'interrupted-mid-stream').map(([index, facts]) => [
        index,
        facts.map((fact) => fact.type),
      ]),
    ).toEqual([
      [0, ['prompt-taken']],
      [2, ['message']],
      [3, ['interrupted']],
    ]);
    expect(read[3]?.facts).toEqual([
      { type: 'interrupted', at: timeOf('interrupted-mid-stream', 3), turn },
    ]);
  });

  it('a compaction: its end at the boundary, by its trigger; its own entries no prompt (derived: auto, another and no trigger)', async () => {
    const path = place('compact-completes');

    const read = (await entries()) as RecordEntry[];
    expect(
      factful(read, 'compact-completes').map(([index, facts]) => [
        index,
        facts.map((fact) => fact.type),
      ]),
    ).toEqual([
      [4, ['prompt-taken']],
      [10, ['message']],
      [15, ['turn-ended']],
      [22, ['compaction-ended']],
    ]);
    expect(read[22]?.facts).toEqual([{ type: 'compaction-ended', done: { trigger: 'manual' } }]);

    const boundary = lines('compact-completes')[22]?.entry as {
      compactMetadata: Record<string, unknown>;
    };
    const withTrigger = (trigger: unknown) =>
      JSON.stringify({ ...boundary, compactMetadata: { ...boundary.compactMetadata, trigger } });
    writeFileSync(
      path,
      `${withTrigger('auto')}\n${withTrigger('other')}\n${withTrigger(undefined)}\n`,
    );
    expect((await entries())?.map((entry) => entry.facts)).toEqual([
      [{ type: 'compaction-ended', done: { trigger: 'auto' } }],
      [],
      [],
    ]);
  });

  it("a background task: its start from its call's result, after the call; its finish at the notification's enqueue; the notification's prompt the agent's", async () => {
    place('task-launched');

    const read = (await entries()) as RecordEntry[];

    const task = { id: 'ac1605e45f0155b86', type: 'general-purpose', description: 'Count files' };
    expect(factful(read, 'task-launched')).toEqual([
      [1, [{ type: 'prompt-taken', prompt: 'start a task', turn: promptIdOf('task-launched', 1) }]],
      [4, [expect.objectContaining({ type: 'message', text: 'Starting a task.' })]],
      [
        5,
        [
          {
            type: 'call-started',
            ref: 'toolu_fake_8_1',
            tool: 'Agent',
            summary: toolSummary('Agent', {
              description: 'Count files',
              prompt: 'Count the files.',
              subagent_type: 'general-purpose',
              run_in_background: true,
            }),
          },
        ],
      ],
      [
        7,
        [
          { type: 'task-started', task, ref: 'toolu_fake_8_1' },
          { type: 'call-ended', ref: 'toolu_fake_8_1', outcome: 'done' },
        ],
      ],
      [16, [expect.objectContaining({ type: 'message', text: 'Started.' })]],
      [18, [{ type: 'turn-ended' }]],
      [20, [{ type: 'task-finished', id: 'ac1605e45f0155b86', lastMessage: 'Counted.' }]],
      [22, [{ type: 'prompt-taken', turn: promptIdOf('task-launched', 22), byAgent: true }]],
      [23, [expect.objectContaining({ type: 'message', text: 'Noted.' })]],
      [25, [{ type: 'turn-ended' }]],
    ]);
  });

  it("a shell task: its start from its call's result with its description, its finish with no last message", async () => {
    place('shell-task');

    const read = (await entries()) as RecordEntry[];

    const facts = factful(read, 'shell-task');
    expect(facts.find(([index]) => index === 7)?.[1]).toEqual([
      {
        type: 'task-started',
        task: { id: 'bdlu3bbn2', type: 'shell', description: 'Wait then say' },
        ref: 'toolu_fake_2_1',
      },
      { type: 'call-ended', ref: 'toolu_fake_2_1', outcome: 'done' },
    ]);
    expect(facts.find(([index]) => index === 15)?.[1]).toEqual([
      { type: 'task-finished', id: 'bdlu3bbn2' },
    ]);
    expect(facts.find(([index]) => index === 17)?.[1]).toEqual([
      { type: 'prompt-taken', turn: promptIdOf('shell-task', 17), byAgent: true },
    ]);
  });

  it("a call the app denied: its end failed with the app's message", async () => {
    place('call-denied');

    const read = (await entries()) as RecordEntry[];

    expect(read[19]?.facts).toEqual([
      { type: 'call-ended', ref: 'toolu_fake_1_0', outcome: 'failed', error: 'Keep the old API.' },
    ]);
  });

  it("the channel's calls, as the cockpit declares them; none read without the declaration or for a message outside it", async () => {
    place('channel-calls');
    const server = 'contract-cockpit-0849e857-459b-4644-81ca-fcd16ebb225d';
    const inputOf = (index: number) =>
      (
        (lines('channel-calls')[index] as { entry: Record<string, unknown> }).entry.message as {
          content: { input: unknown }[];
        }
      ).content[0]?.input;
    const callsOf = (read: readonly RecordEntry[]) => [read[2]?.facts, read[7]?.facts];

    const declared = (await entries({
      channel: { server, messages: ['publishModel'] },
    })) as RecordEntry[];
    expect(callsOf(declared)).toEqual([
      [
        {
          type: 'call-started',
          ref: 'toolu_fake_3_0',
          tool: `mcp__${server}__publishModel`,
          summary: expect.any(String),
        },
        {
          type: 'channel-called',
          ref: 'toolu_fake_3_0',
          message: 'publishModel',
          input: inputOf(2),
        },
      ],
      [
        {
          type: 'call-started',
          ref: 'toolu_fake_4_0',
          tool: `mcp__${server}__publishModel`,
          summary: expect.any(String),
        },
        {
          type: 'channel-called',
          ref: 'toolu_fake_4_0',
          message: 'publishModel',
          input: inputOf(7),
        },
      ],
    ]);
    expect(declared[9]?.facts).toEqual([
      {
        type: 'call-ended',
        ref: 'toolu_fake_4_0',
        outcome: 'failed',
        // The server's text, as the hook tells it: not the hint the agent adds after it for the model.
        error: 'The input does not fit:\n- rooms: Invalid input: expected array, received string',
      },
    ]);
    for (const options of [undefined, { channel: { server, messages: ['other'] } }]) {
      const read = (await entries(options)) as RecordEntry[];
      expect(callsOf(read).map((facts) => facts?.map((fact) => fact.type))).toEqual([
        ['call-started'],
        ['call-started'],
      ]);
    }
  });
});

describe('entries derived from a kept one', () => {
  const [prompt, , , , , , , , , , , , , , , , text] = lines('launch-turn').map(
    (line) => line.entry,
  );
  const written = (...each: readonly unknown[]) =>
    `${each.map((entry) => JSON.stringify(entry)).join('\n')}\n`;

  it("a call of a tool of the assignment loop: the channel's, when the tools' names are given; an assignment's own name is no tool", async () => {
    const called = lines('channel-calls')[2]?.entry as {
      message: { content: Record<string, unknown>[] };
    };
    const callOf = (id: string, tool: string, input: unknown) => ({
      ...called,
      message: {
        ...called.message,
        content: [{ ...called.message.content[0], id, name: `mcp__house__${tool}`, input }],
      },
    });
    const result = { assignment: 'an-id', result: { passed: true } };
    writeFileSync(
      join(project(), `${C}.jsonl`),
      written(
        callOf('toolu_1', 'next_assignment', {}),
        callOf('toolu_2', 'return_check', result),
        callOf('toolu_3', 'check', { code: 'x' }),
      ),
    );

    const read = (await entries({
      channel: {
        server: 'house',
        // The names of the tools a declaration of `say`, `ask`, `check` and `grade` is served as.
        messages: [
          'say',
          'ask',
          'next_assignment',
          'return_check',
          'return_grade',
          'fail_assignment',
        ],
      },
    })) as RecordEntry[];

    expect(read.map(({ facts }) => facts.filter((fact) => fact.type !== 'call-started'))).toEqual([
      [{ type: 'channel-called', ref: 'toolu_1', message: 'next_assignment', input: {} }],
      [{ type: 'channel-called', ref: 'toolu_2', message: 'return_check', input: result }],
      [],
    ]);
    expect(read[2]?.facts).toEqual([
      expect.objectContaining({ type: 'call-started', tool: 'mcp__house__check' }),
    ]);
  });

  it('a prompt of text blocks: the texts joined by a newline', async () => {
    const blocks = {
      ...prompt,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'one' },
          { type: 'text', text: 'two' },
        ],
      },
    };
    writeFileSync(join(project(), `${C}.jsonl`), written(blocks));

    expect((await entries())?.[0]?.facts).toEqual([
      { type: 'prompt-taken', prompt: 'one\ntwo', turn: prompt?.promptId },
    ]);
  });

  it('an entry with no time: the last time read before it; the first with none, none', async () => {
    const untimed = { ...text, timestamp: undefined };
    writeFileSync(join(project(), `${C}.jsonl`), written(untimed, prompt, untimed));

    const read = (await entries()) as RecordEntry[];

    expect(read[0]).not.toHaveProperty('at');
    expect(read[2]?.at).toBe(prompt?.timestamp);
  });

  it('a line that is no JSON is skipped, the next entry starting after it; a last line with no newline is not read', async () => {
    const content = `not json\n${JSON.stringify(prompt)}\n${JSON.stringify(text)}`;
    writeFileSync(join(project(), `${C}.jsonl`), content);

    const read = (await entries()) as RecordEntry[];

    expect(
      read.map(({ from, to, facts }) => ({ from, to, types: facts.map((fact) => fact.type) })),
    ).toEqual([
      {
        from: 9,
        to: 9 + Buffer.byteLength(`${JSON.stringify(prompt)}\n`),
        types: ['prompt-taken'],
      },
    ]);
  });

  it('a failed result of two text blocks: the error, the texts joined by a newline', async () => {
    const [, , , , , , , , , , , , , , , , , call, , result] = lines('launch-turn').map(
      (line) => line.entry,
    );
    const message = result?.message as { content: Record<string, unknown>[] };
    const failed = {
      ...result,
      message: {
        ...message,
        content: [
          {
            ...message.content[0],
            is_error: true,
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
        ],
      },
    };
    writeFileSync(join(project(), `${C}.jsonl`), written(prompt, call, failed));

    expect((await entries())?.[2]?.facts).toEqual([
      { type: 'call-ended', ref: 'toolu_fake_1_1', outcome: 'failed', error: 'a\nb' },
    ]);
  });
});

describe('the entries a reworded record still tells', () => {
  const written = (...each: readonly unknown[]) =>
    `${each.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
  const notification = lines('task-launched')[22]?.entry as Record<string, unknown>;
  const reworded = (more: Record<string, unknown>) => ({
    ...notification,
    ...more,
    message: { role: 'user', content: '<task-update>Counted.</task-update>' },
  });
  const turn = notification?.promptId;

  it.each([
    ['the entry as kept', notification],
    ['its text reworded, its origin and turn origin kept', reworded({})],
    ['its text reworded, its turn origin alone kept', reworded({ origin: undefined })],
    [
      'its fields gone, its text kept',
      { ...notification, origin: undefined, turnOrigin: undefined, rowSource: undefined },
    ],
    [
      'a typed prompt that opens with the tag: unchanged, known',
      { ...notification, promptSource: 'typed', origin: { kind: 'human' }, turnOrigin: undefined },
    ],
  ])(
    'a notification’s prompt is the agent’s by its origin, its turn origin or its words: %s',
    async (_, entry) => {
      const [prompt] = lines('launch-turn').map((line) => line.entry);
      writeFileSync(join(project(), `${C}.jsonl`), written(prompt, entry));

      expect((await entries())?.[1]?.facts).toEqual([
        { type: 'prompt-taken', turn, byAgent: true },
      ]);
    },
  );

  it.each([
    [
      'reworded, its source alone saying the agent’s',
      { ...reworded({}), origin: undefined, turnOrigin: undefined },
    ],
    [
      'a text that holds the tag later',
      {
        ...notification,
        origin: undefined,
        turnOrigin: undefined,
        message: { role: 'user', content: 'Explain <task-notification>' },
      },
    ],
  ])(
    'a prompt is not the agent’s by its source alone, nor by a tag later in its text: %s',
    async (_, entry) => {
      const [prompt] = lines('launch-turn').map((line) => line.entry);
      writeFileSync(join(project(), `${C}.jsonl`), written(prompt, entry));

      const facts = ((await entries())?.[1]?.facts ?? []) as readonly { byAgent?: boolean }[];
      expect(facts).toHaveLength(1);
      expect(facts[0]?.byAgent).toBeUndefined();
    },
  );

  it('an interruption by its fields is told in its turn, as the exact text is', async () => {
    const kept = lines('interrupted-mid-stream').map((line) => line.entry);
    const rewordedMarker = kept.map((entry, at) =>
      at === 3
        ? {
            ...entry,
            message: { role: 'user', content: [{ type: 'text', text: '[Turn stopped]' }] },
          }
        : entry,
    );
    writeFileSync(join(project(), `${C}.jsonl`), written(...rewordedMarker));

    const read = (await entries()) as RecordEntry[];

    expect(read[3]?.facts).toEqual([
      {
        type: 'interrupted',
        at: timeOf('interrupted-mid-stream', 3),
        turn: promptIdOf('interrupted-mid-stream', 0),
      },
    ]);
  });
});

describe("a task's own record", () => {
  it('gives its texts with no turn and its calls; its first entry, the task’s prompt, nothing', async () => {
    place('task-launched');
    placeTask('task-launched/subagents/agent-ac1605e45f0155b86', 'ac1605e45f0155b86');

    const read = (await entries({ task: 'ac1605e45f0155b86' })) as RecordEntry[];

    const name = 'task-launched/subagents/agent-ac1605e45f0155b86';
    expect(factful(read, name)).toEqual([
      [10, [{ type: 'message', text: 'Counting.', recordedAt: timeOf(name, 10) }]],
      [
        11,
        [
          {
            type: 'call-started',
            ref: 'toolu_fake_9_1',
            tool: 'Bash',
            summary: expect.any(String),
          },
        ],
      ],
      [13, [{ type: 'call-ended', ref: 'toolu_fake_9_1', outcome: 'done' }]],
      [19, [{ type: 'message', text: 'Counted.', recordedAt: timeOf(name, 19) }]],
    ]);
  });
});

describe('where the record is found', () => {
  it('is none for a conversation with no file, and for a task with none', async () => {
    place('shell-task');

    expect(await entries(undefined, 'never')).toBeUndefined();
    expect(await entries({ task: 'bdlu3bbn2' })).toBeUndefined();
    expect(await entries({ task: 'nobody' })).toBeUndefined();
  });

  it("is in the project folder of the work folder's real path, as a resume finds it", async () => {
    const real = join(files, 'real-work');
    mkdirSync(real);
    const folder = join(files, 'projects', projectFolderName(real) as string);
    mkdirSync(folder, { recursive: true });
    copyFileSync(`${KEPT}launch-turn.jsonl`, join(folder, `${C}.jsonl`));

    const reading = await claudeCode().readRecord({ ...conversation(), directory: real });

    expect(reading).toBeDefined();
  });

  it("fails with the file system's error where the record cannot be read as a file", async () => {
    mkdirSync(join(project(), `${C}.jsonl`));

    await expect(entries()).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('gives way to the server while it reads a long record', async () => {
    const kept = readFileSync(`${KEPT}launch-turn.jsonl`);
    writeFileSync(
      join(project(), `${C}.jsonl`),
      Buffer.concat(Array.from({ length: 400 }, () => kept)),
    );
    const reading = (await claudeCode().readRecord(conversation())) as AsyncIterable<RecordEntry>;
    let ended = false;
    let ranBetween = false;
    let first = true;
    for await (const _ of reading) {
      if (first) {
        // Scheduled once the reading began: it runs before the end only if the reading gives way.
        setImmediate(() => {
          ranBetween = !ended;
        });
        first = false;
      }
    }
    ended = true;

    expect(ranBetween).toBe(true);
  });
});
