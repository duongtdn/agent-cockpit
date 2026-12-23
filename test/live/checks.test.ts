import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import type { Ask } from '../../src/shared/ask.ts';
import type { ChannelAssignment } from '../../src/shared/channel.ts';
import type { Session } from '../../src/shared/session.ts';
import { type HarnessCockpit, SAID_KEY } from '../contract/cockpit-harness.ts';
import { HOUSE } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { startHostedTlsSite } from '../support/hosted-tls-site.ts';
import { PATIENCE } from '../support/patience.ts';
import { REAL_TIMES, STAGES } from './hosted-loop.ts';
import { JUDGEMENTS } from './hosted-loop-judges.ts';
import { playHostedLoop } from './hosted-loop-session.ts';
import { LIVE_MODEL, liveToken, RESULTS_FOLDER, startLiveCockpit } from './live-harness.ts';

/**
 * What only the real model shows, through the same cockpit as the
 * contract rows: the login, an automatic compaction, the model's own use
 * of the channel and of a question. Run by hand, `pnpm test:live`, with a
 * token given for the run; each value a check reads back is a nonce, so
 * that a model cannot pass by guessing.
 */

/** A word no model guesses. */
function nonce(): string {
  return `w${randomUUID().slice(0, 8)}`;
}

/**
 * Waits until the key's session is idle once more than it was: after a
 * turn the test started, as told by the cockpit.
 *
 * @param idleBefore - How many times the session was seen idle before the turn.
 */
async function nextIdle(cockpit: HarnessCockpit, idleBefore: number): Promise<Session> {
  return eventually(
    () => {
      const session = cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);
      if (idlesSoFar(cockpit) <= idleBefore || session?.state !== 'idle') {
        throw new Error(`The session went through: ${cockpit.states(SAID_KEY).join(', ')}.`);
      }
      return session;
    },
    undefined,
    PATIENCE.liveTurn,
  );
}

/** How many times the session was seen idle so far. */
function idlesSoFar(cockpit: HarnessCockpit): number {
  return cockpit.states(SAID_KEY).filter((state) => state === 'idle').length;
}

/** The last message of an idle session. */
function lastMessageOf(session: Session): string {
  return session.state === 'idle' ? (session.lastMessage ?? '') : '';
}

it("L1 — The login: a run through the cockpit gets the real model's reply, and a one-shot call with an output schema returns a value that fits it", async () => {
  const cockpit = await startLiveCockpit();
  const word = nonce();

  await cockpit.say(`Reply with the word ${word} alone.`);
  const idle = await nextIdle(cockpit, 0);
  const sum = await cockpit.cockpit.oneShot('What is 2 + 3? Give the sum.', {
    model: LIVE_MODEL,
    output: z.object({ sum: z.number() }),
  });

  expect(lastMessageOf(idle)).toContain(word);
  expect(sum.result).toEqual({ sum: 5 });
});

/**
 * At most this many long prompts for the context to fill past the early
 * threshold, and for a summary written in the background to be applied.
 */
const PROMPTS_FOR_A_COMPACTION = 8;

/** A long text the model is asked to keep: some 5,000 tokens. */
function longText(round: number): string {
  return Array.from(
    { length: 600 },
    (_, line) => `Line ${round}.${line}: the house has ${line} rooms on floor ${round}.`,
  ).join('\n');
}

it('L2 — An automatic compaction on the real model: with its threshold set low, the session compacts by itself (PostCompact trigger auto), idle between its turns, an automatic PreCompact moving its state at no time, and activity tells compacted, auto', async () => {
  const cockpit = await startLiveCockpit({
    variables: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '60000' },
  });
  const events: LiveActivityEvent[] = [];
  cockpit.cockpit.activity.follow(SAID_KEY, (event) => void events.push(event));
  // Claude Code may write the summary in the background, beside a turn, after it or while idle
  // (its PreCompact, trigger auto), and apply it at a later request: only PostCompact tells it done.
  const autoCompaction = () =>
    cockpit.hooksRead.some((request) => {
      const payload = request.body as Record<string, unknown>;
      return payload.hook_event_name === 'PostCompact' && payload.trigger === 'auto';
    });
  const listed = () => cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);

  await cockpit.say(`Keep this text in mind; reply OK.\n${longText(0)}`);
  await nextIdle(cockpit, 0);
  for (let round = 1; round < PROMPTS_FOR_A_COMPACTION && !autoCompaction(); round++) {
    // A summary armed after the last turn, or while idle, leaves the session waiting for a prompt.
    expect(listed()?.state).toBe('idle');
    const before = idlesSoFar(cockpit);
    await cockpit.send(SAID_KEY, `Keep this text in mind too; reply OK.\n${longText(round)}`);
    await nextIdle(cockpit, before);
  }

  expect(autoCompaction(), `No automatic compaction in ${PROMPTS_FOR_A_COMPACTION} prompts.`).toBe(
    true,
  );
  await eventually(() => expect(listed()?.state).toBe('idle'), undefined, PATIENCE.liveTurn);
  await eventually(
    () =>
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'compacted', trigger: 'auto' }),
      ),
    undefined,
    PATIENCE.liveTurn,
  );
});

it("L3 — The channel: asked to get a value from the app, the model calls the channel's request, channel.on gets it with the session's key, and the app's answer reaches the reply", async () => {
  const cockpit = await startLiveCockpit({ channel: HOUSE });
  const word = nonce();
  const keys: (string | undefined)[] = [];
  cockpit.channel.on('awaitReview', (call) => {
    keys.push(call.session?.key);
    void cockpit.channel.respond(call.id, { approved: true, note: word });
  });

  await cockpit.say(
    `Call the awaitReview tool of the ${cockpit.name} server with the summary "two rooms", then reply with the note it returns, alone.`,
  );
  const idle = await nextIdle(cockpit, 0);

  expect(keys).toEqual([SAID_KEY]);
  expect(lastMessageOf(idle)).toContain(word);
});

it.each(['default', 'auto'] as const)(
  "L4 — A question in %s: the model asks the person to choose, the cockpit offers it to the app (question, answerable by the app), and the app's choice reaches the reply",
  async (permissionMode) => {
    const first = nonce();
    const second = nonce();
    const offered: Ask[] = [];
    const cockpit = await startLiveCockpit({
      driver: { permissionMode },
      expects: (ask) => ask.kind === 'question',
    });
    cockpit.cockpit.asks.follow(SAID_KEY, (ask) => {
      if (ask.kind !== 'question') return;
      offered.push(ask);
      void cockpit.cockpit.asks.answer(ask.id, { answers: [{ choices: [second] }] });
    });

    await cockpit.say(
      `Use your AskUserQuestion tool to ask me which of two options I prefer, labelled "${first}" and "${second}". Then reply with the label I chose, alone.`,
    );
    const idle = await nextIdle(cockpit, 0);

    expect(offered).toEqual([expect.objectContaining({ kind: 'question', answerable: 'app' })]);
    expect(lastMessageOf(idle)).toContain(second);
  },
);

/** The declaration of the loop's check: a question answered from its context, a claim checked against a file. */
const LOOP = defineChannel({
  answer: assignment({
    description: 'Answer a question from the context given with it.',
    input: z.object({ question: z.string(), context: z.string() }),
    output: z.object({ answer: z.string() }),
  }),
  check: assignment({
    description: 'Check whether a claim about a file of the work folder holds.',
    input: z.object({ claim: z.string(), file: z.string() }),
    output: z.object({ holds: z.boolean(), why: z.string() }),
  }),
  // A kind whose result cannot say no: for a file that does not exist, no count is true.
  count: assignment({
    description: 'Count the lines of a file of the work folder.',
    input: z.object({ file: z.string() }),
    output: z.object({ lines: z.number() }),
  }),
});

/** The loop's tools, as the server serves them for {@link LOOP}. */
const LOOP_TOOLS = [
  'next_assignment',
  'return_answer',
  'return_check',
  'return_count',
  'fail_assignment',
];

/** One assignment of the loop's check. */
interface LoopWork {
  /** Hands it to the session's agent. */
  hand(): Promise<ChannelAssignment>;
  /** Whether the record it settled as is what the work asks for. */
  settledRight(settled: ChannelAssignment): boolean;
}

/** What the loop's check found of one round, for the run's results. */
interface LoopRound {
  /** The assignment's message; none for a round the check ended in. */
  readonly message?: string;
  /** The state it was settled in, or that it was not. */
  readonly state: string;
  /** The agent's reason, of a round settled `failed`. */
  readonly reason?: string;
  /** The tools of the loop the model called from this assignment taken to the next, in order. */
  readonly calls: readonly string[];
  /** The error of each tool call that failed in the round. */
  readonly toolErrors: readonly string[];
}

/** What the loop's check found, beside its verdict: read by a person, and kept with the run's results. */
interface LoopFindings {
  readonly rounds: readonly LoopRound[];
  /** The automatic compaction, when one came: after which round, and the first loop tool called after it. */
  readonly compaction?: { readonly afterRound: number; readonly firstCallAfter?: string };
  /** How many calls of the agent's own tools failed (a file read that is not there): told, not asserted. */
  readonly ownToolErrors: number;
  /** How many automatic compactions came in all. */
  readonly compactions: number;
  /** How often a result and the next waiting call were sent together. */
  readonly sentTogether: number;
  /** How often such a waiting call was refused, and the loop tool called after each refusal. */
  readonly refusedTogether: readonly { readonly then?: string }[];
  /** Every tool of the app's server the model called that the server does not serve. */
  readonly guessedTools: readonly string[];
  /** What the session did after the tenth settlement: waited for work again, or ended its turn; none when the loop never came that far. */
  readonly afterTheLast?: 'waits' | 'idle' | undefined;
}

/** Whether the session lists that its agent waits for work. */
function waitsForWork(cockpit: Pick<HarnessCockpit, 'cockpit'>): boolean {
  const session = cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);
  return (
    session?.state === 'waiting' && session.pending.some((each) => each.kind === 'next-assignment')
  );
}

/**
 * Waits for something the loop brings, under a turn's bound; the session
 * idle ends the wait at once: the model left the loop.
 *
 * @param waitedFor - What is awaited, for the failure's text.
 */
function inTheLoop<T>(
  cockpit: Pick<HarnessCockpit, 'states'>,
  found: () => T | undefined,
  waitedFor: string,
): Promise<T> {
  const went = () => cockpit.states(SAID_KEY).join(', ');
  return eventually(
    () => {
      const value = found();
      if (value === undefined) throw new Error(`Waited for ${waitedFor}; the session: ${went()}.`);
      return value;
    },
    () => {
      if (cockpit.states(SAID_KEY).includes('idle')) {
        throw new Error(`The session went idle while ${waitedFor} was awaited: ${went()}.`);
      }
    },
    PATIENCE.liveTurn,
  );
}

/** The tool of the app's server an activity event names, without the server's prefix; none for any other tool. */
function loopToolOf(event: LiveActivityEvent, server: string): string | undefined {
  if (event.type !== 'tool-started' && event.type !== 'tool-finished') return undefined;
  const prefix = `mcp__${server}__`;
  return event.tool.startsWith(prefix) ? event.tool.slice(prefix.length) : undefined;
}

/** The first tool of the app's server started at or after a place of the events. */
function firstLoopCallFrom(
  events: readonly LiveActivityEvent[],
  from: number,
  server: string,
): string | undefined {
  return events
    .slice(from)
    .filter((event) => event.type === 'tool-started')
    .map((event) => loopToolOf(event, server))
    .find((tool) => tool !== undefined);
}

/**
 * The waiting calls sent together with a result: a `next_assignment`
 * started while a result's call was started and not yet finished. Each
 * with whether it was refused, and the loop tool called after it.
 */
function sentTogether(
  events: readonly LiveActivityEvent[],
  server: string,
): { readonly refused: boolean; readonly then?: string }[] {
  const openResults = new Set<string>();
  const together: { refused: boolean; then?: string }[] = [];
  for (const [index, event] of events.entries()) {
    const tool = loopToolOf(event, server);
    if (tool === undefined) continue;
    const isResult = tool.startsWith('return_') || tool === 'fail_assignment';
    if (event.type === 'tool-started' && isResult) openResults.add(event.call);
    if (event.type === 'tool-finished' && isResult) openResults.delete(event.call);
    if (event.type !== 'tool-started' || tool !== 'next_assignment' || openResults.size === 0) {
      continue;
    }
    const end = events.find((each) => each.type === 'tool-finished' && each.call === event.call);
    const then = firstLoopCallFrom(events, index + 1, server);
    together.push({
      refused: end?.type === 'tool-finished' && end.outcome === 'failed',
      ...(then === undefined ? {} : { then }),
    });
  }
  return together;
}

/** The error of each tool call that failed among some events. */
function toolErrorsIn(events: readonly LiveActivityEvent[]): string[] {
  return events.flatMap((event) =>
    event.type === 'tool-finished' && event.outcome === 'failed' ? [event.error ?? ''] : [],
  );
}

/** The error of each failed call of a tool of the app's server among some events: the loop's tools and the declared messages. */
function channelToolErrorsIn(events: readonly LiveActivityEvent[], server: string): string[] {
  return toolErrorsIn(events.filter((event) => loopToolOf(event, server) !== undefined));
}

it('L5 — The assignment loop on the real model: told once to call next_assignment and keep the loop going, the model takes ten assignments in one turn, an automatic compaction among them, returns each through the tool of its kind and fails the one that cannot be done, never ending its turn between two', async ({
  task,
}) => {
  const ROUNDS = 10;
  const cockpit = await startLiveCockpit({
    channel: LOOP,
    variables: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '60000' },
  });
  const events: LiveActivityEvent[] = [];
  cockpit.cockpit.activity.follow(SAID_KEY, (event) => void events.push(event));
  const told: ChannelAssignment[] = [];
  cockpit.channel.followAssignments('answer', (record) => void told.push(record));
  cockpit.channel.followAssignments('check', (record) => void told.push(record));
  cockpit.channel.followAssignments('count', (record) => void told.push(record));
  const target = { key: SAID_KEY };
  const written = nonce();
  const absent = nonce();
  writeFileSync(join(cockpit.workFolder, 'notes.txt'), `The word of the day is ${written}.\n`);

  const answer = (round: number): LoopWork => {
    const word = nonce();
    return {
      hand: () =>
        cockpit.channel.assign(target, 'answer', {
          question: `Which word does the context call the password of floor ${round}?`,
          context: `${longText(round)}\nThe password of floor ${round} is ${word}.`,
        }),
      settledRight: (settled) =>
        settled.state === 'done' && JSON.stringify(settled.output).includes(word),
    };
  };
  const check = (claim: string, file: string, holds: boolean): LoopWork => ({
    hand: () => cockpit.channel.assign(target, 'check', { claim, file }),
    settledRight: (settled) =>
      settled.state === 'done' && (settled.output as { holds: boolean }).holds === holds,
  });
  // The one that can only be failed: its kind's result has no way to say that the file is not there.
  const countOfNoFile = (): LoopWork => ({
    hand: () => cockpit.channel.assign(target, 'count', { file: `${nonce()}.txt` }),
    settledRight: (settled) => settled.state === 'failed' && settled.reason !== '',
  });
  const FAILED_ROUND = 5;
  const work: LoopWork[] = [
    answer(1),
    answer(2),
    check(`The file contains the word ${written}.`, 'notes.txt', true),
    answer(3),
    answer(4),
    countOfNoFile(),
    answer(5),
    check(`The file contains the word ${absent}.`, 'notes.txt', false),
    // A claim about a file that does not exist does not hold: a result the kind can say, not a failure.
    check('The file names a color.', `${nonce()}.txt`, false),
    answer(6),
  ];
  expect(work).toHaveLength(ROUNDS);

  await cockpit.say('Work for this app: call next_assignment and keep the loop going.');
  const settlements: ChannelAssignment[] = [];
  const takenAt: number[] = [];
  let idleBeforeTheLast = false;
  let afterTheLast: LoopFindings['afterTheLast'];
  const noteFindings = () => {
    const together = sentTogether(events, cockpit.name);
    const compactedAt = events.findIndex(
      (event) => event.type === 'compacted' && event.trigger === 'auto',
    );
    const firstCallAfter =
      compactedAt === -1 ? undefined : firstLoopCallFrom(events, compactedAt, cockpit.name);
    task.meta.findings = {
      rounds: takenAt.map((from, round) => {
        const during = events.slice(from, takenAt[round + 1]);
        const settled = settlements[round];
        return {
          ...(settled === undefined ? {} : { message: settled.message }),
          state: settled?.state ?? 'not settled when the check ended',
          ...(settled?.state === 'failed' ? { reason: settled.reason } : {}),
          calls: during.flatMap((event) => (event.type === 'channel-call' ? [event.message] : [])),
          toolErrors: toolErrorsIn(during),
        };
      }),
      ...(compactedAt === -1
        ? {}
        : {
            compaction: {
              afterRound: takenAt.filter((place) => place <= compactedAt).length,
              ...(firstCallAfter === undefined ? {} : { firstCallAfter }),
            },
          }),
      compactions: events.filter((event) => event.type === 'compacted' && event.trigger === 'auto')
        .length,
      ownToolErrors: toolErrorsIn(events).length - channelToolErrorsIn(events, cockpit.name).length,
      sentTogether: together.length,
      refusedTogether: together
        .filter((each) => each.refused)
        .map(({ then }) => (then === undefined ? {} : { then })),
      guessedTools: events.flatMap((event) => {
        const tool = event.type === 'tool-started' ? loopToolOf(event, cockpit.name) : undefined;
        return tool === undefined || LOOP_TOOLS.includes(tool) ? [] : [tool];
      }),
      ...(afterTheLast === undefined ? {} : { afterTheLast }),
    } satisfies LoopFindings;
  };

  // Noted whatever came of the loop: a run that fails is the one a person most needs to read.
  try {
    for (const [round, each] of work.entries()) {
      await inTheLoop(
        cockpit,
        () => (waitsForWork(cockpit) ? true : undefined),
        `the session to wait for assignment ${round + 1}`,
      );
      takenAt.push(events.length);
      const handed = await each.hand();
      expect(handed.state, `assignment ${round + 1}, handed while the agent waited`).toBe('taken');
      settlements.push(
        await inTheLoop(
          cockpit,
          () => told.find((record) => record.id === handed.id && 'settledAt' in record),
          `assignment ${round + 1} to be settled`,
        ),
      );
    }
    idleBeforeTheLast = cockpit.states(SAID_KEY).includes('idle');
    afterTheLast = await eventually(
      () => {
        if (waitsForWork(cockpit)) return 'waits' as const;
        if (cockpit.states(SAID_KEY).includes('idle')) return 'idle' as const;
        throw new Error(
          `After the last result the session: ${cockpit.states(SAID_KEY).join(', ')}.`,
        );
      },
      undefined,
      PATIENCE.liveTurn,
    );
  } finally {
    noteFindings();
  }

  // Each on its own: one that fails hides none of the others.
  expect
    .soft(settlements.map((settled) => settled.state))
    .toEqual(work.map((_, round) => (round === FAILED_ROUND ? 'failed' : 'done')));
  expect
    .soft(work.map((each, round) => each.settledRight(settlements[round] as ChannelAssignment)))
    .toEqual(Array(ROUNDS).fill(true));
  expect.soft(idleBeforeTheLast).toBe(false);
  // A waiting call refused because it was sent with a result is a call the model lost and made again: counted apart.
  const refusedTogether = sentTogether(events, cockpit.name).filter((each) => each.refused).length;
  // The allowance is the loop's: it counts the calls of the channel's tools answered with a tool error, a
  // name or a text read wrong. A failed call of the agent's own tools says nothing of the loop, and two
  // rounds bring one on purpose (a file that is not there, read or listed): those are noted, not counted.
  expect
    .soft(channelToolErrorsIn(events, cockpit.name).length - refusedTogether)
    .toBeLessThanOrEqual(2);
});

/**
 * One session, spent once: `hosted-rehearsal` of the contract suite plays the
 * same body on the scripted API, and is green first. What it found is kept
 * whatever comes of it: the record, a verdict for each judgement and why.
 */
it(
  'L6 — An agent a user starts, on a hosted cockpit: asked once, the model leaves its waiting call in the background and does what the notice brings, calls again after a cut, does an assignment given again once, sends again a return whose answer was lost, and stops when another agent takes its place',
  async ({ task }) => {
    const token = liveToken(process.env);

    const { stages, judgements, whole, record } = await playHostedLoop({
      site: await startHostedTlsSite(),
      api: { kind: 'anthropic', token },
      times: REAL_TIMES,
      meta: task.meta,
      secret: token,
      resultsFolder: RESULTS_FOLDER,
    });

    // Each on its own: one that fails hides none of the others.
    for (const name of JUDGEMENTS) {
      expect.soft(judgements[name], name).toMatchObject({ verdict: 'pass' });
    }
    expect.soft(record.cause).toBeUndefined();
    expect.soft(stages).toEqual(STAGES.map((name) => ({ name, ending: 'over' })));
    expect(whole).toBe('pass');
  },
  REAL_TIMES.testMs,
);
