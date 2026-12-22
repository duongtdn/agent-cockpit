/** The Enters one submit pressed before the one the agent took. */
export interface LostEnters {
  /** The text submitted. */
  readonly prompt: string;
  /** How many Enters the agent lost: pressed while the text stayed in the input box. */
  readonly lost: number;
}

import type { MachineFacts } from '../support/machine-facts.ts';
import type { SandboxStatus } from '../support/real-agent/sandbox.ts';

/** How a sandboxed command's reach of one address went. */
export type ReachOutcome = 'reached' | 'asked' | 'refused';

/** One address a sandboxed command tried, beyond the cockpit's allow-list. */
export interface Reach {
  /** What the address is, such as `an unlisted loopback port`. */
  readonly target: string;
  /** Whether the command named the address in its `allowed_domains`. */
  readonly namedOnTheCommand: boolean;
  /** Whether it was reached with no ask, asked about, or refused with no ask. */
  readonly outcome: ReachOutcome;
  /** Why the sandbox refused the connection, as it told the command; empty when it did not. */
  readonly sandboxSaid: string;
}

/** What a sandboxed command reached in one permission mode. */
export interface NetworkReach {
  readonly mode: string;
  readonly reaches: readonly Reach[];
}

declare module 'vitest' {
  interface TaskMeta {
    /** What a test's submits lost, for the run's results; absent when they lost nothing. */
    lostEnters?: LostEnters[];
    /** What a sandboxed command reached, for a test that measures a mode's network. */
    networkReach?: NetworkReach;
    /** What a live check found beside its verdict, for a person to read in the run's results. */
    findings?: unknown;
  }
}

/** Enters lost in one test of a run. */
export interface TestLostEnters extends LostEnters {
  /** The test's title. */
  readonly test: string;
}

/** How a behavior's test ended. */
export type BehaviorOutcome = 'pass' | 'fail';

/** One behavior of the agent, as one run of the contract suite found it. */
export interface BehaviorResult {
  /** The behavior's number in the list of what the driver relies on. */
  readonly number: number;
  /** The behavior, as its test states it. */
  readonly title: string;
  readonly result: BehaviorOutcome;
}

/** What a run of the contract suite found, for one version of the agent. */
export interface ContractResults {
  readonly agent: 'claude-code';
  /** The version the pinned binary gave for itself. */
  readonly agentVersion: string;
  /** When the run ended, as an ISO 8601 date and time. */
  readonly date: string;
  /** The behaviors tested, by number. */
  readonly behaviors: readonly BehaviorResult[];
  /**
   * The tests that failed and name no behavior, by title: a check of the
   * suite's own premises (the hook events the agent has, say), which a new
   * version of the agent can break as surely as a behavior.
   */
  readonly otherFailures: readonly string[];
  /**
   * Every Enter the agent lost in the run, in any test, behavior or not: a
   * lost Enter fails no test, since the driver absorbs it, but shows here.
   */
  readonly lostEnters: readonly TestLostEnters[];
  /** Whether the agent's sandbox could run: when it could not, why (its rows then failed). */
  readonly sandbox:
    | { readonly available: true }
    | { readonly available: false; readonly problem: string };
  /** What a sandboxed command reached in each permission mode measured, with its test. */
  readonly networkByMode: readonly (NetworkReach & { readonly test: string })[];
  /** The machine the run ran on: its platform, system, kernel, architecture and tmux. */
  readonly machine: MachineFacts;
}

/** What a run's results say of the run itself, beside its tests. */
export interface RunFacts {
  /** The agent's version, as its binary gave it. */
  readonly agentVersion: string;
  /** When the run ended. */
  readonly endedAt: Date;
  /** Whether the agent's sandbox could run. */
  readonly sandbox: SandboxStatus;
  /** The machine the run ran on. */
  readonly machine: MachineFacts;
}

/** A test as the runner reports it, as far as the results need it. */
export interface FinishedTest {
  readonly name: string;
  /** The runner's word for the outcome: `passed`, `failed`, or one for a test that did not run. */
  readonly state: string;
  /** What its submits lost, as the test noted it. */
  readonly lostEnters?: readonly LostEnters[];
  /** What it measured of a mode's network, as the test noted it. */
  readonly networkReach?: NetworkReach;
  /** What a live check found beside its verdict, as the test noted it. */
  readonly findings?: unknown;
}

/** A behavior's test is titled with its number, a dash, and the behavior. */
const BEHAVIOR_TITLE = /^\d+ — /;

/** Where a title's next clause begins: a full stop, then another behavior's number and its dash. */
const NEXT_CLAUSE = /\. (?=\d+ — )/;

/** A live check's test is titled with its id, `L` and a number, a dash, and the check. */
const LIVE_TITLE = /^(L\d+) — (.+)$/;

const OUTCOMES: Readonly<Record<string, BehaviorOutcome>> = { passed: 'pass', failed: 'fail' };

/** One behavior a test's title names: a clause `N — text` of it. */
export interface BehaviorClause {
  readonly number: number;
  readonly title: string;
}

/**
 * Reads the behaviors a test's title names. A title begins with its own
 * behavior's number, a dash and the behavior; it may name more, each as a
 * clause after a full stop (`215 — A call. 19 — No tools`): a behavior an
 * existing test already shows. A number inside a clause with no dash after
 * it is text, and a title that does not begin with a number names none.
 *
 * @param title - The test's title.
 * @returns Its clauses, in the title's order.
 */
export function behaviorClauses(title: string): BehaviorClause[] {
  if (!BEHAVIOR_TITLE.test(title)) return [];
  return title.split(NEXT_CLAUSE).map((clause) => {
    const at = clause.indexOf(' — ');
    return { number: Number(clause.slice(0, at)), title: clause.slice(at + ' — '.length) };
  });
}

/**
 * Reads the behaviors' results off the tests of a run. A test whose title
 * does not begin with a behavior's number is not a behavior's, and a test
 * that did not run says nothing about its behavior: both are left out. A
 * test whose title names several behaviors gives each its outcome.
 *
 * @param tests - The tests of the run, in any order.
 * @returns The results, by number.
 */
export function behaviorResults(tests: readonly FinishedTest[]): BehaviorResult[] {
  return tests
    .flatMap((test) => {
      const result = OUTCOMES[test.state];
      if (result === undefined) return [];
      return behaviorClauses(test.name).map((clause) => ({ ...clause, result }));
    })
    .sort((one, other) => one.number - other.number);
}

/** One check of the live suite, as one run found it. */
export interface LiveCheckResult {
  /** The check's id in the driver document's list of live checks: `L1`, `L2`, … */
  readonly id: string;
  /** The check, as its test states it. */
  readonly title: string;
  readonly result: BehaviorOutcome;
  /** What the check noted beside its verdict (what a model did, round by round); absent when it noted nothing. */
  readonly findings?: unknown;
}

/** What a run of the live suite found, for one version of the agent. */
export interface LiveResults {
  readonly agent: 'claude-code';
  /** The version the pinned binary gave for itself. */
  readonly agentVersion: string;
  /** When the run ended, as an ISO 8601 date and time. */
  readonly date: string;
  /** The checks run, by id. */
  readonly checks: readonly LiveCheckResult[];
}

/**
 * Reads the live checks' results off the tests of a run: a test titled
 * with a check's id (`L1 — …`) is that check's; any other, and a test that
 * did not run, is left out.
 *
 * @param tests - The tests of the run, in any order.
 * @returns The results, by id.
 */
export function liveResults(tests: readonly FinishedTest[]): LiveCheckResult[] {
  return tests
    .flatMap((test) => {
      const [, id, title] = LIVE_TITLE.exec(test.name) ?? [];
      const result = OUTCOMES[test.state];
      if (id === undefined || title === undefined || result === undefined) return [];
      return [
        { id, title, result, ...(test.findings === undefined ? {} : { findings: test.findings }) },
      ];
    })
    .sort((one, other) => Number(one.id.slice(1)) - Number(other.id.slice(1)));
}

/** What a run leaves, and where: a file of `test-results/`, by the project the run ran. */
export interface ResultsOfRun {
  /** The file, from the package's folder. */
  readonly file: string;
  readonly results: ContractResults | LiveResults;
}

/**
 * Gives what a run of the contract suite or of the live suite leaves, each
 * in a file of its own: the contract suite's in `test-results/contract.json`,
 * the live suite's in `test-results/live.json`.
 *
 * @param project - The vitest project the run ran: `contract` or `live`.
 * @param run - The agent's version, when the run ended, the sandbox and the machine.
 * @param tests - The tests of the run.
 * @returns The file and what it holds.
 * @throws Error naming the project, for any other: no results are written for it.
 */
export function resultsOfRun(
  project: string,
  run: RunFacts,
  tests: readonly FinishedTest[],
): ResultsOfRun {
  if (project === 'contract') {
    return {
      file: 'test-results/contract.json',
      results: contractResults(run, tests),
    };
  }
  if (project === 'live') {
    return {
      file: 'test-results/live.json',
      results: {
        agent: 'claude-code',
        agentVersion: run.agentVersion,
        date: run.endedAt.toISOString(),
        checks: liveResults(tests),
      },
    };
  }
  throw new Error(`No results are kept for a run of the project ${JSON.stringify(project)}.`);
}

/**
 * Builds the document a run of the contract suite leaves.
 *
 * @param run - The agent's version, when the run ended, the sandbox and the machine.
 * @param tests - The tests of the run.
 * @returns The document, to write as JSON.
 */
export function contractResults(run: RunFacts, tests: readonly FinishedTest[]): ContractResults {
  return {
    agent: 'claude-code',
    agentVersion: run.agentVersion,
    date: run.endedAt.toISOString(),
    behaviors: behaviorResults(tests),
    otherFailures: tests
      .filter((test) => test.state === 'failed' && behaviorClauses(test.name).length === 0)
      .map(({ name }) => name),
    lostEnters: tests.flatMap((test) =>
      (test.lostEnters ?? []).map((lost) => ({ test: test.name, ...lost })),
    ),
    sandbox: sandboxResult(run.sandbox),
    networkByMode: tests.flatMap(({ name, networkReach }) =>
      networkReach === undefined ? [] : [{ test: name, ...networkReach }],
    ),
    machine: run.machine,
  };
}

function sandboxResult(sandbox: SandboxStatus): ContractResults['sandbox'] {
  return sandbox.kind === 'available'
    ? { available: true }
    : { available: false, problem: sandbox.problem };
}
