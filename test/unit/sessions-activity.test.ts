import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import type { TypingTerminal } from '../../src/server/driver.ts';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import {
  createSessions,
  LIVENESS_INTERVAL_MS,
  SCREEN_INTERVAL_MS,
  type Sessions,
} from '../../src/server/sessions/sessions.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import {
  createFakeHost,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  type FakeHost,
  type Following,
  holdNoHook,
  PROMPT_PATH,
  type StubDriver,
  stubFolders,
  stubScreen,
  TYPING_PATIENCE_MS,
  WITHDRAWN_COMPACTION,
  withdrawnScreen,
} from '../support/sessions-doubles.ts';

/** What the sessions core hands the activity: the facts it hears, the prompts it sends, its withdrawals, its removals. */

const T0 = new Date('2026-12-03T10:00:00.000Z');
const KEY = 'explain-readme';
const DIRECTORY = '/apps/demo';
const CONVERSATION = '3f2c1a9e-8d4b-4c6a-9e1f-0a7b5c3d2e10';

let host: FakeHost;
let driver: StubDriver;
let activity: Activity;
let sessions: Sessions;
let told: LiveActivityEvent[];

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  host = createFakeHost();
  driver = createStubDriver();
  const asks = createTestAsks();
  activity = createActivity({
    session: (key) => sessions.session(key),
    conversationOf: (key) => sessions.conversationOf(key),
    asks,
  });
  sessions = createSessions({
    host,
    driver,
    hooks: createRecordingHookAccess(),
    folders: stubFolders(),
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => ({
      stateRoots: ['/state'],
      appAddresses: [],
      listener: { host: '127.0.0.1', port: 4000 },
    }),
    holds: createTerminalHolds(),
    asks,
    signal: () => {},
    activity,
  });
  told = [];
  activity.follow(KEY, (event) => told.push(event));
});

afterEach(() => {
  sessions.close();
  activity.close();
  vi.useRealTimers();
});

function hook(path: string): void {
  sessions.receive({ key: KEY, path, body: {} }, holdNoHook);
}

const settle = () => vi.advanceTimersByTimeAsync(0);

/** The prompts told, each as `<source> <text>`. */
function prompts(): string[] {
  return told.flatMap((event) =>
    event.type === 'prompt' ? [`${event.source} ${event.text ?? ''}`] : [],
  );
}

/** Launches a session of the key, with a prompt or none, and brings it past its start. */
async function launched(prompt?: string): Promise<void> {
  const launching = sessions.launch({
    key: KEY,
    directory: DIRECTORY,
    conversationId: CONVERSATION,
    ...(prompt === undefined ? {} : { prompt }),
  });
  launching.catch(() => {});
  await settle();
  hook('/ready');
  if (prompt !== undefined) hook(`${PROMPT_PATH}${driver.promptAsTaken(prompt)}`);
  await launching;
  host.show(KEY, stubScreen('input-box'));
}

/**
 * A driver whose agent reports a typed prompt taken while the driver still
 * waits on it, before the typing resolves, trimmed as Claude Code trims it.
 */
function takenWhileTyping(): void {
  driver.promptAsTaken = (prompt) => prompt.trimEnd();
  driver.typePrompt = async (prompt: string, terminal: TypingTerminal) => {
    const asTaken = driver.promptAsTaken(prompt);
    await terminal.pressKeys(['C-u']);
    await terminal.typeText(asTaken);
    await terminal.pressKeys(['Enter']);
    const taken = terminal.promptTaken(asTaken, TYPING_PATIENCE_MS);
    hook(`${PROMPT_PATH}${asTaken}`);
    return (await taken) ? 'taken' : 'not-taken';
  };
}

describe('the source of a prompt the cockpit sent (the note made before the agent can take it)', () => {
  it("is the app's for a prompt passed on the command line, taken while its terminal is still being started", async () => {
    const starting = host.holdNextStart();
    const launching = sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: CONVERSATION,
      prompt: 'Explain the readme.',
    });
    launching.catch(() => {});
    await settle();
    hook('/ready');
    hook(`${PROMPT_PATH}Explain the readme.`);
    starting.open();
    await launching;

    expect(prompts()).toEqual(['app Explain the readme.']);
  });

  it("is the app's for a first prompt the driver types, noted as the agent will report it", async () => {
    driver.promptFitsLaunch = () => false;
    takenWhileTyping();
    host.show(KEY, stubScreen('input-box'));
    const launching = sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: CONVERSATION,
      prompt: 'Explain the readme.  ',
    });
    await settle();
    hook('/ready');
    await vi.advanceTimersByTimeAsync(SCREEN_INTERVAL_MS);
    await launching;

    expect(prompts()).toEqual(['app Explain the readme.']);
  });

  it("is the app's for a send, its prompt taken while the driver still types it", async () => {
    await launched();
    takenWhileTyping();

    await sessions.send(KEY, 'Explain the tests.\nThen the docs.  ');

    expect(prompts()).toEqual(['app Explain the tests.\nThen the docs.']);
  });

  it("is the terminal's for the text of a send the agent did not take, typed later in the terminal", async () => {
    await launched();
    driver.typePrompt = async () => 'not-taken';
    await expect(sessions.send(KEY, 'Explain the tests.')).rejects.toThrow();

    hook(`${PROMPT_PATH}Explain the tests.`);

    expect(prompts()).toEqual(['terminal Explain the tests.']);
  });

  it("is the terminal's for the text of a run whose launch failed, typed in a later session of the key", async () => {
    driver.failNextLaunch(new Error('No agent.'));
    await expect(
      sessions.launch({
        key: KEY,
        directory: DIRECTORY,
        conversationId: CONVERSATION,
        prompt: 'Go.',
      }),
    ).rejects.toThrow('No agent.');
    await launched();

    hook(`${PROMPT_PATH}Go.`);

    expect(prompts()).toEqual(['terminal Go.']);
  });

  it("is the terminal's for the text of a run whose session ended before the agent took it, typed in a later session", async () => {
    const launching = sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: CONVERSATION,
      prompt: 'Go.',
    });
    launching.catch(() => {});
    await settle();
    hook('/ready');
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(2 * LIVENESS_INTERVAL_MS);
    await launching.catch(() => {});
    expect(sessions.session(KEY)?.state).toBe('ended');
    await launched();

    hook(`${PROMPT_PATH}Go.`);

    expect(prompts()).toEqual(['terminal Go.']);
  });
});

describe('what else the sessions hand the activity', () => {
  it('a typed prompt withdrawn by an early Esc interrupts its turn', async () => {
    await launched();
    hook(`${PROMPT_PATH}Explain the tests.`);
    host.show(KEY, withdrawnScreen('Explain the tests.'));

    await vi.advanceTimersByTimeAsync(SCREEN_INTERVAL_MS);

    expect(sessions.session(KEY)?.state).toBe('idle');
    expect(told.map((event) => event.type)).toEqual(['prompt', 'interrupted']);
  });

  it('a /compact withdrawn by an Esc interrupts no turn: the activity tells nothing of it', async () => {
    await launched();
    hook('/turn-ended');
    hook('/compaction-began');
    told.length = 0;
    host.show(KEY, WITHDRAWN_COMPACTION);

    await vi.advanceTimersByTimeAsync(SCREEN_INTERVAL_MS);

    expect(sessions.session(KEY)?.state).toBe('idle');
    expect(told).toEqual([]);
  });

  it("tells a hook's facts once the session took them: a follower sees the session idle before the turn's end", async () => {
    await launched();
    hook(`${PROMPT_PATH}Explain the tests.`);
    const order: string[] = [];
    sessions.follow((listed) => {
      const state = listed.find((session) => session.key === KEY)?.state;
      if (state !== undefined) order.push(`listed ${state}`);
    });
    activity.follow(KEY, (event) => order.push(`told ${event.type}`));
    order.length = 0;

    hook('/turn-ended');
    hook('/recorded-turn-end');

    expect(order).toEqual(['listed idle', 'told turn-ended']);
  });

  it("forgets the key's events once it is removed: a follow after it is given none of them", async () => {
    await launched('Go.');
    hook('/turn-ended');
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(2 * LIVENESS_INTERVAL_MS);
    expect(told.length).toBeGreaterThan(0);

    expect(sessions.forget(KEY)).toBe(true);
    const after: LiveActivityEvent[] = [];
    activity.follow(KEY, (event) => after.push(event));

    expect(after).toEqual([]);
  });
});

describe("the record read a last time as its following stops: a turn's end never before its last text", () => {
  const LEFT_SPAN = (from: number) => ({ conversation: CONVERSATION, from, to: from + 10 });

  /** The events told, a message as `message <text>`. */
  function toldTypes(): string[] {
    return told.map((event) => (event.type === 'message' ? `message ${event.text}` : event.type));
  }

  it('a session gone: what its record holds unread is told before what was held is let go', async () => {
    await launched('Go.');
    hook(`/conversation/${CONVERSATION}`);
    hook('/turn-ended');
    (driver.follows.at(-1) as Following).lastRead = [
      { type: 'message', text: 'Done.', span: LEFT_SPAN(0) },
      { type: 'recorded', anchor: { turnEnd: true }, span: LEFT_SPAN(10) },
    ];

    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(2 * LIVENESS_INTERVAL_MS);

    expect(sessions.session(KEY)?.state).toBe('ended');
    expect(toldTypes()).toEqual(['prompt', 'message Done.', 'turn-ended']);
  });

  it("a /clear: the conversation left is read a last time, its last text and its turn's end before the marker", async () => {
    await launched('Go.');
    hook(`/conversation/${CONVERSATION}`);
    hook('/turn-ended');
    (driver.follows.at(-1) as Following).lastRead = [
      { type: 'message', text: 'Done.', span: LEFT_SPAN(0) },
      { type: 'recorded', anchor: { turnEnd: true }, span: LEFT_SPAN(10) },
    ];

    hook('/conversation/c-cleared');
    await settle();

    expect(toldTypes()).toEqual(['prompt', 'message Done.', 'turn-ended', 'conversation-began']);
  });
});

describe("a launch's note of the conversation it begins", () => {
  const RUN_AT = '2026-12-03T09:59:00.000Z';
  const began = { left: CONVERSATION, reason: 'fresh-on-request' as const, at: RUN_AT };

  /** Ends the key's first session, whose conversation the activity heard. */
  async function firstSessionOver(): Promise<void> {
    await launched();
    hook(`/conversation/${CONVERSATION}`);
    host.exit(KEY);
    await vi.advanceTimersByTimeAsync(2 * LIVENESS_INTERVAL_MS);
  }

  it("is handed over before the agent runs: the conversation's first hook, heard as it starts, tells the launch's reason", async () => {
    await firstSessionOver();
    const launch = driver.launch.bind(driver);
    driver.launch = async (asked) => {
      const command = await launch(asked);
      hook(`/conversation/${asked.conversationId}`);
      return command;
    };

    const launching = sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: 'c-new',
      began,
    });
    launching.catch(() => {});
    await settle();
    hook('/ready');
    await launching;

    expect(told.filter((event) => event.type === 'conversation-began')).toEqual([
      expect.objectContaining({ conversation: 'c-new', reason: 'fresh-on-request', at: RUN_AT }),
    ]);
  });

  it("tells nothing of a launch that failed after its agent named its conversation and took its prompt: the key's next resume tells no move", async () => {
    await firstSessionOver();
    const before = told.length;
    const start = host.start.bind(host);
    host.start = async () => {
      // The host's start fails late: the agent ran meanwhile, and spoke.
      hook('/conversation/c-new');
      hook(`${PROMPT_PATH}Go.`);
      throw new SessionHostError('host-failed', 'tmux failed to start the session.');
    };
    await expect(
      sessions.launch({
        key: KEY,
        directory: DIRECTORY,
        conversationId: 'c-new',
        began,
        prompt: 'Go.',
      }),
    ).rejects.toThrow('tmux failed');
    host.start = start;

    const resuming = sessions.launch({
      key: KEY,
      directory: DIRECTORY,
      conversationId: CONVERSATION,
      resume: true,
    });
    resuming.catch(() => {});
    await settle();
    hook(`/conversation/${CONVERSATION}`);
    hook('/ready');
    await resuming;
    hook(`${PROMPT_PATH}Again.`);

    expect(told.slice(before).map((event) => [event.type, event.conversation])).toEqual([
      ['prompt', CONVERSATION],
    ]);
  });

  it('tells no move for a launch that fails before its agent reported', async () => {
    await firstSessionOver();
    driver.failNextLaunch(new Error('No tmux.'));

    await expect(
      sessions.launch({ key: KEY, directory: DIRECTORY, conversationId: 'c-new', began }),
    ).rejects.toThrow('No tmux.');

    expect(told.filter((event) => event.type === 'conversation-began')).toEqual([]);
  });
});
