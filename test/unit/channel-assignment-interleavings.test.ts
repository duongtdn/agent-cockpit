/**
 * The assignment loop, whatever the order of what happens to it: a generated
 * test of the channel's runtime alone, its calls made in memory, on fake
 * timers. Two connections, a declaration with two kinds of assignment, a
 * notice and a request, a line of two, a short grace and silence limit. The
 * app's sink re-enters the runtime when a command armed it: told of a
 * settlement, it closes that assignment's connection or cancels another
 * open assignment, there and then, so the rules hold through reentry too.
 *
 * After every command it holds, from what the sinks were told, what each
 * call was answered and what the runtime's reads give, never from a second
 * copy of the machine:
 *
 * - (G1) an assignment is told queued, then taken, then settled, in that
 *   order, as `assign` answered: taken and settled at most once each, queued
 *   again only at a place lower than the last and never once taken or
 *   settled; in the end it is settled exactly once; no sink names an id
 *   `assign` never gave; a call of a tool of the loop, and a message's call
 *   answered with the news that what its connection held has ended, is told
 *   in the step of a call the test made, once, and each such call answered
 *   is told so; nothing is told once the runtime is closed;
 * - (G2) an assignment is settled `done` (or `failed`) only in the step of a
 *   result (or failure) call on its own connection that named its very id,
 *   through its own kind's tool, and was answered without an error; and
 *   every call so answered has its settlement in that step;
 * - (G3) a line never passes its limit; a connection never holds two
 *   assignments; while its waiting call is held it has none queued and none
 *   taken; an assignment a waiting call is answered with was told taken in
 *   that step, with that id, kind and input, and is handed once;
 * - (G4) `presence` reads what was last told; a connection is `waiting`
 *   exactly while the test holds an open waiting call of its; one with an
 *   assignment taken is `working`; one `absent` has nothing open; it is
 *   silent since a time exactly while it works with no request open; one
 *   that works with no assignment taken holds one cancelled it was not told
 *   of yet, or is within the grace after the call that ended what it held,
 *   with no waiting call held since; and the clock makes it absent no
 *   sooner than a whole grace after that call;
 * - (G5) `assign` of a kind that exists, with an input that fits, answers
 *   by the presence read just before: `no-agent` when absent, taken when
 *   waiting, else queued, or `line-full` exactly when the line held its
 *   limit;
 * - (G6) `assignments()` and `pending()` give what the sinks leave open;
 *   `cancel` answers by what the sinks told of the id; a request settled in
 *   a cancel's step was made within the assignment cancelled;
 * - (G7) in the end every call the agent made has ended, and nothing was
 *   reported as a failure;
 * - (G8) the queued assignments of each connection, as each was last told
 *   queued, have the places 1 to n in the order they joined the line, and
 *   `assignments()` lists those very records.
 *
 * What it tries is said in `test/support/generated-tests.ts`: a fixed seed,
 * unless its variables name another. A failure prints the shrunk sequence
 * and the command that replays it.
 */

import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ChannelAssignment,
  type ChannelCall,
  type ChannelPresence,
  type ChannelServer,
  type ChannelSettlement,
  createChannelServer,
} from '../../src/channel-server/index.ts';
import { isCockpitError } from '../../src/shared/cockpit-error.ts';
import { QUEST, recordingSinks, type Told } from '../support/channel-client.ts';
import {
  callInMemory,
  cancelInMemory,
  type InMemoryExchange,
} from '../support/channel-in-memory.ts';
import { checkGenerated, GENERATED_TESTS, runOf, timeoutOf } from '../support/generated-tests.ts';

const T0 = Date.parse('2026-12-23T00:00:00.000Z');
const CONNECTIONS = ['c1', 'c2'] as const;
type Connection = (typeof CONNECTIONS)[number];
const LINE_LIMIT = 2;
const GRACE_MS = 1000;
const SILENCE_LIMIT_MS = 5000;
const SETTLED_STATES = ['done', 'failed', 'cancelled', 'lost'];

/** A queued assignment as it is told: with its place in its connection's line. */
type Queued = ChannelAssignment & { readonly place?: number };

/** A call told to the app: of a tool of the loop, or of a message answered with what ended. */
interface ToldCall {
  readonly connection: string;
  readonly tool?: string;
  readonly message?: string;
  readonly arguments: unknown;
  readonly ended?: { readonly assignment: string; readonly state: 'cancelled' | 'lost' };
}

/** The texts that tell an agent the assignment it held has ended without it, by the state they tell. */
const NEWS: readonly { readonly state: 'cancelled' | 'lost'; readonly text: RegExp }[] = [
  { state: 'cancelled', text: /^The app cancelled the assignment (\S+)\. / },
  { state: 'lost', text: /^The assignment (\S+) was given up as lost/ },
];

/**
 * The requests a step's news tells opened, each to be taken once by a call
 * of its connection and message made in that step.
 */
function requestsOpenedIn(news: readonly Told[]): { take(call: MadeCall): boolean } {
  const opened = news
    .filter(([sink]) => sink === 'requestOpened')
    .map(([, record]) => record as { connection: string; message: string });
  return {
    take(call) {
      const at = opened.findIndex(
        (each) => each.connection === call.connection && each.message === call.tool,
      );
      if (at === -1) return false;
      opened.splice(at, 1);
      return true;
    },
  };
}

/** What a tool result's text tells its agent has ended without it; nothing for any other text. */
function endedIn(text: string): ToldCall['ended'] {
  return NEWS.flatMap(({ state, text: pattern }) => {
    const assignment = pattern.exec(text)?.[1];
    return assignment === undefined ? [] : [{ assignment, state }];
  })[0];
}

/** The texts that tell an agent what it held has ended: each begins the grace. */
const ENDS_WHAT_WAS_HELD = [
  /^Returned to the app as the result of the assignment /,
  /^The app was told that the assignment /,
  /^The app cancelled the assignment /,
  /^The assignment \S+ was given up as lost/,
];

/** Which assignment a result or a failure names. */
type Naming = 'the-last-handed' | 'one-ever-handed' | 'an-unknown-one' | 'none';

/** A call of the agent's, as a command draws it. */
type CallDrawn =
  | { readonly tool: 'next_assignment' }
  | {
      readonly tool: 'return_check' | 'return_grade';
      readonly naming: Naming;
      readonly pick: number;
      readonly fits: boolean;
    }
  | {
      readonly tool: 'fail_assignment';
      readonly naming: Naming;
      readonly pick: number;
      readonly reason: boolean;
    }
  | { readonly tool: 'say' }
  | { readonly tool: 'ask' };

/** A call the test made, and what it knows of it. */
interface MadeCall {
  readonly connection: Connection;
  readonly tool: CallDrawn['tool'];
  readonly rpcId: number;
  /** The id of the assignment it named; `undefined` for none, and for a tool that names none. */
  readonly named: string | undefined;
  /** The arguments it sent. */
  readonly args: Record<string, unknown>;
  readonly exchange: InMemoryExchange;
  /** The step its body was sent whole in; `undefined` while it is held back. */
  step: number | undefined;
  /** How many of its frames a check has read. */
  read: number;
}

/** What the app does from inside its sink, as it is told of a settlement. */
type Reentry = 'closeItsConnection' | 'cancelAnother';

/** Why a sequence broke one of the rules. */
class Breach extends Error {
  override readonly name = 'Breach';
}

function breach(rule: string, detail: unknown): never {
  throw new Breach(`${rule}: ${JSON.stringify(detail)}`);
}

/** The runtime, the agent's calls and the app's, and what the test saw of them. */
class World {
  readonly told: Told[] = [];
  readonly failures: unknown[] = [];
  readonly server: ChannelServer;
  calls: MadeCall[] = [];
  /** Each id `assign` gave, with what it answered. */
  readonly given = new Map<string, ChannelAssignment>();
  /** What the sinks told of each assignment, in order: `queued`, `taken`, then its settled state. */
  readonly #lives = new Map<string, string[]>();
  /** Each assignment as it was last told queued, in the order they first were: a line's order. */
  readonly #queuedAs = new Map<string, Queued>();
  /** The calls told to the app, and what each message's call among them was told to have ended. */
  readonly #toldCalls = new Map<MadeCall, ToldCall['ended']>();
  /** The requests told opened, and those of them told settled. */
  readonly #opened: ChannelCall[] = [];
  readonly #settledRequests = new Set<string>();
  /** The id each waiting call was answered with, in order. */
  readonly #handed: { readonly connection: Connection; readonly id: string }[] = [];
  readonly #lastPresence = new Map<string, ChannelPresence>();
  /** When each connection was last told that what it held had ended; none once it waited again or was closed. */
  readonly #endedAt = new Map<string, number>();
  /** The assignment each connection held when it was cancelled, until a call of its is told. */
  readonly #untold = new Map<string, string>();
  #step = 0;
  #toldRead = 0;
  #rpcId = 0;
  /** The id a `cancel` of this step named. */
  #cancelling: string | undefined;
  /** Whether this step only let time pass. */
  #clockOnly = false;
  /** What the sink does at the next settlement it is told, once. */
  #armed: Reentry | undefined;
  /** When the sink re-entered the runtime in this step: within a step that lets time pass, earlier than its end. */
  #reenteredAt: number | undefined;
  /** The connections the sink closed in this step. */
  readonly #closedInSink = new Set<string>();

  constructor() {
    const recording = recordingSinks(this.told);
    this.server = createChannelServer({
      declaration: QUEST,
      serverInfo: { name: 'quest', version: '0.0.0' },
      authenticate: (token) => token,
      sinks: {
        ...recording,
        assignmentSettled: (assignment) => {
          recording.assignmentSettled(assignment);
          this.#reenter(assignment);
        },
      },
      reportFailure: (cause) => this.failures.push(cause),
      assignments: { lineLimit: LINE_LIMIT, graceMs: GRACE_MS, silenceLimitMs: SILENCE_LIMIT_MS },
    });
  }

  /** Runs one command to rest, then checks every rule. */
  async step(run: () => void | Promise<void>): Promise<void> {
    this.#step += 1;
    this.#cancelling = undefined;
    this.#clockOnly = false;
    this.#reenteredAt = undefined;
    await run();
    await this.#rest();
    this.#check();
  }

  async #rest(): Promise<void> {
    for (let turn = 0; turn < 5; turn += 1) await vi.advanceTimersByTimeAsync(0);
  }

  // --- the app's side

  async assign(connection: Connection, kind: 'check' | 'grade' | 'nope', fits: boolean) {
    const before = this.server.presence(connection).state;
    const inLine = this.#queuedOn(connection).length;
    const input =
      kind === 'grade' ? { answer: fits ? 'a' : 7 } : { code: fits ? 'x' : 7, strict: true };
    const outcome = await this.server.assign(connection, kind, input);
    if ('assignment' in outcome) this.given.set(outcome.assignment.id, outcome.assignment);
    const answered = 'assignment' in outcome ? outcome.assignment.state : outcome.refused;
    const expected =
      kind === 'nope'
        ? 'unknown-kind'
        : !fits
          ? 'invalid-input'
          : before === 'absent'
            ? 'no-agent'
            : before === 'waiting'
              ? 'taken'
              : inLine === LINE_LIMIT
                ? 'line-full'
                : 'queued';
    if (answered !== expected) breach('G5', { connection, kind, before, inLine, answered });
  }

  cancel(pick: number) {
    const ids = [...this.given.keys(), 'an-id-never-given'];
    const id = ids[pick % ids.length] as string;
    const life = this.#lives.get(id) ?? [];
    const state = life.at(-1);
    this.#cancelling = id;
    const outcome = this.server.cancel(id);
    const expected =
      state === undefined
        ? { refused: 'unknown-id' }
        : SETTLED_STATES.includes(state)
          ? { refused: 'already-settled', state }
          : { cancelled: expect.objectContaining({ id, state: 'cancelled' }) };
    try {
      expect(outcome).toEqual(expected);
    } catch {
      breach('G6 cancel', { id, life, outcome });
    }
  }

  async respond(pick: number) {
    const request = this.#opened[pick % Math.max(this.#opened.length, 1)];
    if (request === undefined) return;
    const pending = !this.#settledRequests.has(request.id);
    const refusal = await this.server.respond(request.id, { answer: 'a' }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    if (pending && refusal !== undefined) breach('respond refused a pending request', `${refusal}`);
    if (!pending && !(isCockpitError(refusal) && refusal.code === 'already-settled')) {
      breach('respond took a settled request', `${refusal}`);
    }
  }

  closeConnection(connection: Connection) {
    this.server.closeConnection(connection);
    this.#endedAt.delete(connection);
    this.#untold.delete(connection);
  }

  /** Arms the sink: at the next settlement it is told, it re-enters the runtime. */
  arm(reentry: Reentry) {
    this.#armed = reentry;
  }

  /** The app's sink, told of a settlement while the step that made it still runs. */
  #reenter(settled: ChannelAssignment): void {
    const armed = this.#armed;
    if (armed === undefined) return;
    this.#armed = undefined;
    this.#reenteredAt = Date.now();
    // The app acted in this step: it is no longer one where only time passed.
    this.#clockOnly = false;
    if (armed === 'closeItsConnection') {
      this.server.closeConnection(settled.connection);
      this.#closedInSink.add(settled.connection);
      return;
    }
    const another = this.server.assignments().find(({ id }) => id !== settled.id);
    if (another === undefined) return;
    const outcome = this.server.cancel(another.id);
    // Thrown in a sink, so reported: G7 then names it.
    if (!('cancelled' in outcome)) breach('G6 cancel of one listed open, in a sink', outcome);
  }

  // --- the agent's side

  call(connection: Connection, drawn: CallDrawn, bodyHeld: boolean) {
    this.#rpcId += 1;
    const named = 'naming' in drawn ? this.#named(connection, drawn.naming, drawn.pick) : undefined;
    const args = argumentsOf(drawn, named);
    const exchange = callInMemory(this.server.handle, {
      token: connection,
      message: drawn.tool,
      arguments: args,
      rpcId: this.#rpcId,
      bodyHeld,
    });
    this.calls.push({
      connection,
      tool: drawn.tool,
      rpcId: this.#rpcId,
      named,
      args,
      exchange,
      step: bodyHeld ? undefined : this.#step,
      read: 0,
    });
  }

  #named(connection: Connection, naming: Naming, pick: number): string | undefined {
    if (naming === 'none') return undefined;
    if (naming === 'an-unknown-one') return 'an-id-never-handed';
    const handed =
      naming === 'the-last-handed'
        ? this.#handed.filter((each) => each.connection === connection).slice(-1)
        : this.#handed;
    return handed[pick % Math.max(handed.length, 1)]?.id ?? 'an-id-never-handed';
  }

  /** Sends the rest of a body held back: the call's check can begin. */
  release(pick: number) {
    const held = this.calls.filter((call) => call.step === undefined);
    const call = held[pick % Math.max(held.length, 1)];
    if (call === undefined) return;
    call.step = this.#step;
    call.exchange.release();
  }

  /** The agent cancels a call it still waits on, as an Esc does. */
  cancelCall(pick: number) {
    const call = this.#open(pick);
    if (call !== undefined) cancelInMemory(this.server.handle, call.connection, call.rpcId);
  }

  /** The stream of a call the agent still waits on closes. One whose body was not whole is no call: told, it is a breach. */
  closeStream(pick: number) {
    const call = this.#open(pick);
    call?.exchange.close();
    if (call?.step === undefined) this.calls = this.calls.filter((each) => each !== call);
  }

  #open(pick: number): MadeCall | undefined {
    const open = this.calls.filter((call) => !call.exchange.ended);
    return open[pick % Math.max(open.length, 1)];
  }

  async pass(ms: number) {
    this.#clockOnly = true;
    await vi.advanceTimersByTimeAsync(ms);
  }

  // --- the end

  /** Ends everything: each body released, each connection closed, every bound passed, the runtime closed. */
  async drain(): Promise<void> {
    await this.step(() => {
      for (const call of this.calls) {
        if (call.step !== undefined) continue;
        call.step = this.#step;
        call.exchange.release();
      }
    });
    await this.step(() => {
      for (const connection of CONNECTIONS) this.closeConnection(connection);
    });
    await this.step(() => this.pass(2 * SILENCE_LIMIT_MS));
    for (const [id, life] of this.#lives) {
      const settled = life.filter((state) => SETTLED_STATES.includes(state));
      if (settled.length !== 1) breach('G1 settled exactly once', { id, life });
    }
    for (const id of this.given.keys()) {
      if (!this.#lives.has(id)) breach('G1 never told', { id });
    }
    const toldBeforeClose = this.told.length;
    this.server.close();
    await vi.advanceTimersByTimeAsync(2 * SILENCE_LIMIT_MS);
    await this.#rest();
    if (this.told.length !== toldBeforeClose) {
      breach('G1 told after close()', this.told.slice(toldBeforeClose));
    }
    const hanging = this.calls.filter((call) => !call.exchange.ended);
    if (hanging.length > 0) {
      breach(
        'G7 a call never ended',
        hanging.map(({ tool, rpcId }) => ({ tool, rpcId })),
      );
    }
    if (this.failures.length > 0) breach('G7 reported', this.failures.map(String));
  }

  // --- the rules

  #check(): void {
    if (this.failures.length > 0) breach('G7 reported', this.failures.map(String));
    const news = this.told.slice(this.#toldRead);
    this.#toldRead = this.told.length;
    const answers = this.#newAnswers();
    for (const [sink, record] of news) this.#read(sink, record);
    this.#checkCallsTold(news, answers);
    this.#checkSettlements(news, answers);
    this.#checkHandovers(news, answers);
    for (const { call, text } of answers) {
      if (ENDS_WHAT_WAS_HELD.some((pattern) => pattern.test(text))) {
        // Only the sink's reentry answers a call while time passes: then, not at the step's end.
        this.#endedAt.set(call.connection, this.#reenteredAt ?? Date.now());
        this.#untold.delete(call.connection);
      }
    }
    // As `closeConnection` does, once the step's news were read.
    for (const connection of this.#closedInSink) {
      this.#endedAt.delete(connection);
      this.#untold.delete(connection);
    }
    this.#closedInSink.clear();
    for (const connection of CONNECTIONS) this.#checkConnection(connection, news);
    this.#checkReads();
    this.#checkCancelled(news);
  }

  /** The result each call was newly answered with: its text, and whether it is a tool error. */
  #newAnswers(): { call: MadeCall; text: string; isError: boolean }[] {
    const answers: { call: MadeCall; text: string; isError: boolean }[] = [];
    for (const call of this.calls) {
      const frames = call.exchange.frames.slice(call.read);
      call.read = call.exchange.frames.length;
      for (const frame of frames) {
        const { id, result } = frame as {
          id?: unknown;
          result?: { isError?: boolean; content: [{ text: string }] };
        };
        if (id !== call.rpcId || result === undefined) breach('an unexpected frame', frame);
        answers.push({ call, text: result.content[0].text, isError: result.isError === true });
      }
      if (call.exchange.frames.length > 1) breach('a call answered twice', call.exchange.frames);
    }
    return answers;
  }

  /** Follows one sink call: an assignment's life (G1), a request's, a connection's presence. */
  #read(sink: Told[0], record: unknown): void {
    if (sink === 'requestOpened') this.#opened.push(record as ChannelCall);
    if (sink === 'requestSettled') this.#settledRequests.add((record as ChannelSettlement).id);
    if (sink === 'presenceChanged') {
      const presence = record as ChannelPresence;
      this.#lastPresence.set(presence.connection, presence);
    }
    if (!sink.startsWith('assignment')) return;
    const { id, state } = record as ChannelAssignment;
    const given = this.given.get(id);
    if (given === undefined) breach('G1 an id assign never gave', record);
    const life = this.#lives.get(id) ?? [];
    const last = life.at(-1);
    if (sink === 'assignmentQueued' && state === 'queued' && last === 'queued') {
      // Told again: only because it moved up its line.
      const before = this.#queuedAs.get(id)?.place;
      const now = (record as Queued).place;
      if (typeof now !== 'number' || before === undefined || now >= before) {
        breach('G1 told queued again at no lower place', { id, before, now });
      }
      this.#queuedAs.set(id, record as Queued);
      return;
    }
    if (sink === 'assignmentQueued') this.#queuedAs.set(id, record as Queued);
    const fits =
      (sink === 'assignmentQueued' && state === 'queued' && last === undefined) ||
      (sink === 'assignmentTaken' &&
        state === 'taken' &&
        (last === undefined || last === 'queued')) ||
      (sink === 'assignmentSettled' &&
        ((['done', 'failed'].includes(state) && last === 'taken') ||
          (['cancelled', 'lost'].includes(state) && (last === 'taken' || last === 'queued'))));
    if (!fits) breach('G1 told out of order', { id, life, sink, state });
    if (last === undefined && state !== given.state) {
      breach('G1 first told otherwise than assign answered', { given: given.state, state });
    }
    if (state === 'cancelled' && last === 'taken') this.#untold.set(given.connection, id);
    this.#lives.set(id, [...life, state]);
  }

  /**
   * G1, for the calls told: each is a call the test made, whose step this
   * is, told once; and each call of a tool of the loop that was answered,
   * or is held open since this step, and each message's call answered in
   * its own step with the news that what its connection held has ended,
   * was told so.
   */
  #checkCallsTold(
    news: readonly Told[],
    answers: readonly { call: MadeCall; text: string; isError: boolean }[],
  ): void {
    for (const [sink, record] of news) {
      const told = record as ToldCall;
      if (sink !== 'loopCalled' && !(sink === 'callRefused' && told.ended !== undefined)) continue;
      const tool = sink === 'loopCalled' ? told.tool : told.message;
      const candidates = this.calls.filter(
        (made) =>
          !this.#toldCalls.has(made) &&
          made.step === this.#step &&
          made.connection === told.connection &&
          made.tool === tool &&
          (made.tool === 'say' || made.tool === 'ask') === (sink === 'callRefused') &&
          isDeepStrictEqual(made.args, told.arguments),
      );
      // Several calls alike may share a step (bodies released together): the telling is read as
      // the one's whose answer it explains, then as one's still held, a call dropped at its step last.
      const call =
        candidates.find((made) =>
          answers.some(
            (answer) =>
              answer.call === made &&
              (sink === 'loopCalled' || isDeepStrictEqual(endedIn(answer.text), told.ended)),
          ),
        ) ??
        candidates.find((made) => !made.exchange.ended) ??
        candidates[0];
      if (call === undefined) breach('G1 a call told that no call of this step made', [sink, told]);
      this.#toldCalls.set(call, told.ended);
    }
    // A call of a tool of the loop held open reached its step: told, though nothing answered it yet.
    for (const made of this.calls) {
      const heldOpen = made.step === this.#step && !made.exchange.ended;
      if (heldOpen && made.tool !== 'say' && made.tool !== 'ask' && !this.#toldCalls.has(made)) {
        breach('G1 a call of a tool of the loop held and never told', {
          tool: made.tool,
          rpcId: made.rpcId,
        });
      }
    }
    const openedHere = requestsOpenedIn(news);
    for (const { call, text } of answers) {
      if (call.tool !== 'say' && call.tool !== 'ask') {
        if (!this.#toldCalls.has(call)) {
          breach('G1 a call of a tool of the loop answered and never told', {
            tool: call.tool,
            rpcId: call.rpcId,
          });
        }
        continue;
      }
      // A request answered in a later step was opened first: its cancellation is no refusal.
      if (call.step !== this.#step) continue;
      const ended = endedIn(text);
      // Nor is it one for a request opened in this very step and answered with a cancellation
      // later in it (several bodies let go at once, a sink that cancels): told opened, each once.
      if (ended !== undefined && !this.#toldCalls.has(call) && openedHere.take(call)) continue;
      if (!isDeepStrictEqual(this.#toldCalls.get(call), ended)) {
        breach('G1 a message answered with what ended, told otherwise', {
          tool: call.tool,
          text,
          told: this.#toldCalls.get(call),
        });
      }
    }
  }

  /** G2: `done` and `failed` are told in the step of the call that returned or failed that very assignment, and only there. */
  #checkSettlements(
    news: readonly Told[],
    answers: readonly { call: MadeCall; text: string; isError: boolean }[],
  ): void {
    const settling = answers.filter(
      ({ call, isError }) =>
        !isError && (call.tool.startsWith('return_') || call.tool === 'fail_assignment'),
    );
    const settled = news
      .filter(([sink]) => sink === 'assignmentSettled')
      .map(([, record]) => record as ChannelAssignment)
      .filter(({ state }) => state === 'done' || state === 'failed');
    for (const record of settled) {
      const tool = record.state === 'done' ? `return_${record.message}` : 'fail_assignment';
      const by = settling.filter(
        ({ call }) =>
          call.tool === tool && call.named === record.id && call.connection === record.connection,
      );
      if (by.length !== 1) {
        breach('G2 settled by no call that named it', {
          settled: { id: record.id, state: record.state, kind: record.message },
          calls: settling.map(({ call }) => ({ tool: call.tool, named: call.named })),
        });
      }
    }
    for (const { call } of settling) {
      const state = call.tool === 'fail_assignment' ? 'failed' : 'done';
      if (!settled.some((record) => record.id === call.named && record.state === state)) {
        breach('G2 a call answered as taken settled nothing', {
          tool: call.tool,
          named: call.named,
        });
      }
    }
  }

  /** G3: what a waiting call is answered with was told taken in the same step, and is handed once. */
  #checkHandovers(
    news: readonly Told[],
    answers: readonly { call: MadeCall; text: string; isError: boolean }[],
  ): void {
    const taken = news
      .filter(([sink]) => sink === 'assignmentTaken')
      .map(([, record]) => record as ChannelAssignment);
    const handovers = answers.filter(
      ({ call, isError }) => call.tool === 'next_assignment' && !isError,
    );
    for (const { call, text } of handovers) {
      const handed = JSON.parse(text) as { id: string; kind: string; input: unknown };
      const record = taken.find(({ id }) => id === handed.id);
      if (this.#handed.some(({ id }) => id === handed.id)) breach('G3 handed twice', handed);
      try {
        expect(record).toEqual(
          expect.objectContaining({
            connection: call.connection,
            message: handed.kind,
            input: handed.input,
          }),
        );
      } catch {
        breach('G3 handed what was not told taken', { handed, taken });
      }
      this.#handed.push({ connection: call.connection, id: handed.id });
    }
    if (taken.length !== handovers.length) {
      breach('G3 told taken with no waiting call answered', {
        taken: taken.map(({ id }) => id),
        handovers: handovers.length,
      });
    }
  }

  #openOn(connection: string, state: 'queued' | 'taken'): string[] {
    return [...this.#lives]
      .filter(
        ([id, life]) => life.at(-1) === state && this.given.get(id)?.connection === connection,
      )
      .map(([id]) => id);
  }

  #queuedOn(connection: string): string[] {
    return this.#openOn(connection, 'queued');
  }

  /** G3 and G4, for one connection. */
  #checkConnection(connection: Connection, news: readonly Told[]): void {
    const queued = this.#queuedOn(connection);
    const taken = this.#openOn(connection, 'taken');
    this.#checkPlaces(connection);
    const waiting = this.calls.filter(
      (call) =>
        call.connection === connection &&
        call.tool === 'next_assignment' &&
        call.step !== undefined &&
        call.exchange.frames.length === 0 &&
        !call.exchange.ended,
    );
    const presence = this.server.presence(connection);
    const seen = { connection, queued, taken, waiting: waiting.length, presence };
    if (queued.length > LINE_LIMIT) breach('G3 the line passed its limit', seen);
    if (taken.length > 1) breach('G3 two assignments taken', seen);
    if (waiting.length > 1) breach('G3 two waiting calls held', seen);
    if (waiting.length === 1 && queued.length + taken.length > 0) {
      breach('G3 work open while a waiting call is held', seen);
    }
    if ((presence.state === 'waiting') !== (waiting.length === 1)) {
      breach('G4 waiting otherwise than while a waiting call is held', seen);
    }
    if (taken.length === 1 && presence.state !== 'working') {
      breach('G4 an assignment taken and not working', seen);
    }
    if (presence.state === 'absent' && queued.length + taken.length > 0) {
      breach('G4 absent with work open', seen);
    }
    if (waiting.length === 1) this.#endedAt.delete(connection);
    const ended = this.#endedAt.get(connection);
    const inGrace = ended !== undefined && Date.now() - ended < GRACE_MS;
    if (
      presence.state === 'working' &&
      taken.length === 0 &&
      !this.#untold.has(connection) &&
      !inGrace
    ) {
      breach('G4 working with nothing held, outside the grace', { ...seen, ended });
    }
    const requestsOpen = this.#opened.filter(
      (call) => call.connection === connection && !this.#settledRequests.has(call.id),
    ).length;
    const silent = presence.silentSince !== undefined;
    if (silent !== (presence.state === 'working' && requestsOpen === 0)) {
      breach('G4 silent otherwise than while working with no request open', {
        ...seen,
        requestsOpen,
      });
    }
    const last = this.#lastPresence.get(connection);
    const toldAsRead =
      presence.state === 'absent'
        ? last === undefined || last.state === 'absent'
        : isDeepStrictEqual(last, presence);
    if (!toldAsRead) breach('G4 presence read otherwise than last told', { ...seen, last });
    const leftByTheClock =
      this.#clockOnly &&
      news.some(
        ([sink, record]) =>
          sink === 'presenceChanged' &&
          (record as ChannelPresence).connection === connection &&
          (record as ChannelPresence).state === 'absent',
      );
    const endedAt = this.#endedAt.get(connection);
    if (leftByTheClock && endedAt !== undefined && Date.now() - endedAt < GRACE_MS) {
      breach('G4 absent sooner than the grace after what it held ended', {
        ...seen,
        afterMs: Date.now() - endedAt,
      });
    }
  }

  /** G8: a connection's line, as each in it was last told queued, has the places 1 to n, and is what `assignments()` lists. */
  #checkPlaces(connection: Connection): void {
    const line = [...this.#queuedAs.values()].filter(
      (queued) =>
        queued.connection === connection && this.#lives.get(queued.id)?.at(-1) === 'queued',
    );
    const places = line.map(({ place }) => place);
    if (places.some((place, index) => place !== index + 1)) {
      breach('G8 the places last told are not 1 to n in line order', { connection, places });
    }
    const listed = this.server
      .assignments()
      .filter((open) => open.connection === connection && open.state === 'queued');
    if (!isDeepStrictEqual(listed, line)) {
      breach('G8 assignments() lists other records than those last told queued', {
        connection,
        listed,
        line,
      });
    }
  }

  /** G6: the reads give what the sinks leave open; a request a cancel settled was made within its assignment. */
  #checkReads(): void {
    const open = [...this.#lives]
      .filter(([, life]) => !SETTLED_STATES.includes(life.at(-1) ?? ''))
      .map(([id, life]) => `${id} ${life.at(-1)}`)
      .sort();
    const read = this.server
      .assignments()
      .map(({ id, state }) => `${id} ${state}`)
      .sort();
    if (JSON.stringify(read) !== JSON.stringify(open)) breach('G6 assignments()', { read, open });
    const pending = this.#opened
      .filter((call) => !this.#settledRequests.has(call.id))
      .map(({ id }) => id);
    const listed = this.server.pending().map(({ id }) => id);
    if (JSON.stringify(listed) !== JSON.stringify(pending)) {
      breach('G6 pending()', { listed, pending });
    }
  }

  /** G6: each request settled in a cancel's step was made within the assignment cancelled. */
  #checkCancelled(news: readonly Told[]): void {
    // A sink that re-entered may have closed a connection or cancelled another assignment in this step.
    if (this.#cancelling === undefined || this.#reenteredAt !== undefined) return;
    for (const [sink, record] of news) {
      if (sink !== 'requestSettled') continue;
      const { id } = record as ChannelSettlement;
      const within = this.#opened.find((call) => call.id === id)?.assignment;
      if (within !== this.#cancelling) {
        breach('G6 a cancel settled a request of another assignment', {
          cancelled: this.#cancelling,
          within,
        });
      }
    }
  }
}

/** The arguments a drawn call sends. */
function argumentsOf(drawn: CallDrawn, named: string | undefined): Record<string, unknown> {
  const naming = named === undefined ? {} : { assignment: named };
  switch (drawn.tool) {
    case 'next_assignment':
      return {};
    case 'return_check':
      return { ...naming, result: { passed: drawn.fits ? true : 'yes' } };
    case 'return_grade':
      return { ...naming, result: drawn.fits ? 7 : 11 };
    case 'fail_assignment':
      return { ...naming, ...(drawn.reason ? { reason: 'It cannot be done.' } : {}) };
    case 'say':
      return { text: 'hello' };
    case 'ask':
      return { question: 'Which?' };
  }
}

type Command = fc.AsyncCommand<object, World>;

/** A command: what it does to the world, and how a shrunk sequence prints it. */
function command(title: string, run: (world: World) => void | Promise<void>): Command {
  return {
    check: () => true,
    run: (_model, world) => world.step(() => run(world)),
    toString: () => title,
  };
}

const connection = fc.constantFrom(...CONNECTIONS);
const pick = fc.nat({ max: 7 });
// Mostly the id the connection was last handed and a value that fits: the
// courses that go far need several such calls in a row.
const naming: fc.Arbitrary<Naming> = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Naming>('the-last-handed') },
  { weight: 2, arbitrary: fc.constant<Naming>('one-ever-handed') },
  { weight: 1, arbitrary: fc.constant<Naming>('an-unknown-one') },
  { weight: 1, arbitrary: fc.constant<Naming>('none') },
);
const mostlyTrue = fc.oneof(
  { weight: 5, arbitrary: fc.constant(true) },
  { weight: 1, arbitrary: fc.constant(false) },
);

const callDrawn: fc.Arbitrary<CallDrawn> = fc.oneof(
  { weight: 5, arbitrary: fc.constant<CallDrawn>({ tool: 'next_assignment' }) },
  {
    weight: 5,
    arbitrary: fc.record({
      tool: fc.constantFrom(
        'return_check' as const,
        'return_check' as const,
        'return_grade' as const,
      ),
      naming,
      pick,
      fits: mostlyTrue,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tool: fc.constant('fail_assignment' as const),
      naming,
      pick,
      reason: mostlyTrue,
    }),
  },
  { weight: 1, arbitrary: fc.constant<CallDrawn>({ tool: 'say' }) },
  { weight: 2, arbitrary: fc.constant<CallDrawn>({ tool: 'ask' }) },
);

const describeCall = (drawn: CallDrawn) => JSON.stringify(drawn);

/** Every command: a feature that adds an event of the loop adds its command here. */
const COMMANDS: readonly fc.WeightedArbitrary<Command>[] = [
  {
    weight: 6,
    arbitrary: fc
      .record({
        connection,
        kind: fc.constantFrom(
          'check' as const,
          'check' as const,
          'grade' as const,
          'nope' as const,
        ),
        fits: mostlyTrue,
      })
      .map(({ connection, kind, fits }) =>
        command(`assign(${connection}, ${kind}, ${fits ? 'fits' : 'misfit'})`, (world) =>
          world.assign(connection, kind, fits),
        ),
      ),
  },
  {
    weight: 14,
    arbitrary: fc
      .record({ connection, drawn: callDrawn })
      .map(({ connection, drawn }) =>
        command(`call(${connection}, ${describeCall(drawn)})`, (world) =>
          world.call(connection, drawn, false),
        ),
      ),
  },
  {
    weight: 3,
    arbitrary: fc
      .record({ connection, drawn: callDrawn })
      .map(({ connection, drawn }) =>
        command(`callWithBodyHeld(${connection}, ${describeCall(drawn)})`, (world) =>
          world.call(connection, drawn, true),
        ),
      ),
  },
  {
    weight: 3,
    arbitrary: pick.map((at) => command(`releaseBody(${at})`, (world) => world.release(at))),
  },
  { weight: 3, arbitrary: pick.map((at) => command(`cancel(${at})`, (world) => world.cancel(at))) },
  {
    weight: 2,
    arbitrary: pick.map((at) => command(`respond(${at})`, (world) => world.respond(at))),
  },
  {
    weight: 1,
    arbitrary: pick.map((at) => command(`agentCancels(${at})`, (world) => world.cancelCall(at))),
  },
  {
    weight: 1,
    arbitrary: pick.map((at) => command(`streamCloses(${at})`, (world) => world.closeStream(at))),
  },
  {
    weight: 1,
    arbitrary: connection.map((each) =>
      command(`closeConnection(${each})`, (world) => world.closeConnection(each)),
    ),
  },
  {
    weight: 3,
    arbitrary: fc
      .constantFrom<Reentry>('closeItsConnection', 'cancelAnother')
      .map((reentry) => command(`atTheNextSettlement(${reentry})`, (world) => world.arm(reentry))),
  },
  {
    weight: 5,
    arbitrary: fc
      .constantFrom(1, GRACE_MS - 1, GRACE_MS, SILENCE_LIMIT_MS)
      .map((ms) => command(`pass(${ms})`, (world) => world.pass(ms))),
  },
];

afterEach(() => {
  vi.useRealTimers();
});

describe('the assignment loop, whatever the order of what happens to it', () => {
  it(
    'settles each assignment once (G1), never by a call that names another (G2), keeps the line and what is held within their limits (G3), tells a presence that matches what is held (G4), answers assign by it (G5), reads what the sinks left open (G6), leaves no call hanging (G7), and tells each queued one its place in line (G8)',
    async () => {
      const { replayPath } = runOf(GENERATED_TESTS.assignmentLoop);
      await checkGenerated(
        GENERATED_TESTS.assignmentLoop,
        fc.asyncProperty(
          fc.commands([fc.oneof(...COMMANDS)], {
            size: 'medium',
            ...(replayPath === undefined ? {} : { replayPath }),
          }),
          async (commands) => {
            vi.useFakeTimers({ now: T0 });
            const world = new World();
            try {
              await fc.asyncModelRun(() => ({ model: {}, real: world }), commands);
              await world.drain();
            } finally {
              world.server.close();
              vi.useRealTimers();
            }
          },
        ),
      );
    },
    timeoutOf(GENERATED_TESTS.assignmentLoop),
  );
});
