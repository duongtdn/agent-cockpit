import { statSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  type ComparedItem,
  type FollowedEvent,
  followedActivity,
  historyThrough,
  sameAsLive,
} from '../support/activity-events.ts';
import { HOUSE } from '../support/channel-client.ts';
import {
  apiError,
  heldTurn,
  pacedTurn,
  streamingTurn,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import { findTranscript } from '../support/transcript-files.ts';
import { agentWill, askAt, askingCockpit, turnEnded } from './asks-harness.ts';
import {
  type ContractCockpit,
  type ContractCockpitOptions,
  SAID_KEY,
  SAY,
  sessionAfter,
  startContractCockpit,
} from './cockpit-harness.ts';

/**
 * A session's activity, met by a cockpit with the driver's own launch and
 * hooks: each event type as the pinned agent's hooks and transcript tell
 * it, followed from before the launch.
 */

/** A cockpit whose key's activity is followed from before the launch. */
async function followedCockpit(options?: ContractCockpitOptions) {
  const cockpit = await startContractCockpit(options);
  const followed = followedActivity();
  cockpit.cockpit.activity.follow(SAID_KEY, followed.onEvent);
  return { cockpit, followed };
}

/** Waits for an event of the key's under the agent's bound; an unscripted request fails it at once. */
function eventOf(
  cockpit: ContractCockpit,
  followed: ReturnType<typeof followedActivity>,
  test: (event: FollowedEvent) => boolean,
): Promise<FollowedEvent> {
  return agentWill(cockpit, () => {
    const found = followed.events.find(test);
    if (found === undefined) throw new Error('The activity told no such event yet.');
    return found;
  });
}

/** The fields every event carries, the time and the cursor any. */
const common = (turnOf?: string) => ({
  key: SAID_KEY,
  conversation: expect.any(String),
  at: expect.any(String),
  cursor: expect.any(String),
  ...(turnOf === undefined ? {} : { turn: turnOf }),
});

const aDuration = expect.any(Number);

/** The turn the first prompt of the events opened. */
function turnOf(events: readonly FollowedEvent[]): string {
  const prompt = events.find((event) => event.type === 'prompt');
  if (prompt?.turn === undefined) throw new Error('No prompt opened a turn.');
  return prompt.turn;
}

it('180 — A run: its prompt the app’s, byte for byte; its texts as messages in the agent’s order, each before the start of the tool its reply calls and the last before the turn’s end, at the time the agent recorded it; a call that runs and one that fails, each with its time; the turn’s end with its time', async () => {
  const { cockpit, followed } = await followedCockpit({
    driver: { permissions: { allow: ['Bash'] } },
  });
  cockpit.api.script(
    pacedTurn(turn('I look first.', toolUse('Bash', { command: 'true', description: 'Nothing' })), {
      pieceLength: 4,
      gapMs: 20,
    }),
    turn('Now it fails.', toolUse('Bash', { command: 'exit 3', description: 'Fail on purpose' })),
    turn('Done.'),
  );

  await cockpit.say('look\tthen  ');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const events = followed.events;
  const turnId = turnOf(events);
  const run = (call: string, summary: string) => ({ call, tool: 'Bash', summary });
  const started = events.filter((event) => event.type === 'tool-started');
  const [first, second] = started.map((event) => (event.type === 'tool-started' ? event.call : ''));
  const recordedAt = (text: string) => {
    const entry = cockpit
      .terminal(SAID_KEY)
      .transcript()
      .find(
        (each) =>
          each.type === 'assistant' &&
          JSON.stringify((each.message as { content: unknown }).content).includes(text),
      );
    return entry?.timestamp;
  };
  const message = (text: string) => ({
    type: 'message',
    ...common(turnId),
    at: recordedAt(text),
    text,
  });
  expect(events).toEqual([
    { type: 'prompt', ...common(turnId), source: 'app', text: 'look\tthen  ' },
    message('I look first.'),
    { type: 'tool-started', ...common(turnId), ...run(first ?? '', 'Nothing') },
    {
      type: 'tool-finished',
      ...common(turnId),
      ...run(first ?? '', 'Nothing'),
      outcome: 'done',
      durationMs: aDuration,
    },
    message('Now it fails.'),
    { type: 'tool-started', ...common(turnId), ...run(second ?? '', 'Fail on purpose') },
    {
      type: 'tool-finished',
      ...common(turnId),
      ...run(second ?? '', 'Fail on purpose'),
      outcome: 'failed',
      error: 'Exit code 3',
      durationMs: aDuration,
    },
    message('Done.'),
    { type: 'turn-ended', ...common(turnId), durationMs: aDuration },
  ]);
  expect(recordedAt('Done.')).toEqual(expect.any(String));
});

it('181 — A prompt typed in the terminal is the terminal’s; a send of two lines and trailing spaces, typed by the driver, is the app’s, as the agent took it', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('First.'), turn('Typed.'), turn('Sent.'));
  await cockpit.say('first');
  await turnEnded(cockpit, 'First.');

  await cockpit.submitInTerminal(SAID_KEY, 'typed by a person');
  await turnEnded(cockpit, 'Typed.');
  await cockpit.send(SAID_KEY, 'two lines\nand spaces  ');
  await turnEnded(cockpit, 'Sent.');
  await eventOf(cockpit, followed, (event) => event.type === 'message' && event.text === 'Sent.');

  const prompts = followed.events.filter((event) => event.type === 'prompt');
  expect(prompts).toEqual([
    expect.objectContaining({ source: 'app', text: 'first' }),
    expect.objectContaining({ source: 'terminal', text: 'typed by a person' }),
    expect.objectContaining({ source: 'app', text: 'two lines\nand spaces' }),
  ]);
});

it('182 — A call the app denies ends failed, the agent’s response its error', async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  const followed = followedActivity();
  cockpit.cockpit.activity.follow(SAID_KEY, followed.onEvent);
  cockpit.api.script(
    turn(toolUse('Bash', { command: 'touch b', description: 'Create b' })),
    turn('Not made.'),
  );
  await cockpit.say('make b');
  const ask = await askAt(asking, 0);

  await cockpit.cockpit.asks.answer(ask.id, { allow: false, message: 'Not now' });
  await turnEnded(cockpit, 'Not made.');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const finished = followed.events.filter((event) => event.type === 'tool-finished');
  expect(finished).toEqual([
    expect.objectContaining({
      tool: 'Bash',
      summary: 'Create b',
      outcome: 'failed',
      error: expect.stringContaining('Not now'),
    }),
  ]);
});

it('183 — An ask: opened as the asks told it, then settled by the app, between its call’s start and end', async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  const followed = followedActivity();
  cockpit.cockpit.activity.follow(SAID_KEY, followed.onEvent);
  cockpit.api.script(
    turn(toolUse('Bash', { command: 'touch b', description: 'Create b' })),
    turn('Made b.'),
  );
  await cockpit.say('make b');
  const ask = await askAt(asking, 0);

  await cockpit.cockpit.asks.answer(ask.id, { allow: true });
  await turnEnded(cockpit, 'Made b.');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const turnId = turnOf(followed.events);
  expect(followed.events.map((event) => event.type)).toEqual([
    'prompt',
    'tool-started',
    'ask-opened',
    'ask-settled',
    'tool-finished',
    'message',
    'turn-ended',
  ]);
  expect(followed.events[2]).toEqual({ type: 'ask-opened', ...common(turnId), ask });
  expect(followed.events[3]).toEqual({
    type: 'ask-settled',
    ...common(turnId),
    id: ask.id,
    by: 'app',
  });
});

it(
  '184 — The channel: a notice accepted, with its id, the agent’s call and the arguments sent; a call its schema refuses, with no id, then its call ended failed',
  async () => {
    const { cockpit, followed } = await followedCockpit({ channel: HOUSE });
    const tool = (message: string) => `mcp__${cockpit.name}__${message}`;
    cockpit.channel.on('publishModel', () => {});
    cockpit.api.script(turn('Hello.'));
    await cockpit.say('hi');
    await turnEnded(cockpit, 'Hello.');
    for (let round = 1; !offered(cockpit, tool('publishModel')); round++) {
      cockpit.api.script(turn(`Ready ${round}.`));
      await cockpit.send(SAID_KEY, `ready ${round}?`);
      await turnEnded(cockpit, `Ready ${round}.`);
    }
    cockpit.api.script(
      turn(toolUse(tool('publishModel'), { rooms: [{ name: 'Hall' }] })),
      turn(toolUse(tool('publishModel'), { rooms: 'none' })),
      turn('Published.'),
    );

    await cockpit.send(SAID_KEY, 'publish the model');
    await turnEnded(cockpit, 'Published.');
    await eventOf(
      cockpit,
      followed,
      (event) => event.type === 'message' && event.text === 'Published.',
    );

    const calls = followed.events.filter((event) => event.type === 'channel-call');
    const started = followed.events.filter(
      (event) => event.type === 'tool-started' && event.tool === tool('publishModel'),
    );
    const refs = started.map((event) => (event.type === 'tool-started' ? event.call : ''));
    expect(calls).toEqual([
      expect.objectContaining({
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: [{ name: 'Hall' }] },
        call: refs[0],
        id: expect.any(String),
      }),
      expect.objectContaining({
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: 'none' },
        call: refs[1],
      }),
    ]);
    expect(calls[1]).not.toHaveProperty('id');
    const refusedEnd = followed.events.find(
      (event) => event.type === 'tool-finished' && event.call === refs[1],
    );
    expect(refusedEnd).toMatchObject({ outcome: 'failed' });
  },
  PATIENCE.longContractTest,
);

it('185 — A background task: started with its description, finished with its last message; the notification’s prompt the agent’s, with no text; none of the task’s own tools or texts', async () => {
  const { cockpit, followed } = await followedCockpit({
    driver: { permissions: { allow: ['Bash'] } },
  });
  const TASK_PROMPT = 'Count the files.';
  cockpit.api.script(
    turn(
      'Starting a task.',
      toolUse('Agent', {
        description: 'Count files',
        prompt: TASK_PROMPT,
        subagent_type: 'general-purpose',
        run_in_background: true,
      }),
    ),
    turn('Started.'),
    turn('Noted.'),
  );
  cockpit.api.scriptConversation(
    TASK_PROMPT,
    heldTurn(turn('Counting.', toolUse('Bash', { command: 'true', description: 'Count' }))),
    turn('Counted.'),
  );
  await cockpit.say('start a task');
  await cockpit.sessionIn(SAID_KEY, 'idle');
  const held = await cockpit.api.heldRequest();
  held.release();
  await eventOf(cockpit, followed, (event) => event.type === 'message' && event.text === 'Noted.');

  const events = followed.events;
  const started = events.find((event) => event.type === 'task-started');
  expect(started).toMatchObject({
    task: { id: expect.any(String), type: 'general-purpose', description: 'Count files' },
  });
  // Started in the turn that called it: under that turn, as every event between a prompt and its end.
  const calling = events.find((event) => event.type === 'prompt');
  expect(calling?.turn).toEqual(expect.any(String));
  expect(started?.turn).toBe(calling?.turn);
  expect(events.find((event) => event.type === 'task-finished')).toMatchObject({
    task: started?.type === 'task-started' ? started.task : {},
    lastMessage: 'Counted.',
  });
  const prompts = events.filter((event) => event.type === 'prompt');
  expect(prompts.map((event) => event.type === 'prompt' && event.source)).toEqual(['app', 'agent']);
  expect(prompts[1]).not.toHaveProperty('text');
  expect(
    events
      .filter((event) => event.type === 'tool-started')
      .map((event) => event.type === 'tool-started' && event.tool),
  ).toEqual(['Agent']);
  expect(
    events
      .filter((event) => event.type === 'message')
      .map((event) => event.type === 'message' && event.text),
  ).not.toContain('Counting.');
});

it('186 — /compact typed while idle: compacted, manual, of no turn; nothing of its helpers', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('Something to compact.'), turn('The summary.'), turn('The summary.'));
  await cockpit.say('say one line');
  await turnEnded(cockpit, 'Something to compact.');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');
  const from = cockpit.timeline.length;
  const told = followed.events.length;

  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  await sessionAfter(cockpit, 'idle', from);
  await eventOf(cockpit, followed, (event) => event.type === 'compacted');

  expect(followed.events.slice(told)).toEqual([
    { type: 'compacted', ...common(), trigger: 'manual' },
  ]);
});

it('187 — A turn failing on an API error: its end with the error and its time; no message', async () => {
  const { cockpit, followed } = await followedCockpit({
    shim: { variables: { CLAUDE_CODE_MAX_RETRIES: '0' } },
  });
  cockpit.api.script(apiError(500));

  await cockpit.say('fail now');
  const ended = await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const turnId = turnOf(followed.events);
  expect(ended).toEqual({
    type: 'turn-ended',
    ...common(turnId),
    durationMs: aDuration,
    error: { kind: 'server', message: expect.stringMatching(/\S/) },
  });
  expect(followed.events.map((event) => event.type)).toEqual(['prompt', 'turn-ended']);
});

/** The text a row streams and cuts with an Esc: one sentence, said again and again. */
const CUT_SENTENCE = 'Writing a long answer that will be cut.';
const CUT_TEXT = `${CUT_SENTENCE} `.repeat(20);

/**
 * Waits until the terminal shows the text the row scripted past its first
 * sentence: the stream is then under way, and the text is the test's own.
 */
async function untilCutTextShown(cockpit: ContractCockpit): Promise<void> {
  await agentWill(cockpit, async () => {
    const screen = (await cockpit.terminal(SAID_KEY).screen()).replace(/\s+/gu, ' ');
    expect(screen).toContain(`${CUT_SENTENCE} Writing`);
  });
}

it('188 — Esc while a text streams: the text as far as it was written, then the interruption, under the turn', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(
    streamingTurn(turn(CUT_TEXT), {
      pieceLength: 12,
      gapMs: 40,
    }),
  );
  await cockpit.say('write long');
  const held = await cockpit.api.heldRequest(1);
  await untilCutTextShown(cockpit);

  await cockpit.terminal(SAID_KEY).press('Escape');
  const interrupted = await eventOf(cockpit, followed, (event) => event.type === 'interrupted');
  held.release();

  const turnId = turnOf(followed.events);
  const cut = followed.events.find((event) => event.type === 'message');
  expect(followed.events.map((event) => event.type)).toEqual(['prompt', 'message', 'interrupted']);
  expect(cut).toEqual({
    type: 'message',
    ...common(turnId),
    text: expect.stringMatching(/^Writing a long answer that will be cut\./),
  });
  expect(interrupted).toEqual({ type: 'interrupted', ...common(turnId) });
});

/**
 * The key's history, read whole once the turns ended, beside what the
 * follow gave: the same, as the history's rules compare them, and holding
 * each type named.
 */
async function sameInHistory(
  cockpit: ContractCockpit,
  followed: ReturnType<typeof followedActivity>,
  types: readonly string[],
): Promise<{ items: Readonly<Record<string, unknown>>[]; compared: ComparedItem[] }> {
  const items = await historyThrough(cockpit.cockpit.activity, SAID_KEY);
  const [live, compared] = sameAsLive(followed.events, items);
  expect(compared.length).toBeGreaterThan(0);
  expect(compared.map((item) => item.type)).toEqual(expect.arrayContaining([...types]));
  expect(compared).toEqual(live);
  return { items, compared };
}

it(
  '189 — History of a run with texts, a call that runs and one that fails, and the channel’s calls accepted and refused: what the follow told, read from the record; its channel calls with no id',
  async () => {
    const { cockpit, followed } = await followedCockpit({
      channel: HOUSE,
      driver: { permissions: { allow: ['Bash'] } },
    });
    const tool = (message: string) => `mcp__${cockpit.name}__${message}`;
    cockpit.channel.on('publishModel', () => {});
    cockpit.api.script(
      turn('I look first.', toolUse('Bash', { command: 'true', description: 'Nothing' })),
      turn('Now it fails.', toolUse('Bash', { command: 'exit 3', description: 'Fail on purpose' })),
      turn('Done.'),
    );
    await cockpit.say('look then');
    await turnEnded(cockpit, 'Done.');
    for (let round = 1; !offered(cockpit, tool('publishModel')); round++) {
      cockpit.api.script(turn(`Ready ${round}.`));
      await cockpit.send(SAID_KEY, `ready ${round}?`);
      await turnEnded(cockpit, `Ready ${round}.`);
    }
    cockpit.api.script(
      turn(toolUse(tool('publishModel'), { rooms: [{ name: 'Hall' }] })),
      turn(toolUse(tool('publishModel'), { rooms: 'none' })),
      turn('Published.'),
    );
    await cockpit.send(SAID_KEY, 'publish the model');
    await turnEnded(cockpit, 'Published.');
    await eventOf(
      cockpit,
      followed,
      (event) => event.type === 'message' && event.text === 'Published.',
    );
    await eventOf(
      cockpit,
      followed,
      (event) =>
        event.type === 'turn-ended' &&
        followed.events.indexOf(event) >
          followed.events.findIndex(
            (each) => each.type === 'message' && each.text === 'Published.',
          ),
    );

    const { items, compared } = await sameInHistory(cockpit, followed, [
      'prompt',
      'message',
      'tool-started',
      'tool-finished',
      'channel-call',
      'turn-ended',
    ]);
    expect(
      compared.filter((item) => item.type === 'tool-finished').map((item) => item.outcome),
    ).toEqual(expect.arrayContaining(['done', 'failed']));
    expect(
      compared.find((item) => item.type === 'tool-finished' && item.outcome === 'failed'),
    ).toMatchObject({
      error: 'Exit code 3',
    });
    const calls = items.filter((item) => item.type === 'channel-call');
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).not.toHaveProperty('id');
  },
  PATIENCE.longContractTest,
);

it('190 — History tells a prompt the app sent the app’s and one typed in the terminal the terminal’s, as live did', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('First.'), turn('Typed.'));
  await cockpit.say('first');
  await turnEnded(cockpit, 'First.');
  await cockpit.submitInTerminal(SAID_KEY, 'typed by a person');
  await turnEnded(cockpit, 'Typed.');
  await eventOf(cockpit, followed, (event) => event.type === 'message' && event.text === 'Typed.');

  const { compared } = await sameInHistory(cockpit, followed, ['prompt']);
  expect(compared.filter((item) => item.type === 'prompt').map((item) => item.source)).toEqual([
    'app',
    'terminal',
  ]);
});

it('191 — History of a turn failing on an API error: its end with the same error as live', async () => {
  const { cockpit, followed } = await followedCockpit({
    shim: { variables: { CLAUDE_CODE_MAX_RETRIES: '0' } },
  });
  cockpit.api.script(apiError(500));
  await cockpit.say('fail now');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const { compared } = await sameInHistory(cockpit, followed, ['prompt', 'turn-ended']);
  expect(compared.at(-1)).toMatchObject({
    error: { kind: 'server', message: expect.stringMatching(/\S/) },
  });
});

it('192 — History of an Esc while a text streams: the cut text and the interruption, in the same turn, as live', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(
    streamingTurn(turn(CUT_TEXT), {
      pieceLength: 12,
      gapMs: 40,
    }),
  );
  await cockpit.say('write long');
  const held = await cockpit.api.heldRequest(1);
  await untilCutTextShown(cockpit);
  await cockpit.terminal(SAID_KEY).press('Escape');
  await eventOf(cockpit, followed, (event) => event.type === 'interrupted');
  held.release();

  const { compared } = await sameInHistory(cockpit, followed, ['prompt', 'message', 'interrupted']);
  expect(new Set(compared.map((item) => item.turn))).toEqual(new Set([turnOf(followed.events)]));
});

it('193 — History of /compact typed while idle: compacted, manual, of no turn, as live', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('Something to compact.'), turn('The summary.'), turn('The summary.'));
  await cockpit.say('say one line');
  await turnEnded(cockpit, 'Something to compact.');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  await sessionAfter(cockpit, 'idle', from);
  await eventOf(cockpit, followed, (event) => event.type === 'compacted');

  const { compared } = await sameInHistory(cockpit, followed, ['compacted']);
  const compacted = compared.find((item) => item.type === 'compacted');
  expect(compacted).toMatchObject({ trigger: 'manual' });
  expect(compacted).not.toHaveProperty('turn');
});

it('194 — History of a background task: its start and finish in the key’s line as live; its own activity read from its own record, in the key’s conversation, of no turn', async () => {
  const { cockpit, followed } = await followedCockpit({
    driver: { permissions: { allow: ['Bash'] } },
  });
  const TASK_PROMPT = 'Count the files.';
  cockpit.api.script(
    turn(
      'Starting a task.',
      toolUse('Agent', {
        description: 'Count files',
        prompt: TASK_PROMPT,
        subagent_type: 'general-purpose',
        run_in_background: true,
      }),
    ),
    turn('Started.'),
    turn('Noted.'),
  );
  cockpit.api.scriptConversation(
    TASK_PROMPT,
    heldTurn(turn('Counting.', toolUse('Bash', { command: 'true', description: 'Count' }))),
    turn('Counted.'),
  );
  await cockpit.say('start a task');
  await cockpit.sessionIn(SAID_KEY, 'idle');
  const held = await cockpit.api.heldRequest();
  held.release();
  await eventOf(cockpit, followed, (event) => event.type === 'message' && event.text === 'Noted.');
  await eventOf(
    cockpit,
    followed,
    (event) =>
      event.type === 'turn-ended' &&
      followed.events.indexOf(event) >
        followed.events.findIndex((each) => each.type === 'message' && each.text === 'Noted.'),
  );

  const { compared } = await sameInHistory(cockpit, followed, ['task-started', 'task-finished']);
  const started = compared.find((item) => item.type === 'task-started') as { task: { id: string } };
  expect(started).toMatchObject({ task: { type: 'general-purpose', description: 'Count files' } });
  expect(compared.find((item) => item.type === 'task-finished')).toMatchObject({
    lastMessage: 'Counted.',
  });
  const own = await historyThrough(cockpit.cockpit.activity, SAID_KEY, undefined, {
    task: started.task.id,
  });
  const conversation = cockpit.conversationOf(SAID_KEY);
  expect(own.map((item) => (item.type === 'message' ? `message ${item.text}` : item.type))).toEqual(
    ['message Counting.', 'tool-started', 'tool-finished', 'message Counted.'],
  );
  for (const item of own) {
    expect(item).toMatchObject({ key: SAID_KEY, conversation });
    expect(item).not.toHaveProperty('turn');
  }
});

it('195 — History of a call the app denies: its end failed with the app’s message, as live', async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  const followed = followedActivity();
  cockpit.cockpit.activity.follow(SAID_KEY, followed.onEvent);
  cockpit.api.script(
    turn(toolUse('Bash', { command: 'touch b', description: 'Create b' })),
    turn('Not made.'),
  );
  await cockpit.say('make b');
  const ask = await askAt(asking, 0);
  await cockpit.cockpit.asks.answer(ask.id, { allow: false, message: 'Keep the old API.' });
  await turnEnded(cockpit, 'Not made.');
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');

  const { compared } = await sameInHistory(cockpit, followed, ['tool-finished']);
  expect(compared.find((item) => item.type === 'tool-finished')).toMatchObject({
    outcome: 'failed',
    error: 'Keep the old API.',
  });
});

/**
 * The seam at a cursor the follow gave: history through it holds what the
 * follow told up to and including the event at it, as the rules compare them.
 */
async function throughCursor(
  cockpit: ContractCockpit,
  followed: ReturnType<typeof followedActivity>,
  cursor: string,
): Promise<ComparedItem[]> {
  const page = await historyThrough(cockpit.cockpit.activity, SAID_KEY, cursor);
  const index = followed.events.findIndex((event) => event.cursor === cursor);
  const [live, read] = sameAsLive(followed.events.slice(0, index + 1), page);
  expect(read).toEqual(live);
  return read;
}

/** The marker the follow told, and the cursor of the event before it. */
function markerTold(followed: ReturnType<typeof followedActivity>) {
  const index = followed.events.findIndex((event) => event.type === 'conversation-began');
  expect(index).toBeGreaterThan(0);
  return {
    marker: followed.events[index] as FollowedEvent,
    before: (followed.events[index - 1] as FollowedEvent).cursor,
  };
}

it('196 — History of a fresh start: the first conversation, its marker fresh-on-request with its time, live and in history, the second; the live line across both the same', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('One.'), turn('Two.'));
  await cockpit.say('one');
  await turnEnded(cockpit, 'One.');
  // The first turn's end recorded before the fresh start signals its agent: one signalled
  // within a moment of its Stop never writes it, and history then has no end for that turn.
  await eventOf(cockpit, followed, (event) => event.type === 'turn-ended');
  const first = cockpit.conversationOf(SAID_KEY);
  await cockpit.run(SAY.id, { prompt: 'two', key: SAID_KEY }, { fresh: true });
  await turnEnded(cockpit, 'Two.');
  await eventOf(cockpit, followed, (event) => event.type === 'message' && event.text === 'Two.');
  await eventOf(
    cockpit,
    followed,
    (event) => event.type === 'turn-ended' && event.conversation !== first,
  );

  const { items, compared } = await sameInHistory(cockpit, followed, [
    'prompt',
    'message',
    'turn-ended',
    'conversation-began',
  ]);
  const second = cockpit.conversationOf(SAID_KEY);
  const at = compared.findIndex((item) => item.type === 'conversation-began');
  expect(compared[at]).toEqual({
    type: 'conversation-began',
    key: SAID_KEY,
    conversation: second,
    reason: 'fresh-on-request',
  });
  expect(followed.events.find((event) => event.type === 'conversation-began')).toHaveProperty(
    'at',
    expect.any(String),
  );
  expect(items.find((item) => item.type === 'conversation-began')).toHaveProperty(
    'at',
    expect.any(String),
  );
  expect(compared.slice(0, at).every((item) => item.conversation === first)).toBe(true);
  expect(compared[at + 1]).toMatchObject({ type: 'prompt', conversation: second });
  const marker = items.findIndex((item) => item.type === 'conversation-began');
  expect(items.slice(0, marker).every((item) => item.conversation === first)).toBe(true);
  expect(items.slice(marker + 1).every((item) => item.conversation === second)).toBe(true);

  const told = markerTold(followed);
  expect((await throughCursor(cockpit, followed, told.marker.cursor)).at(-1)).toMatchObject({
    type: 'conversation-began',
  });
  expect(
    (await throughCursor(cockpit, followed, told.before)).map((item) => item.type),
  ).not.toContain('conversation-began');
});

it('197 — History of a /clear typed between two prompts: the marker cleared, with its time, live and in history, between them; what follows in the new conversation', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('Before.'), turn('After.'));
  await cockpit.say('before');
  await turnEnded(cockpit, 'Before.');
  const cleared = await cockpit.submitInTerminal(SAID_KEY, '/clear', 'SessionStart');
  const conversation = String(cleared.session_id);
  await cockpit.submitInTerminal(SAID_KEY, 'after');
  await eventOf(
    cockpit,
    followed,
    (event) => event.type === 'turn-ended' && event.conversation === conversation,
  );

  const { items, compared } = await sameInHistory(cockpit, followed, [
    'prompt',
    'message',
    'conversation-began',
  ]);
  expect(compared.find((item) => item.type === 'conversation-began')).toEqual({
    type: 'conversation-began',
    key: SAID_KEY,
    conversation,
    reason: 'cleared',
  });
  expect(followed.events.find((event) => event.type === 'conversation-began')).toHaveProperty(
    'at',
    expect.any(String),
  );
  const marker = items.findIndex((item) => item.type === 'conversation-began');
  expect(items[marker]).toEqual({
    type: 'conversation-began',
    key: SAID_KEY,
    conversation,
    reason: 'cleared',
    at: expect.any(String),
  });
  expect(
    items.slice(0, marker).some((item) => item.type === 'message' && item.text === 'Before.'),
  ).toBe(true);
  expect(items.slice(marker + 1).map((item) => item.conversation)).toEqual(
    items.slice(marker + 1).map(() => conversation),
  );
  expect(
    items.slice(marker + 1).some((item) => item.type === 'message' && item.text === 'After.'),
  ).toBe(true);

  const told = markerTold(followed);
  expect((await throughCursor(cockpit, followed, told.marker.cursor)).at(-1)).toMatchObject({
    type: 'conversation-began',
  });
  expect(
    (await throughCursor(cockpit, followed, told.before)).map((item) => item.type),
  ).not.toContain('conversation-began');
});

it('198 — History of a shell task: its start just before its call’s end, its finish just before the notification’s prompt, at the same places live and in history; no activity of its own', async () => {
  const { cockpit, followed } = await followedCockpit({
    driver: { permissions: { allow: ['Bash'] } },
  });
  cockpit.api.script(
    turn(
      'Starting a shell task.',
      toolUse('Bash', {
        command: 'sleep 2; echo shell-finished',
        description: 'Wait then say',
        run_in_background: true,
      }),
    ),
    turn('Started the shell.'),
    turn('Shell noted.'),
  );
  await cockpit.say('start a shell task');
  await eventOf(
    cockpit,
    followed,
    (event) => event.type === 'message' && event.text === 'Shell noted.',
  );
  await eventOf(
    cockpit,
    followed,
    (event) =>
      event.type === 'turn-ended' &&
      followed.events.indexOf(event) >
        followed.events.findIndex(
          (each) => each.type === 'message' && each.text === 'Shell noted.',
        ),
  );

  const live = followed.events.map((event) => event.type);
  const started = followed.events.find((event) => event.type === 'task-started');
  expect(started).toMatchObject({ task: { type: 'shell', description: 'Wait then say' } });
  expect(live[live.indexOf('task-started') + 1]).toBe('tool-finished');
  expect(followed.events[live.indexOf('task-finished') + 1]).toMatchObject({
    type: 'prompt',
    source: 'agent',
  });
  const { compared } = await sameInHistory(cockpit, followed, ['task-started', 'task-finished']);
  const types = compared.map((item) => item.type);
  expect(types[types.indexOf('task-started') + 1]).toBe('tool-finished');
  expect(compared[types.indexOf('task-finished') + 1]).toMatchObject({
    type: 'prompt',
    source: 'agent',
  });
  // Through the cursors of the start and the finish: the same places.
  for (const event of followed.events.filter(
    (each) => each.type === 'task-started' || each.type === 'task-finished',
  )) {
    const through = await historyThrough(cockpit.cockpit.activity, SAID_KEY, event.cursor);
    expect(through.at(-1)).toMatchObject({ type: event.type });
  }
  const id = started?.type === 'task-started' ? started.task.id : '';
  expect(await cockpit.cockpit.activity.history(SAID_KEY, { task: id })).toEqual({ items: [] });
});

it('199 — History read while a run resumes the conversation ends where the reading began: none of the run’s events, its session’s record begun at the file’s size', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(turn('The first answer.'), turn('The second answer.'));
  await cockpit.say('the first prompt');
  await cockpit.sessionIn(SAID_KEY, 'idle');
  const conversation = cockpit.conversationOf(SAID_KEY);
  await cockpit.exitByItself(SAID_KEY, conversation);
  const before = followed.events.length;
  const size = statSync(findTranscript(cockpit.configFolder, conversation) as string).size;
  const open = cockpit.holdRecordReading(1);

  const page = cockpit.cockpit.activity.history(SAID_KEY);
  await cockpit.say('the second prompt');
  await turnEnded(cockpit, 'The second answer.');
  await eventOf(
    cockpit,
    followed,
    (event) => event.type === 'message' && event.text === 'The second answer.',
  );
  open();

  const items = (await page).items;
  const [liveBefore, compared] = sameAsLive(followed.events.slice(0, before), items);
  expect(compared).toEqual(liveBefore);
  expect(items.some((item) => item.type === 'prompt' && item.text === 'the second prompt')).toBe(
    false,
  );
  const begun = cockpit.timeline.flatMap((moment) =>
    'told' in moment ? moment.told.filter((fact) => fact.type === 'record-begun') : [],
  );
  expect(begun.at(-1)).toEqual({ type: 'record-begun', conversation, from: size });
});

/** Whether the model was told of the tool in a request to the API. */
function offered(cockpit: ContractCockpit, tool: string): boolean {
  return cockpit.api
    .requests()
    .some(
      (request) => request.kind === 'conversation' && JSON.stringify(request.body).includes(tool),
    );
}
