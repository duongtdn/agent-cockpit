import type {
  ActivityEvent,
  ChannelCallEvent,
  ConversationReason,
  PromptSource,
  ToolFinishedEvent,
} from '../../shared/activity.js';
import type { Ask, AskSettled } from '../../shared/ask.js';
import type { BackgroundTask, HistoryEntry, TurnError } from '../../shared/session.js';
import type { DriverEvent } from '../driver.js';
import type { ChannelRecord } from '../sessions/session-channels.js';

/**
 * What the mapping is fed: a fact a driver told of a session, or one of
 * the core's own (a typed prompt it saw withdrawn, an ask, a record of the
 * channel).
 */
export type ActivityFact =
  | Exclude<DriverEvent, { readonly type: 'conversation' }>
  | {
      /** The agent works in a conversation; with the note of the launch that began it, when one did. */
      readonly type: 'conversation';
      readonly conversationId: string;
      readonly began?: ConversationBeginning;
    }
  | { readonly type: 'prompt-withdrawn' }
  | { readonly type: 'ask-opened'; readonly ask: Ask }
  | { readonly type: 'ask-closed'; readonly settled: AskSettled }
  | { readonly type: 'channel-record'; readonly record: ChannelRecord }
  | { readonly type: 'session-ended' };

/**
 * What a launch in a new conversation notes of it, before its agent runs:
 * the conversation it leaves, when the key had one, and the history entry
 * it records for the new one (its reason, when it gives one, and its time).
 */
export interface ConversationBeginning {
  /** The conversation the key worked in before: its live session's, else its record's. */
  readonly left?: string;
  /** Why the launch began a new conversation; none for the key's first. */
  readonly reason?: HistoryEntry['reason'];
  /** When the run or the open that launched it was asked, an ISO 8601 time. */
  readonly at: string;
}

/**
 * Why a conversation of a key began, from the first history entry the
 * key's record keeps of it: a start gives its reason (every start but the
 * key's first carries one); none, or a first entry that resumed or sent
 * to it (the conversation was taken up after the agent moved to it), is
 * the agent's own move.
 *
 * @param entry - The first history entry in the conversation, if any.
 * @returns The reason.
 */
export function reasonOf(
  entry: Pick<HistoryEntry, 'action' | 'reason'> | undefined,
): ConversationReason {
  if (entry?.action !== 'started') return 'cleared';
  const { reason } = entry;
  return reason === undefined || reason === 'settings-changed' ? 'fresh' : reason;
}

/** A prompt taken, as the mapping is given it. */
export type PromptTakenFact = Extract<ActivityFact, { type: 'prompt-taken' }>;

/**
 * Maps one key's facts to its activity events, in order: each fact with the
 * time it was heard, the events it makes (none for most).
 */
export type ActivityMapping = (fact: ActivityFact, at: string) => ActivityEvent[];

/** What a mapping of a key starts from. */
export interface ActivityMappingOptions {
  /** The key. */
  readonly key: string;
  /** The conversation its events belong to, until a fact names another. */
  readonly conversation: string;
  /**
   * The source of a prompt the agent did not begin itself: the app's, or
   * the terminal's, as the core's notes of what it sent tell (live), or the
   * turns the key's record keeps as the app's (history).
   */
  readonly sourceOf: (prompt: PromptTakenFact) => Exclude<PromptSource, 'agent'>;
  /**
   * The kind of a call of a tool of the app's channel, as its declaration
   * gives it: a message's, or `assignment` for a tool of the assignment
   * loop; `undefined` for a tool it does not serve. A channel call read
   * from the record is told only with a kind; none is told without this.
   */
  readonly channelKind?: (message: string) => ChannelCallEvent['kind'] | undefined;
}

/** A call of the session's own told started and not yet finished. */
interface OpenCall {
  readonly tool: string;
  readonly summary: string;
}

/**
 * Makes the mapping of one key's facts: a context of its own (the open
 * turn and its calls, the tasks and asks told), shared with no other, so
 * that a key's history read anew starts from nothing.
 *
 * A background task's own texts and calls are left out; a call is told
 * finished once, only after its start; a task finished only once told
 * started; an ask opened once, however its answerer changes. A text or an
 * interruption read from the agent's record is told at the time recorded,
 * in the turn the record puts it in: read late, it may be an earlier
 * turn's, and an interruption ends only its own turn.
 *
 * @returns The mapping.
 */
export function createActivityMapping({
  key,
  conversation: firstConversation,
  sourceOf,
  channelKind = () => undefined,
}: ActivityMappingOptions): ActivityMapping {
  let conversation = firstConversation;
  /** The conversation the last marker told began: a fact naming it again tells nothing. */
  let began: string | undefined;
  /** The open turn, `undefined` between turns; its id when the agent named it. */
  let turn: { readonly id?: string } | undefined;
  /** When the open turn's prompt was heard. */
  let promptHeardAt: string | undefined;
  const calls = new Map<string, OpenCall>();
  const tasks = new Map<string, BackgroundTask>();
  const asks = new Set<string>();

  const base = (at: string) => ({
    key,
    conversation,
    at,
    ...(turn?.id === undefined ? {} : { turn: turn.id }),
  });

  const closeTurn = (): void => {
    turn = undefined;
    calls.clear();
  };

  const finished = (
    ref: string,
    at: string,
    end: Pick<ToolFinishedEvent, 'outcome' | 'error' | 'durationMs'>,
  ): ActivityEvent[] => {
    const call = calls.get(ref);
    if (call === undefined) return [];
    calls.delete(ref);
    return [{ type: 'tool-finished', ...base(at), call: ref, ...call, ...end }];
  };

  const turnEnded = (at: string, error?: TurnError): ActivityEvent[] => {
    const durationMs =
      turn !== undefined && promptHeardAt !== undefined
        ? Date.parse(at) - Date.parse(promptHeardAt)
        : undefined;
    const event: ActivityEvent = {
      type: 'turn-ended',
      ...base(at),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error === undefined ? {} : { error }),
    };
    closeTurn();
    return [event];
  };

  /** The fields of an event of the record: when recorded, in its own turn when it names one. */
  const ofTheRecord = (at: string, ownTurn: string | undefined) => ({
    ...base(at),
    ...(ownTurn === undefined ? {} : { turn: ownTurn }),
  });

  const interrupted = (at: string, ownTurn?: string): ActivityEvent[] => {
    const event: ActivityEvent = { type: 'interrupted', ...ofTheRecord(at, ownTurn) };
    if (ownTurn === undefined || ownTurn === turn?.id) closeTurn();
    return [event];
  };

  return (fact, at) => {
    switch (fact.type) {
      case 'conversation': {
        const held = conversation;
        conversation = fact.conversationId;
        if (fact.conversationId === began) return [];
        const { began: note } = fact;
        const moved =
          note === undefined
            ? held !== '' && held !== fact.conversationId
            : note.left !== undefined && note.left !== fact.conversationId;
        if (!moved) return [];
        began = fact.conversationId;
        const reason =
          note === undefined
            ? 'cleared'
            : reasonOf({
                action: 'started',
                ...(note.reason === undefined ? {} : { reason: note.reason }),
              });
        return [{ type: 'conversation-began', key, conversation, reason, at: note?.at ?? at }];
      }
      case 'prompt-taken': {
        closeTurn();
        turn = fact.turn === undefined ? {} : { id: fact.turn };
        promptHeardAt = at;
        if (fact.byAgent) return [{ type: 'prompt', ...base(at), source: 'agent' }];
        const text = fact.prompt === undefined ? {} : { text: fact.prompt };
        return [{ type: 'prompt', ...base(at), source: sourceOf(fact), ...text }];
      }
      case 'message':
        if (fact.task !== undefined) return [];
        return [
          { type: 'message', ...ofTheRecord(fact.recordedAt ?? at, fact.turn), text: fact.text },
        ];
      case 'call-started':
        if (fact.task !== undefined) return [];
        calls.set(fact.ref, { tool: fact.tool, summary: fact.summary });
        return [
          {
            type: 'tool-started',
            ...base(at),
            call: fact.ref,
            tool: fact.tool,
            summary: fact.summary,
          },
        ];
      case 'call-ended':
        if (fact.task !== undefined) return [];
        return finished(fact.ref, at, {
          outcome: fact.outcome,
          ...(fact.error === undefined ? {} : { error: fact.error }),
          ...(fact.durationMs === undefined ? {} : { durationMs: fact.durationMs }),
        });
      case 'batch-ended':
        if (fact.task !== undefined) return [];
        return (fact.calls ?? []).flatMap(({ ref, response }) =>
          finished(ref, at, {
            outcome: 'failed',
            ...(response === undefined ? {} : { error: response }),
          }),
        );
      case 'turn-ended':
        // A turn whose prompt was not heard (the cockpit restarted mid-turn, or a mapping fresh
        // of the turn) is not told ended; one that failed is, for its error.
        return turn === undefined ? [] : turnEnded(at);
      case 'turn-failed':
        return turnEnded(at, fact.error);
      case 'interrupted':
        return interrupted(fact.at ?? at, fact.turn);
      case 'prompt-withdrawn':
        return interrupted(at);
      case 'compaction-ended':
        return fact.done === undefined
          ? []
          : [{ type: 'compacted', ...base(at), trigger: fact.done.trigger }];
      case 'task-started':
        return taskStarted(fact.task, at);
      case 'tasks': {
        const listed = new Set(fact.running.map((task) => task.id));
        const gone = [...tasks.values()].filter((task) => !listed.has(task.id));
        return [
          ...fact.running.flatMap((task) => taskStarted(task, at)),
          ...gone.flatMap((task) => taskFinished(task.id, at)),
        ];
      }
      case 'task-finished':
        return taskFinished(fact.id, at, fact.lastMessage);
      case 'ask-opened':
        if (asks.has(fact.ask.id)) return [];
        asks.add(fact.ask.id);
        return [{ type: 'ask-opened', ...base(at), ask: fact.ask }];
      case 'ask-closed': {
        const { id, by, answer } = fact.settled;
        if (!asks.delete(id)) return [];
        return [
          { type: 'ask-settled', ...base(at), id, by, ...(answer === undefined ? {} : { answer }) },
        ];
      }
      case 'channel-record':
        return channelCall(fact.record, at);
      case 'channel-called':
        return channelCalled(fact, at);
      case 'session-ended':
        // What the session left open ends with it, told nothing: its next session starts from none.
        closeTurn();
        tasks.clear();
        return [];
      default:
        return [];
    }
  };

  function taskStarted(task: BackgroundTask, at: string): ActivityEvent[] {
    if (tasks.has(task.id)) return [];
    tasks.set(task.id, task);
    return [{ type: 'task-started', ...base(at), task }];
  }

  function taskFinished(id: string, at: string, lastMessage?: string): ActivityEvent[] {
    const task = tasks.get(id);
    if (task === undefined) return [];
    tasks.delete(id);
    return [
      {
        type: 'task-finished',
        ...base(at),
        task,
        ...(lastMessage === undefined ? {} : { lastMessage }),
      },
    ];
  }

  /** A call of the channel read from the record: its declared kind, no id of the cockpit's. */
  function channelCalled(
    fact: Extract<ActivityFact, { type: 'channel-called' }>,
    at: string,
  ): ChannelCallEvent[] {
    const kind = channelKind(fact.message);
    if (kind === undefined) return [];
    return [
      {
        type: 'channel-call',
        ...base(at),
        message: fact.message,
        kind,
        input: fact.input,
        call: fact.ref,
        ...(fact.task === undefined ? {} : { task: fact.task }),
      },
    ];
  }

  function channelCall(record: ChannelRecord, at: string): ChannelCallEvent[] {
    if (record.type === 'settled') return [];
    // A call of a tool of the assignment loop is told by its tool: a result names its assignment in its input.
    const called =
      record.type === 'loop'
        ? ({ message: record.tool, kind: 'assignment' } as const)
        : { message: record.message, kind: record.kind };
    return [
      {
        type: 'channel-call',
        ...base(at),
        ...called,
        input: record.arguments,
        ...(record.ref === undefined ? {} : { call: record.ref }),
        ...(record.type === 'call' ? { id: record.id } : {}),
        ...(record.task === undefined ? {} : { task: record.task }),
      },
    ];
  }
}
