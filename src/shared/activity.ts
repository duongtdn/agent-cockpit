/**
 * A session's activity: what its agent does, in a vocabulary of the
 * cockpit's own, one event per thing done, the same whatever the agent.
 * Both sides read it from here: the server's `cockpit.activity` and the
 * client's `activity` give the same values.
 *
 * @packageDocumentation
 */

import type { Ask, AskSettled } from './ask.js';
import type { ChannelRequest, ChannelTask } from './channel.js';
import type { BackgroundTask, Session, TurnError } from './session.js';

/**
 * Who began a turn: the app (a prompt it ran or sent), a person in the
 * session's terminal, or the agent itself (a background task's
 * notification).
 */
export type PromptSource = 'app' | 'terminal' | 'agent';

/** The fields every activity event carries. */
interface ActivityBase {
  /** The key of the unit of work whose session did it. */
  readonly key: string;
  /** The agent's conversation it belongs to. */
  readonly conversation: string;
  /**
   * When it happened, an ISO 8601 time: when the cockpit heard it; for a
   * `message` or an `interrupted` read from the agent's record, when the
   * agent recorded it. It does not always grow along the stream.
   */
  readonly at: string;
  /**
   * An opaque id of the turn it belongs to, the same on every event from
   * the turn's prompt to its end; absent outside a turn (a compaction, a
   * task's finish while the session is idle).
   */
  readonly turn?: string;
}

/** A turn began. */
export interface PromptEvent extends ActivityBase {
  readonly type: 'prompt';
  /** Who began it. */
  readonly source: PromptSource;
  /** The prompt as the agent took it; absent for a turn the agent began itself. */
  readonly text?: string;
}

/** One whole text block the agent showed the person. */
export interface MessageEvent extends ActivityBase {
  readonly type: 'message';
  /** The text: as far as it was written, when an interruption cut it. */
  readonly text: string;
}

/** A tool call the agent started. */
export interface ToolStartedEvent extends ActivityBase {
  readonly type: 'tool-started';
  /** The agent's own id of the call: the same on its finish, and on a `channel-call`. */
  readonly call: string;
  /** The tool's name, as the agent calls it (`Bash`, `Read`). */
  readonly tool: string;
  /** One line of at most 200 characters on what the call does; empty when the agent says none. */
  readonly summary: string;
}

/** A tool call that ended, as its start named it. */
export interface ToolFinishedEvent extends ActivityBase {
  readonly type: 'tool-finished';
  /** The agent's own id of the call, as its start gave it. */
  readonly call: string;
  /** The tool's name, as its start gave it. */
  readonly tool: string;
  /** The summary its start gave. */
  readonly summary: string;
  /** Whether it ran (`done`) or failed, a denial included. */
  readonly outcome: 'done' | 'failed';
  /** The agent's text for a failure. */
  readonly error?: string;
  /** How long it ran, in milliseconds, when the agent measured it. */
  readonly durationMs?: number;
}

/** An ask opened: told once per ask, as it opened. */
export interface AskOpenedEvent extends ActivityBase {
  readonly type: 'ask-opened';
  /** The ask, as `asks.follow` first gave it. */
  readonly ask: Ask;
}

/** An ask settled: told once per ask. */
export interface AskSettledEvent extends ActivityBase {
  readonly type: 'ask-settled';
  /** The ask's id. */
  readonly id: string;
  /** What settled it. */
  readonly by: AskSettled['by'];
  /** The answer that settled it, when one did. */
  readonly answer?: AskSettled['answer'];
}

/** A call of a channel tool, accepted or refused by its message's input schema. */
export interface ChannelCallEvent extends ActivityBase {
  readonly type: 'channel-call';
  /** The message's name: the tool the agent called. */
  readonly message: string;
  /** The message's kind. */
  readonly kind: 'notice' | 'request';
  /** The arguments as the agent sent them, not as the input schema gives them. */
  readonly input: unknown;
  /** The agent's own id of the call, as its `tool-started` gave it, when the agent named it. */
  readonly call?: string;
  /** Its id in `cockpit.channel`, when it was accepted. */
  readonly id?: string;
  /** The background task that called; absent for the session's own call. */
  readonly task?: ChannelTask;
}

/** A background task started. */
export interface TaskStartedEvent extends ActivityBase {
  readonly type: 'task-started';
  /** The task. */
  readonly task: BackgroundTask;
}

/** A background task told started has finished. */
export interface TaskFinishedEvent extends ActivityBase {
  readonly type: 'task-finished';
  /** The task, as its start gave it. */
  readonly task: BackgroundTask;
  /** The task's last message, when the agent gave one. */
  readonly lastMessage?: string;
}

/** A compaction of the conversation was done. */
export interface CompactedEvent extends ActivityBase {
  readonly type: 'compacted';
  /** Whether a person asked for it, or the agent made it as its context filled. */
  readonly trigger: 'manual' | 'auto';
}

/** A turn ended, with the agent's answer or on an error. */
export interface TurnEndedEvent extends ActivityBase {
  readonly type: 'turn-ended';
  /** How long the turn took from its prompt, in milliseconds, when its prompt was heard. */
  readonly durationMs?: number;
  /** Why it failed, when it ended on an error of the model's API. */
  readonly error?: TurnError;
}

/** A turn was stopped: by a person in the terminal, by `interrupt`, or by a typed prompt withdrawn. */
export interface InterruptedEvent extends ActivityBase {
  readonly type: 'interrupted';
}

/** One thing a session's agent did. */
export type ActivityEvent =
  | PromptEvent
  | MessageEvent
  | ToolStartedEvent
  | ToolFinishedEvent
  | AskOpenedEvent
  | AskSettledEvent
  | ChannelCallEvent
  | TaskStartedEvent
  | TaskFinishedEvent
  | CompactedEvent
  | TurnEndedEvent
  | InterruptedEvent;

/** An activity event as a follow gives it live: with its place in the cockpit's stream. */
export type LiveActivityEvent = ActivityEvent & {
  /** Its place in the stream, opaque: what a follow resumes after. */
  readonly cursor: string;
};

/**
 * Where a key stands: given to a follow that resumes, before what it
 * missed, so that a page redraws its state as it is now.
 */
export interface ActivitySnapshot {
  /** The key. */
  readonly key: string;
  /** When it was taken, an ISO 8601 time. */
  readonly at: string;
  /** The key's session, as `sessions.list` gives it; absent when the key has none. */
  readonly session?: Session;
  /** The key's pending asks, in the order they opened. */
  readonly asks: readonly Ask[];
  /** The key's pending channel requests, in the order they opened. */
  readonly requests: readonly ChannelRequest[];
}

/**
 * What a follow that resumed is given in place of what it missed, once the
 * cockpit no longer holds it: where the key stands now, and the cursor to
 * resume after from then on.
 */
export interface ActivityGap {
  readonly type: 'gap';
  /** The key. */
  readonly key: string;
  /** When the gap was told, an ISO 8601 time. */
  readonly at: string;
  /** The newest place in the stream: the follow goes on from there. */
  readonly cursor: string;
  /** Where the key stands now. */
  readonly snapshot: ActivitySnapshot;
}
