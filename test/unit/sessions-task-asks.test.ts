import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asks } from '../../src/server/asks/asks.ts';
import { ATTACH_INTERVAL_MS } from '../../src/server/sessions/attach-watch.ts';
import type { JobRuns } from '../../src/server/sessions/job-runs.ts';
import {
  createSessions,
  LIVENESS_INTERVAL_MS,
  SCREEN_INTERVAL_MS,
  type Sessions,
} from '../../src/server/sessions/sessions.ts';
import { openUnitsOfWork, type UnitsOfWork } from '../../src/server/sessions/units-of-work.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import type { Ask, AskSettled } from '../../src/shared/ask.ts';
import type { EndResult, InterruptResult, Session } from '../../src/shared/session.ts';
import {
  ASK_PATH,
  askSettledPath,
  CALL_FINISHED_PATH,
  createFakeHolds,
  createFakeHost,
  createMemoryRecords,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  ELICITED_PATH,
  type FakeHeldHook,
  type FakeHolds,
  type FakeHost,
  PROMPT_PATH,
  STUB_CANCEL,
  STUB_FORM_ACCEPT,
  STUB_TASK_TYPE,
  type StubDriver,
  stubFolders,
  stubScreen,
  taskAskPath,
  taskBatchEndedPath,
  taskElicitedPath,
  withdrawnScreen,
} from '../support/sessions-doubles.ts';

// A background task's asks in the core: routed by the terminals attached, handed to the
// terminal when one attaches, kept out of what the session's own turn settles, and the
// interrupt and the end beside them. The stub driver reads a task's ask from its path.

const T0 = new Date('2026-11-29T10:00:00.000Z');
const KEY = 'explain-readme';
const DIRECTORY = '/apps/demo';
const PROMPT = 'Explain README.md';
const TASK = 'a1';
const OTHER_TASK = 'b2';

let host: FakeHost;
let driver: StubDriver;
let asks: Asks;
let holds: FakeHolds;
let sessions: Sessions;
let told: AskSettled[];
let signals: string[];

/** Esc by another name: the stub's keys for an ask answerable in the terminal only, told apart from the busy keys. */
const TERMINAL_ASK_KEYS = ['C-['];

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  host = createFakeHost();
  driver = createStubDriver();
  Object.assign(driver, {
    interrupting: { ...driver.interrupting, terminalAsk: { keys: TERMINAL_ASK_KEYS } },
  });
  asks = createTestAsks();
  holds = createFakeHolds();
  told = [];
  signals = [];
  asks.on('settled', (settled) => void told.push(settled));
  sessions = testSessions();
});

afterEach(() => {
  sessions.close();
  vi.useRealTimers();
});

function testSessions(elicitations?: 'terminal' | 'app'): Sessions {
  return createSessions({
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
    signal: (pid, signal) => void signals.push(`${pid} ${signal}`),
    ...(elicitations === undefined ? {} : { elicitations }),
  });
}

function takingElicitations(elicitations: 'terminal' | 'app'): void {
  sessions.close();
  sessions = testSessions(elicitations);
}

function hook(path: string, key = KEY): void {
  sessions.receive({ key, path, body: {} }, holds.hold);
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const later = () => vi.advanceTimersByTimeAsync(1_000);
const tick = () => vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
const nowIso = () => new Date().toISOString();

function recordInterruption(): void {
  driver.follows.at(-1)?.report([{ type: 'interrupted' }]);
}

async function busySession(key = KEY): Promise<void> {
  const launched = sessions.launch({ key, directory: DIRECTORY, conversationId: `c-${key}` });
  await settle();
  hook('/ready', key);
  await launched;
  host.show(key, stubScreen('input-box'));
  hook(`${PROMPT_PATH}${PROMPT}`, key);
  host.show(key, 'the agent at work');
}

/** Brings the session to `idle` with its last message, task {@link TASK} running in the background. */
async function idleSession(): Promise<void> {
  await busySession();
  hook('/turn-ended-with-a-task');
}

function sessionOf(): Session | undefined {
  return sessions.session(KEY);
}

function writes(): string[] {
  return host.writes
    .filter((write) => write.startsWith(`${KEY} `))
    .map((write) => write.slice(KEY.length + 1));
}

function pendingAsk(id: string): Ask | undefined {
  return asks.pending(KEY).find((ask) => ask.id === id);
}

/** A held ask of the session's own: its id and its hook. */
function ownAsked(ref: string, path = ASK_PATH): { id: string; held: FakeHeldHook } {
  const before = holds.held.length;
  hook(`${path}${ref}`);
  const held = holds.held[before];
  const id = asks.pending(KEY).at(-1)?.id;
  if (held === undefined || id === undefined) throw new Error(`No ask opened for ${ref}.`);
  return { id, held };
}

/** An own form let go to the terminal: its id. */
function ownElicitedInTerminal(ref: string): string {
  hook(`${ELICITED_PATH}${ref}`);
  const id = asks.pending(KEY).at(-1)?.id;
  if (id === undefined) throw new Error(`No ask opened for ${ref}.`);
  return id;
}

/**
 * A background task asks, with this many terminals counted: its hook, held at once, and the
 * ask it opened once the count settled.
 */
async function taskAsked(
  ref: string,
  { task = TASK, attached = 0, path = taskAskPath } = {},
): Promise<{ id: string; held: FakeHeldHook }> {
  host.attachTerminals(KEY, attached);
  const before = holds.held.length;
  hook(path(task, ref));
  await settle();
  const held = holds.held[before];
  const id = asks.pending(KEY).at(-1)?.id;
  if (held === undefined || id === undefined)
    throw new Error(`No hook held, or no ask opened, for ${ref}.`);
  return { id, held };
}

function interrupting(): Promise<InterruptResult> {
  const result = sessions.interrupt(KEY);
  result.catch(() => {});
  return result;
}

function ending(): Promise<EndResult> {
  const result = sessions.interruptAndEnd(KEY, 'app');
  result.catch(() => {});
  return result;
}

async function exits(): Promise<void> {
  host.exit(KEY);
  await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
}

/** The refusal a promise rejected with, as its code and fields. */
async function refusalOf(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error === undefined) throw new Error('It was not refused.');
  return { ...(error as Record<string, unknown>) };
}

const TASK_CONTENT = {
  kind: 'permission',
  tool: 'Bash',
  task: { id: TASK, type: STUB_TASK_TYPE },
};

describe("a background task's ask, opened", () => {
  it('with no terminal attached: its hook held at once, no ask until the count settles; then one the app can answer, naming the task; the app’s allow written to the hook, settled `app`', async () => {
    await busySession();
    const counted = host.holdNextCount();
    hook(taskAskPath(TASK, 'call-t'));

    expect(holds.held).toHaveLength(1);
    expect(asks.pending(KEY)).toEqual([]);
    counted.open();
    await settle();

    const [ask] = asks.pending(KEY);
    expect(ask).toMatchObject({ ...TASK_CONTENT, answerable: 'app' });
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'ask', id: ask?.id }],
    });
    await asks.answer(ask?.id ?? '', { allow: true });
    expect(holds.held[0]?.replies).toEqual([driver.answerReply(ask as never, { allow: true })]);
    expect(told).toEqual([{ id: ask?.id, key: KEY, by: 'app' }]);
  });

  it('with a terminal attached: let go to it, its hook released `{}` once and never closed with a reply; the session waits on the terminal; the app’s answer refused `terminal-only`', async () => {
    await busySession();
    const { id, held } = await taskAsked('call-t', { attached: 1 });

    expect(pendingAsk(id)).toMatchObject({ answerable: 'terminal' });
    expect(held.releases).toBe(1);
    expect(held.replies).toEqual([]);
    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [{ kind: 'terminal', id }] });
    expect((await refusalOf(asks.answer(id, { allow: true }))).code).toBe('terminal-only');
  });

  it('held for the app when the count fails, and watched: counted again at the next interval', async () => {
    await busySession();
    host.failNextCount(new Error('tmux failed.'));
    const { id, held } = await taskAsked('call-t');
    const counts = host.countsOf(KEY);

    expect(pendingAsk(id)?.answerable).toBe('app');
    expect(held.end).toBe('open');
    await tick();
    expect(host.countsOf(KEY)).toBe(counts + 1);
  });

  it('opens nothing when the agent closes its hook while the count is out: nothing told, nothing written', async () => {
    await busySession();
    const counted = host.holdNextCount();
    hook(taskAskPath(TASK, 'call-t'));
    holds.held[0]?.closeByAgent();

    counted.open();
    await settle();

    expect(asks.pending(KEY)).toEqual([]);
    expect(told).toEqual([]);
    expect(holds.held[0]?.replies).toEqual([]);
  });

  it.each([
    ['ended by the cockpit', () => void sessions.end(KEY, 'app').catch(() => {})],
    ['gone', () => host.exit(KEY)],
  ])(
    'opens nothing when its session is %s while the count is out: its hook released',
    async (_, end) => {
      await busySession();
      const counted = host.holdNextCount();
      hook(taskAskPath(TASK, 'call-t'));

      end();
      await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
      counted.open();
      await settle();

      expect(asks.pending(KEY)).toEqual([]);
      expect(holds.held[0]?.releases).toBe(1);
    },
  );

  it('opens nothing when the cockpit closes while the count is out: nothing told, the hook left to the listener', async () => {
    await busySession();
    const counted = host.holdNextCount();
    hook(taskAskPath(TASK, 'call-t'));

    sessions.close();
    counted.open();
    await settle();

    expect(asks.pending(KEY)).toEqual([]);
    expect(told).toEqual([]);
    expect(holds.held[0]?.replies).toEqual([]);
    expect(holds.held[0]?.releases).toBe(0);
  });

  it.each([0, 1])(
    'of a form, under `elicitations: terminal`: let go at once, no count made, %i terminals attached',
    async (attached) => {
      takingElicitations('terminal');
      await busySession();
      host.attachTerminals(KEY, attached);
      hook(taskElicitedPath(TASK, 'el-1'));
      await settle();

      expect(asks.pending(KEY)).toEqual([
        expect.objectContaining({ kind: 'input', answerable: 'terminal' }),
      ]);
      expect(host.countsOf(KEY)).toBe(0);
    },
  );

  it('of a form, under `elicitations: app`: by the terminals attached, as a permission', async () => {
    takingElicitations('app');
    await busySession();
    const unattached = await taskAsked('el-1', { path: taskElicitedPath });
    const attached = await taskAsked('el-2', { path: taskElicitedPath, attached: 1 });

    expect(pendingAsk(unattached.id)?.answerable).toBe('app');
    expect(pendingAsk(attached.id)?.answerable).toBe('terminal');
  });

  it('on an idle session: `waiting`, then `idle` again once answered, its last message and tasks kept, since the answer', async () => {
    await idleSession();
    const before = sessionOf();
    const { id } = await taskAsked('call-t');
    expect(sessionOf()).toMatchObject({ state: 'waiting', pending: [{ kind: 'ask', id }] });
    await later();

    await asks.answer(id, { allow: true });

    expect(sessionOf()).toEqual({ ...before, since: nowIso() });
  });

  it.each(['terminal', 'app'] as const)(
    "of the session's own (no `letGo`) is held with no count; an own form follows `elicitations: %s` as before",
    async (elicitations) => {
      takingElicitations(elicitations);
      await busySession();
      ownAsked('call-1');
      hook(`${ELICITED_PATH}el-1`);
      await settle();

      expect(host.countsOf(KEY)).toBe(0);
      expect(asks.pending(KEY).map((ask) => ask.answerable)).toEqual([
        'app',
        elicitations === 'app' ? 'app' : 'terminal',
      ]);
    },
  );
});

describe("a background task's ask held, handed to a terminal that attaches", () => {
  it('within one interval, not before: given again answerable in the terminal under the same id, its entry `terminal` in its place, since kept, its hook released `{}` once; the app’s answer refused `terminal-only`', async () => {
    await busySession();
    const before = ownAsked('call-1');
    const task = await taskAsked('call-t');
    const after = ownAsked('call-2');
    const since = sessionOf()?.since;
    const followed: Ask[] = [];
    asks.follow(KEY, (ask) => void followed.push(ask));
    followed.length = 0;

    host.attachTerminals(KEY, 1);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS - 1);
    expect(followed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(followed).toEqual([expect.objectContaining({ id: task.id, answerable: 'terminal' })]);
    expect(sessionOf()).toEqual({
      key: KEY,
      state: 'waiting',
      since,
      pending: [
        { kind: 'ask', id: before.id },
        { kind: 'terminal', id: task.id },
        { kind: 'ask', id: after.id },
      ],
    });
    expect(task.held.releases).toBe(1);
    expect(task.held.replies).toEqual([]);
    expect((await refusalOf(asks.answer(task.id, { allow: true }))).code).toBe('terminal-only');
  });

  it('at once when the page’s terminal attaches, with no tick', async () => {
    await busySession();
    const { id } = await taskAsked('call-t');
    host.attachTerminals(KEY, 1);

    await sessions.attach(KEY, { columns: 80, rows: 24 });
    await settle();

    expect(pendingAsk(id)?.answerable).toBe('terminal');
  });

  it('not on a count that failed: the next tick that counts one hands it over', async () => {
    await busySession();
    const { id } = await taskAsked('call-t');
    host.attachTerminals(KEY, 1);
    host.failNextCount(new Error('tmux failed.'));

    await tick();
    expect(pendingAsk(id)?.answerable).toBe('app');
    await tick();
    expect(pendingAsk(id)?.answerable).toBe('terminal');
  });

  it('stays the terminal’s when the terminals detach; nothing is counted once none is held', async () => {
    await busySession();
    const { id } = await taskAsked('call-t');
    host.attachTerminals(KEY, 1);
    await tick();
    host.attachTerminals(KEY, 0);
    const counts = host.countsOf(KEY);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 5);

    expect(pendingAsk(id)?.answerable).toBe('terminal');
    expect(host.countsOf(KEY)).toBe(counts);
  });

  it('two held, one attach: each handed over, in their order', async () => {
    await busySession();
    const first = await taskAsked('call-t1');
    const second = await taskAsked('call-t2', { task: OTHER_TASK });
    const followed: string[] = [];
    asks.follow(KEY, (ask) => void followed.push(ask.id));
    followed.length = 0;

    host.attachTerminals(KEY, 1);
    await tick();

    expect(followed).toEqual([first.id, second.id]);
    expect([first.held.releases, second.held.releases]).toEqual([1, 1]);
  });

  it('answered by the app before the tick that would hand it over: settled `app`, its hook replied, nothing handed over', async () => {
    await busySession();
    const { id, held } = await taskAsked('call-t');
    host.attachTerminals(KEY, 1);

    await asks.answer(id, { allow: true });
    await tick();

    expect(told).toEqual([{ id, key: KEY, by: 'app' }]);
    expect(held.end).toBe('replied');
    expect(held.releases).toBe(0);
  });

  it('handed over before the app’s answer: the answer refused `terminal-only`', async () => {
    await busySession();
    const { id } = await taskAsked('call-t');
    host.attachTerminals(KEY, 1);

    await tick();

    expect((await refusalOf(asks.answer(id, { allow: true }))).code).toBe('terminal-only');
  });

  it.each([
    ['its settlement', async (id: string) => asks.answer(id, { allow: true })],
    [
      'its hand-over',
      async () => {
        host.attachTerminals(KEY, 1);
        await tick();
      },
    ],
    [
      'the session’s end',
      async () => {
        void sessions.end(KEY, 'app').catch(() => {});
        await exits();
      },
    ],
  ])('is watched only while held: counted each interval, no longer after %s', async (_, stop) => {
    await busySession();
    const { id } = await taskAsked('call-t');
    const counts = host.countsOf(KEY);
    await tick();
    await tick();
    expect(host.countsOf(KEY)).toBe(counts + 2);

    await stop(id);
    const stopped = host.countsOf(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 5);

    expect(host.countsOf(KEY)).toBe(stopped);
  });

  it('is counted no more once the cockpit closed', async () => {
    await busySession();
    await taskAsked('call-t');
    const counts = host.countsOf(KEY);

    sessions.close();
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 5);

    expect(host.countsOf(KEY)).toBe(counts);
  });
});

describe("a background task's ask, settled", () => {
  it('not by the session’s own turn’s end: the own ask settled `terminal`, the task’s pending; once answered, `idle` with the turn’s last message', async () => {
    await busySession();
    const own = ownAsked('call-1');
    const task = await taskAsked('call-t');

    hook('/turn-ended');

    expect(told).toEqual([{ id: own.id, key: KEY, by: 'terminal' }]);
    expect(sessionOf()).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'ask', id: task.id }],
    });
    await later();
    await asks.answer(task.id, { allow: true });
    expect(sessionOf()).toEqual({ key: KEY, state: 'idle', since: nowIso(), lastMessage: 'Done.' });
  });

  it('not by an interruption of the own turn (a person’s Esc): the own ask `cancelled`, the task’s pending, its hook open', async () => {
    await busySession();
    const own = ownAsked('call-1');
    const task = await taskAsked('call-t');

    recordInterruption();

    expect(told).toEqual([{ id: own.id, key: KEY, by: 'cancelled' }]);
    expect(pendingAsk(task.id)).toBeDefined();
    expect(task.held.end).toBe('open');
  });

  it.each(['/batch-ended', '/turn-ended', '/turn-failed', 'interrupted'])(
    'by none of the own turn’s %s, held or let go',
    async (event) => {
      await busySession();
      const held = await taskAsked('call-t1');
      const letGo = await taskAsked('call-t2', { attached: 1 });

      if (event === 'interrupted') recordInterruption();
      else hook(event);

      expect(told.map((settled) => settled.id)).not.toContain(held.id);
      expect(told.map((settled) => settled.id)).not.toContain(letGo.id);
    },
  );

  it('at its task’s batch end, `terminal`: that task’s asks only', async () => {
    await busySession();
    const own = ownAsked('call-1');
    const task = await taskAsked('call-t1', { attached: 1 });
    const other = await taskAsked('call-t2', { task: OTHER_TASK, attached: 1 });

    hook(taskBatchEndedPath(TASK));

    expect(told).toEqual([{ id: task.id, key: KEY, by: 'terminal' }]);
    expect(pendingAsk(own.id)).toBeDefined();
    expect(pendingAsk(other.id)).toBeDefined();
  });

  it('when its task finished with it pending, `cancelled`, its held hook released; another task’s untouched', async () => {
    await busySession();
    const task = await taskAsked('call-t1');
    const other = await taskAsked('call-t2', { task: OTHER_TASK });

    hook('/task-finished');

    expect(told).toEqual([{ id: task.id, key: KEY, by: 'cancelled' }]);
    expect(task.held.releases).toBe(1);
    expect(pendingAsk(other.id)).toBeDefined();
  });

  it('`cancelled` when the agent closes its held hook', async () => {
    await busySession();
    const { id, held } = await taskAsked('call-t');

    held.closeByAgent();

    expect(told).toEqual([{ id, key: KEY, by: 'cancelled' }]);
  });

  it('`cancelled` when the own turn’s end no longer lists its task; kept while it does', async () => {
    await busySession();
    const { id } = await taskAsked('call-t', { attached: 1 });

    hook('/turn-ended-with-a-task');
    expect(told).toEqual([]);
    hook(`${PROMPT_PATH}And then?`);
    hook('/turn-ended-with-no-task');

    expect(told).toEqual([{ id, key: KEY, by: 'cancelled' }]);
  });

  it('two tasks’ asks, each by its own call’s end, in any order', async () => {
    await busySession();
    const first = await taskAsked('call-t1', { attached: 1 });
    const second = await taskAsked('call-t2', { task: OTHER_TASK, attached: 1 });

    hook(`${CALL_FINISHED_PATH}call-t2`);
    hook(`${CALL_FINISHED_PATH}call-t1`);

    expect(told).toEqual([
      { id: second.id, key: KEY, by: 'terminal' },
      { id: first.id, key: KEY, by: 'terminal' },
    ]);
  });

  it('`terminal` by the person’s Yes on it let go: its call finished', async () => {
    await busySession();
    const { id } = await taskAsked('call-t', { attached: 1 });

    hook(`${CALL_FINISHED_PATH}call-t`);

    expect(told).toEqual([{ id, key: KEY, by: 'terminal' }]);
  });

  it('a form let go: `terminal` with the person’s answer, or `cancelled` by nobody’s', async () => {
    await busySession();
    hook(taskElicitedPath(TASK, 'el-1'));
    hook(taskElicitedPath(TASK, 'el-2'));
    const [accepted, givenUp] = asks.pending(KEY);
    if (accepted === undefined || givenUp === undefined) throw new Error('No form let go.');

    hook(askSettledPath('el-1', 'accepted'));
    hook(askSettledPath('el-2', 'cancelled'));

    expect(told).toEqual([
      { id: accepted.id, key: KEY, by: 'terminal', answer: STUB_FORM_ACCEPT },
      { id: givenUp.id, key: KEY, by: 'cancelled' },
    ]);
  });
});

describe('a unit of work whose session waits on a background task’s ask alone', () => {
  const JOBS: JobRuns = {
    read(jobId, args) {
      const run = {
        jobId,
        key: KEY,
        prompt: PROMPT,
        args,
        folder: { path: DIRECTORY, relative: '.' },
        fresh: false,
      };
      return { key: run.key, prompt: run.prompt, checked: async () => run };
    },
    makeFolder: async (folder) => folder,
    recordedFolder: async (relative) => ({ path: DIRECTORY, relative }),
  };
  const IDLE_TIMEOUT_MS = 500;
  let units: UnitsOfWork;

  beforeEach(async () => {
    units = await openUnitsOfWork({
      sessions,
      records: createMemoryRecords(),
      jobs: JOBS,
      driver,
      environment: () => ({ PATH: '/usr/bin' }),
      folders: stubFolders(),
      maxSessions: 1,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
    });
    const ran = units.run('explain', {});
    await settle();
    hook('/start-and-take');
    await ran;
    hook('/turn-ended');
  });

  afterEach(() => units.close());

  it('refuses a run and a send `wrong-state`, listing the task’s ask', async () => {
    const { id } = await taskAsked('call-t');
    const refusal = { code: 'wrong-state', state: 'waiting', pending: [{ kind: 'ask', id }] };

    await expect(units.run('explain', {})).rejects.toMatchObject(refusal);
    await expect(units.send(KEY, 'And then?')).rejects.toMatchObject(refusal);
  });

  it('is not timed out while it waits; once answered and `idle`, timed from then', async () => {
    const { id } = await taskAsked('call-t');

    await vi.advanceTimersByTimeAsync(10 * IDLE_TIMEOUT_MS);
    expect(sessionOf()?.state).toBe('waiting');
    await asks.answer(id, { allow: true });
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1);
    expect(host.kills).toEqual([]);
    expect(signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS);

    expect(signals).toHaveLength(1);
  });
});

describe("an interrupt of a session beside a background task's ask", () => {
  const { appAsk, busy, boundMs } = createStubDriver().interrupting;
  const BUSY = busy.keys.join(' ');
  const CLOSE = TERMINAL_ASK_KEYS.join(' ');

  it('has nothing to interrupt when the session waits on a task’s ask alone, its own turn over: `waiting`, no key, nothing settled', async () => {
    await idleSession();
    await taskAsked('call-t');

    await expect(interrupting()).resolves.toEqual({
      action: 'nothing-to-interrupt',
      state: 'waiting',
    });
    expect(writes()).toEqual([]);
    expect(told).toEqual([]);
  });

  it('writes the reply to the own held ask’s hook though a task’s held ask is older, no key; at the marker the own `cancelled`; `interrupted` with the session `waiting`', async () => {
    await busySession();
    const task = await taskAsked('call-t');
    const own = ownAsked('call-1');
    const result = interrupting();
    await settle();

    expect(own.held.replies).toEqual([appAsk.reply]);
    expect(task.held.replies).toEqual([]);
    expect(task.held.end).toBe('open');
    expect(writes()).toEqual([]);
    recordInterruption();

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    expect(told).toEqual([{ id: own.id, key: KEY, by: 'cancelled' }]);
  });

  it('carries out the reply beside a task’s ask let go: no key, the task’s ask still pending', async () => {
    await busySession();
    const own = ownAsked('call-1');
    const task = await taskAsked('call-t', { attached: 1 });
    const result = interrupting();
    await settle();
    recordInterruption();

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    expect(own.held.replies).toEqual([appAsk.reply]);
    expect(writes()).toEqual([]);
    expect(pendingAsk(task.id)).toBeDefined();
  });

  it('presses the busy keys once beside a task’s ask held for the app, which it leaves; `interrupted`, `waiting`; the app answers it after', async () => {
    await busySession();
    const task = await taskAsked('call-t');
    const result = interrupting();
    await settle();

    expect(writes()).toEqual([BUSY]);
    expect(task.held.end).toBe('open');
    recordInterruption();
    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    await asks.answer(task.id, { allow: true });
    expect(told).toEqual([{ id: task.id, key: KEY, by: 'app' }]);
  });

  it('is refused `wrong-state` when it needs keys and a task’s ask shows in the terminal: listing it, no key, nothing settled, the session unchanged', async () => {
    await busySession();
    const task = await taskAsked('call-t', { attached: 1 });
    const before = sessionOf();

    const refusal = await refusalOf(interrupting());

    expect(refusal).toMatchObject({
      code: 'wrong-state',
      state: 'waiting',
      pending: [{ kind: 'terminal', id: task.id }],
    });
    expect(writes()).toEqual([]);
    expect(told).toEqual([]);
    expect(sessionOf()).toBe(before);
  });

  it('is refused before it closes an own form shown in the terminal when a task’s ask shows there too: the form still pending, no key', async () => {
    await busySession();
    const form = ownElicitedInTerminal('el-1');
    await taskAsked('call-t', { attached: 1 });

    expect((await refusalOf(interrupting())).code).toBe('wrong-state');
    expect(pendingAsk(form)).toBeDefined();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['resolves `interrupted` when the session rests within the bound', true],
    ['fails `interrupt-unconfirmed` when it does not', false],
  ])('makes no fallback press of the reply, a task’s ask in the terminal: %s', async (_, rests) => {
    await busySession();
    ownAsked('call-1');
    await taskAsked('call-t', { attached: 1 });
    const result = interrupting();

    await vi.advanceTimersByTimeAsync(boundMs);
    expect(writes()).toEqual([]);
    if (rests) {
      recordInterruption();
      await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    } else {
      await vi.advanceTimersByTimeAsync(boundMs);
      await expect(result).rejects.toMatchObject({ code: 'interrupt-unconfirmed' });
    }
    expect(writes()).toEqual([]);
  });

  it('closes an own form shown in the terminal, then stops the turn, beside a task’s ask held for the app, which stays pending, its hook open', async () => {
    await busySession();
    const form = ownElicitedInTerminal('el-1');
    const task = await taskAsked('call-t');
    const result = interrupting();
    await settle();

    expect(writes()).toEqual([CLOSE]);
    hook(askSettledPath('el-1', 'cancelled-in-terminal'));
    await settle();
    expect(writes()).toEqual([CLOSE, BUSY]);
    recordInterruption();

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    expect(told).toEqual([{ id: form, key: KEY, by: 'cancelled' }]);
    expect(pendingAsk(task.id)).toBeDefined();
    expect(task.held.end).toBe('open');
  });

  it('hands nothing to a terminal that attaches while its keys are being pressed; hands it over at once when it resolves', async () => {
    await busySession();
    const task = await taskAsked('call-t');
    const pressed = host.holdNextSendKeys();
    const result = interrupting();
    await settle();

    host.attachTerminals(KEY, 1);
    await tick();
    expect(pendingAsk(task.id)?.answerable).toBe('app');
    expect(task.held.end).toBe('open');
    pressed.open();
    await settle();
    recordInterruption();
    await result;
    await settle();

    expect(pendingAsk(task.id)?.answerable).toBe('terminal');
    expect(task.held.releases).toBe(1);
  });

  it('holds for the app a task’s ask opened with a terminal attached while its keys are being pressed; hands it over once it resolves', async () => {
    await busySession();
    const pressed = host.holdNextSendKeys();
    const result = interrupting();
    await settle();

    const task = await taskAsked('call-t', { attached: 1 });
    expect(pendingAsk(task.id)?.answerable).toBe('app');
    pressed.open();
    await settle();
    recordInterruption();
    await result;
    await settle();

    expect(pendingAsk(task.id)?.answerable).toBe('terminal');
  });

  it('holds for the app a task’s ask opened with a terminal attached while a send’s keys are being pressed; hands it over once the typing is over', async () => {
    await idleSession();
    host.show(KEY, stubScreen('input-box'));
    const pressed = host.holdNextSendKeys();
    const sending = sessions.send(KEY, 'Go on.');
    sending.catch(() => {});
    await settle();

    const task = await taskAsked('call-t', { attached: 1 });
    expect(pendingAsk(task.id)?.answerable).toBe('app');
    pressed.open();
    // The ask made the session wait: the typing stops there, its keys over.
    await sending.catch(() => {});
    await settle();

    expect(pendingAsk(task.id)?.answerable).toBe('terminal');
  });

  it('hands nothing over between the two presses of closing an own form; the second press goes in; handed over after', async () => {
    await busySession();
    ownElicitedInTerminal('el-1');
    const task = await taskAsked('call-t');
    const result = interrupting();
    await settle();

    host.attachTerminals(KEY, 1);
    await tick();
    expect(pendingAsk(task.id)?.answerable).toBe('app');
    hook(askSettledPath('el-1', 'cancelled-in-terminal'));
    await settle();
    expect(writes()).toEqual([CLOSE, BUSY]);
    recordInterruption();
    await result;
    await settle();

    expect(pendingAsk(task.id)?.answerable).toBe('terminal');
  });

  it('holds a task’s form under `terminal` that comes while the busy keys are being pressed, opening nothing; lets it go to the terminal once the interrupt resolves', async () => {
    await busySession();
    const pressed = host.holdNextSendKeys();
    const result = interrupting();
    await settle();

    hook(taskElicitedPath(TASK, 'el-t'));
    await settle();
    const held = holds.held.at(-1);
    expect(asks.pending(KEY)).toEqual([]);
    expect(held).toMatchObject({ end: 'open', releases: 0 });
    pressed.open();
    await settle();
    recordInterruption();

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'idle' });
    await settle();
    expect(held?.releases).toBe(1);
    expect(asks.pending(KEY)).toMatchObject([
      { answerable: 'terminal', kind: 'input', task: { id: TASK } },
    ]);
    expect(sessionOf()).toMatchObject({ state: 'waiting' });
  });

  it('holds a task’s form under `terminal` that comes between the two presses of closing an own form: the second press goes in, the form let go after', async () => {
    await busySession();
    ownElicitedInTerminal('el-1');
    const result = interrupting();
    await settle();
    hook(taskElicitedPath(TASK, 'el-t'));
    const held = holds.held.at(-1);

    hook(askSettledPath('el-1', 'cancelled-in-terminal'));
    await settle();
    expect(writes()).toEqual([CLOSE, BUSY]);
    expect(asks.pending(KEY)).toEqual([]);
    recordInterruption();

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'idle' });
    await settle();
    expect(held?.releases).toBe(1);
    expect(asks.pending(KEY)).toMatchObject([{ answerable: 'terminal' }]);
  });

  it('closes a task’s form held while an interrupt ran once its session ends meanwhile: its closing reply, nothing opened', async () => {
    await busySession();
    const pressed = host.holdNextSendKeys();
    const result = interrupting();
    await settle();
    hook(taskElicitedPath(TASK, 'el-t'));
    const held = holds.held.at(-1);

    host.exit(KEY);
    pressed.open();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL_MS);
    await result.catch(() => undefined);
    await settle();

    expect(asks.pending(KEY)).toEqual([]);
    expect(held).toMatchObject({ end: 'replied', releases: 0 });
  });

  it('clears a prompt the busy keys withdrew beside a task’s ask held for the app: `interrupted`, `waiting`', async () => {
    await busySession();
    await taskAsked('call-t');
    const result = interrupting();
    await settle();
    expect(writes()).toEqual([BUSY]);

    host.show(KEY, withdrawnScreen(PROMPT));
    await vi.advanceTimersByTimeAsync(SCREEN_INTERVAL_MS * 2);

    await expect(result).resolves.toEqual({ action: 'interrupted', state: 'waiting' });
    expect(writes()).toEqual([BUSY, 'C-u']);
  });
});

describe("an end of a session beside a background task's ask", () => {
  it('goes on past the interrupt’s refusal, a task’s ask shown in the terminal: the signal, the ask `cancelled`, the task stopped; no key', async () => {
    await idleSession();
    hook(`${PROMPT_PATH}And then?`);
    const { id } = await taskAsked('call-t', { attached: 1 });
    const result = ending();
    await settle();

    expect(signals).toHaveLength(1);
    await exits();

    await expect(result).resolves.toEqual({
      action: 'ended',
      stoppedTasks: [expect.objectContaining({ id: TASK })],
    });
    expect(told).toEqual([{ id, key: KEY, by: 'cancelled' }]);
    expect(writes()).toEqual([]);
  });

  it('interrupts nothing when the session waits on a task’s ask alone: the signal at once; a held form’s hook closed with its closing reply, a permission’s released', async () => {
    takingElicitations('app');
    await idleSession();
    const permission = await taskAsked('call-t');
    const form = await taskAsked('el-1', { path: taskElicitedPath });
    const result = ending();
    await settle();

    expect(writes()).toEqual([]);
    expect(signals).toHaveLength(1);
    await exits();
    await result;

    expect(told.map((settled) => settled.by)).toEqual(['cancelled', 'cancelled']);
    expect(form.held.replies).toEqual([STUB_CANCEL]);
    expect(permission.held.releases).toBe(1);
  });

  it('presses the busy keys first beside a task’s ask held for the app, then signals at the marker; the ask `cancelled` at the end', async () => {
    await busySession();
    const { id } = await taskAsked('call-t');
    const result = ending();
    await settle();

    expect(writes()).toEqual([createStubDriver().interrupting.busy.keys.join(' ')]);
    expect(signals).toEqual([]);
    recordInterruption();
    await settle();
    expect(signals).toHaveLength(1);
    await exits();
    await result;

    expect(told).toEqual([{ id, key: KEY, by: 'cancelled' }]);
  });

  it('a fresh start over a busy session goes on past the refusal: ended', async () => {
    await busySession();
    await taskAsked('call-t', { attached: 1 });

    const carriedOut = await sessions.interruptToEnd(KEY, 'app');
    const ended = carriedOut.end();
    ended.catch(() => {});
    await settle();
    expect(signals).toHaveLength(1);
    await exits();

    await expect(ended).resolves.toBeDefined();
    expect(writes()).toEqual([]);
  });
});
