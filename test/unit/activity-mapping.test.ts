import { describe, expect, it } from 'vitest';
import {
  type ActivityFact,
  type ActivityMapping,
  createActivityMapping,
} from '../../src/server/activity/mapping.ts';
import type { ChannelRecord } from '../../src/server/sessions/session-channels.ts';
import type { ActivityEvent, ChannelCallEvent, PromptSource } from '../../src/shared/activity.ts';
import type { Ask } from '../../src/shared/ask.ts';
import { callKindOf } from '../../src/shared/channel-shape.ts';
import { QUEST } from '../support/channel-client.ts';

/**
 * The mapping from the driver's facts, and the core's, to activity events:
 * each test a fresh context, fed facts with the time each was heard.
 */

const KEY = 'chapter-1';
const CONVERSATION = '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11';
const T0 = Date.parse('2026-12-03T10:00:00.000Z');

/** The time a fact was heard, so many milliseconds after the first. */
function at(milliseconds: number): string {
  return new Date(T0 + milliseconds).toISOString();
}

/** A fresh mapping of the key, every prompt not the agent's the terminal's unless a test says. */
function fresh(
  sourceOf: (prompt: PromptTaken) => Exclude<PromptSource, 'agent'> = () => 'terminal',
  channelKind?: (message: string) => ChannelCallEvent['kind'] | undefined,
): ActivityMapping {
  return createActivityMapping({
    key: KEY,
    conversation: CONVERSATION,
    sourceOf,
    ...(channelKind === undefined ? {} : { channelKind }),
  });
}

/** A prompt taken, as the mapping is given it. */
type PromptTaken = Extract<ActivityFact, { type: 'prompt-taken' }>;

/** Feeds facts in order, each with when it was heard; gives every event they made, in order. */
function feed(
  mapping: ActivityMapping,
  facts: readonly (readonly [ActivityFact, number])[],
): ActivityEvent[] {
  return facts.flatMap(([fact, heard]) => mapping(fact, at(heard)));
}

/** The fields every event carries, at a time, in a turn or none. */
function of(heard: number, turn?: string) {
  return {
    key: KEY,
    conversation: CONVERSATION,
    at: at(heard),
    ...(turn === undefined ? {} : { turn }),
  };
}

const prompt = (text: string, turn = 'p1'): ActivityFact => ({
  type: 'prompt-taken',
  prompt: text,
  turn,
});
const started = (ref: string, task?: { id: string; type: string }): ActivityFact => ({
  type: 'call-started',
  ref,
  tool: 'Bash',
  summary: `Run ${ref}`,
  ...(task === undefined ? {} : { task }),
});
const subagent = { id: 'a537b069a0e78376b', type: 'general-purpose', description: 'Count files' };
const shell = { id: 'b9x2', type: 'shell', description: 'npm run watch' };
const permission: Ask = {
  id: 'ask-1',
  key: KEY,
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'touch a' },
  answerable: 'app',
  since: at(10),
};

describe('a prompt and its turn', () => {
  it('a prompt taken opens its turn: its source, its text, the turn the agent named', () => {
    expect(feed(fresh(), [[prompt('Explain a.ts'), 0]])).toEqual([
      { type: 'prompt', ...of(0, 'p1'), source: 'terminal', text: 'Explain a.ts' },
    ]);
  });

  it("a prompt the agent began itself is the agent's, with no text: its own words carry token counts", () => {
    const [event] = feed(fresh(), [
      [{ type: 'prompt-taken', prompt: '<task-notification>…', turn: 'p2', byAgent: true }, 0],
    ]);

    expect(event).toEqual({ type: 'prompt', ...of(0, 'p2'), source: 'agent' });
    expect(event).not.toHaveProperty('text');
  });

  it('every event between a prompt and its end carries its turn; one heard outside a turn none', () => {
    const events = feed(fresh(), [
      [prompt('Go'), 0],
      [{ type: 'message', text: 'On it.' }, 100],
      [{ type: 'turn-ended' }, 200],
      [{ type: 'compaction-ended', done: { trigger: 'manual' } }, 300],
      [{ type: 'task-started', task: subagent }, 350],
      [{ type: 'task-finished', id: subagent.id }, 400],
    ]);

    expect(events).toEqual([
      { type: 'prompt', ...of(0, 'p1'), source: 'terminal', text: 'Go' },
      { type: 'message', ...of(100, 'p1'), text: 'On it.' },
      { type: 'turn-ended', ...of(200, 'p1'), durationMs: 200 },
      { type: 'compacted', ...of(300), trigger: 'manual' },
      { type: 'task-started', ...of(350), task: subagent },
      { type: 'task-finished', ...of(400), task: subagent },
    ]);
    for (const event of events.slice(3)) expect(event).not.toHaveProperty('turn');
  });

  it("a turn's end tells how long it took from its prompt", () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'turn-ended' }, 1500],
      ]).at(-1),
    ).toEqual({
      type: 'turn-ended',
      ...of(1500, 'p1'),
      durationMs: 1500,
    });
  });

  it('a failed turn ends with its error and how long it took', () => {
    const error = { kind: 'server', message: 'API Error: 500' } as const;

    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'turn-failed', error }, 800],
      ]).at(-1),
    ).toEqual({ type: 'turn-ended', ...of(800, 'p1'), durationMs: 800, error });
  });

  it('a failed turn whose prompt was never heard (the cockpit started mid-turn): its error, no time, no turn', () => {
    const error = { kind: 'rate-limit', message: 'Slow down.' } as const;
    const [event] = feed(fresh(), [[{ type: 'turn-failed', error }, 800]]);

    expect(event).toEqual({ type: 'turn-ended', ...of(800), error });
    expect(event).not.toHaveProperty('durationMs');
    expect(event).not.toHaveProperty('turn');
  });
});

describe('the text and the tools of a turn', () => {
  it("a message of the session's own is told; a background task's is not", () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'message', text: 'Counting.', task: { id: 'a1', type: 'general-purpose' } }, 50],
        [{ type: 'message', text: 'Done.' }, 100],
      ]),
    ).toEqual([
      { type: 'prompt', ...of(0, 'p1'), source: 'terminal', text: 'Go' },
      { type: 'message', ...of(100, 'p1'), text: 'Done.' },
    ]);
  });

  it('a message read from the record is told when the agent recorded it, in its own turn, else the open one; it neither opens nor closes a turn', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'message', text: 'Looking.', recordedAt: at(40), turn: 'p1' }, 300],
        [{ type: 'message', text: 'Still looking.', recordedAt: at(60) }, 300],
        [{ type: 'turn-ended' }, 500],
      ]).slice(1),
    ).toEqual([
      { type: 'message', ...of(40, 'p1'), text: 'Looking.' },
      { type: 'message', ...of(60, 'p1'), text: 'Still looking.' },
      { type: 'turn-ended', ...of(500, 'p1'), durationMs: 500 },
    ]);
  });

  it("a call of the session's own started is told with its tool and summary; a task's is not", () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [started('toolu_t', { id: 'a1', type: 'general-purpose' }), 50],
        [started('toolu_1'), 100],
      ]).slice(1),
    ).toEqual([
      {
        type: 'tool-started',
        ...of(100, 'p1'),
        call: 'toolu_1',
        tool: 'Bash',
        summary: 'Run toolu_1',
      },
    ]);
  });

  it('a call ended is told once, as its start named it; one never told started, a task’s, or one ended before, is not', () => {
    const events = feed(fresh(), [
      [prompt('Go'), 0],
      [started('toolu_1'), 100],
      [started('toolu_2'), 110],
      [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done', durationMs: 23 }, 200],
      [{ type: 'call-ended', ref: 'toolu_2', outcome: 'failed', error: 'Exit code 3' }, 210],
      [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done', durationMs: 23 }, 220],
      [{ type: 'call-ended', ref: 'toolu_9', outcome: 'done' }, 230],
      [
        {
          type: 'call-ended',
          ref: 'toolu_t',
          outcome: 'done',
          task: { id: 'a1', type: 'general-purpose' },
        },
        240,
      ],
    ]);

    expect(events.slice(3)).toEqual([
      {
        type: 'tool-finished',
        ...of(200, 'p1'),
        call: 'toolu_1',
        tool: 'Bash',
        summary: 'Run toolu_1',
        outcome: 'done',
        durationMs: 23,
      },
      {
        type: 'tool-finished',
        ...of(210, 'p1'),
        call: 'toolu_2',
        tool: 'Bash',
        summary: 'Run toolu_2',
        outcome: 'failed',
        error: 'Exit code 3',
      },
    ]);
    expect(events[4]).not.toHaveProperty('durationMs');
  });

  it("a batch's end tells each call it names still open failed, the agent's response its error", () => {
    const events = feed(fresh(), [
      [prompt('Go'), 0],
      [started('toolu_1'), 100],
      [started('toolu_2'), 110],
      [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done' }, 150],
      [
        {
          type: 'batch-ended',
          calls: [
            { ref: 'toolu_1', response: '(Bash completed with no output)' },
            { ref: 'toolu_2', response: 'Permission denied by hook' },
            { ref: 'toolu_9', response: 'Unknown.' },
          ],
        },
        200,
      ],
    ]);

    expect(events.slice(4)).toEqual([
      {
        type: 'tool-finished',
        ...of(200, 'p1'),
        call: 'toolu_2',
        tool: 'Bash',
        summary: 'Run toolu_2',
        outcome: 'failed',
        error: 'Permission denied by hook',
      },
    ]);
  });

  it("a turn's end closes its calls still open, with nothing told of them", () => {
    const events = feed(fresh(), [
      [prompt('Go'), 0],
      [started('toolu_1'), 100],
      [{ type: 'turn-ended' }, 1500],
      [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done' }, 1600],
      [{ type: 'compaction-ended', done: { trigger: 'manual' } }, 1700],
    ]);

    expect(events.slice(2)).toEqual([
      { type: 'turn-ended', ...of(1500, 'p1'), durationMs: 1500 },
      { type: 'compacted', ...of(1700), trigger: 'manual' },
    ]);
  });

  it('a call with no end: the session ending tells nothing of it, and invents no finish', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [started('toolu_1'), 100],
        [{ type: 'ending', reason: 'lost' }, 200],
      ]).map((event) => event.type),
    ).toEqual(['prompt', 'tool-started']);
  });
});

describe('an interruption, read from the record later than the hooks', () => {
  it('is told when the agent recorded it, in its own turn, and ends that turn when open', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 1000],
        [{ type: 'interrupted', at: at(1500), turn: 'p1' }, 2000],
        [{ type: 'turn-ended' }, 2500],
      ]).slice(1),
    ).toEqual([{ type: 'interrupted', ...of(1500, 'p1') }]);
  });

  it('of an earlier turn, while a newer one is open (a hold let go by the bound): told in its own turn, and the open one goes on', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [prompt('Again', 'p2'), 1000],
        [{ type: 'interrupted', at: at(990), turn: 'p1' }, 2000],
        [{ type: 'turn-ended' }, 2500],
      ]).slice(2),
    ).toEqual([
      { type: 'interrupted', ...of(990, 'p1') },
      { type: 'turn-ended', ...of(2500, 'p2'), durationMs: 1500 },
    ]);
  });

  it('that names no turn: told in the open one, and ends it', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 1000],
        [{ type: 'interrupted', at: at(1500) }, 2000],
        [{ type: 'turn-ended' }, 2500],
      ]).slice(1),
    ).toEqual([{ type: 'interrupted', ...of(1500, 'p1') }]);
  });

  it('the text it cut is told, in its own turn, when the agent recorded it', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 1000],
        [{ type: 'message', text: 'Writing a lo', recordedAt: at(1800), turn: 'p1' }, 2000],
        [{ type: 'interrupted', at: at(1810), turn: 'p1' }, 2000],
      ]).slice(1),
    ).toEqual([
      { type: 'message', ...of(1800, 'p1'), text: 'Writing a lo' },
      { type: 'interrupted', ...of(1810, 'p1') },
    ]);
  });

  it('the text it cut and its marker, read after a newer prompt: both told in their own turn, and the newer one goes on', () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [prompt('Again', 'p2'), 1000],
        [{ type: 'message', text: 'Writing a lo', recordedAt: at(990), turn: 'p1' }, 2000],
        [{ type: 'interrupted', at: at(995), turn: 'p1' }, 2000],
        [{ type: 'message', text: 'Answered.', recordedAt: at(2400), turn: 'p2' }, 2450],
        [{ type: 'turn-ended' }, 2500],
      ]).slice(2),
    ).toEqual([
      { type: 'message', ...of(990, 'p1'), text: 'Writing a lo' },
      { type: 'interrupted', ...of(995, 'p1') },
      { type: 'message', ...of(2400, 'p2'), text: 'Answered.' },
      { type: 'turn-ended', ...of(2500, 'p2'), durationMs: 1500 },
    ]);
  });

  it("the core's withdrawal of a typed prompt interrupts its turn, and closes it", () => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'prompt-withdrawn' }, 300],
        [{ type: 'message', text: 'Later.' }, 400],
      ]).slice(1),
    ).toEqual([
      { type: 'interrupted', ...of(300, 'p1') },
      { type: 'message', ...of(400), text: 'Later.' },
    ]);
  });
});

describe('a compaction', () => {
  it('done is told with its trigger, an automatic one too, with no turn while none is open', () => {
    expect(feed(fresh(), [[{ type: 'compaction-ended', done: { trigger: 'auto' } }, 0]])).toEqual([
      { type: 'compacted', ...of(0), trigger: 'auto' },
    ]);
  });

  it('failed or interrupted is not told', () => {
    expect(feed(fresh(), [[{ type: 'compaction-ended' }, 0]])).toEqual([]);
  });
});

describe('the background tasks', () => {
  it('a task started, a shell task first listed, finished by its own word or gone from a list: each told once; a helper never', () => {
    const mapping = fresh();
    const steps: (readonly [ActivityFact, number])[] = [
      [{ type: 'task-started', task: subagent }, 0],
      [{ type: 'tasks', running: [subagent, shell] }, 100],
      [{ type: 'tasks', running: [subagent, shell] }, 200],
      [{ type: 'task-finished', id: subagent.id, lastMessage: 'Counted.' }, 300],
      [{ type: 'tasks', running: [] }, 400],
      [{ type: 'tasks', running: [] }, 500],
      [{ type: 'task-finished', id: 'helper-1', lastMessage: 'The summary.' }, 600],
      [{ type: 'task-finished', id: subagent.id }, 700],
    ];

    expect(steps.map((step) => feed(mapping, [step]))).toEqual([
      [{ type: 'task-started', ...of(0), task: subagent }],
      [{ type: 'task-started', ...of(100), task: shell }],
      [],
      [{ type: 'task-finished', ...of(300), task: subagent, lastMessage: 'Counted.' }],
      [{ type: 'task-finished', ...of(400), task: shell }],
      [],
      [],
      [],
    ]);
  });
});

describe("the core's asks and channel", () => {
  it('an ask opened is told once per id, a change of who may answer it not again; settled, then a new one, each told', () => {
    const mapping = fresh();
    const ofTask: Ask = { ...permission, id: 'ask-2', task: { id: 'a1', type: 'general-purpose' } };
    const steps: (readonly [ActivityFact, number])[] = [
      [prompt('Go'), 0],
      [{ type: 'ask-opened', ask: permission }, 10],
      [{ type: 'ask-opened', ask: { ...permission, answerable: 'terminal' } }, 20],
      [{ type: 'ask-closed', settled: { id: 'ask-1', key: KEY, by: 'app' } }, 30],
      [{ type: 'ask-opened', ask: ofTask }, 40],
      [
        {
          type: 'ask-closed',
          settled: {
            id: 'ask-2',
            key: KEY,
            by: 'terminal',
            answer: { action: 'accept', values: { roof: 'flat' } },
          },
        },
        50,
      ],
    ];

    expect(steps.map((step) => feed(mapping, [step]))).toEqual([
      [{ type: 'prompt', ...of(0, 'p1'), source: 'terminal', text: 'Go' }],
      [{ type: 'ask-opened', ...of(10, 'p1'), ask: permission }],
      [],
      [{ type: 'ask-settled', ...of(30, 'p1'), id: 'ask-1', by: 'app' }],
      [{ type: 'ask-opened', ...of(40, 'p1'), ask: ofTask }],
      [
        {
          type: 'ask-settled',
          ...of(50, 'p1'),
          id: 'ask-2',
          by: 'terminal',
          answer: { action: 'accept', values: { roof: 'flat' } },
        },
      ],
    ]);
  });

  it("a channel call, accepted or refused, is told with the agent's arguments; its settlement is not", () => {
    const place = { key: KEY, ref: 'toolu_1', task: { id: 'a1', type: 'general-purpose' } };
    const call: ChannelRecord = {
      type: 'call',
      ...place,
      id: 'call-1',
      connection: 'conn-1',
      message: 'awaitReview',
      kind: 'request',
      input: { summary: 'Two floors.', version: 1 },
      arguments: { summary: 'Two floors.' },
      since: at(10),
      meta: {},
    };
    const refused: ChannelRecord = {
      type: 'refused',
      key: KEY,
      ref: 'toolu_2',
      connection: 'conn-1',
      message: 'publishModel',
      kind: 'notice',
      arguments: { rooms: 'none' },
      issues: [{ path: ['rooms'], message: 'Expected an array.' }],
      at: at(20),
      meta: {},
    };
    const settled: ChannelRecord = {
      type: 'settled',
      ...place,
      id: 'call-1',
      connection: 'conn-1',
      message: 'awaitReview',
      by: 'app',
      at: at(30),
    };

    const events = feed(fresh(), [
      [{ type: 'channel-record', record: call }, 10],
      [{ type: 'channel-record', record: refused }, 20],
      [{ type: 'channel-record', record: settled }, 30],
    ]);

    expect(events).toEqual([
      {
        type: 'channel-call',
        ...of(10),
        message: 'awaitReview',
        kind: 'request',
        input: { summary: 'Two floors.' },
        call: 'toolu_1',
        id: 'call-1',
        task: place.task,
      },
      {
        type: 'channel-call',
        ...of(20),
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: 'none' },
        call: 'toolu_2',
      },
    ]);
    expect(events[1]).not.toHaveProperty('id');
  });
});

describe('what tells nothing, and what the events carry', () => {
  it.each<ActivityFact>([
    { type: 'ready' },
    { type: 'working' },
    { type: 'command-done', entry: 'result' },
    { type: 'ending', reason: 'agent-exit' },
    {
      type: 'asked-in-terminal',
      ask: { ref: 'call-1', content: { kind: 'plan', plan: '' }, interrupt: 'keys' },
    },
    { type: 'ask-settled', ref: 'call-1', by: 'terminal' },
    { type: 'call-finished', ref: 'call-1' },
    { type: 'compaction-began' },
    { type: 'recorded', anchor: { prompt: 'p1' } },
    { type: 'recorded', anchor: { call: 'call-1' } },
    { type: 'recorded', anchor: { turnEnd: true } },
  ])('the state fact or the record’s anchor %j tells nothing', (fact) => {
    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [fact, 10],
      ]).slice(1),
    ).toEqual([]);
  });

  it('carries the conversation of the time: one the agent moved to (a /clear) from then on', () => {
    const cleared = '779ad0f7-5a3c-4e0b-9d1f-2b6c8e4a7f10';

    expect(
      feed(fresh(), [
        [prompt('Go'), 0],
        [{ type: 'turn-ended' }, 100],
        [{ type: 'conversation', conversationId: cleared }, 200],
        [prompt('Again', 'p2'), 300],
      ]).map((event) => event.conversation),
    ).toEqual([CONVERSATION, CONVERSATION, cleared, cleared]);
  });

  it('keeps nothing outside its context: a fresh one knows no call nor turn another opened', () => {
    const first = fresh();
    feed(first, [
      [prompt('Go'), 0],
      [started('toolu_1'), 100],
    ]);

    expect(
      feed(fresh(), [
        [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done' }, 200],
        [{ type: 'turn-ended' }, 300],
      ]),
    ).toEqual([]);
  });

  it("asks a prompt's source of the context's rule, but for the agent's own", () => {
    const asked: PromptTaken[] = [];
    const mapping = fresh((taken) => {
      asked.push(taken);
      return 'app';
    });

    expect(
      feed(mapping, [
        [prompt('Go'), 0],
        [{ type: 'prompt-taken', prompt: '<task-notification>', turn: 'p2', byAgent: true }, 10],
      ]).map((event) => event.type === 'prompt' && event.source),
    ).toEqual(['app', 'agent']);
    expect(asked).toEqual([prompt('Go')]);
  });
});

describe('a channel call read from the record', () => {
  const kinds = (message: string) =>
    ({ publishModel: 'notice', askReview: 'request' })[message] as 'notice' | 'request' | undefined;
  const called = (message: string, task?: { id: string; type: string }): ActivityFact => ({
    type: 'channel-called',
    ref: 'toolu_9',
    message,
    input: { rooms: [] },
    ...(task === undefined ? {} : { task }),
  });

  it("is told with its declaration's kind, the agent's call and arguments, and no id of the cockpit's", () => {
    const events = feed(fresh(undefined, kinds), [
      [prompt('Go'), 0],
      [called('publishModel'), 10],
    ]);

    expect(events.slice(1)).toEqual([
      {
        type: 'channel-call',
        ...of(10, 'p1'),
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: [] },
        call: 'toolu_9',
      },
    ]);
    expect(events[1]).not.toHaveProperty('id');
  });

  it("carries a task's when a task called; a message the declaration does not have tells nothing", () => {
    const task = { id: 'a1', type: 'general-purpose' };

    expect(feed(fresh(undefined, kinds), [[called('askReview', task), 0]])).toEqual([
      {
        type: 'channel-call',
        ...of(0),
        message: 'askReview',
        kind: 'request',
        input: { rooms: [] },
        call: 'toolu_9',
        task,
      },
    ]);
    expect(feed(fresh(undefined, kinds), [[called('gone'), 0]])).toEqual([]);
    expect(feed(fresh(), [[called('publishModel'), 0]])).toEqual([]);
  });
});

describe("a call of a tool of the assignment loop, told by the channel's record", () => {
  const task = { id: 'a1', type: 'general-purpose' };
  const loopRecord = (tool: string, sent: unknown, ofTask?: typeof task): ChannelRecord => ({
    type: 'loop',
    key: KEY,
    ref: 'toolu_7',
    ...(ofTask === undefined ? {} : { task: ofTask }),
    connection: 'conn-1',
    tool,
    arguments: sent,
    at: at(10),
    meta: {},
  });

  it.each([
    ['next_assignment', {}],
    ['return_check', { assignment: 'a-1', result: { passed: true } }],
    ['fail_assignment', { assignment: 'a-1', reason: 'The file is missing.' }],
  ])(
    'is a channel call of kind assignment: %s, the tool as its message, the arguments as sent, the agent’s call, a task’s task, and no id',
    (tool, sent) => {
      const events = feed(fresh(), [
        [{ type: 'channel-record', record: loopRecord(tool, sent) }, 10],
        [{ type: 'channel-record', record: loopRecord(tool, sent, task) }, 20],
      ]);

      const own = {
        type: 'channel-call',
        ...of(10),
        message: tool,
        kind: 'assignment',
        input: sent,
        call: 'toolu_7',
      };
      expect(events).toEqual([own, { ...own, ...of(20), task }]);
      expect(events[0]).not.toHaveProperty('id');
      expect(events[0]).not.toHaveProperty('task');
    },
  );

  it.each([
    ['next_assignment', {}],
    ['return_check', { assignment: 'a-1', result: { passed: true } }],
    ['fail_assignment', { assignment: 'a-1', reason: 'The file is missing.' }],
  ])('is the same event when the call of %s is read from the record', (tool, sent) => {
    const kinds = (message: string) => callKindOf(QUEST, message);
    const live = feed(fresh(undefined, kinds), [
      [{ type: 'channel-record', record: loopRecord(tool, sent) }, 10],
    ]);

    const read = feed(fresh(undefined, kinds), [
      [{ type: 'channel-called', ref: 'toolu_7', message: tool, input: sent }, 10],
    ]);

    expect(read).toEqual([
      {
        type: 'channel-call',
        ...of(10),
        message: tool,
        kind: 'assignment',
        input: sent,
        call: 'toolu_7',
      },
    ]);
    expect(read).toEqual(live);
  });

  it("tells nothing for an assignment's own name read from the record: it is no tool", () => {
    const kinds = (message: string) => callKindOf(QUEST, message);

    expect(
      feed(fresh(undefined, kinds), [
        [{ type: 'channel-called', ref: 'toolu_7', message: 'check', input: { code: 'x' } }, 10],
      ]),
    ).toEqual([]);
  });
});

describe("a message's call answered with the news that its assignment ended", () => {
  it.each([
    ['say', 'notice', 'cancelled'],
    ['ask', 'request', 'lost'],
  ] as const)(
    'is one channel call of the message %s, of its own kind %s, its input as sent, with no id',
    (message, kind, state) => {
      const refused: ChannelRecord = {
        type: 'refused',
        key: KEY,
        ref: 'toolu_3',
        connection: 'conn-1',
        message,
        kind,
        arguments: { text: 1 },
        issues: [],
        ended: { assignment: 'a-1', state },
        at: at(10),
        meta: {},
      };

      const events = feed(fresh(), [[{ type: 'channel-record', record: refused }, 10]]);

      expect(events).toEqual([
        {
          type: 'channel-call',
          ...of(10),
          message,
          kind,
          input: { text: 1 },
          call: 'toolu_3',
        },
      ]);
      expect(events[0]).not.toHaveProperty('id');
    },
  );
});

describe("a session's end", () => {
  it('closes the open turn, its calls and the tasks told; it tells nothing itself', () => {
    const mapping = fresh();
    feed(mapping, [
      [prompt('Go'), 0],
      [started('toolu_1'), 10],
      [{ type: 'task-started', task: subagent }, 20],
    ]);

    expect(feed(mapping, [[{ type: 'session-ended' }, 30]])).toEqual([]);
    expect(
      feed(mapping, [
        [{ type: 'call-ended', ref: 'toolu_1', outcome: 'done' }, 40],
        [{ type: 'tasks', running: [] }, 50],
        [{ type: 'task-finished', id: subagent.id }, 60],
      ]),
    ).toEqual([]);
    const failed = feed(mapping, [
      [{ type: 'turn-failed', error: { kind: 'server', message: 'API Error' } }, 70],
    ]);
    expect(failed).toEqual([
      { type: 'turn-ended', ...of(70), error: { kind: 'server', message: 'API Error' } },
    ]);
    expect(failed[0]).not.toHaveProperty('durationMs');
    expect(feed(mapping, [[{ type: 'turn-ended' }, 80]])).toEqual([]);
  });

  it('keeps the conversation: an event after it, before any other is named, carries the same', () => {
    const mapping = fresh();
    feed(mapping, [[{ type: 'conversation', conversationId: 'c-moved' }, 0]]);
    feed(mapping, [[{ type: 'session-ended' }, 10]]);

    expect(
      feed(mapping, [[{ type: 'compaction-ended', done: { trigger: 'manual' } }, 20]]),
    ).toEqual([
      { type: 'compacted', key: KEY, conversation: 'c-moved', at: at(20), trigger: 'manual' },
    ]);
  });
});

describe("a key's move to a new conversation, told live", () => {
  const LEFT = '0b6f6c4e-6a4e-4e0a-8d0e-3c1e5b9a2f01';
  const NEW = '9c2d1a7e-1f3b-4f5a-9a8c-7e6d5c4b3a21';
  const run = at(0);

  /** A fresh mapping of the key, made with a conversation. */
  const mappingIn = (conversation: string): ActivityMapping =>
    createActivityMapping({ key: KEY, conversation, sourceOf: () => 'terminal' });

  it("a launch's note naming the conversation left: the marker with the launch's reason and time, no turn; the next event in the new one", () => {
    const told = feed(mappingIn(LEFT), [
      [
        {
          type: 'conversation',
          conversationId: NEW,
          began: { left: LEFT, reason: 'fresh-on-request', at: run },
        },
        3000,
      ],
      [prompt('Go'), 4000],
    ]);

    expect(told[0]).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: NEW,
      reason: 'fresh-on-request',
      at: run,
    });
    expect(told[0]).not.toHaveProperty('turn');
    expect(told[1]).toMatchObject({ type: 'prompt', conversation: NEW });
  });

  it('a fresh mapping already made in the new conversation (after a restart, a first activity): the note alone tells the move', () => {
    expect(
      feed(mappingIn(NEW), [
        [
          {
            type: 'conversation',
            conversationId: NEW,
            began: { left: LEFT, reason: 'fresh', at: run },
          },
          3000,
        ],
      ]),
    ).toEqual([
      { type: 'conversation-began', key: KEY, conversation: NEW, reason: 'fresh', at: run },
    ]);
  });

  it.each<[string, string, ActivityFact]>([
    [
      "a note with no conversation left: the key's first",
      LEFT,
      { type: 'conversation', conversationId: NEW, began: { reason: 'fresh', at: run } },
    ],
    [
      'a note whose conversation left is the same',
      NEW,
      { type: 'conversation', conversationId: NEW, began: { left: NEW, reason: 'fresh', at: run } },
    ],
    [
      'no note, in a fresh mapping of that conversation: a resume',
      NEW,
      { type: 'conversation', conversationId: NEW },
    ],
  ])('no marker: %s', (_, made, fact) => {
    expect(feed(mappingIn(made), [[fact, 3000]])).toEqual([]);
  });

  it('the same conversation again, with no note: nothing', () => {
    const mapping = mappingIn(LEFT);
    feed(mapping, [[{ type: 'conversation', conversationId: NEW }, 1000]]);

    expect(feed(mapping, [[{ type: 'conversation', conversationId: NEW }, 2000]])).toEqual([]);
  });

  it("no note, the mapping in another conversation (the agent's own move, a /clear): cleared, at the time heard", () => {
    expect(feed(mappingIn(LEFT), [[{ type: 'conversation', conversationId: NEW }, 5000]])).toEqual([
      { type: 'conversation-began', key: KEY, conversation: NEW, reason: 'cleared', at: at(5000) },
    ]);
  });

  it('once: a second fact naming the conversation, with the same note or none, tells nothing', () => {
    const mapping = mappingIn(LEFT);
    const fact: ActivityFact = {
      type: 'conversation',
      conversationId: NEW,
      began: { left: LEFT, reason: 'fresh', at: run },
    };
    feed(mapping, [[fact, 1000]]);

    expect(feed(mapping, [[fact, 2000]])).toEqual([]);
    expect(feed(mapping, [[{ type: 'conversation', conversationId: NEW }, 3000]])).toEqual([]);
  });
});
