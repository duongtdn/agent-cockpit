import type { HeldHook, HookHold } from '../../src/server/agent-listener/agent-listener.ts';
import { Asks } from '../../src/server/asks/asks.ts';
import type {
  AskOfCall,
  ClearingTerminal,
  Conversation,
  Driver,
  DriverEvent,
  FollowedConversation,
  HookOutcome,
  HookRequest,
  InputBox,
  InputBoxClearing,
  JsonValue,
  Launch,
  LaunchCommand,
  OpenCall,
  RecordStanding,
  ScreenReading,
  StandingReadOptions,
  TypingOutcome,
  TypingTerminal,
} from '../../src/server/driver.ts';
import type {
  Attachment,
  SessionHost,
  StartOptions,
  TerminalSize,
} from '../../src/server/session-host/session-host.ts';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import type { HookAccess, SessionFolders } from '../../src/server/sessions/sessions.ts';
import type { LaunchFile } from '../../src/server/state/launch-files.ts';
import type { RecordStore, UnitRecord } from '../../src/server/state/records.ts';
import type { ChannelDenial } from '../../src/shared/channel.ts';
import type { Issue } from '../../src/shared/cockpit-error.ts';
import type { StartupDialog } from '../../src/shared/session.ts';
import { DRIVER_DEFAULTS } from './driver-defaults.ts';

/**
 * The hold a test gives `receive` for a hook it does not hold: the core
 * taking it fails the test.
 */
export function holdNoHook(): HeldHook {
  throw new Error('This test holds no hook request.');
}

/** What became of a held hook: still open, replied to, released with `{}`, or closed by the agent. */
export type HeldHookEnd = 'open' | 'replied' | 'released' | 'closed';

/** A hook request held as the agent-facing listener holds one, which a test closes as the agent would. */
export interface FakeHeldHook extends HeldHook {
  /** What became of it so far. */
  readonly end: HeldHookEnd;
  /** Every body the core asked to write, in order, whether or not it was written. */
  readonly replies: JsonValue[];
  /** How many times the core let it go. */
  readonly releases: number;
  /** The agent closes the connection: `onClosed` is called, once, if it was open. */
  closeByAgent(): void;
  /**
   * The connection breaks unseen: the next write finds it closed, and
   * `onClosed` comes only when the test closes it.
   */
  breakUnseen(): void;
}

/** The hold a test gives `receive`: each request held is kept, in order. */
export interface FakeHolds {
  readonly hold: HookHold;
  readonly held: FakeHeldHook[];
}

/** Creates a hold that keeps each request held, for a test to answer or close as the agent would. */
export function createFakeHolds(): FakeHolds {
  const held: FakeHeldHook[] = [];
  const hold: HookHold = (onClosed) => {
    let end: HeldHookEnd = 'open';
    let broken = false;
    const replies: JsonValue[] = [];
    let releases = 0;
    const hook: FakeHeldHook = {
      get end() {
        return end;
      },
      replies,
      get releases() {
        return releases;
      },
      reply(body) {
        replies.push(body);
        if (end !== 'open' || broken) return 'closed';
        end = 'replied';
        return 'written';
      },
      release() {
        releases += 1;
        if (end === 'open' && !broken) end = 'released';
      },
      closeByAgent() {
        if (end !== 'open') return;
        end = 'closed';
        onClosed();
      },
      breakUnseen() {
        broken = true;
      },
    };
    held.push(hook);
    return hook;
  };
  return { hold, held };
}

/**
 * The asks of a test's sessions, on the real clock (a test's fake one): a
 * handler that throws fails the test.
 */
export function createTestAsks(): Asks {
  return new Asks({
    clock: () => new Date(),
    handlerThrew: (thrown) => {
      throw thrown;
    },
  });
}

/** What a deferred host call waits for: the test settles it. */
interface Gate {
  readonly promise: Promise<void>;
  open(): void;
  fail(error: unknown): void;
}

function gate(): Gate {
  let open = () => {};
  let fail: (error: unknown) => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

/** An attachment a test ends by hand. */
export interface FakeAttachment extends Attachment {
  /** Ends it, as the host does when its session is gone. */
  end(): void;
}

function fakeAttachment(): FakeAttachment {
  const ends: (() => void)[] = [];
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const listener of ends) listener();
  };
  return {
    onData: () => () => {},
    onEnd(listener) {
      if (ended) listener();
      else ends.push(listener);
      return () => {};
    },
    write: () => {},
    resize: () => {},
    detach: async () => end(),
    end,
  };
}

/**
 * A session host in memory: sessions live from their start until the test
 * says they are gone, or one is killed. Only what the sessions core uses
 * does anything; the rest refuses, so that a test sees a new use.
 */
export interface FakeHost extends SessionHost {
  /** The options of every start, in order. */
  readonly starts: StartOptions[];
  /** The names of every kill, in order. */
  readonly kills: string[];
  /** How many times the sessions were listed. */
  readonly listings: number;
  /** The attachments given, in order. */
  readonly attachments: FakeAttachment[];
  /** How many times a screen was read. */
  readonly screenReads: number;
  /** Every write into a session, in order: `<name> text:<text>`, or `<name> ` and the keys pressed joined by spaces. */
  readonly writes: string[];
  /** The process id of a live session, as `processOf` gives it. */
  pidOf(name: string): number | undefined;
  /** Makes the session count this many terminals attached: none until then. */
  attachTerminals(name: string, count: number): void;
  /** Makes a session's screen show the text from now on: blank until then. */
  show(name: string, text: string): void;
  /** Makes each read of a session's screen give the next of the texts, the last one kept from then on. */
  showInTurn(name: string, texts: readonly string[]): void;
  /** Makes the session's screen read as scrolled back by a person, or not. */
  scrollBack(name: string, scrolled: boolean): void;
  /** Makes a session live, as one left by an earlier run. */
  leave(name: string): void;
  /** Makes a session gone, as when its process exits. */
  exit(name: string): void;
  /** Makes the next start fail with the error. */
  failNextStart(error: unknown): void;
  /** Makes the next start wait until the test opens the gate it returns. */
  holdNextStart(): Gate;
  /** Makes the next list wait until the test opens the gate it returns. */
  holdNextList(): Gate;
  /** Makes every list fail, or work again. */
  failLists(failing: boolean): void;
  /** Makes the next kill fail with the error. */
  failNextKill(error: unknown): void;
  /** Makes the next kill wait until the test opens the gate it returns. */
  holdNextKill(): Gate;
  /** Makes every question whether a session lives fail, or work again. */
  failIsLive(failing: boolean): void;
  /** Makes the next attach fail with the error. */
  failNextAttach(error: unknown): void;
  /** Makes the next count of attached terminals wait until the test opens the gate it returns. */
  holdNextCount(): Gate;
  /** Makes the next count of attached terminals fail with the error. */
  failNextCount(error: unknown): void;
  /** How many times the terminals attached to the session were counted. */
  countsOf(name: string): number;
  /** Makes the next keys pressed into a session wait until the test opens the gate it returns: they are written then. */
  holdNextSendKeys(): Gate;
}

export function createFakeHost(): FakeHost {
  const live = new Set<string>();
  const starts: StartOptions[] = [];
  const kills: string[] = [];
  const attachments: FakeAttachment[] = [];
  let listings = 0;
  let screenReads = 0;
  const writes: string[] = [];
  const pids = new Map<string, number>();
  const attached = new Map<string, number>();
  const refuseWriteUnlessLive = (name: string) => {
    if (!live.has(name)) throw new SessionHostError('no-session', `${name} does not live.`);
  };
  const screens = new Map<string, string>();
  const screensInTurn = new Map<string, string[]>();
  const scrolled = new Set<string>();
  let nextStart: { error?: unknown; gate?: Gate } = {};
  let nextList: Gate | undefined;
  let listsFail = false;
  let nextKillError: unknown;
  let nextKill: Gate | undefined;
  let isLiveFails = false;
  let nextAttachError: unknown;
  let nextCount: Gate | undefined;
  let nextCountError: unknown;
  const counts = new Map<string, number>();
  let nextSendKeys: Gate | undefined;
  const unused = () => Promise.reject(new Error('The sessions core does not use this.'));

  return {
    starts,
    kills,
    attachments,
    writes,
    pidOf: (name) => (live.has(name) ? pids.get(name) : undefined),
    attachTerminals: (name, count) => void attached.set(name, count),
    get listings() {
      return listings;
    },
    get screenReads() {
      return screenReads;
    },
    show: (name, text) => {
      screensInTurn.delete(name);
      screens.set(name, text);
    },
    showInTurn: (name, texts) => {
      const [first, ...rest] = texts;
      if (first !== undefined) screens.set(name, first);
      screensInTurn.set(name, rest);
    },
    scrollBack: (name, scrolledBack) =>
      void (scrolledBack ? scrolled.add(name) : scrolled.delete(name)),
    leave: (name) => void live.add(name),
    exit: (name) => void live.delete(name),
    failNextStart(error) {
      nextStart = { error };
    },
    holdNextStart() {
      const held = gate();
      nextStart = { gate: held };
      return held;
    },
    holdNextList() {
      nextList = gate();
      return nextList;
    },
    failLists(failing) {
      listsFail = failing;
    },
    failNextKill(error) {
      nextKillError = error;
    },
    holdNextKill() {
      nextKill = gate();
      return nextKill;
    },
    failIsLive(failing) {
      isLiveFails = failing;
    },
    failNextAttach(error) {
      nextAttachError = error;
    },
    holdNextCount() {
      nextCount = gate();
      return nextCount;
    },
    failNextCount(error) {
      nextCountError = error;
    },
    countsOf: (name) => counts.get(name) ?? 0,
    holdNextSendKeys() {
      nextSendKeys = gate();
      return nextSendKeys;
    },
    checkMachine: unused,
    async start(options) {
      const { error, gate: held } = nextStart;
      nextStart = {};
      starts.push(options);
      if (held) await held.promise;
      if (error !== undefined) throw error;
      if (live.has(options.name)) {
        throw new SessionHostError('session-exists', `${options.name} lives.`);
      }
      live.add(options.name);
      pids.set(options.name, 1000 + starts.length);
    },
    async list() {
      listings += 1;
      const seen = [...live];
      const held = nextList;
      nextList = undefined;
      if (held) await held.promise;
      if (listsFail) throw new SessionHostError('host-failed', 'tmux failed.');
      return seen;
    },
    async isLive(name) {
      if (isLiveFails) throw new SessionHostError('host-failed', 'tmux failed.');
      return live.has(name);
    },
    async processOf(name) {
      const pid = live.has(name) ? pids.get(name) : undefined;
      return pid === undefined ? undefined : { pid };
    },
    async sendText(name, text) {
      refuseWriteUnlessLive(name);
      writes.push(`${name} text:${text}`);
    },
    async sendKeys(name, keys) {
      refuseWriteUnlessLive(name);
      const held = nextSendKeys;
      nextSendKeys = undefined;
      if (held) await held.promise;
      writes.push(`${name} ${keys.join(' ')}`);
    },
    sendBytes: unused,
    async readScreen(name) {
      screenReads += 1;
      if (!live.has(name)) throw new SessionHostError('no-session', `${name} does not live.`);
      const text = screens.get(name) ?? '';
      const next = screensInTurn.get(name)?.shift();
      if (next !== undefined) screens.set(name, next);
      return {
        text,
        cursor: { row: 0, column: 0 },
        inCopyMode: scrolled.has(name),
      };
    },
    async attach(name: string, _size: TerminalSize) {
      const error = nextAttachError;
      nextAttachError = undefined;
      if (error !== undefined) throw error;
      if (!live.has(name)) throw new SessionHostError('no-session', `${name} does not live.`);
      const attachment = fakeAttachment();
      attachments.push(attachment);
      return attachment;
    },
    async countAttached(name) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      const held = nextCount;
      nextCount = undefined;
      const error = nextCountError;
      nextCountError = undefined;
      if (held) await held.promise;
      if (error !== undefined) throw error;
      return attached.get(name) ?? 0;
    },
    async kill(name) {
      const error = nextKillError;
      nextKillError = undefined;
      const held = nextKill;
      nextKill = undefined;
      if (held) await held.promise;
      if (error !== undefined) throw error;
      kills.push(name);
      return live.delete(name) ? 'killed' : 'gone';
    },
    shutDown: unused,
  };
}

/** The hook of a stub driver: its path names the events it tells, its body is ignored. */
export const STUB_EVENTS: Readonly<Record<string, readonly DriverEvent[]>> = {
  '/ready': [{ type: 'ready' }],
  '/prompt-taken': [{ type: 'prompt-taken' }],
  '/working': [{ type: 'working' }],
  '/turn-ended': [{ type: 'turn-ended', lastMessage: 'Done.' }],
  '/turn-ended-silently': [{ type: 'turn-ended' }],
  '/recorded-turn-end': [{ type: 'recorded', anchor: { turnEnd: true } }],
  '/agent-exit': [{ type: 'ending', reason: 'agent-exit' }],
  '/ending': [{ type: 'ending', reason: 'lost' }],
  '/start-and-take': [{ type: 'ready' }, { type: 'prompt-taken' }],
  '/background': [],
  '/turn-ended-with-a-task': [
    { type: 'turn-ended', lastMessage: 'Done.' },
    { type: 'tasks', running: [{ id: 'a1', type: 'general-purpose' }] },
  ],
  '/task-finished': [{ type: 'task-finished', id: 'a1' }],
  // A Bash run in the background: its call's end starts the shell's task.
  '/shell-started': [
    { type: 'working' },
    { type: 'task-started', task: { id: 'b2', type: 'shell' }, ref: 'toolu_stub' },
    { type: 'call-ended', ref: 'toolu_stub', outcome: 'done' },
  ],
  '/turn-ended-with-no-task': [
    { type: 'turn-ended', lastMessage: 'Done.' },
    { type: 'tasks', running: [] },
  ],
  '/compaction-began': [{ type: 'compaction-began' }],
  '/compaction-ended': [{ type: 'compaction-ended' }],
  '/turn-failed': [{ type: 'turn-failed', error: { kind: 'server', message: 'Overloaded.' } }],
  '/batch-ended': [{ type: 'batch-ended' }],
  '/message': [{ type: 'message', text: 'Working on it.' }],
  '/call-ended': [{ type: 'call-ended', ref: 'toolu_stub', outcome: 'done', durationMs: 12 }],
  '/record-begun': [{ type: 'record-begun', conversation: 'c-stub', from: 0 }],
  '/recorded-result': [
    {
      type: 'recorded',
      anchor: { result: 'toolu_stub' },
      span: { conversation: 'c-stub', from: 0, to: 10 },
    },
  ],
  '/channel-called': [{ type: 'channel-called', ref: 'toolu_stub', message: 'notify', input: {} }],
};

/**
 * The start of the path of a stub hook that asks a permission, held for
 * the app's answer: the call's reference follows it.
 */
export const ASK_PATH = '/ask:';

/**
 * The start of the path of a stub hook that asks about a call, held for
 * the app's answer, on a request no reply interrupts: a turn holding it is
 * stopped by keys. The call's reference follows it.
 */
export const ASK_BY_KEYS_PATH = '/ask-by-keys:';

/**
 * The start of the path of a stub hook that tells a call finished: the
 * call's reference follows it.
 */
export const CALL_FINISHED_PATH = '/call-finished:';

/**
 * The start of the path of a stub hook that tells a call ended that the
 * driver never saw asked (a `PostToolUse` read as `call-ended`): the
 * call's reference follows it.
 */
export const CALL_ENDED_PATH = '/call-ended/';

/**
 * The start of the path of a stub hook that tells a call ran (`PostToolUse`):
 * the turn works, and the call finished; the call's reference follows it.
 */
export const TOOL_RAN_PATH = '/tool-ran:';

/**
 * The start of the path of a stub hook that tells a permission asked in
 * the terminal only: the call's reference follows it.
 */
export const ASKED_IN_TERMINAL_PATH = '/asked-in-terminal:';

/**
 * The permission a stub driver reads asked about a call: a `Bash` command
 * named after it, a turn holding it stopped by the interrupt reply.
 */
export function stubAsk(ref: string): AskOfCall {
  return {
    ref,
    content: { kind: 'permission', tool: 'Bash', input: { command: `touch ${ref}` } },
    interrupt: 'reply',
  };
}

/**
 * The start of the path of a stub hook by which an MCP server asks for a
 * form (an elicitation): the core holds it for the app or lets it go to
 * the terminal; the reference follows it.
 */
export const ELICITED_PATH = '/elicited:';

/**
 * The start of the path of a stub hook that asks a permission of the
 * session's own the agent shows only once let go: the call's reference
 * follows it.
 */
export const LET_GO_PERMISSION_PATH = '/let-go-permission:';

/** The type a stub driver gives every background task. */
export const STUB_TASK_TYPE = 'general-purpose';

/** The start of the path of a stub hook by which a background task asks a permission: see {@link taskAskPath}. */
export const TASK_ASK_PATH = '/task-ask:';

/**
 * The path of a stub hook by which the background task asks a permission
 * about a call: shown in the terminal only once let go, as a task's is.
 */
export function taskAskPath(task: string, ref: string): string {
  return `${TASK_ASK_PATH}${task}:${ref}`;
}

/** The start of the path of a stub hook by which an MCP server asks a background task's form: see {@link taskElicitedPath}. */
export const TASK_ELICITED_PATH = '/task-elicited:';

/** The path of a stub hook by which an MCP server asks a form for the background task's call. */
export function taskElicitedPath(task: string, ref: string): string {
  return `${TASK_ELICITED_PATH}${task}:${ref}`;
}

/** The start of the path of a stub hook that tells a background task's batch ended: the task's id follows it. */
export const TASK_BATCH_ENDED_PATH = '/task-batch-ended:';

/** The path of a stub hook that tells the background task's batch ended: its asks left were answered in the terminal. */
export function taskBatchEndedPath(task: string): string {
  return `${TASK_BATCH_ENDED_PATH}${task}`;
}

/**
 * The start of the path of a stub hook that tells a call of the session's
 * own started (`PreToolUse`): the call's reference follows it.
 */
export const CALL_STARTED_PATH = '/call-started:';

/** The start of the path of a stub hook that tells a background task's call started: see {@link taskCallStartedPath}. */
export const TASK_CALL_STARTED_PATH = '/task-call-started:';

/** The path of a stub hook that tells the background task's call started, with the call's reference. */
export function taskCallStartedPath(task: string, ref: string): string {
  return `${TASK_CALL_STARTED_PATH}${task}:${ref}`;
}

/** The permission a stub driver reads a background task asked about a call. */
export function stubTaskAsk(task: string, ref: string): AskOfCall {
  const ask = stubAsk(ref);
  return {
    ...ask,
    content: { ...ask.content, task: { id: task, type: STUB_TASK_TYPE } },
    letGo: { interrupt: 'keys' },
  } as AskOfCall;
}

/** The input request a stub driver reads an MCP server asked for a background task's call. */
export function stubTaskElicitation(task: string, ref: string): AskOfCall {
  const ask = stubElicitation(ref);
  return {
    ...ask,
    content: { ...ask.content, task: { id: task, type: STUB_TASK_TYPE } },
  } as AskOfCall;
}

/** The task and the reference a background task's stub path names after its start. */
function taskAndRef(rest: string): [string, string] {
  const at = rest.indexOf(':');
  return [rest.slice(0, at), rest.slice(at + 1)];
}

/** The start of the path of a stub hook that tells how an open ask ended: see {@link askSettledPath}. */
export const ASK_SETTLED_PATH = '/ask-settled:';

/** How a stub's `ask-settled` tells an ask ended: a person's accept or Esc in the terminal, or nobody's. */
export type StubSettling = 'accepted' | 'cancelled-in-terminal' | 'cancelled';

/** A person's accept of a stub form in the terminal, as the driver tells it. */
export const STUB_FORM_ACCEPT = { action: 'accept', values: { roof: 'flat' } } as const;

/** The path of a stub hook that tells how the ask of a reference ended. */
export function askSettledPath(ref: string, how: StubSettling): string {
  return `${ASK_SETTLED_PATH}${ref}:${how}`;
}

/** The closing reply of a stub elicitation: what its held request gets when nobody answered it. */
export const STUB_CANCEL = { stub: 'cancel' } as const;

/**
 * The input request a stub driver reads from an MCP server's elicitation:
 * a form of one choice, stopped by the busy keys while held, closed by the
 * terminal's keys once let go, its request closed with {@link STUB_CANCEL}.
 */
export function stubElicitation(ref: string): AskOfCall {
  return {
    ref,
    content: {
      kind: 'input',
      server: 'stub',
      message: `Which roof, for ${ref}?`,
      form: {
        type: 'object',
        properties: { roof: { type: 'string', enum: ['flat', 'pitched'] } },
        required: ['roof'],
      },
    },
    interrupt: 'keys',
    letGo: { interrupt: 'close' },
    closingReply: STUB_CANCEL,
  };
}

function settlingEvent(rest: string): DriverEvent {
  const at = rest.lastIndexOf(':');
  const ref = rest.slice(0, at);
  const how = rest.slice(at + 1) as StubSettling;
  if (how === 'cancelled') return { type: 'ask-settled', ref, by: 'cancelled' };
  const answer = how === 'accepted' ? STUB_FORM_ACCEPT : ({ action: 'cancel' } as const);
  return { type: 'ask-settled', ref, by: 'terminal', answer };
}

/** What a stub hook whose path names a call tells: its ask, its end, or its ask in the terminal. */
function readCallHook(path: string): HookOutcome | undefined {
  if (path.startsWith(ELICITED_PATH)) {
    return { events: [], ask: stubElicitation(path.slice(ELICITED_PATH.length)) };
  }
  if (path.startsWith(LET_GO_PERMISSION_PATH)) {
    const ask = stubAsk(path.slice(LET_GO_PERMISSION_PATH.length));
    return { events: [], ask: { ...ask, letGo: { interrupt: 'keys' } } };
  }
  if (path.startsWith(TASK_ASK_PATH)) {
    return { events: [], ask: stubTaskAsk(...taskAndRef(path.slice(TASK_ASK_PATH.length))) };
  }
  if (path.startsWith(TASK_ELICITED_PATH)) {
    const [task, ref] = taskAndRef(path.slice(TASK_ELICITED_PATH.length));
    return { events: [], ask: stubTaskElicitation(task, ref) };
  }
  if (path.startsWith(TASK_CALL_STARTED_PATH)) {
    const [id, ref] = taskAndRef(path.slice(TASK_CALL_STARTED_PATH.length));
    const task = { id, type: STUB_TASK_TYPE };
    return { events: [{ type: 'call-started', ref, tool: 'Bash', summary: '', task }] };
  }
  if (path.startsWith(CALL_STARTED_PATH)) {
    const ref = path.slice(CALL_STARTED_PATH.length);
    return { events: [{ type: 'call-started', ref, tool: 'Bash', summary: '' }] };
  }
  if (path.startsWith(TASK_BATCH_ENDED_PATH)) {
    return { events: [{ type: 'batch-ended', task: path.slice(TASK_BATCH_ENDED_PATH.length) }] };
  }
  if (path.startsWith(ASK_SETTLED_PATH)) {
    return { events: [settlingEvent(path.slice(ASK_SETTLED_PATH.length))] };
  }
  if (path.startsWith(ASK_PATH)) return { events: [], ask: stubAsk(path.slice(ASK_PATH.length)) };
  if (path.startsWith(ASK_BY_KEYS_PATH)) {
    const ask = stubAsk(path.slice(ASK_BY_KEYS_PATH.length));
    return { events: [], ask: { ...ask, interrupt: 'keys' } };
  }
  if (path.startsWith(TOOL_RAN_PATH)) {
    const ref = path.slice(TOOL_RAN_PATH.length);
    return { events: [{ type: 'working' }, { type: 'call-finished', ref }] };
  }
  if (path.startsWith(CALL_FINISHED_PATH)) {
    return { events: [{ type: 'call-finished', ref: path.slice(CALL_FINISHED_PATH.length) }] };
  }
  if (path.startsWith(CALL_ENDED_PATH)) {
    const ref = path.slice(CALL_ENDED_PATH.length);
    return { events: [{ type: 'call-ended', ref, outcome: 'done', durationMs: 12 }] };
  }
  if (path.startsWith(ASKED_IN_TERMINAL_PATH)) {
    const ask = stubAsk(path.slice(ASKED_IN_TERMINAL_PATH.length));
    return { events: [{ type: 'asked-in-terminal', ask: { ...ask, interrupt: 'keys' } }] };
  }
  return undefined;
}

/**
 * The start of the path of a stub hook that names the conversation the
 * agent works in: the id follows it.
 */
export const CONVERSATION_PATH = '/conversation/';

/**
 * The screens a stub driver reads: `input-box` (free to type into, and a
 * launch panel's close), `panel` (one it names `panel`), `unknown`, `dialog`
 * (one it does not know), `dialog:<name>`; any other text shows nothing.
 */
export function stubScreen(
  reading: 'input-box' | 'panel' | 'unknown' | 'dialog' | StartupDialog,
): string {
  return ['input-box', 'panel', 'unknown', 'dialog'].includes(reading)
    ? reading
    : `dialog:${reading}`;
}

/**
 * The start of the path of a stub hook that tells a prompt taken, with its
 * text: the text follows it.
 */
export const PROMPT_PATH = '/prompt:';
/**
 * The stub's hook of a prompt taken in a turn the agent names:
 * `<turn>:<prompt>` follows it (see {@link turnPromptPath}).
 */
export const TURN_PROMPT_PATH = '/prompt-in-turn:';

/** The stub's hook path of a prompt taken in a named turn. */
export function turnPromptPath(turn: string, prompt: string): string {
  return `${TURN_PROMPT_PATH}${turn}:${prompt}`;
}

/** The command a stub driver's compaction is begun by, back in the input box once interrupted. */
const COMPACT = '/compact';

/** The start of a screen a stub driver reads as an input box holding a prompt an early Esc withdrew. */
const WITHDRAWN = 'withdrawn:';

/**
 * The start of the screen a stub driver reads as a dialog that waits for
 * the input box, the box holding the text that follows: its
 * `dialogWaitsForTheBox` while that text is not empty.
 */
const WAITING_FOR_THE_BOX = 'waiting-for-the-box:';

/**
 * The screen a stub driver reads as a dialog drawn over the input box that
 * waits for it: the keys go to the box, which holds the text.
 */
export function dialogOverTheBox(text: string): string {
  return `${WAITING_FOR_THE_BOX}${text}`;
}

/**
 * The screen a stub driver reads as the input box holding the prompt, put
 * back by an early Esc, with no sign that the agent works: its
 * `promptWithdrawn` for that prompt.
 */
export function withdrawnScreen(prompt: string): string {
  return `${WITHDRAWN}${prompt}`;
}

/**
 * The screen a stub driver reads as the input box holding the command of a
 * compaction an Esc interrupted: its `compactionWithdrawn`.
 */
export const WITHDRAWN_COMPACTION = withdrawnScreen(COMPACT);

/** The input box a stub driver reads: on the `input-box` screen, empty; on a withdrawn one, the prompt. */
function readStubInputBox(text: string): InputBox | undefined {
  if (text.startsWith(WITHDRAWN)) return { text: text.slice(WITHDRAWN.length) };
  if (text.startsWith(WAITING_FOR_THE_BOX)) return { text: text.slice(WAITING_FOR_THE_BOX.length) };
  return text === 'input-box' ? { text: '' } : undefined;
}

/** Clears the input box as a stub driver does: one kill, the box taken for empty. */
export async function clearAsADriverDoes(terminal: ClearingTerminal): Promise<InputBoxClearing> {
  await terminal.pressKeys(['C-u']);
  return 'cleared';
}

/**
 * Types a prompt as a driver does, in a stub's few writes: a kill, the
 * text, Enter, then the wait for the agent to take it, and the restore.
 */
export async function typeAsADriverDoes(
  prompt: string,
  terminal: TypingTerminal,
): Promise<TypingOutcome> {
  await terminal.pressKeys(['C-u']);
  await terminal.typeText(prompt);
  await terminal.pressKeys(['Enter']);
  const taken = await terminal.promptTaken(prompt, TYPING_PATIENCE_MS);
  await terminal.pressKeys(['C-y']);
  return taken ? 'taken' : 'not-taken';
}

/** How long {@link typeAsADriverDoes} waits for the agent to take the prompt. */
export const TYPING_PATIENCE_MS = 3000;

function readStubScreen(text: string): ScreenReading {
  if (text === 'input-box' || text.startsWith(WITHDRAWN)) return { shows: 'input-box' };
  if (text === 'panel') return { shows: 'panel', panel: 'panel' };
  if (text === 'unknown') return { shows: 'unknown' };
  if (text === 'dialog' || text.startsWith(WAITING_FOR_THE_BOX)) return { shows: 'dialog' };
  if (text.startsWith('dialog:')) {
    return { shows: 'dialog', dialog: text.slice('dialog:'.length) as StartupDialog };
  }
  return { shows: 'nothing' };
}

/**
 * A driver for tests: it launches what it is told, reads hooks by their
 * path alone and screens as {@link stubScreen} and {@link withdrawnScreen}
 * write them, and clears the input box with one kill.
 */
export interface StubDriver extends Driver {
  /** Every launch it was asked for, in order. */
  readonly launches: Launch[];
  /** Every conversation it was asked about, in order. */
  readonly resumeQuestions: Conversation[];
  /** Every conversation it follows, in order: what it reports, and whether it was stopped. */
  readonly follows: Following[];
  /** What `canResume` answers: a value, or an error it rejects with. */
  resumable: boolean | Error;
  /** Makes the next launch fail with the error. */
  failNextLaunch(error: unknown): void;
  /** Makes the next `canResume` wait until the test opens the gate it returns. */
  holdNextResume(): Gate;
  /** What `channelIssues` gives: none by default. */
  issuesOfChannel: Issue[];
  /** Every `channelIssues` call, with the server's name and the message names it was given. */
  readonly channelIssueCalls: { readonly server: string; readonly messages: readonly string[] }[];
  /** The denials of the channel each launch's command carries from now on; none by default. */
  channelDenied: readonly ChannelDenial[] | undefined;
  /**
   * What `readStanding` gives for each conversation, by its id: a standing,
   * or an error it rejects with; nothing recorded, at offset 0, for any other.
   * A list is a record read again: each reading gives the next, the last
   * one given again from then on.
   */
  readonly standings: Map<string, RecordStanding | Error | readonly (RecordStanding | Error)[]>;
  /**
   * Describes the ask of an open call: a permission of its tool and input,
   * stopped by keys; none for an MCP tool's call (`mcp__…`). A test may
   * replace it.
   */
  askOfCall(call: OpenCall): AskOfCall | undefined;
  /** Every call `askOfCall` was given, in order. */
  readonly askOfCalls: OpenCall[];
  /** Every `readStanding` call, in order: the conversation and the options. */
  readonly standingCalls: {
    readonly conversation: Conversation;
    readonly options: StandingReadOptions;
  }[];
  /**
   * Makes the next `readStanding` of the conversation, or the next one of
   * any with none named, wait until the test opens the gate it returns.
   */
  holdStanding(conversationId?: string): Gate;
}

/** The standing of an agent that recorded nothing, as a driver reads a missing record. */
export const NOTHING_RECORDED: RecordStanding = {
  offset: 0,
  tasks: [],
  standing: { kind: 'nothing' },
};

/** A conversation a stub driver follows: the test reports for it. */
export interface Following {
  readonly conversation: FollowedConversation;
  /** Reports events of the agent's, as the driver would from outside its hooks. */
  readonly report: (events: readonly DriverEvent[]) => void;
  /** Whether the core asked to stop following it. */
  readonly stopped: boolean;
  /**
   * What the driver reads of the record a last time as the core stops
   * following it, reported before the stop resolves; nothing by default.
   */
  lastRead: readonly DriverEvent[];
}

export const STUB_COMMAND: LaunchCommand = {
  command: 'stub-agent',
  args: ['--stub'],
  environment: { STUB_AGENT: 'yes' },
};

export function createStubDriver(): StubDriver {
  const launches: Launch[] = [];
  const resumeQuestions: Conversation[] = [];
  const follows: Following[] = [];
  let nextLaunchError: unknown;
  let nextResume: Gate | undefined;
  const standings: StubDriver['standings'] = new Map();
  const readings = new Map<string, number>();
  const standingCalls: StubDriver['standingCalls'] = [];
  const askOfCalls: OpenCall[] = [];
  const heldStandings = new Map<string | undefined, Gate>();
  return {
    ...DRIVER_DEFAULTS,
    launches,
    standings,
    standingCalls,
    holdStanding(conversationId) {
      const held = gate();
      heldStandings.set(conversationId, held);
      return held;
    },
    async readStanding(conversation, options = {}) {
      standingCalls.push({ conversation, options });
      const { conversationId } = conversation;
      const held = heldStandings.get(conversationId) ?? heldStandings.get(undefined);
      if (held !== undefined) {
        heldStandings.delete(heldStandings.has(conversationId) ? conversationId : undefined);
        await held.promise;
      }
      const given = standings.get(conversationId) ?? NOTHING_RECORDED;
      const reading = readings.get(conversationId) ?? 0;
      readings.set(conversationId, reading + 1);
      const now = Array.isArray(given) ? given[Math.min(reading, given.length - 1)] : given;
      if (now instanceof Error) throw now;
      return now as RecordStanding;
    },
    askOfCalls,
    askOfCall(call) {
      askOfCalls.push(call);
      if (call.tool.startsWith('mcp__')) return undefined;
      return {
        ref: call.ref,
        content: { kind: 'permission', tool: call.tool, input: call.input },
        interrupt: 'keys',
      };
    },
    resumeQuestions,
    follows,
    resumable: true,
    terminalKeys: [],
    silentStartCause: 'The stub agent sent no hook.',
    readScreen: readStubScreen,
    screenStateSigns: {
      ...DRIVER_DEFAULTS.screenStateSigns,
      launchPanelClosed: (text) => text === 'input-box',
      promptWithdrawn: (text, prompt) => text === withdrawnScreen(prompt),
      compactionWithdrawn: (text) => text === WITHDRAWN_COMPACTION,
      readyForAPrompt: (text) => text === 'input-box',
    },
    readInputBox: readStubInputBox,
    dialogWaitsForTheBox: (text) =>
      text.startsWith(WAITING_FOR_THE_BOX) && text !== WAITING_FOR_THE_BOX,
    typePrompt: typeAsADriverDoes,
    clearInputBox: clearAsADriverDoes,
    failNextLaunch(error) {
      nextLaunchError = error;
    },
    holdNextResume() {
      nextResume = gate();
      return nextResume;
    },
    issuesOfChannel: [],
    channelIssueCalls: [],
    channelDenied: undefined,
    channelIssues(server, messages) {
      this.channelIssueCalls.push({ server, messages });
      return this.issuesOfChannel;
    },
    callRefOf: (meta) => {
      const ref = meta['claudecode/toolUseId'];
      return typeof ref === 'string' ? ref : undefined;
    },
    async launch(launch) {
      launches.push(launch);
      const error = nextLaunchError;
      nextLaunchError = undefined;
      if (error !== undefined) throw error;
      return this.channelDenied === undefined
        ? STUB_COMMAND
        : { ...STUB_COMMAND, channelDenied: this.channelDenied };
    },
    readHook(request: HookRequest) {
      const conversationId = request.path.startsWith(CONVERSATION_PATH)
        ? request.path.slice(CONVERSATION_PATH.length)
        : undefined;
      if (conversationId !== undefined) {
        return { events: [{ type: 'conversation', conversationId }] };
      }
      if (request.path.startsWith(TURN_PROMPT_PATH)) {
        const named = request.path.slice(TURN_PROMPT_PATH.length);
        const colon = named.indexOf(':');
        const [turn, prompt] = [named.slice(0, colon), named.slice(colon + 1)];
        return { events: [{ type: 'prompt-taken', prompt, turn }] };
      }
      if (request.path.startsWith(PROMPT_PATH)) {
        return {
          events: [{ type: 'prompt-taken', prompt: request.path.slice(PROMPT_PATH.length) }],
        };
      }
      return readCallHook(request.path) ?? { events: STUB_EVENTS[request.path] ?? [] };
    },
    follow(conversation, report) {
      const following: Following = { conversation, report, stopped: false, lastRead: [] };
      follows.push(following);
      return async () => {
        if (following.stopped) return;
        (following as { stopped: boolean }).stopped = true;
        // Read as a driver reads a file: after the call, before the stop resolves.
        await Promise.resolve();
        if (following.lastRead.length > 0) report(following.lastRead);
      };
    },
    async canResume(conversation) {
      resumeQuestions.push(conversation);
      const held = nextResume;
      nextResume = undefined;
      if (held) await held.promise;
      if (this.resumable instanceof Error) throw this.resumable;
      return this.resumable;
    },
  };
}

/**
 * Hook access that hands out a token per launch (`token-of-<key>-<n>`, the
 * key's n-th grant) and remembers what it granted and revoked. A token is
 * the key's only while it is the key's latest grant, not revoked since, as
 * the listener's tokens are.
 */
export interface RecordingHookAccess extends HookAccess {
  readonly granted: string[];
  readonly revoked: string[];
  /** Every token accepted again, with its key, in order. */
  readonly accepted: (readonly [key: string, token: string])[];
  /** The key's token now: its latest grant, revoked or not; `undefined` before any. */
  tokenOf(key: string): string | undefined;
  /** Every token granted to the key, in order. */
  tokensOf(key: string): readonly string[];
}

export function createRecordingHookAccess(url = 'http://127.0.0.1:4000'): RecordingHookAccess {
  const granted: string[] = [];
  const revoked: string[] = [];
  const accepted: [string, string][] = [];
  const tokens = new Map<string, string[]>();
  const current = new Map<string, string>();
  return {
    granted,
    revoked,
    accepted,
    accept(key, token) {
      accepted.push([key, token]);
      tokens.set(key, [...(tokens.get(key) ?? []), token]);
      current.set(key, token);
    },
    grant(key) {
      granted.push(key);
      const ofKey = tokens.get(key) ?? [];
      // Past every number given: a token accepted from an earlier process is never granted again.
      const last = Math.max(0, ...ofKey.map((each) => Number(/-(\d+)$/.exec(each)?.[1] ?? 0)));
      const token = `token-of-${key}-${last + 1}`;
      tokens.set(key, [...ofKey, token]);
      current.set(key, token);
      return { url, token };
    },
    revoke(key) {
      revoked.push(key);
      current.delete(key);
    },
    keyOf(token) {
      return [...current].find(([, each]) => each === token)?.[0];
    },
    tokenOf: (key) => tokens.get(key)?.at(-1),
    tokensOf: (key) => tokens.get(key) ?? [],
  };
}

/**
 * Session folders under a fixed root, created and deleted nowhere; each
 * key's launch file kept in memory, deleted with its folder.
 */
export interface StubFolders extends SessionFolders {
  /** The launch file of each key, as written. */
  readonly launchFiles: Map<string, LaunchFile>;
  /** The keys whose folder was removed, in order. */
  readonly removed: string[];
  /** Makes the next write of a launch file fail with the error. */
  failNextWriteLaunch(error: unknown): void;
  /** Makes every read of the key's launch file reject with the error. */
  failReadLaunch(key: string, error: unknown): void;
}

export function stubFolders(root = '/state/sessions'): StubFolders {
  const launchFiles = new Map<string, LaunchFile>();
  const removed: string[] = [];
  const readErrors = new Map<string, unknown>();
  let nextWriteError: unknown;
  return {
    launchFiles,
    removed,
    failNextWriteLaunch(error) {
      nextWriteError = error;
    },
    failReadLaunch(key, error) {
      readErrors.set(key, error);
    },
    prepare: async (key) => `${root}/${key}`,
    async remove(key) {
      removed.push(key);
      launchFiles.delete(key);
    },
    async writeLaunch(key, launch) {
      const error = nextWriteError;
      nextWriteError = undefined;
      if (error !== undefined) throw error;
      launchFiles.set(key, structuredClone(launch));
    },
    async readLaunch(key) {
      if (readErrors.has(key)) throw readErrors.get(key);
      const launch = launchFiles.get(key);
      return launch === undefined ? undefined : structuredClone(launch);
    },
  };
}

/** A record store in memory: what was put, read back as a copy, in the order keys were first put. */
export interface MemoryRecords extends RecordStore {
  /** How many records were put, in all. */
  readonly puts: number;
  /**
   * Holds every put asked from now on until released: each is kept by
   * `get` and `list` only then.
   *
   * @returns The release.
   */
  holdPuts(): () => void;
}

export function createMemoryRecords(initial: readonly UnitRecord[] = []): MemoryRecords {
  const records = new Map<string, UnitRecord>(initial.map((record) => [record.key, record]));
  let puts = 0;
  let held: Promise<void> | undefined;
  return {
    get puts() {
      return puts;
    },
    holdPuts() {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
    list: () => [...records.values()],
    get: (key) => records.get(key),
    async put(record) {
      puts += 1;
      const kept = structuredClone(record);
      await held;
      records.set(record.key, kept);
    },
    async remove(key) {
      records.delete(key);
    },
  };
}
