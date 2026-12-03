import { expect, it } from 'vitest';
import { type FollowedEvent, followedActivity } from '../support/activity-events.ts';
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
import { agentWill, askAt, askingCockpit, turnEnded } from './asks-harness.ts';
import {
  type ContractCockpit,
  type ContractCockpitOptions,
  SAID_KEY,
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

it('188 — Esc while a text streams: the text as far as it was written, then the interruption, under the turn', async () => {
  const { cockpit, followed } = await followedCockpit();
  cockpit.api.script(
    streamingTurn(turn('Writing a long answer that will be cut. '.repeat(20)), {
      pieceLength: 12,
      gapMs: 40,
    }),
  );
  await cockpit.say('write long');
  const held = await cockpit.api.heldRequest(1);
  // The agent draws a streaming text once its line is whole: its spinner's count says how far it
  // streamed. Thirty tokens are past the text's first sentence.
  await agentWill(cockpit, () =>
    expect(cockpit.terminal(SAID_KEY).screen()).resolves.toMatch(/↓ ([3-9]\d|\d{3,}) tokens/u),
  );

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

/** Whether the model was told of the tool in a request to the API. */
function offered(cockpit: ContractCockpit, tool: string): boolean {
  return cockpit.api
    .requests()
    .some(
      (request) => request.kind === 'conversation' && JSON.stringify(request.body).includes(tool),
    );
}
