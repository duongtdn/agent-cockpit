/**
 * The boundary between the core and the driver of one coding agent. The core
 * owns the sessions, their states, the listener the agent calls and the
 * terminal; the driver owns what only its agent knows: how to launch it, what
 * its hooks mean, where it keeps conversations, and which keys its terminal
 * needs. The core calls a driver only through this interface and imports
 * none; a driver's entry builds one from the app's options.
 *
 * It holds what the core needs from the one driver that exists, and no more:
 * it is internal, and a second agent is expected to reshape it.
 *
 * @packageDocumentation
 */

import type { Ask, AskAnswer, AskingTask, InputAnswer } from '../shared/ask.js';
import type { ChannelDenial } from '../shared/channel.js';
import type { Issue } from '../shared/cockpit-error.js';
import type { BackgroundTask, EndReason, StartupDialog, TurnError } from '../shared/session.js';
import type { KeyRule } from '../shared/wire.js';
import type { AgentVersion, TestedRange } from './agent-status.js';
import type { OneShotUsage } from './one-shot.js';
import type { Screen } from './session-host/session-host.js';

/**
 * The path, under a session's {@link HookAddress.url}, that the listener
 * takes the agent's hooks on, and the driver posts every hook to: the
 * payload names its event. One constant, so that the two never disagree.
 */
export const HOOKS_PATH = '/hooks';

/**
 * The path, under the agent-facing listener's URL, that serves the app's
 * channel to the agents: the core mounts it, the driver configures each
 * launch's MCP client with it. One constant, so that the two never disagree.
 */
export const CHANNEL_PATH = '/channel';

/** Where the agent reports to: the cockpit's agent-facing listener, for one session. */
export interface HookAddress {
  /**
   * The base URL the session's hooks are sent to, on `127.0.0.1`; the driver
   * may add a path of its own under it.
   */
  readonly url: string;
  /**
   * The session's token for this launch, sent as `Authorization: Bearer` on
   * every request to the listener. The driver writes it only in the session's
   * files, never on a command line or in the environment, where any process
   * of the user can read it.
   */
  readonly token: string;
}

/** An address on the machine: a host, by name or by IP address, and a port. */
export interface NetworkAddress {
  /** A name (`localhost`) or an IP address (`127.0.0.1`, `::1`), IPv6 without brackets. */
  readonly host: string;
  /** The port. */
  readonly port: number;
}

/**
 * What the cockpit keeps out of the agent's reach, for one launch: the
 * driver writes the lines its agent needs for it into the session's
 * settings, whatever the app sets.
 */
export interface Confinement {
  /**
   * The cockpit's state roots — the default one and the folder the app gives,
   * each by the path given and, when it differs, its real path — which the
   * agent may neither read nor write.
   */
  readonly stateRoots: readonly string[];
  /**
   * Every address the app's browser-facing surfaces may be reached at: each
   * of the app's ports on every loopback name (`localhost`, `127.0.0.1`,
   * `0.0.0.0`, `::1`, `::`) and on every address of every interface. The
   * ports and the interfaces are read at each launch; a running session
   * keeps the lines it was launched with. A sandboxed agent's network may
   * reach none of them; a driver writes them as they are, adding none.
   */
  readonly appAddresses: readonly NetworkAddress[];
  /** The agent-facing listener, which the session's hooks must reach. */
  readonly listener: NetworkAddress;
}

/**
 * How far a driver's sessions act beyond the cockpit's lines without
 * asking the person, as the app set the driver: whether their commands
 * reach the network beyond the allow-list, and whether their file tools
 * write files no one was asked about, which a hook may then run outside
 * any sandbox.
 */
export type SessionNetwork =
  /**
   * No further than the confinement's lines allow; beyond them, the agent
   * asks or refuses, never reaches; and its file tools ask before a write,
   * refuse it, or write nothing.
   */
  | { readonly reach: 'confined' }
  /**
   * Beyond the lines, without asking: its commands reach the network
   * beyond the allow-list (other local ports, the internet, the person's
   * files), or its file tools write files unasked, or both. The cockpit
   * then refuses to be opened beyond loopback unless the app accepted it in
   * the driver's options.
   */
  | {
      readonly reach: 'open';
      /** Whether the app accepted it, in the driver's options. */
      readonly accepted: boolean;
      /**
       * Why — its network, its unasked writes, or both — and how the app
       * accepts it, in the driver's terms: the refusal's message.
       */
      readonly reason: string;
    };

/**
 * A job's driver part: what a job sets of the agent's own
 * options — for Claude Code its permission mode, rules and model — built by
 * the driver's factory (`claudeCode.job(…)`) and carried by the job as
 * `driver`. Opaque to the core, which only hands it back to the driver: to
 * check it, to tell its network, and with each launch of the job.
 */
export type DriverPart = object;

/** What the core asks a driver to launch: one start of the agent for one session. */
export interface Launch {
  /** The session's key, which names it on the host and in the state folder. */
  readonly key: string;
  /**
   * The id of the conversation to start, a UUID the core minted and records:
   * the agent keeps the conversation under it, so a later launch can resume
   * it.
   */
  readonly conversationId: string;
  /**
   * Whether the conversation `conversationId` exists and is resumed, rather
   * than started under that id; a new one when left out.
   */
  readonly resume?: boolean;
  /** The driver part of the job the launch runs, when it has one: laid over the app's options. */
  readonly part?: DriverPart;
  /** The folder the agent works in: the app's, or the job's inside it. An absolute path. */
  readonly directory: string;
  /**
   * The session's own folder in the state folder, which exists and only the
   * app's user can read: where the driver writes the files of this launch
   * (each readable by that user alone), those carrying the token among them.
   */
  readonly files: string;
  /** Where the agent reports to, and with which token. */
  readonly hooks: HookAddress;
  /** The first prompt, taken by the agent at start; absent for a launch to type in. */
  readonly prompt?: string;
  /**
   * The environment the agent would get: the server's, without the
   * variables the app hides. The driver removes what its agent must not
   * inherit, and adds its own.
   */
  readonly environment: Readonly<Record<string, string>>;
  /** What the agent must not reach, which the driver writes into the session's settings. */
  readonly confinement: Confinement;
  /** The app's channel, served to the agent as an MCP server of its own; none with no channel. */
  readonly channel?: LaunchChannel;
}

/** The app's channel, as a launch gives it to the agent: the token is the launch's hooks' own. */
export interface LaunchChannel {
  /** The server's name: the app's, which the agent's tool names carry. */
  readonly server: string;
  /** Where the agent's MCP client calls it: the listener's URL and {@link CHANNEL_PATH}. */
  readonly url: string;
  /** The names of the channel's tools: each message of the declaration, and the tools of the assignment loop when it declares an assignment. */
  readonly messages: readonly string[];
}

/** How to run the agent for a launch; the core gives it to the session host as it is. */
export interface LaunchCommand {
  /** The program: a name looked up on the `PATH`, or a path. */
  readonly command: string;
  /** Its arguments, each passed as it is, with no shell between. */
  readonly args: readonly string[];
  /**
   * The agent's whole environment, beside the terminal's own variables the
   * host sets. Exactly this: nothing inherited reaches the agent otherwise.
   */
  readonly environment: Readonly<Record<string, string>>;
  /**
   * The rules that hide the launch's channel, or some of its messages,
   * from the agent, as the driver found them in the settings the launch
   * loads; absent when none does, or with no channel.
   */
  readonly channelDenied?: readonly ChannelDenial[];
}

/**
 * What the core asks a driver to run for one one-shot call: a bare,
 * headless call of the agent, with no session, no terminal and no tool.
 */
export interface OneShotCall {
  /** The text sent as the user's message, as the app gave it. */
  readonly prompt: string;
  /** The model, in the driver's names, as the app gave it. */
  readonly model: string;
  /** The system prompt that replaces the agent's own; absent for the agent's own. */
  readonly system?: string;
  /**
   * The JSON Schema (draft-07) the answer must fit, its top an object,
   * written from the app's schema; absent for a text answer.
   */
  readonly schema?: Readonly<Record<string, unknown>>;
  /** The folder the agent runs in: the state folder. An absolute path. */
  readonly directory: string;
  /**
   * The call's own folder, which exists and only the app's user can read:
   * where the driver writes what the call needs, and the agent leaves what
   * it keeps for the time of the call. The core removes it.
   */
  readonly files: string;
  /**
   * The environment the agent would get: the server's, without the
   * variables the app hides. The driver removes what its agent must not
   * inherit.
   */
  readonly environment: Readonly<Record<string, string>>;
}

/** How to run the agent for a one-shot call; the core runs it as it is. */
export interface OneShotCommand {
  /** The program: a name looked up on the environment's `PATH`, or a path. */
  readonly command: string;
  /** Its arguments, each passed as it is, with no shell between. */
  readonly args: readonly string[];
  /** The agent's whole environment. */
  readonly environment: Readonly<Record<string, string>>;
  /** What the agent reads on its standard input. */
  readonly input: string;
}

/** How a program the core ran ended. */
export interface ProgramEnding {
  /** Its standard output, whole. */
  readonly output: string;
  /** Its error output, cut to a few kilobytes. */
  readonly errors: string;
  /** Its exit status; `null` when a signal ended it, or it never started. */
  readonly status: number | null;
  /** The signal that ended it; `null` when it exited, or never started. */
  readonly signal: NodeJS.Signals | null;
  /** Why it could not be started (`ENOENT`, `E2BIG`), in the system's words; absent when it started. */
  readonly startFailure?: string;
}

/** A one-shot call's answer, as the driver read it from the agent's ending. */
export interface OneShotAnswer {
  /** The model's text. */
  readonly text: string;
  /** The object the agent gave for the call's schema; absent when it gave none. */
  readonly output?: unknown;
  /** What the call cost, in US dollars, as the agent estimates it. */
  readonly cost: number;
  /** The tokens of the call's requests, summed. */
  readonly usage: OneShotUsage;
  /** How long the call took, in milliseconds, as the agent counts it. */
  readonly durationMs: number;
}

/** A request the listener took from a session's agent, its token checked. */
export interface HookRequest {
  /** The key of the session whose token the request carried. */
  readonly key: string;
  /** The request's path, under the session's {@link HookAddress.url}. */
  readonly path: string;
  /** The request's body, parsed as JSON. */
  readonly body: unknown;
}

/**
 * Why the agent says it is ending, when it says so. Only a hint: the session
 * has ended only when its process is gone, and a reason the cockpit has of
 * its own (it ended the session itself) prevails.
 */
export type AgentEndReason = Extract<EndReason, 'agent-exit' | 'lost'>;

/**
 * An entry of the agent's record that a fact told earlier names: the
 * prompt's of a turn, a call's, a call's result, a turn's end, a
 * compaction's boundary, or a background task's notification (by the
 * task's id).
 */
export type RecordAnchor =
  | { readonly prompt: string }
  | { readonly call: string }
  | { readonly result: string }
  | { readonly turnEnd: true }
  | { readonly compaction: true }
  | { readonly notification: string };

/**
 * The bytes one entry of the agent's record takes in its conversation's
 * record: from its first byte, up to (not including) the next entry's.
 */
export interface RecordSpan {
  /** The conversation whose record holds it. */
  readonly conversation: string;
  /** The offset of its first byte. */
  readonly from: number;
  /** The offset just past it: the next entry's `from`. */
  readonly to: number;
}

/** One entry of the agent's record, read for history: its bytes, its time, the facts it tells. */
export interface RecordEntry {
  /** The offset of its first byte in its record. */
  readonly from: number;
  /** The offset just past it. */
  readonly to: number;
  /** When the agent recorded it, an ISO 8601 time: its own, or the last one read before it; none before any. */
  readonly at?: string;
  /** The facts it tells, in the cockpit's terms, as a live reading would tell them: none for most. */
  readonly facts: readonly DriverEvent[];
}

/** A reading of one record, entry after entry, oldest first. */
export type RecordReading = AsyncIterable<RecordEntry>;

/** What a reading of the agent's record reads. */
export interface RecordReadOptions {
  /** A background task's own record, by the task's id, in place of the conversation's. */
  readonly task?: string;
  /**
   * The app's channel as the cockpit declares it to the agent: its MCP
   * server's name and the names of its tools. A call of one is told
   * `channel-called`.
   */
  readonly channel?: { readonly server: string; readonly messages: readonly string[] };
}

/** What a reading of where the agent stands reads. */
export interface StandingReadOptions {
  /**
   * The launch's time: only what the agent recorded at or after it tells
   * where it stands (a resumed conversation's earlier turns do not). None
   * reads the whole record.
   */
  readonly since?: string;
  /** The app's channel as the cockpit declares it: a call of one of its tools is told with the tool's name. */
  readonly channel?: { readonly server: string; readonly messages: readonly string[] };
}

/** A call the agent made and recorded no result of yet. */
export interface OpenCall {
  /** The agent's id of the call. */
  readonly ref: string;
  /** The tool called. */
  readonly tool: string;
  /** What it was called with. */
  readonly input: Readonly<Record<string, unknown>>;
  /** When the agent recorded it. */
  readonly at: string;
  /** The app channel's message it calls, when it is a call of the channel. */
  readonly channel?: string;
}

/**
 * Where the agent stands by its own record, since a launch: nothing told
 * yet; resting after a turn or a local command; or in a turn.
 */
export type AgentStanding =
  | {
      /** No entry since the launch tells a turn or a command. */
      readonly kind: 'nothing';
    }
  | {
      /**
       * The last turn ended (its last text), failed (its error), or was
       * interrupted (neither); or a local command ended after it, or with
       * no turn.
       */
      readonly kind: 'resting';
      /** When that end was recorded. */
      readonly at: string;
      /** The turn's last text, when it ended with one. */
      readonly lastMessage?: string;
      /** Why the turn failed, when it failed. */
      readonly error?: TurnError;
    }
  | {
      /** A prompt taken, by a person, the app or the agent itself, and no end after it. */
      readonly kind: 'in-turn';
      /** When the prompt was recorded. */
      readonly at: string;
      /** The prompt's text, while nothing else of the turn is recorded. */
      readonly withdrawable?: string;
      /** The calls of the turn with no result recorded, oldest first. */
      readonly calls: readonly OpenCall[];
    };

/** Where the agent stands, read from its record, and where the reading stopped. */
export interface RecordStanding {
  /** Just past the last whole entry read: where a following of the record goes on; 0 with no record. */
  readonly offset: number;
  /** The background tasks started since the launch and not finished. */
  readonly tasks: readonly BackgroundTask[];
  /** Where the agent stands. */
  readonly standing: AgentStanding;
}

/**
 * What a hook tells the core, in the cockpit's terms rather than the agent's.
 * The driver reports facts; the core decides the session's state from them
 * and from what it launched.
 */
export type DriverEvent =
  | {
      /**
       * The agent takes input, and its hooks arrive: the proof that the
       * session can be observed. Without a prompt at launch, the session is
       * `idle` from here.
       */
      readonly type: 'ready';
    }
  | {
      /**
       * The conversation the agent keeps the session's work in, as it
       * starts one: the one launched, or a new one under another id (Claude
       * Code's `/clear`). From then on the core follows that one, and an
       * ended session resumes it.
       */
      readonly type: 'conversation';
      /** The conversation's id. */
      readonly conversationId: string;
    }
  | {
      /** The agent took a prompt and started a turn: `busy`. */
      readonly type: 'prompt-taken';
      /**
       * The prompt as the agent took it, when it says: what confirms that a
       * prompt the driver typed was the one taken.
       */
      readonly prompt?: string;
      /** The agent's own id of the turn the prompt opens, when it says. */
      readonly turn?: string;
      /** Present when the agent began the turn itself (a background task's notification). */
      readonly byAgent?: true;
    }
  | {
      /**
       * A text the agent wrote, read from its record: a whole block, or as
       * far as it was written when an interruption cut it. It moves no
       * state: the session's activity tells it.
       */
      readonly type: 'message';
      /** The text. */
      readonly text: string;
      /** When the agent recorded it, an ISO 8601 time, when the record says. */
      readonly recordedAt?: string;
      /**
       * The agent's own id of the turn the record writes it in, when known:
       * read late, a text may belong to a turn before the one open.
       */
      readonly turn?: string;
      /** The background task whose text it is; none for the session's own. */
      readonly task?: AskingTask;
      /** The entry it was read from, when read live. */
      readonly span?: RecordSpan;
    }
  | {
      /**
       * The agent's record reached the entry a fact told earlier names: a
       * prompt's, a call's, a call's result, a turn's end, a compaction's,
       * a task's notification. It moves no state: the session's activity
       * waits on it to tell the facts in the record's order.
       */
      readonly type: 'recorded';
      /** Which entry. */
      readonly anchor: RecordAnchor;
      /** The entry's bytes, when read live. */
      readonly span?: RecordSpan;
    }
  | {
      /**
       * Where the watch of a session's record began reading it, told before
       * anything else it reads: the record's start for a new conversation,
       * its size for one resumed. It moves no state.
       */
      readonly type: 'record-begun';
      /** The conversation whose record it reads. */
      readonly conversation: string;
      /** The offset it began at. */
      readonly from: number;
    }
  | {
      /**
       * A call of the app's channel, read from the agent's record: the
       * call's id, the message and its arguments. It moves no state.
       */
      readonly type: 'channel-called';
      /** The agent's own id of the call. */
      readonly ref: string;
      /** The channel's message called. */
      readonly message: string;
      /** The arguments the agent called it with. */
      readonly input: unknown;
      /** The background task that called it; none for the session's own. */
      readonly task?: AskingTask;
    }
  | {
      /** The agent works on its turn, a tool started or finished: `busy`. */
      readonly type: 'working';
    }
  | {
      /** The turn ended: `idle`. */
      readonly type: 'turn-ended';
      /** The turn's last message, when the agent gave one. */
      readonly lastMessage?: string;
    }
  | {
      /**
       * A person interrupted the turn in the terminal, which no hook
       * reports: `idle`, with no last message.
       */
      readonly type: 'interrupted';
      /**
       * When the agent recorded it, an ISO 8601 time, when it says. Told
       * later than the hooks, an interruption recorded before the last
       * prompt was taken ended an earlier turn, and leaves the new one as
       * it is.
       */
      readonly at?: string;
      /** The agent's own id of the turn it interrupted, when the record says. */
      readonly turn?: string;
      /** The entry it was read from, when read live. */
      readonly span?: RecordSpan;
    }
  | {
      /** The turn ended on an error of the model's API, after the agent's own retries: `idle`. */
      readonly type: 'turn-failed';
      /** Why it failed. */
      readonly error: TurnError;
    }
  | {
      /**
       * The agent began to compact its conversation: `busy` if the session
       * was `idle`, no change otherwise.
       */
      readonly type: 'compaction-began';
    }
  | {
      /**
       * The compaction ended, done, failed or interrupted: the session
       * returns to the state it began in.
       */
      readonly type: 'compaction-ended';
      /** Present when it was done, with what began it; absent when it failed or was interrupted. */
      readonly done?: { readonly trigger: 'manual' | 'auto' };
    }
  | {
      /**
       * The agent recorded the end of a command of its own, run with no turn
       * and no hook (Claude Code's local commands: `/clear`, `/context`,
       * `/compact`, an unknown one): it took the input and waits for the
       * next. A launch prompt that was such a command is done (`idle`),
       * whichever entry tells it; a compaction begun while `idle` is over
       * only at a caveat recorded once it began, when the agent writes one
       * (else {@link ScreenStateSigns.compactionWithdrawn} tells it).
       */
      readonly type: 'command-done';
      /**
       * The entry that told it: `caveat`, the note a command's record opens
       * with, written for an interrupted command too when it records one
       * (Claude Code's `<local-command-caveat>`); `result`, the command's output, its
       * error, or the entry of a command the agent does not know.
       */
      readonly entry: 'caveat' | 'result';
      /**
       * When the agent recorded it, an ISO 8601 time, when it says. Written
       * up to a few hundred milliseconds late, an earlier command's caveat
       * recorded before a compaction began does not end it.
       */
      readonly at?: string;
      /** The entry it was read from, when read live. */
      readonly span?: RecordSpan;
    }
  | {
      /** The tasks running in the background, the whole list, at the end of a turn. */
      readonly type: 'tasks';
      /** Every task still running; none when the list is empty. */
      readonly running: readonly BackgroundTask[];
    }
  | {
      /**
       * One background task started: it joins the list, until a task
       * finished or the next list at the end of a turn says otherwise.
       */
      readonly type: 'task-started';
      /** The task. */
      readonly task: BackgroundTask;
      /** The agent's own id of the call that started it, when known: its result is the start's entry. */
      readonly ref?: string;
    }
  | {
      /** One background task finished: it leaves the list. */
      readonly type: 'task-finished';
      /** The task's id. */
      readonly id: string;
      /** The task's last message, when the agent gave one. */
      readonly lastMessage?: string;
    }
  | {
      /** The agent is ending, and says why. */
      readonly type: 'ending';
      /** Why. */
      readonly reason: AgentEndReason;
    }
  | {
      /**
       * A call of a tool started: the agent's own id of the call, and the
       * background task that made it (none for the session's own). It moves
       * no state: a channel request's task is read from it.
       */
      readonly type: 'call-started';
      /** The agent's own id of the call. */
      readonly ref: string;
      /** The tool's name, as the agent calls it. */
      readonly tool: string;
      /** One line on what the call does, at most 200 characters; empty when the agent says none. */
      readonly summary: string;
      /** The background task that made it; none for the session's own. */
      readonly task?: AskingTask;
    }
  | {
      /**
       * A call of a tool ended, run or failed. It moves no state: the
       * session's activity tells it.
       */
      readonly type: 'call-ended';
      /** The agent's own id of the call, as its start gave it. */
      readonly ref: string;
      /** Whether it ran or failed. */
      readonly outcome: 'done' | 'failed';
      /** The agent's text for a failure. */
      readonly error?: string;
      /** How long it ran, in milliseconds, when the agent says. */
      readonly durationMs?: number;
      /** The background task that made it; none for the session's own. */
      readonly task?: AskingTask;
    }
  | {
      /**
       * A call an open ask is about finished, allowed or run: the person
       * answered the ask in the terminal, and the core settles it
       * `terminal`.
       */
      readonly type: 'call-finished';
      /** The driver's reference to the call, as its {@link AskOfCall} gave it. */
      readonly ref: string;
    }
  | {
      /**
       * A batch of tool calls is over: an ask of it still pending was
       * answered in the terminal (a denial with a text of the person's),
       * and the core settles it `terminal`. No ask of a later batch is
       * open yet.
       */
      readonly type: 'batch-ended';
      /**
       * The batch's calls, each by the agent's own id, with the agent's
       * response to it when it gave one: a call still open at its batch's
       * end failed, its response the reason.
       */
      readonly calls?: readonly { readonly ref: string; readonly response?: string }[];
      /**
       * The background task whose own batch it is, by its id: only that
       * task's asks are settled. Absent: the session's own batch, whose
       * asks of its own are settled.
       */
      readonly task?: string;
    }
  | {
      /**
       * The agent asks a person, in its terminal only, about a call of the
       * session's own turn that has no ask: the core opens the ask,
       * answerable only in the terminal.
       */
      readonly type: 'asked-in-terminal';
      /** The ask, and the call it is about. */
      readonly ask: AskOfCall;
    }
  | {
      /**
       * The agent told how an open ask ended, other than by its call
       * finishing: a person answered it in the terminal (`'terminal'`, with
       * the answer when the agent tells it), or it was taken back with
       * nobody's answer (`'cancelled'`: an MCP server that gave up on its
       * request). The core settles the ask so.
       */
      readonly type: 'ask-settled';
      /** The driver's reference to the ask, as its {@link AskOfCall} gave it. */
      readonly ref: string;
      /** What settled it. */
      readonly by: 'terminal' | 'cancelled';
      /** The person's answer, when the agent told it. */
      readonly answer?: InputAnswer;
    };

/** The fields of an ask that the core gives it rather than the agent. */
type CoreFields = 'id' | 'key' | 'answerable' | 'since';

/** One kind of ask without the {@link CoreFields}, each kind kept apart. */
type ContentOf<Kind extends Ask> = Kind extends unknown ? Omit<Kind, CoreFields> : never;

/**
 * What an ask holds of the agent's, as the driver reads it from a hook:
 * its kind and content. The core gives it its id, its key, who can answer
 * and when it opened.
 */
export type AskContent = ContentOf<Ask>;

/** An ask the driver read from a hook, with the call it is about. */
export interface AskOfCall {
  /**
   * The driver's own reference to the call: opaque to the core, which
   * keeps it with the ask's id and finds the ask by it when the call
   * finishes.
   */
  readonly ref: string;
  /** What the agent asks. */
  readonly content: AskContent;
  /**
   * How a turn that holds this ask is stopped, when it is the oldest held
   * ask of the turn: by the driver's interrupt reply on its request
   * (`'reply'`), or by the busy plan's keys (`'keys'`), for a request no
   * reply stops. An ask answerable in the terminal only holds no request:
   * `'keys'` when the terminal's keys stop the turn, `'close'` when they
   * only close what the terminal shows, the busy plan's keys then stopping
   * the turn once the driver told it closed (an `ask-settled` or a
   * `call-finished` of its reference) or its bound passed. Not read for
   * a background task's ask (one whose content names its `task`): no
   * interrupt of the session stops a task.
   */
  readonly interrupt: 'reply' | 'keys' | 'close';
  /**
   * Set when the agent shows this ask in its terminal only once its
   * request is let go (answered with no decision): the core holds the
   * request or lets it go by its own rule (an MCP server's input request
   * by the `elicitations` option, a background task's by whether a
   * terminal is attached); once let go, the ask is answerable in the
   * terminal only and its turn is stopped the way `interrupt` names (not
   * read for a task's). Absent: the core holds the request whenever it can.
   */
  readonly letGo?: { readonly interrupt: 'keys' | 'close' };
  /**
   * The reply a held request gets when its ask is settled by anything but
   * the app's answer (the turn's end, an interrupt, the session's end):
   * for a request the agent would answer otherwise than as let go. The
   * listener's empty reply when absent.
   */
  readonly closingReply?: JsonValue;
  /**
   * The driver's own note of the request it holds for the app's answer —
   * which hook holds it, what the agent asked with — handed back to
   * {@link Driver.answerReply}: opaque to the core. None for an ask no
   * request holds.
   */
  readonly held?: unknown;
}

/** What a driver makes of a hook request. */
export interface HookOutcome {
  /**
   * What the request tells the core, in order: none for a hook that changes
   * nothing. A background task's hooks tell only what settles or opens its
   * asks.
   */
  readonly events: readonly DriverEvent[];
  /**
   * The ask the request opens, when the agent waits on its reply for a
   * person's decision: the core holds the request and opens the ask,
   * answerable by the app; none for every other request, answered at once.
   */
  readonly ask?: AskOfCall;
}

/** A conversation the agent may keep: the one a launch named, or one the agent moved to. */
export interface Conversation {
  /** The conversation's id. */
  readonly conversationId: string;
  /** The folder the session worked in: the agent may keep conversations by folder. */
  readonly directory: string;
  /**
   * The environment the session was launched with, as the driver's launch
   * was given it: where the agent keeps its conversations may follow from
   * it, and differ from the server's own.
   */
  readonly environment: Readonly<Record<string, string>>;
}

/** A conversation the core follows, and whether it is known to be new. */
export interface FollowedConversation extends Conversation {
  /**
   * Whether the conversation is known to be new: a launch that resumes
   * none, or one the agent moved to (Claude Code's `/clear`). What it holds
   * is then all of this session's, and is read from its start, however
   * early the agent wrote it; an earlier conversation, resumed, is read
   * from where it stands, its past not told again.
   */
  readonly isNew: boolean;
  /**
   * Where to begin reading the record, whatever {@link isNew} says: where a
   * reading of where the agent stands stopped, so that no entry is read
   * twice or missed.
   */
  readonly from?: number;
}

/**
 * What the agent's screen shows of where to type and of what waits for a
 * person in the terminal: a start-up dialog (named when the driver knows
 * it), a panel the agent drew over its input box, the input box free to
 * type into, a screen the driver does not know, or nothing yet.
 *
 * Never whether the agent is idle or busy: the core reads it to know when a
 * dialog waits, and when a prompt can be typed (the start's deadline, the
 * first prompt typed after the start). The few places the screen is a sign
 * of the agent's state are {@link ScreenStateSigns}, apart.
 */
export type ScreenReading =
  | {
      /** A dialog the person must answer in the terminal before the agent goes on. */
      readonly shows: 'dialog';
      /** Which, when the driver knows it; absent for a dialog it does not recognize. */
      readonly dialog?: StartupDialog;
    }
  | {
      /**
       * A panel drawn in place of the input box, which waits for a key in the
       * terminal: what a local command opens (Claude Code's `/help`, `/model`).
       */
      readonly shows: 'panel';
      /** The driver's name for it, for its own tests: the core passes it on nowhere. */
      readonly panel: string;
    }
  | {
      /**
       * The agent's input box with nothing drawn over it, a prompt typed now
       * taken as one: never while the agent shows it works, whatever a person
       * typed in the box.
       */
      readonly shows: 'input-box';
    }
  | {
      /**
       * A screen the driver does not know: no input box, and no panel or
       * dialog it can tell; a dialog it has no words or choice list for, or
       * a screen half drawn.
       */
      readonly shows: 'unknown';
    }
  | {
      /** Nothing it can tell: a blank screen, or the input box while the agent works. */
      readonly shows: 'nothing';
    };

/**
 * The places the agent's screen is a sign of its state, where no hook,
 * transcript entry or other signal of the agent's tells it: the whole list.
 * Each one was shown to have no other signal, reads only what the agent
 * draws for that fact, and is held by a contract row on the pinned agent at
 * every change of the pin. A new place is a decision of its own, recorded
 * with its evidence, before it joins this list.
 */
export interface ScreenStateSigns {
  /**
   * Tells that a panel a launch prompt opened, one the driver named, has
   * closed: the input box back, with no sign above it that the agent works.
   * The agent then waits for a prompt (`idle`): a panel's close fires no
   * hook and writes no entry. A screen or a dialog of no name is never
   * read so: the core waits for the next hook or entry.
   *
   * @param text - The screen, row by row, read once a panel was seen.
   * @returns `true` once the panel is gone and the agent waits.
   */
  launchPanelClosed(text: string): boolean;
  /**
   * Tells that an Esc pressed before the model answered withdrew the
   * turn's prompt: the agent put it back into its empty input box, and
   * waits for a prompt (`idle`), with no hook, no transcript entry, no
   * other sign. The input box holds exactly the prompt, compared with
   * every run of whitespace left out (the box breaks a wrapped line where
   * a space was), and the screen shows no sign above the box that the
   * agent works. A prompt taller than the box shows scrolled to its end,
   * rows hidden above: the rows shown must then be the prompt's end. Over
   * a draft the same Esc interrupts instead, and the box holds the draft
   * alone: never read so. Nor is a box under a dialog, in shell mode, an
   * entry recalled from the history, or a screen the driver cannot read.
   * A prompt holding text a terminal does not draw (zero-width
   * characters) never reads so either: the interrupt then fails
   * unconfirmed rather than take the session for idle on a guess.
   *
   * @param text - The screen, row by row, as the terminal shows it: never
   * a person's scrolling back, which the core does not read.
   * @param prompt - The turn's prompt, as the agent's `UserPromptSubmit`
   * carried it.
   * @returns `true` when the box holds the prompt withdrawn.
   */
  promptWithdrawn(text: string, prompt: string): boolean;
  /**
   * Tells that an Esc interrupted the compaction a person began at an
   * `idle` session: the agent put its command back into its empty input
   * box, and waits for a prompt, with no hook and no transcript entry. The
   * box holds that command, with what was typed after it, and the screen
   * shows no sign above the box that the agent works. An idle box alone is
   * not it, whatever else it holds: over a draft the box keeps the draft,
   * and the transcript tells the interruption (`command-done`). Nor is a
   * box under a dialog, in shell mode, an entry recalled from the history,
   * one scrolled past the command's start, or a screen the driver cannot
   * read.
   *
   * @param text - The screen, row by row, read while such a compaction runs.
   * @returns `true` when the box holds the interrupted compaction's command.
   */
  compactionWithdrawn(text: string): boolean;
  /**
   * Tells that the agent waits for a prompt: its input box, with no sign
   * above it that the agent works (the spinner's row, never the footer's
   * hint); the box may hold a person's draft. Read only for a live session
   * found as the cockpit starts, launched with no first prompt on the
   * command line, whose agent recorded nothing since: no hook and no entry
   * tells it is ready, its first hook having gone to the stopped server.
   *
   * @param text - The screen, row by row, as the terminal shows it.
   * @returns `true` when the agent waits for a prompt.
   */
  readyForAPrompt(text: string): boolean;
}

/** A value JSON writes and reads back the same: what the cockpit keeps in its files. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [name: string]: JsonValue };

/**
 * What of the driver's reaches a launch with a job's part, as data: the
 * app's options with the part laid over them. The core records it for each
 * session and compares it as a whole: a run whose settings differ restarts
 * an `idle` session with its own.
 */
export type DriverSettings = JsonValue;

/** How the core ends a live session gracefully, the agent keeping its conversation. */
export interface SessionEnding {
  /** The signal the agent's process is sent: it exits, its conversation resumable. */
  readonly signal: NodeJS.Signals;
  /**
   * How long the core waits for the session to be gone from the host,
   * in milliseconds, before it kills the session there.
   */
  readonly boundMs: number;
}

/**
 * How the core interrupts the turn of one of the driver's sessions, as
 * data the core carries out: what stops the turn, by what the session
 * waits on, and how long the core waits for the session to be `idle`
 * after it. The core decides from the session's state whether there is a
 * turn to stop; the driver says how its agent stops one.
 */
export interface SessionInterrupting {
  /**
   * What stops the turn of a `busy` session; also the second step of a
   * turn whose oldest ask answerable in the terminal only takes `'close'`
   * ({@link AskOfCall.interrupt}), once what the terminal showed closed.
   */
  readonly busy: KeysInterrupt;
  /**
   * What stops a turn whose oldest held ask the app can answer takes a
   * reply ({@link AskOfCall.interrupt}): the reply its held request is
   * given. The agent rejects every call of the turn with it, and the core
   * settles the turn's asks `cancelled`. A turn whose oldest held ask
   * takes none is stopped by the {@link SessionInterrupting.busy} keys.
   */
  readonly appAsk: ReplyInterrupt;
  /**
   * What stops a turn that waits on an ask answerable only in the
   * terminal, which no held request lets the core answer; for an ask that
   * takes `'close'`, what closes it, the turn going on.
   */
  readonly terminalAsk: KeysInterrupt;
  /**
   * How long the core waits, in milliseconds, for the session to be
   * `idle` once it stopped the turn: past it, the interrupt fails
   * `interrupt-unconfirmed`. Also how long it waits for the word that
   * what the terminal showed closed, before its second step.
   */
  readonly boundMs: number;
}

/** A turn stopped by the reply given to a request the core holds. */
export interface ReplyInterrupt {
  /** The reply, written as the held request's body. */
  readonly reply: JsonValue;
}

/** A turn stopped by keys pressed in the session's terminal. */
export interface KeysInterrupt {
  /** The keys, by the names the session host takes, pressed in one write. */
  readonly keys: readonly string[];
}

/** The agent's input box, as its screen shows it. */
export interface InputBox {
  /** The text in the box, its lines joined by `\n`: empty when the box is. */
  readonly text: string;
}

/** What became of a prompt a driver typed. */
export type TypingOutcome =
  /** The agent took it: a hook carried it. */
  | 'taken'
  /** It did not, the box cleared and the person's draft put back: `prompt-not-taken`. */
  | 'not-taken'
  /**
   * The driver found no input box it could type into: a dialog, a panel,
   * an entry the person recalled from the history, or a box that did not
   * act as one. It typed nothing more but to put the person's draft back,
   * which is back, or was never taken out of the box; the send fails
   * `wrong-state` with the state the session is in.
   */
  | 'no-input-box'
  | DraftLeft;

/**
 * What became of a prompt whose typing stopped with the person's draft out
 * of the input box, and no box shown to put it back into: the driver typed
 * nothing more, since a key could answer what is drawn over the box. The
 * send fails `wrong-state` with the state the session is in, its message
 * saying where the draft is.
 */
export interface DraftLeft {
  /** Where the person's draft is, and how the person brings it back: a sentence. */
  readonly draftLeft: string;
}

/** What a terminal shows at one moment: its rows as text, and where its cursor is. */
export type TerminalScreen = Pick<Screen, 'text' | 'cursor'>;

/**
 * Why a write of a prompt being typed was refused: the session no longer
 * showed its input box, or its hooks told of something else than the
 * prompt's own turn. Nothing of the write was written.
 */
export class TypingStoppedError extends Error {
  override readonly name = 'TypingStoppedError';
}

/**
 * The writes through which a driver puts the person's draft back once the
 * typing stopped, and the screen it reads meanwhile.
 */
export type DraftTerminal = Pick<TypingTerminal, 'typeText' | 'pressKeys' | 'readScreen'>;

/**
 * The writes through which a driver clears the agent's input box, and the
 * screen it reads meanwhile: each checked by the core, as a typing's are.
 */
export type ClearingTerminal = Pick<TypingTerminal, 'pressKeys' | 'readScreen'>;

/** What became of an input box a driver cleared. */
export type InputBoxClearing =
  /** The box is empty. */
  | 'cleared'
  /** No input box showed, before a key or after one: a dialog drawn in its place, or none. */
  | 'no-input-box'
  /**
   * The keys did not empty the box: two in a row changed nothing on it,
   * or two that changed it for each row it held, shown or scrolled out,
   * left text in it.
   */
  | 'not-emptied';

/**
 * A live session's terminal, as a driver types a prompt into it through the
 * core. The core holds the keys of the page's terminals for that session
 * while the driver types, and checks before every write that the session
 * still shows its input box and nothing waits for a person (no ask, no
 * dialog): once a check fails, the write and every later one reject with
 * {@link TypingStoppedError} and write nothing, and the core fails the send
 * with the state the session is in. The driver may then put the person's
 * draft back through {@link restoring}.
 */
export interface TypingTerminal {
  /**
   * Types text literally, in one write: never read as the names of keys.
   *
   * @param text - The text; a driver keeps each write small enough that the
   * agent reads it as typing, not as a paste.
   */
  typeText(text: string): Promise<void>;
  /**
   * Presses named keys, in order, in one write.
   *
   * @param keys - Key names as the session host takes them (`Enter`,
   * `Down`, `M-Enter`, `C-e`, `C-u`, `C-y`, `M-y`, `BSpace`).
   */
  pressKeys(keys: readonly string[]): Promise<void>;
  /**
   * Reads what the terminal shows, its rows as text and where its cursor
   * is; a person's scrolling back is left first.
   */
  readScreen(): Promise<TerminalScreen>;
  /**
   * Waits for the agent to take a prompt: a prompt taken since the driver
   * began typing counts, even before this call.
   *
   * @param prompt - The text it must take, as the agent will carry it: what
   * the driver typed, trailing whitespace left out.
   * @param withinMs - How long to wait, in milliseconds.
   * @returns `true` once the agent took that prompt; `false` when it took
   * none within the time.
   */
  promptTaken(prompt: string, withinMs: number): Promise<boolean>;
  /**
   * The terminal through which the driver puts the person's draft back
   * once the typing stopped: whatever turn the hooks told of, a write is
   * taken while the session is heard, the agent has used no tool since the
   * typing began (a tool may ask, its dialog drawn over the box a moment
   * later, where a key could answer it), and the screen shows the input box.
   * Once one is refused with
   * {@link TypingStoppedError}, every later one is, and the typing's end
   * refuses them all.
   */
  readonly restoring: DraftTerminal;
}

/**
 * The driver of one coding agent, as the core sees it. The app builds one
 * with the driver's own entry (`claudeCode(…)`) and gives it to
 * `createCockpit`; it holds the app's options for that agent.
 */
export interface Driver {
  /**
   * The driver's terminal keys, sent first on every terminal connection of
   * its sessions.
   */
  readonly terminalKeys: readonly KeyRule[];
  /**
   * Why a launch whose agent never reported `ready` cannot be observed, in
   * the agent's own terms: the cause of the `unobservable` error the launch
   * fails with.
   */
  readonly silentStartCause: string;
  /** The oldest and the newest versions of the agent its contract tests ran on. */
  readonly testedRange: TestedRange;
  /**
   * Reads the version of the agent a launch with this environment would run.
   *
   * @param environment - The environment the launch starts from: its `PATH` finds the agent.
   * @returns The version and how it stands against {@link testedRange}, or
   * that no agent was found, or that the one found cannot be run, and why
   * (a failure a launch refuses with `agent-not-found`, never an error of
   * its own).
   */
  agentVersion(environment: Readonly<Record<string, string>>): Promise<AgentVersion>;
  /**
   * Checks a job's driver part against the driver's type, as its factory
   * does: an app in JavaScript may write one by hand.
   *
   * @param part - The job's `driver`, unchecked.
   * @returns Every issue found, each path from the part; none when it fits.
   */
  checkPart(part: unknown): readonly Issue[];
  /**
   * Checks the environment launches start from for what would keep the
   * driver from confining its agent (for Claude Code, a configuration
   * folder or a home its deny rules could miss). `createCockpit` refuses
   * such an environment; the driver's `launch` refuses it again, read anew.
   *
   * @param environment - The environment a launch would start from.
   * @returns Every issue found, each with an empty path: the environment is
   * no option; none when it fits.
   */
  environmentIssues(environment: Readonly<Record<string, string>>): Promise<readonly Issue[]>;
  /**
   * Tells how far a session acts beyond the cockpit's lines without
   * asking: how far its commands reach the network, and whether its file
   * tools write unasked; the app's options, with a job's part laid over
   * them.
   *
   * @param part - The job's driver part, checked; none for the app's own options.
   * @returns The session's network.
   */
  networkOf(part?: DriverPart): SessionNetwork;
  /**
   * Tells how far a session reaches when a plan is approved into a
   * permission mode: the reach of a session in that mode, by the app's
   * options and acceptance, as {@link Driver.networkOf} tells it.
   *
   * @param mode - The mode a plan's approval names, in the driver's words.
   * @returns The session's network in that mode; none when the agent does
   * not go on in it after a plan, or the driver knows no such mode.
   */
  modeAfterPlan(mode: string): SessionNetwork | undefined;
  /**
   * Reads the agent's screen, as the terminal shows it in text: where to
   * type, and what waits for a person in the terminal.
   *
   * @param text - The screen, line by line.
   * @returns What it shows.
   */
  readScreen(text: string): ScreenReading;
  /** The screen's signs of the agent's state, where nothing else tells it: see {@link ScreenStateSigns}. */
  readonly screenStateSigns: ScreenStateSigns;
  /**
   * Reads the agent's input box from its screen, while a prompt is typed:
   * the core checks it before every write.
   *
   * @param text - The screen, line by line.
   * @returns The box and its text; `undefined` when the screen shows
   * anything else over it (a dialog, a menu, an ask) or none.
   */
  readInputBox(text: string): InputBox | undefined;
  /**
   * Tells that a dialog drawn over the agent's input box waits for the box:
   * the box holds text, and every key goes to it until it is sent or
   * cleared (Claude Code from 2.1.341). Once a tool was used, the core lets
   * the driver write to a stopped typing's box only while this shows: a
   * key then reaches the box, never the dialog.
   *
   * @param text - The screen, row by row, as the terminal shows it.
   * @returns `true` while the dialog waits and the box holds text.
   */
  dialogWaitsForTheBox(text: string): boolean;
  /**
   * Types a prompt into the input box of a live session, keeping the
   * person's draft: stashed before, put back after. Each write goes through
   * the terminal, which the core checks; the driver awaits the agent's
   * confirmation, pressing Enter again as its agent needs. A write the
   * terminal refuses stops the typing: the driver puts the draft back
   * through the terminal's `restoring` writes, or says where it is.
   *
   * @param prompt - The prompt, at most the cockpit's limit.
   * @param terminal - The session's terminal, through the core.
   * @returns Whether the agent took it, and where the draft is when it could not be put back.
   * @throws What the terminal rejects with, but {@link TypingStoppedError}.
   */
  typePrompt(prompt: string, terminal: TypingTerminal): Promise<TypingOutcome>;
  /**
   * Clears the agent's input box, the cursor at the end of its text: what
   * an Esc put back there once {@link ScreenStateSigns.promptWithdrawn} or
   * {@link ScreenStateSigns.compactionWithdrawn} read it. It presses nothing on a box already empty, or where no box
   * shows. It stops, and says so, after two keys in a row that change
   * nothing, or after up to two keys that change the box for each row it
   * holds, shown or scrolled out. Each write goes through the terminal,
   * which the core checks.
   *
   * @param terminal - The session's terminal, through the core.
   * @returns Whether the box is empty, showed none, or was not emptied.
   * @throws What the terminal rejects with, {@link TypingStoppedError} among it.
   */
  clearInputBox(terminal: ClearingTerminal): Promise<InputBoxClearing>;
  /**
   * Tells whether a first prompt can be passed at launch: else the core
   * launches the agent with none and types the prompt once it is ready.
   *
   * @param prompt - The prompt, at most the cockpit's limit.
   * @returns `true` when it fits the agent's command line.
   */
  promptFitsLaunch(prompt: string): boolean;
  /**
   * Gives a prompt the driver types as the agent will report it taken
   * (`prompt-taken`'s `prompt`): what the core notes to tell the app's
   * prompt from a person's. A prompt passed at launch is taken as given.
   *
   * @param prompt - The prompt, as `typePrompt` is given it.
   */
  promptAsTaken(prompt: string): string;
  /**
   * Gives what of the driver's would reach a launch with a job's part, as
   * data the core records and compares.
   *
   * @param part - The job's driver part, checked; none for the app's own options.
   * @returns The settings.
   */
  launchSettings(part?: DriverPart): DriverSettings;
  /** How the core ends one of the driver's sessions gracefully. */
  readonly ending: SessionEnding;
  /** How the core interrupts the turn of one of the driver's sessions. */
  readonly interrupting: SessionInterrupting;
  /**
   * Tells why an app's name, and its channel's message names, cannot spell
   * the agent's tool names exactly: the form and the bound of a full tool
   * name are the agent's.
   *
   * @param server - The channel's server name: the app's.
   * @param messages - The names of the channel's tools, of a declaration that fits.
   * @returns Each issue: on `['name']` for the name, on `['channel', <message>]`
   * for a message whose full name is too long; none when they fit.
   */
  channelIssues(server: string, messages: readonly string[]): Issue[];
  /**
   * Reads the agent's own id of a channel call from the call's `_meta`: the
   * id its hooks of the call carry.
   *
   * @param meta - The call's `_meta`, as received.
   * @returns The id; `undefined` when the call carries none.
   */
  callRefOf(meta: Readonly<Record<string, unknown>>): string | undefined;
  /**
   * Prepares a launch: writes the files it needs in the session's folder and
   * says how to run the agent.
   *
   * @param launch - What to launch.
   * @returns The command, its arguments and the agent's environment.
   */
  launch(launch: Launch): Promise<LaunchCommand>;
  /**
   * Reads a request of the agent's hooks.
   *
   * @param request - The request, already proved to come from the session's
   * agent.
   * @returns What it tells the core.
   */
  readHook(request: HookRequest): HookOutcome;
  /**
   * Makes the reply that gives the agent the app's answer to an ask it
   * waits on, by the ask's kind: a permission's call allowed once, allowed
   * with a rule that spares the session asking it again, or denied with
   * the app's message for the model; a question's answers; a plan approved,
   * into a mode or not, or rejected with the app's message.
   *
   * @param ask - The ask and its call, as the driver's
   * {@link HookOutcome.ask} gave them.
   * @param answer - The app's answer, already checked against the ask's
   * kind.
   * @returns The reply, written as the held request's body.
   */
  answerReply(ask: AskOfCall, answer: AskAnswer): JsonValue;
  /**
   * Follows what the agent of a live session tells outside its hooks, such
   * as an interruption only its transcript records: from now on, or from
   * the conversation's start when it is known to be new.
   *
   * @param conversation - The session's conversation, as it was launched or
   * moved to, and whether it is new.
   * @param report - Receives what it tells, as a hook's events are read.
   * @returns A function that stops following once it read the agent's
   * record a last time: what the agent recorded before the call is
   * reported before it resolves, nothing after.
   */
  follow(
    conversation: FollowedConversation,
    report: (events: readonly DriverEvent[]) => void,
  ): () => Promise<void>;
  /**
   * Tells whether the agent still keeps a conversation, so that an ended
   * session can say whether it may resume.
   *
   * @param conversation - The conversation, as it was launched.
   * @returns `true` when the agent could resume it.
   */
  canResume(conversation: Conversation): Promise<boolean>;
  /**
   * Reads the agent's record of a conversation, or of a background task's
   * own, for history: each entry with its bytes, its time and the facts it
   * tells, by the same rules as {@link Driver.follow}'s reading, but every
   * entry's facts (its prompt, its calls and their results, its end, a
   * task's start and finish) told from the record alone. The reading gives
   * way to the server between entries.
   *
   * @param conversation - The conversation, as it was launched.
   * @param options - A task's record in place of the conversation's; the app's channel.
   * @returns The reading; `undefined` when the agent keeps no such record.
   * @throws The file system's error, when the record exists but cannot be read.
   */
  readRecord(
    conversation: Conversation,
    options?: RecordReadOptions,
  ): Promise<RecordReading | undefined>;
  /**
   * Reads where the agent of a live session stands by its own record, as
   * the cockpit starts under it: the record is read whole, from its start
   * (each call's tool and input are known), but only what was recorded at
   * or after `since` tells the standing and the tasks. A compaction's
   * boundary and the agent's bookkeeping change nothing.
   *
   * @param conversation - The conversation the session works in.
   * @param options - The launch's time; the app's channel.
   * @returns The standing, and the offset just past the last whole entry
   * read; `nothing` at offset 0 when the agent keeps no record of it.
   * @throws The file system's error, when the record exists but cannot be read.
   */
  readStanding(conversation: Conversation, options?: StandingReadOptions): Promise<RecordStanding>;
  /**
   * Describes the ask a call the agent recorded open waits on, as its hook
   * would have: for a session found live with a dialog on screen and one
   * open call of its own, whose hook went with the server that stopped.
   * Pure: no reading state is kept, so the hook that ends the call is read
   * as for any call the driver did not see asked.
   *
   * @param call - The open call, as {@link Driver.readStanding} gave it.
   * @returns The ask, stopped by keys (no request is held for it);
   * `undefined` when the call cannot be described from what the record
   * keeps (an MCP tool's form or permission, a question with none).
   */
  askOfCall(call: OpenCall): AskOfCall | undefined;
  /**
   * Prepares a one-shot call: writes what it needs in the call's folder
   * and says how to run the agent; the core runs it.
   *
   * @param call - What to call.
   * @returns The command, its arguments, the agent's environment and its input.
   * @throws `CockpitError` `invalid-options` (on `['output']`) for a schema
   * the agent's command line cannot carry.
   */
  oneShotCommand(call: OneShotCall): Promise<OneShotCommand>;
  /**
   * Reads how the agent of a one-shot call ended. Pure.
   *
   * @param ending - How its process ended, as the core ran it.
   * @param call - The call, as the driver prepared it.
   * @returns The answer.
   * @throws `CockpitError` `not-logged-in`, `model-unavailable` (the call's
   * model), `invalid-output` or `api-error` for a failure of the model's
   * answer; `agent-not-found` for an agent that could not be started, or
   * ended with neither an answer nor an error the driver knows.
   */
  readOneShot(ending: ProgramEnding, call: OneShotCall): OneShotAnswer;
}
