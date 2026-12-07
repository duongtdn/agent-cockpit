import { type CallOutcome, callOutcome } from '../hooks/payload-recording.ts';
import type { ShapeChoice } from '../recorded-hooks.ts';
import { type ChannelCalling, type ChannelServer, callChannel } from './channel-call.ts';
import type { HookRunner } from './hook-runner.ts';
import type { AskedCall, ChannelCall, Step, TerminalAnswer, TurnStep } from './script.ts';
import type { Transcript } from './transcript.ts';

/** The status the fake agent exits with when it is asked to play what it does not. */
export const CANNOT_PLAY_STATUS = 70;

/** The status of a process ended by SIGTERM, as Claude Code exits on it. */
export const TERMINATED_STATUS = 143;

/** The `SessionEnd` reason of an agent that exits by itself, seen of Claude Code on `/exit`. */
const OWN_EXIT_REASON = 'prompt_input_exit';

/** The `SessionEnd` reason of an agent ended by a signal, seen of Claude Code on SIGTERM and SIGHUP. */
const SIGNAL_REASON = 'other';

/** The name the recorded payloads give the app channel's server: the contract suite serves it as `house`. */
const RECORDED_CHANNEL_SERVER = 'house';

/** What the fake agent is made of: its session, its script, and the world around it. */
export interface FakeAgentParts {
  /** The launch's prompt, the only one it takes; none for a launch with none. */
  readonly prompt: string | undefined;
  /** What it plays, in order. */
  readonly steps: readonly Step[];
  /** The hooks of its settings. */
  readonly hooks: HookRunner;
  /**
   * Gives a payload the real agent sent, as recorded, filled with this
   * session's values (see `recordedPayload`).
   */
  readonly recorded: (event: string, where?: ShapeChoice) => Record<string, unknown>;
  /** Its conversation's transcript. */
  readonly transcript: Transcript;
  /** Waits until the test releases it from a `hold`. */
  readonly released: () => Promise<void>;
  /**
   * Waits until the test answers an ask as the person would in the
   * terminal; rejects once `signal` is aborted, when the ask was answered
   * otherwise.
   */
  readonly answeredInTerminal: (signal: AbortSignal) => Promise<TerminalAnswer>;
  /**
   * Gives the app channel's server the launch's `--mcp-config` names;
   * throws when it names none.
   */
  readonly channelServer: () => ChannelServer;
  /** Ends the process with a status. */
  readonly exit: (status: number) => never;
}

/** A fake agent: it fires recorded hooks as its script says, and draws nothing. */
export interface FakeAgent {
  /** Takes input, `SessionStart`, then plays the script. */
  start(): Promise<void>;
  /** Ends as on SIGTERM or SIGHUP: `SessionEnd`, then the status of a terminated process. */
  terminate(): Promise<void>;
}

/** A session's own payloads: a subagent's carry its `agent_id`. */
export const OF_THE_SESSION: ShapeChoice = (payload) => !('agent_id' in payload);

/** The `Stop` of the session's turn that leaves no task running in the background. */
export const STOP_WITH_NO_TASK: ShapeChoice = (payload) =>
  !('agent_id' in payload) &&
  Array.isArray(payload.background_tasks) &&
  payload.background_tasks.length === 0;

/**
 * A session's own payloads of a call of a tool: the shape recorded for that
 * tool, outside any subagent.
 *
 * @param tool - The tool's name.
 */
export const ofTheCall =
  (tool: string): ShapeChoice =>
  (payload) =>
    OF_THE_SESSION(payload) && payload.tool_name === tool;

/**
 * The session's own `PostToolBatch` whose calls all ended one way.
 *
 * @param outcome - How they ended: ran, refused in the terminal with a
 * text, or denied by the hook.
 */
export const batchWhoseCalls =
  (outcome: CallOutcome): ShapeChoice =>
  (payload) =>
    OF_THE_SESSION(payload) &&
    Array.isArray(payload.tool_calls) &&
    payload.tool_calls.every(
      (call: { tool_response?: unknown }) => callOutcome(call.tool_response) === outcome,
    );

/** The hooks of one asked call, each fired when the call gets that far. */
interface CallHooks {
  /** Fires its `PreToolUse`, and records the call: at once, or on the test's release. */
  before(): Promise<void>;
  /** Waits until the call is recorded. */
  recorded(): Promise<void>;
  /** Gives its `PermissionRequest`, for the caller to fire and hold. */
  permission(): Record<string, unknown>;
  /** Fires its `PostToolUse`, then the `PostToolBatch` of a call that ran. */
  ran(): Promise<void>;
  /** Fires the `PostToolBatch` of a call the hook denied, the deny's message its result if it gave one. */
  denied(message: string | undefined): Promise<void>;
  /** Fires the `PostToolBatch` of a call the person refused with a text. */
  refused(): Promise<void>;
}

/** How an ask's turn goes on: to its next ask and its end, or ended as an interruption. */
type AskOutcome = 'went-on' | 'interrupted';

/**
 * The recorded call's id made the given one of its turn's calls, as the
 * scripted API numbers a reply's calls: each call of a turn its own id, the
 * first the recorded one.
 */
function callIdOf(recorded: unknown, index: number): string {
  return String(recorded).replace(/_\d+$/u, `_${index}`);
}

/** A signal never aborted: a wait for the person that only an answer ends. */
const UNTIL_ANSWERED = new AbortController().signal;

/** What decides an ask first: the hook's reply, or the person in the terminal. */
type FirstAnswer =
  | { readonly by: 'hook'; readonly decision: PermissionDecision }
  | { readonly by: 'terminal'; readonly answer: TerminalAnswer };

/** The decision a `PermissionRequest` hook's reply carries, as Claude Code reads it. */
interface PermissionDecision {
  readonly behavior: 'allow' | 'deny';
  /** A deny's message, which the agent gives the model as the call's result. */
  readonly message?: string;
  readonly interrupt?: boolean;
}

/** A bare deny's result, as the agent records it. */
const DENIED_BY_HOOK = 'Permission denied by hook';
/** A call the person refused in the terminal, as the agent records its result. */
const REFUSED = "The user doesn't want to proceed with this tool use.";

/** A call's response as its result's text: the recorded one's, when it is a text. */
function responseText(payload: Record<string, unknown>): string {
  const response = payload.tool_response;
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && response !== null && 'stdout' in response) {
    const { stdout } = response as { stdout: unknown };
    if (typeof stdout === 'string' && stdout !== '') return stdout;
  }
  return '(Bash completed with no output)';
}

/**
 * Creates a fake agent. Every payload it fires is one the contract suite
 * recorded of the real agent, with its session's values, the prompt and the
 * reply put in; nothing else is written here.
 *
 * @param parts - See {@link FakeAgentParts}.
 * @returns The agent, not started.
 */
export function createFakeAgent(parts: FakeAgentParts): FakeAgent {
  const { hooks, recorded, transcript } = parts;

  async function fire(payload: Record<string, unknown>): Promise<void> {
    await hooks.fire(payload);
  }

  /**
   * Takes the prompt, and gives the prompt's id, which every hook of its
   * turn carries. Its entry is written once its hook was posted, as the
   * agent records a moment behind its hooks.
   */
  async function takePrompt(prompt: string): Promise<unknown> {
    const submitted: Record<string, unknown> = {
      ...recorded('UserPromptSubmit', OF_THE_SESSION),
      prompt,
    };
    await fire(submitted);
    transcript.recordPrompt(prompt, submitted.prompt_id);
    return submitted.prompt_id;
  }

  async function turn(prompt: string, step: TurnStep): Promise<void> {
    const promptId = await takePrompt(prompt);
    if (step.holdAfterPrompt === true) await parts.released();
    if (step.channelCall === undefined) {
      if ((await askAll(step.asks, promptId, { from: 0, batchEnds: true })) === 'went-on')
        await endTurn(step);
      return;
    }
    const calling = await callTheChannel(step.channelCall, promptId);
    const refused = calling.answered.then((answer) => {
      throw new Error(
        `${answer}: the agent's PostToolUse of its own channel call was never recorded, and the fake agent does not play it`,
      );
    });
    // Once the turn was interrupted the call is cancelled, and nothing it answers is taken.
    refused.catch(() => {});
    await Promise.race([waitOnTheChannel(step, promptId, calling), refused]);
  }

  /**
   * Plays a turn's asks beside its channel call, then waits on the call:
   * the batch ends only with its last call, and the channel's never
   * answers here, so only an interruption ends the turn.
   */
  async function waitOnTheChannel(
    step: TurnStep,
    promptId: unknown,
    calling: ChannelCalling,
  ): Promise<void> {
    if ((await askAll(step.asks, promptId, { from: 1, batchEnds: false })) === 'went-on') {
      const answer = await parts.answeredInTerminal(UNTIL_ANSWERED);
      if (answer !== 'esc') {
        throw new Error(
          `the person's ${answer} with no dialog shown: only Esc interrupts a channel call`,
        );
      }
      interrupted(promptId);
    }
    await calling.cancel();
  }

  async function askAll(
    asks: readonly AskedCall[] | undefined,
    promptId: unknown,
    { from, batchEnds }: { readonly from: number; readonly batchEnds: boolean },
  ): Promise<AskOutcome> {
    for (const [index, call] of (asks ?? []).entries()) {
      const hooksOf = hooksOfCall(call, promptId, { index: from + index, batchEnds });
      if ((await ask(hooksOf, promptId)) === 'interrupted') return 'interrupted';
    }
    return 'went-on';
  }

  async function endTurn(step: TurnStep): Promise<void> {
    // Each whole in one entry: the real agent writes a text block once it ends.
    for (const text of step.texts ?? []) transcript.recordText(text);
    transcript.recordText(step.reply);
    await fire({ ...recorded('Stop', STOP_WITH_NO_TASK), last_assistant_message: step.reply });
    transcript.recordTurnEnd();
  }

  /**
   * Calls the app's channel, as the agent does: the recorded `PreToolUse`
   * of the message's tool, named by the launch's server, the call
   * recorded, then posted.
   */
  async function callTheChannel(call: ChannelCall, promptId: unknown): Promise<ChannelCalling> {
    const server = parts.channelServer();
    const tool = `mcp__${server.name}__${call.message}`;
    const before = recorded(
      'PreToolUse',
      ofTheCall(`mcp__${RECORDED_CHANNEL_SERVER}__${call.message}`),
    );
    const ref = callIdOf(before.tool_use_id, 0);
    await fire({
      ...before,
      tool_name: tool,
      tool_input: call.input,
      prompt_id: promptId,
      tool_use_id: ref,
      mcp_server: { ...(before.mcp_server as object), name: server.name },
    });
    transcript.recordCall(ref, tool, call.input);
    return callChannel(server, { message: call.message, input: call.input, ref });
  }

  /**
   * Builds a call's hooks from the recorded payloads, given its tool and
   * input, its turn's prompt id and its `PreToolUse`'s `tool_use_id`, as
   * one call's hooks carry them.
   */
  function hooksOfCall(call: AskedCall, promptId: unknown, numbering: CallNumbering): CallHooks {
    const ofThisCall = (event: string) => ({
      ...recorded(event, ofTheCall(call.tool)),
      tool_input: call.input,
      prompt_id: promptId,
    });
    const recordedBefore = ofThisCall('PreToolUse') as Record<string, unknown>;
    const tool_use_id = callIdOf(recordedBefore.tool_use_id, numbering.index);
    const before = { ...recordedBefore, tool_use_id };
    let recording = Promise.resolve();
    const batch = async (outcome: CallOutcome, result: Record<string, unknown> = {}) => {
      if (!numbering.batchEnds) return;
      const recordedBatch = recorded('PostToolBatch', batchWhoseCalls(outcome));
      const [recordedCall] = recordedBatch.tool_calls as Record<string, unknown>[];
      const ofTheBatch = { tool_name: call.tool, tool_input: call.input, tool_use_id };
      return fire({
        ...recordedBatch,
        prompt_id: promptId,
        tool_calls: [{ ...recordedCall, ...ofTheBatch, ...result }],
      });
    };
    const record = () => transcript.recordCall(tool_use_id, call.tool, call.input);
    return {
      before: async () => {
        await fire(before);
        if (call.recordWhenReleased === true) recording = parts.released().then(record);
        else record();
      },
      recorded: () => recording,
      permission: () => ofThisCall('PermissionRequest'),
      ran: async () => {
        const after = { ...ofThisCall('PostToolUse'), tool_use_id };
        await fire(after);
        transcript.recordResult(tool_use_id, promptId, {
          content: responseText(after),
          isError: false,
        });
        await batch('ran');
      },
      denied: async (message: string | undefined) => {
        await batch('denied', message === undefined ? {} : { tool_response: message });
        const content = message ?? DENIED_BY_HOOK;
        transcript.recordResult(tool_use_id, promptId, { content, isError: true });
      },
      refused: async () => {
        await batch('refused');
        transcript.recordResult(tool_use_id, promptId, { content: REFUSED, isError: true });
      },
    };
  }

  /** Asks for a call and follows the answer, the hook's or the person's in the terminal. */
  async function ask(hooksOf: CallHooks, promptId: unknown): Promise<AskOutcome> {
    await hooksOf.before();
    const letGo = new AbortController();
    const holding = hooks.fire(hooksOf.permission(), letGo.signal);
    const first = await firstAnswer(holding);
    // The agent ends no call it has not recorded.
    await hooksOf.recorded();
    if (first.by === 'hook') return followDecision(first.decision, hooksOf, promptId);
    switch (first.answer) {
      case 'esc':
        letGo.abort();
        await holding;
        return interrupted(promptId);
      case 'yes':
        await hooksOf.ran();
        return 'went-on';
      case 'amended-no':
        await hooksOf.refused();
        return 'went-on';
    }
  }

  async function followDecision(
    decision: PermissionDecision,
    hooksOf: CallHooks,
    promptId: unknown,
  ): Promise<AskOutcome> {
    if (decision.behavior === 'allow') await hooksOf.ran();
    else if (decision.interrupt === true) return interrupted(promptId);
    else await hooksOf.denied(decision.message);
    return 'went-on';
  }

  /**
   * Waits for the hook's decision or the person's answer in the terminal,
   * whichever comes first. A reply with no decision leaves the dialog to the
   * person, as Claude Code does.
   */
  async function firstAnswer(holding: Promise<unknown[]>): Promise<FirstAnswer> {
    const watching = new AbortController();
    const inTerminal = parts
      .answeredInTerminal(watching.signal)
      .then((answer): FirstAnswer => ({ by: 'terminal', answer }));
    // It rejects once the watch is stopped, the hook having decided first.
    inTerminal.catch(() => {});
    const decided = holding.then((answers) => {
      const decision = answers.map(decisionIn).find((found) => found !== undefined);
      return decision === undefined ? inTerminal : { by: 'hook' as const, decision };
    });
    // Seen of Claude Code: what the hook does after the person answered is ignored.
    decided.catch(() => {});
    try {
      return await Promise.race([decided, inTerminal]);
    } finally {
      watching.abort();
    }
  }

  function interrupted(promptId: unknown): AskOutcome {
    transcript.recordInterruption(promptId);
    return 'interrupted';
  }

  async function play(step: Step): Promise<void> {
    switch (step.do) {
      case 'turn':
        return turn(parts.prompt as string, step);
      case 'stay-busy':
        await takePrompt(parts.prompt as string);
        return;
      case 'hold':
        return parts.released();
      case 'exit':
        await fire(recorded('SessionEnd', { reason: OWN_EXIT_REASON }));
        return parts.exit(0);
    }
  }

  return {
    async start() {
      await fire(recorded('SessionStart', { source: 'startup' }));
      for (const step of parts.steps) await play(step);
    },
    async terminate() {
      await fire(recorded('SessionEnd', { reason: SIGNAL_REASON }));
      parts.exit(TERMINATED_STATUS);
    },
  };
}

/** Where an asked call stands among its turn's calls. */
interface CallNumbering {
  /** Its place among the turn's calls, from 0: its id is made from it. */
  readonly index: number;
  /** Whether its answer ends the turn's batch: not while the channel's call of the batch is open. */
  readonly batchEnds: boolean;
}

/** Reads the decision of a `PermissionRequest` hook's reply; none for a reply that decides nothing. */
function decisionIn(reply: unknown): PermissionDecision | undefined {
  const decision = (reply as { hookSpecificOutput?: { decision?: unknown } } | null)
    ?.hookSpecificOutput?.decision as Partial<PermissionDecision> | undefined;
  return decision?.behavior === 'allow' || decision?.behavior === 'deny'
    ? (decision as PermissionDecision)
    : undefined;
}
