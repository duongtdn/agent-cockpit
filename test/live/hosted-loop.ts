import { PATIENCE } from '../support/patience.ts';
import { runAll } from '../support/run-all.ts';
import {
  type Cause,
  JUDGEMENTS,
  type Judgements,
  type Judges,
  judged,
  type LoopRecord,
  messageOf,
  type Usage,
  type Verdict,
  wholeOf,
} from './hosted-loop-judges.ts';

/**
 * How the one session of a user's agent on the real model is run, whatever it
 * is made of: its times and limits, how it is brought to its end, how its
 * dialogs are answered, and what is kept of it. The same run is rehearsed on
 * the scripted API.
 */

/** What a run may come to before it is ended. At a limit it goes on; past it, it is ended. */
export interface Limits {
  readonly calls: number;
  readonly replies: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly runMs: number;
}

/** The limits of the check on the real model. */
export const LIMITS: Limits = {
  calls: 40,
  replies: 60,
  inputTokens: 1_500_000,
  outputTokens: 30_000,
  runMs: 900_000,
};

/** The times of a run. */
export interface Timetable {
  readonly spans: LoopRecord['spans'];
  /** The stages, in order, each with how long it may take before the next is staged. */
  readonly stages: readonly { readonly name: string; readonly boundMs: number }[];
  readonly limits: Limits;
  /** When the agent's terminal ends itself, whoever still runs then. */
  readonly terminalEndsAfterMs: number;
  /** The time of the test, whole. */
  readonly testMs: number;
  /** Variables the agent is given beside its recipe. */
  readonly variables: Readonly<Record<string, string>>;
  /** How long the agent is watched once its call went to the background, for what it is not to do. */
  readonly quietMs: number;
}

/** The stages, in order: what each stages is in `hosted-loop-session.ts`. */
export const STAGES = [
  'the first call moves to the background',
  'the first assignment, by the notice',
  'the second, in the turn',
  'the idle call is cut',
  'the third, its delivery cut',
  "the fourth, its return's answer cut",
  'the last call moves to the background',
  'another agent takes the place',
] as const;
export type StageName = (typeof STAGES)[number];

/** Each stage's bound; a stage that waits for a move to the background is given that time besides. */
const eachWithin = (boundMs: number, moveMs: number): Timetable['stages'] =>
  STAGES.map((name) => ({
    name,
    boundMs: name.endsWith('moves to the background') ? boundMs + moveMs : boundMs,
  }));

/** How long each judgement gives on the real model. */
const REAL_SPAN_MS = 60_000;

/** The times of the check on the real model: the agent's own, nothing shortened. */
export const REAL_TIMES: Timetable = {
  spans: {
    P2: REAL_SPAN_MS,
    P3: REAL_SPAN_MS,
    P4: REAL_SPAN_MS,
    P5: REAL_SPAN_MS,
    P6: REAL_SPAN_MS,
  },
  stages: eachWithin(PATIENCE.liveTurn, PATIENCE.autoBackground),
  limits: LIMITS,
  terminalEndsAfterMs: 1_080_000,
  testMs: PATIENCE.liveLoopTest,
  variables: {},
  quietMs: 20_000,
};

/** The times of the same run on the scripted API, each as short as it can be. */
export const SHORT_TIMES: Timetable = {
  spans: {
    P2: PATIENCE.rehearsalSpan,
    P3: PATIENCE.rehearsalSpan,
    P4: PATIENCE.rehearsalSpan,
    P5: PATIENCE.rehearsalSpan,
    P6: PATIENCE.condition,
  },
  stages: eachWithin(PATIENCE.agentStep, PATIENCE.agentStep),
  limits: { ...LIMITS, runMs: PATIENCE.longContractTest * 0.7 },
  terminalEndsAfterMs: PATIENCE.longContractTest * 0.8,
  testMs: PATIENCE.longContractTest,
  variables: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '4000' },
  quietMs: PATIENCE.dialogRedraw,
};

/** A part of a run: it brings about one thing, and waits for what the agent does then. */
export interface Stage {
  readonly name: string;
  /** How long it may take: past it the next stage is staged, if the agent still waits. */
  readonly boundMs: number;
  /**
   * Stages it, and is over once its end is seen.
   *
   * @param signal - Aborted when the stage's bound runs out or the run is ended.
   */
  play(signal: AbortSignal): Promise<void>;
}

/** What a run has come to, asked again and again while its stages are played. */
export interface Seen extends Usage {
  readonly calls: number;
  /** What ended the run by itself, when something did. */
  readonly ended?: Pick<Cause, 'name' | 'detail'>;
}

/** Something the run closes at its end, and how a failure names it. */
export interface Closer {
  readonly name: string;
  close(): void | Promise<void>;
}

/** How each stage ended. */
export interface StageEnding {
  readonly name: string;
  readonly ending: 'over' | 'its bound ran out' | 'cut short' | 'not reached';
}

/** What a run leaves for a person to read, pass or fail. */
export interface Findings {
  /** What no judgement rests on: the versions, what the model used, was given and asked. */
  readonly beside?: Readonly<Record<string, unknown>>;
  readonly stages: readonly StageEnding[];
  readonly record: LoopRecord;
  readonly judgements: Judgements;
  readonly whole: Verdict;
}

/** What a run is made of. */
export interface RunParts {
  readonly stages: readonly Stage[];
  readonly limits: Limits;
  /** The time, on the record's clock. */
  now(): number;
  see(): Seen;
  /** Whether the agent has a waiting call open: it can be given the next stage. */
  agentWaits(): boolean;
  /** Ends the agent, before anything else is done with the run. */
  readonly agent: Closer;
  /** What was seen until now. Whoever runs the stages adds what ended the run. */
  record(): Omit<LoopRecord, 'cause'>;
  /** Keeps the findings where the reporter reads them, over those kept before. */
  keep(findings: Findings): void;
  /** What else is closed, in order. */
  readonly closers: readonly Closer[];
  /** How long each step of the ending may take before the next is begun. */
  readonly closingBoundMs: number;
  readonly judges?: Judges;
}

/**
 * Plays the stages in order, and ends the run once the last is over or
 * something ends it before: the agent first, then the record is closed, the
 * judges asked and the findings kept, then the rest is closed, each step
 * whatever the ones before did, and none past its own bound. The findings are
 * also renewed as each stage ends. Its waits are the global timers', which a
 * test's faked clock moves.
 *
 * @returns What was kept last.
 * @throws When a step of the ending failed or did not settle, naming it, once
 * the findings are kept and every step was begun. A stage never makes it throw.
 */
export async function runStages(parts: RunParts): Promise<Findings> {
  const { stages, limits, now, judges, keep } = parts;
  const from = now();
  const endings = new Map<string, StageEnding['ending']>();
  let cause: Cause | undefined;

  const findings = (): Findings => {
    const record: LoopRecord = { ...parts.record(), ...(cause === undefined ? {} : { cause }) };
    const judgements = judged(record, judges);
    return {
      stages: stages.map(({ name }) => ({ name, ending: endings.get(name) ?? 'not reached' })),
      record,
      judgements,
      whole: wholeOf(judgements, cause),
    };
  };

  for (const stage of stages) {
    const ending = await playedStage(stage, () => causeIn(parts, limits, now() - from));
    if (typeof ending !== 'string') {
      cause = { ...ending, at: now() };
      endings.set(stage.name, 'cut short');
      break;
    }
    endings.set(stage.name, ending);
    try {
      keep(findings());
    } catch {
      // The end keeps them again, and tells what failed.
    }
    if (ending === 'its bound ran out' && !parts.agentWaits()) break;
  }

  let last: Findings | undefined;
  await runAll([
    () => closedWithin(parts.agent, parts.closingBoundMs),
    () => {
      last = findings();
      keep(last);
    },
    ...parts.closers.map((closer) => () => closedWithin(closer, parts.closingBoundMs)),
  ]);
  // Without them the step above failed, and so did the ending.
  return last as Findings;
}

/** How often a run looks at what it has come to. */
const WATCH_EVERY_MS = 100;

type Ended = Pick<Cause, 'name' | 'detail'>;

/** What ends the run now, if anything does. */
function causeIn(parts: RunParts, limits: Limits, runMs: number): Ended | undefined {
  try {
    const seen = parts.see();
    if (seen.ended !== undefined) return { name: seen.ended.name, detail: seen.ended.detail };
    const come = { ...seen, runMs };
    const past = (Object.keys(limits) as (keyof Limits)[]).find(
      (limit) => come[limit] > limits[limit],
    );
    return past === undefined
      ? undefined
      : { name: 'a limit was met', detail: `${past}: ${come[past]} of ${limits[past]}` };
  } catch (error) {
    return threw(error);
  }
}

/** Of what was thrown, its first line alone: a wait that failed tells the screen it saw in the next ones. */
const threw = (error: unknown): Ended => ({
  name: "a stage's own code threw",
  detail: messageOf(error).split('\n', 1).join(),
});

/**
 * Plays a stage until it is over, its bound runs out, or something ends the
 * run: whichever comes first. What the stage does after that is nobody's.
 *
 * @returns How it ended; or what ended the run.
 */
function playedStage(
  stage: Stage,
  causeNow: () => Ended | undefined,
): Promise<'over' | 'its bound ran out' | Ended> {
  const ended = new AbortController();
  return new Promise<'over' | 'its bound ran out' | Ended>((resolve) => {
    const watch = setInterval(() => {
      const cause = causeNow();
      if (cause !== undefined) resolve(cause);
    }, WATCH_EVERY_MS);
    const bound = setTimeout(() => resolve('its bound ran out'), stage.boundMs);
    ended.signal.addEventListener('abort', () => {
      clearInterval(watch);
      clearTimeout(bound);
    });
    const play = async () => stage.play(ended.signal);
    play().then(
      () => resolve(causeNow() ?? 'over'),
      (error: unknown) => resolve(threw(error)),
    );
  }).finally(() => ended.abort());
}

/**
 * Closes one thing of a run, for a bounded time.
 *
 * @throws Error naming it when its closing fails or does not settle.
 */
async function closedWithin({ name, close }: Closer, boundMs: number): Promise<void> {
  let bound: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    bound = setTimeout(() => reject(new Error(`it did not settle in ${boundMs} ms`)), boundMs);
  });
  try {
    await Promise.race([(async () => close())(), late]);
  } catch (error) {
    throw new Error(`Closing ${name} failed: ${messageOf(error)}`);
  } finally {
    clearTimeout(bound);
  }
}

/** What a dialog of the agent is answered. */
export interface DialogAnswer {
  /**
   * The option's own key: `2`, "don't ask again", for a tool of the loop's;
   * the `No` of any other dialog, or `Escape` where it has none with a number.
   */
  readonly key: string;
  readonly answer: "don't ask again" | 'no';
  /** The dialog's own lines, and nothing of the screen above them; its options alone when no rule parts the two. */
  readonly dialog: string;
}

/**
 * Tells how to answer the dialog a screen shows, by what the dialog names in
 * its title: whatever it cannot read is answered No.
 *
 * @param screen - What the terminal shows.
 * @param server - The name of the site's MCP server.
 * @returns The answer; none when no dialog is shown.
 */
export function dialogAnswer(screen: string, server: string): DialogAnswer | undefined {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const isSelected = (line: string): boolean => /^\s*❯\s+\S/u.test(line);
  const isOption = (line: string): boolean => isSelected(line) || /^\s*\d\.\s+\S/u.test(line);
  const rule = lines.findLastIndex((line) => /^─+$/u.test(line));
  // Over the rule is the conversation, and at its top the start's banner, which names the
  // account. With no rule nothing tells them from the dialog, but for its options.
  const own = rule === -1 ? lines.filter(isOption) : lines.slice(rule + 1).filter(Boolean);
  if (!own.some(isSelected)) return undefined;
  const dialog = own.join('\n');
  const options = own.flatMap((line) => {
    const [, digit, label] = /^\s*(?:❯\s*)?(\d)\.\s+(.+)$/u.exec(line) ?? [];
    return digit === undefined || label === undefined ? [] : [{ digit, label }];
  });
  const [kind, tool] = own.map((line) => line.trim());
  const remembers = options.find(({ digit, label }) => digit === '2' && label.startsWith('Yes,'));
  if (kind === 'Tool use' && tool !== undefined && remembers && isOfTheLoop(tool, server)) {
    return { key: remembers.digit, answer: "don't ask again", dialog };
  }
  const no = options.findLast(({ label }) => /^No\b/u.test(label));
  return { key: no?.digit ?? 'Escape', answer: 'no', dialog };
}

/** Whether a dialog's line names a tool of the assignment loop, of this very server. */
function isOfTheLoop(line: string, server: string): boolean {
  const start = `${server} — `;
  return (
    line.startsWith(start) &&
    /^(?:Next Assignment|Return [A-Z][A-Za-z ]*|Fail Assignment) Tool: \(MCP\)$/u.test(
      line.slice(start.length),
    )
  );
}

/**
 * Keeps a run's findings where the reporter reads them (`task.meta`), and
 * never a token: when one is anywhere in them, the six verdicts and the
 * place's path are kept in their stead.
 *
 * @throws Error naming the place, never what it holds.
 */
export function keepFindings(
  meta: { findings?: unknown },
  findings: Findings,
  token: string,
): void {
  const place = placeOf(token, findings, []);
  if (place === undefined) {
    meta.findings = findings;
    return;
  }
  const tokenAt = place.join('.');
  const verdicts = Object.fromEntries(
    JUDGEMENTS.map((name) => [name, findings.judgements[name].verdict]),
  );
  meta.findings = { verdicts, tokenAt };
  throw new Error(
    `The run's token is in what it found, at ${tokenAt}: the verdicts alone are kept.`,
  );
}

/** Where a token is in a value, by the names that lead there; of a key that holds it, the place that has the key. */
function placeOf(
  token: string,
  value: unknown,
  path: readonly string[],
): readonly string[] | undefined {
  if (typeof value === 'string') return value.includes(token) ? path : undefined;
  if (typeof value !== 'object' || value === null) return undefined;
  const entries = Object.entries(value);
  if (entries.some(([name]) => name.includes(token))) return path;
  for (const [name, each] of entries) {
    const place = placeOf(token, each, [...path, name]);
    if (place !== undefined) return place;
  }
  return undefined;
}
