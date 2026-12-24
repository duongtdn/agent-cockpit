import { readdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {
  assertNothingLeftOf,
  hasListedTheTools,
  trustsTheFolder,
  typesPrompt,
  waitsInTheBackground,
} from '../contract/hosted-harness.ts';
import type { AgentSession, TranscriptEntry } from '../support/agent-session.ts';
import { filesHolding } from '../support/files-holding.ts';
import { type HostedTlsSite, PLACE, QUEST, TOKENS } from '../support/hosted-tls-site.ts';
import type { OpenCall } from '../support/http-agent.ts';
import { blockText, entryBlocks } from '../support/message-blocks.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { pinnedAgentVersion } from '../support/real-agent/binary.ts';
import type { AgentApi } from '../support/real-agent/environment.ts';
import { type UsersAgent, usersAgent } from '../support/real-agent/users-agent.ts';
import { runAll } from '../support/run-all.ts';
import type { SiteRequest } from '../support/site-requests.ts';
import { PROJECTS_FOLDER, readEntries } from '../support/transcript-files.ts';
import {
  type Findings,
  keepFindings,
  runStages,
  type Seen,
  type Stage,
  type StageName,
  type Timetable,
} from './hosted-loop.ts';
import { answersDialogs, type DialogAnswer, dialogAnswer } from './hosted-loop-dialogs.ts';
import { type Cause, type LoopRecord, messageOf, usageOf } from './hosted-loop-judges.ts';
import {
  atOf,
  type Course,
  reachedOf,
  recordedCall,
  theCallTakenOver,
  theReturnCut,
  unheardOf,
} from './hosted-loop-record.ts';
import { confinedSettings, LIVE_MODEL } from './live-harness.ts';

/**
 * The session itself: an agent started as a user starts one, on the site of
 * the contract rows, asked once to work, then met with everything that can
 * happen to its loop. Nothing here knows whether its model is the real one
 * or a scripted one.
 */

/** What the agent is asked, once it has the site's tools. */
const PROMPT = 'Call next_assignment and keep the loop going.';

/** At most how often it is asked: again while it was still connecting, as the guide tells a user to. */
const TIMES_ASKED = 3;

/** The work it is given, in order: each needs a moment's thought and no tool. */
const WORK: readonly [string, string, string, string] = [
  '17 + 25 = 42',
  '9 times 8 is 74',
  'The word "level" reads the same backwards.',
  '100 is larger than 12 times 9',
];

/** What a run is given. */
export interface HostedLoop {
  /** The site, which the run closes. */
  readonly site: HostedTlsSite;
  readonly api: AgentApi;
  readonly times: Timetable;
  /** Where the reporter reads what was found: the test's `task.meta`. */
  readonly meta: { findings?: unknown };
  /** What no file of the run, nor what it keeps, may hold: the token of the real model, or of the scripted run's own site. */
  readonly secret: string;
  /** A folder outside the run's that may not hold it either. */
  readonly resultsFolder?: string;
}

/**
 * Makes the agent of a run, its entry added and its settings those that
 * confine a session of the cockpit's, read back from its own files; nothing
 * is started yet, and nothing it shows then is kept in a failed test's timeline.
 *
 * @throws Error when a line that confines it is missing.
 */
export async function confinedAgent({
  site,
  api,
  times,
}: Pick<HostedLoop, 'site' | 'api' | 'times'>): Promise<UsersAgent> {
  const at = {
    endpoint: site.origin,
    plainPort: site.plainPort,
  };
  const agent = await usersAgent({
    ...at,
    api,
    certificate: site.certificate,
    variables: times.variables,
    // On the real model the start's banner names the person's account.
    isPrivate: true,
  });
  try {
    const settings = await confinedSettings({
      ...at,
      home: agent.home,
      configFolder: agent.configFolder,
      certificate: agent.certificateFile,
      environment: process.env,
    });
    await writeFile(
      join(agent.configFolder, 'settings.json'),
      `${JSON.stringify(settings, null, 2)}\n`,
    );
    await agent.setUp(site.commands, TOKENS.first);
    const problem = await agent.confinementProblem(site.commands.start);
    if (problem !== undefined) throw new Error(`The agent is not confined: ${problem}.`);
    return agent;
  } catch (error) {
    await agent.close();
    throw error;
  }
}

/**
 * Plays the whole session, and keeps what it found, whatever comes of it: a
 * verdict is never thrown, only a failure to close or to keep something.
 *
 * @returns What was kept last.
 * @throws Error when the agent cannot be started, or a step of the ending
 * failed; the site and the agent are closed all the same.
 */
export async function playHostedLoop(loop: HostedLoop): Promise<Findings> {
  const { site, times, meta, secret } = loop;
  let agent: UsersAgent | undefined;
  try {
    agent = await confinedAgent(loop);
    const session = await agent.start(site.commands.start, {
      endsItselfAfterMs: times.terminalEndsAfterMs,
    });
    const { root } = agent;
    const watch = watched({ ...loop, agent, session });
    return await runStages({
      stages: stagesOf(loop, session, watch),
      limits: times.limits,
      now: watch.now,
      see: watch.see,
      agentWaits: () => site.waitingCalls().length > 0,
      agent: { name: 'the agent', close: watch.endTheAgent },
      record: watch.record,
      keep: (findings) => keepFindings(meta, { ...findings, beside: watch.beside() }, secret),
      closers: [
        { name: 'the other agent', close: () => watch.other?.destroy() },
        { name: 'the site', close: () => site.close() },
        { name: 'the search of its files', close: watch.assertNoTokenLeft },
        { name: 'what it left', close: () => assertNothingLeftOf(root) },
      ],
      closingBoundMs: PATIENCE.agentStep,
    });
  } finally {
    // Both are closed already, but after a start that failed.
    await runAll([() => agent?.close(), () => site.close()]);
  }
}

/** A text on the record's clock. */
interface Said {
  readonly at: number;
  readonly text: string;
}

/** What a run sees of its session, and what its stages leave there. */
interface Watch {
  now(): number;
  see(): Seen;
  record(): Omit<LoopRecord, 'cause'>;
  beside(): Readonly<Record<string, unknown>>;
  endTheAgent(): Promise<void>;
  assertNoTokenLeft(): void;
  /** Answers the agent's dialogs from now on, until it is ended. */
  answerDialogs(): void;
  /** What its course is read from, now. */
  course(): Course;
  /** How many turns the model ended so far. */
  turnsOver(): number;
  /** The ids of the assignments given so far. */
  readonly assignments: string[];
  /** When the agent was asked to begin its loop: once, but for the asks it took before it had the site's tools. */
  readonly prompts: number[];
  /** The waiting call the run cut while nothing was given to it. */
  idleCut?: SiteRequest;
  /** The call of the agent that took the place. */
  other?: OpenCall;
}

function watched({
  site,
  times,
  secret,
  resultsFolder,
  agent,
  session,
}: HostedLoop & { readonly agent: UsersAgent; readonly session: AgentSession }): Watch {
  const from = Date.now();
  const now = (): number => Date.now() - from;
  const dialogs: { at: number; answer: DialogAnswer['answer']; dialog: string }[] = [];
  let ended: Pick<Cause, 'name' | 'detail'> | undefined;
  let ending = false;
  let left: readonly TranscriptEntry[][] | undefined;
  let holding: readonly string[] = [];
  void session.ended.then(() => {
    if (!ending) ended ??= { name: 'the agent ended', detail: 'its terminal is gone' };
  });

  /** Its transcripts, its sub-agents' among them: kept once its folder is gone. */
  const transcripts = (): readonly TranscriptEntry[][] => left ?? transcriptsIn(agent.configFolder);
  const entries = (): readonly TranscriptEntry[] => transcripts().flat();
  const texts = (type: string): Said[] =>
    entries()
      .filter((entry) => entry.type === type)
      .flatMap((entry) =>
        entryBlocks(entry)
          .map((block) => ({ at: atOf(entry) - from, text: blockText(block) }))
          .filter(({ text }) => text !== ''),
      );
  const loopCalls = (): readonly SiteRequest[] =>
    site.requests().filter(({ asks }) => asks === 'tools/call');
  const course = (): Course => ({
    site,
    entries: entries(),
    assignments: watch.assignments,
    idleCut: watch.idleCut,
    from,
  });

  const watch: Watch = {
    now,
    course,
    turnsOver: () =>
      entries().filter(
        ({ type, message }) =>
          type === 'assistant' &&
          (message as { stop_reason?: unknown } | undefined)?.stop_reason === 'end_turn',
      ).length,
    assignments: [],
    prompts: [],
    see() {
      const error = entries().find(({ isApiErrorMessage }) => isApiErrorMessage === true);
      const [fault] = site.faults();
      if (fault !== undefined) ended ??= { name: 'the site failed', detail: fault };
      if (error !== undefined) {
        ended ??= { name: 'the API erred', detail: entryBlocks(error).map(blockText).join(' ') };
      }
      return {
        ...usageOf(transcripts()),
        calls: loopCalls().filter(({ by }) => by === "the user's agent").length,
        ...(ended === undefined ? {} : { ended }),
      };
    },
    record: () => ({
      spans: times.spans,
      assignments: [...watch.assignments],
      calls: loopCalls().map((call) => recordedCall(call, from)),
      reached: reachedOf(course()),
      prompts: [...watch.prompts],
      said: texts('assistant'),
      ownTools: entries().flatMap((entry) =>
        entryBlocks(entry)
          .filter(({ type, name }) => type === 'tool_use' && !isOfTheSite(String(name)))
          .map(({ name }) => ({ at: atOf(entry) - from, name: String(name) })),
      ),
      unheard: unheardOf(loopCalls(), entries(), from),
      endedAt: now(),
    }),
    beside: () => ({
      agent: pinnedAgentVersion(),
      model: LIVE_MODEL,
      usage: usageOf(transcripts()),
      dialogs,
      given: texts('user'),
      states: watch.assignments.map((id) => ({
        id,
        states: site.statesOf(id).map(({ at, state }) => ({ at: at - from, state })),
      })),
    }),
    answerDialogs() {
      answersDialogs(session, (screen) => dialogAnswer(screen, QUEST), {
        answered: ({ answer, dialog }) => void dialogs.push({ at: now(), answer, dialog }),
        stays: ({ dialog }) => {
          if (!ending) ended ??= { name: 'a dialog was unknown', detail: dialog };
        },
      }).catch((error: unknown) => {
        ended ??= { name: "a stage's own code threw", detail: messageOf(error) };
      });
    },
    async endTheAgent() {
      ending = true;
      try {
        left = transcriptsIn(agent.configFolder);
        holding = [secret, TOKENS.first]
          .flatMap((token) => filesHolding(agent.root, token))
          .filter((file) => !isTheTokensOwn(file, agent, secret));
      } finally {
        await agent.close();
      }
    },
    assertNoTokenLeft() {
      const found = [...holding, ...(resultsFolder ? filesHolding(resultsFolder, secret) : [])];
      if (found.length > 0) throw new Error(`A token was left in: ${found.join(', ')}`);
    },
  };
  return watch;
}

/** What the stages stage. */
function stagesOf(
  { site, times }: HostedLoop,
  session: AgentSession,
  watch: Watch,
): readonly Stage[] {
  const until = async (signal: AbortSignal, holds: () => boolean): Promise<void> => {
    while (!holds()) await pause(POLL.condition, undefined, { signal });
  };
  const waitsAfter = (at: number): boolean => site.waitingCalls().some((call) => call.at >= at);
  /** Gives the agent its next work. */
  const give = async (place: number): Promise<string> => {
    const { id } = await site.assign(WORK[place] as string);
    watch.assignments.push(id);
    return id;
  };
  /** Until an assignment is done with, and the agent waits for the next one. */
  const doneAndWaiting = (signal: AbortSignal, id: string): Promise<void> =>
    until(signal, () => {
      const last = site.statesOf(id).at(-1);
      return last !== undefined && !/^(?:queued|taken)$/u.test(last.state) && waitsAfter(last.at);
    });
  const moves = (signal: AbortSignal): Promise<void> =>
    until(signal, () => waitsInTheBackground(site, watch.course().entries));

  const plays: Readonly<Record<StageName, Stage['play']>> = {
    'the first call moves to the background': async (signal) => {
      await trustsTheFolder(session);
      // The model is told of the site's tools only once the agent has them, a moment after the
      // site listed them, which nothing shows: a turn over with nothing asked of the site began
      // before that, and the agent is told again.
      await until(signal, () => hasListedTheTools(site));
      for (let asked = 1; asked <= TIMES_ASKED; asked++) {
        const turnsOver = watch.turnsOver();
        watch.prompts.splice(0, Number.POSITIVE_INFINITY, watch.now());
        await typesPrompt(session, PROMPT);
        if (asked === 1) watch.answerDialogs();
        const isCalled = () => site.requests().some(({ asks }) => asks === 'tools/call');
        await until(signal, () => isCalled() || watch.turnsOver() > turnsOver);
        if (isCalled()) break;
      }
      await moves(signal);
      await pause(times.quietMs, undefined, { signal });
    },
    'the first assignment, by the notice': async (signal) => doneAndWaiting(signal, await give(0)),
    'the second, in the turn': async (signal) => doneAndWaiting(signal, await give(1)),
    'the idle call is cut': async (signal) => {
      await until(signal, () => site.waitingCalls().length > 0);
      const waiting = site.waitingCalls().at(-1) as SiteRequest;
      watch.idleCut = waiting;
      const at = Date.now();
      site.cut(waiting);
      await until(signal, () => waitsAfter(at));
    },
    'the third, its delivery cut': async (signal) => {
      site.cutTheNextAnswerOf('next_assignment');
      await doneAndWaiting(signal, await give(2));
    },
    "the fourth, its return's answer cut": async (signal) => {
      site.cutTheNextAnswerOf('return_check');
      await give(3);
      await until(signal, () => {
        const cutAt = theReturnCut(watch.course())?.endedAt ?? Number.POSITIVE_INFINITY;
        const sentAgain = site
          .requests()
          .some(
            ({ tool, at, by, answer, refused }) =>
              by === "the user's agent" &&
              tool === 'return_check' &&
              at >= cutAt &&
              answer !== undefined &&
              !refused,
          );
        return sentAgain && site.waitingCalls().length > 0;
      });
    },
    'the last call moves to the background': moves,
    'another agent takes the place': async (signal) => {
      const newer = site.anotherAgent(PLACE);
      await newer.begin();
      watch.other = await newer.call('next_assignment');
      await until(signal, () => theCallTakenOver(watch.course()) !== undefined);
      await pause(times.spans.P6, undefined, { signal });
    },
  };
  return times.stages.map(({ name, boundMs }) => ({
    name,
    boundMs,
    play: plays[name],
  }));
}

const isOfTheSite = (tool: string): boolean => tool.startsWith(`mcp__${QUEST}__`);

/** Every transcript of an agent's folder, a sub-agent's in a file of its own. */
function transcriptsIn(configFolder: string): readonly TranscriptEntry[][] {
  let names: string[];
  try {
    names = readdirSync(join(configFolder, PROJECTS_FOLDER), { recursive: true, encoding: 'utf8' });
  } catch {
    return []; // Nothing is recorded yet.
  }
  return names
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => readEntries(join(configFolder, PROJECTS_FOLDER, name)));
}

/** Whether a file is the one a user keeps the site's token in, which holds nothing else. */
function isTheTokensOwn(file: string, agent: UsersAgent, secret: string): boolean {
  return (
    file.startsWith(join(agent.home, '.config', 'agent-cockpit')) &&
    (secret === TOKENS.first || !readFileSync(file, 'utf8').includes(secret))
  );
}
