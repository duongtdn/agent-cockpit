/**
 * The nightly run's report: reads what the contract suite found on the
 * pinned agent and on the newest release, on CI's runner, and on the
 * pinned agent on the machine of the oldest tmux the cockpit supports, the
 * same night, on the same commit, and tells it in the run's summary, with
 * the machine each ran on; when a row failed, a run left no results, the
 * minimum machine's run failed elsewhere or ran another tmux, it also
 * writes the issue to open, named with the newest version, each failed row
 * under what the pinned run says of it.
 *
 * Usage: `node ci/nightly-report.ts --pinned <version> <contract.json>
 * --newest <version> <contract.json> --minimum <contract.json> <job result>
 * --ref <ref> --commit <sha> --run <url> --summary <file> --issue <file>`
 * (the job result as GitHub gives it: `success`, `failure`, …). The summary
 * is appended to; the issue file is written only when there is one to
 * open: its first line the title, a blank line, then the body.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MINIMUM_TMUX_VERSION } from '../src/server/session-host/tmux-version.ts';
import type { BehaviorResult, ContractResults } from '../test/contract/results.ts';

/** One agent's run: its version, and its results, or none when it left none. */
export interface AgentRun {
  readonly version: string;
  readonly results: ContractResults | undefined;
}

/** The pinned agent's run on the machine of the oldest tmux the cockpit supports. */
export interface MinimumRun extends AgentRun {
  /** The oldest tmux the cockpit supports, which the machine must have run. */
  readonly minimumTmux: string;
  /** Whether the run's job failed: its integration tests run there too, beside the contract rows. */
  readonly jobFailed: boolean;
}

/** The night's three runs. */
export interface NightlyRuns {
  readonly pinned: AgentRun;
  readonly newest: AgentRun;
  readonly minimum: MinimumRun;
}

/** Where the night's run ran. */
export interface RunPlace {
  readonly ref: string;
  readonly commit: string;
  readonly url: string;
}

/** What the night found, told. */
export interface NightlyReport {
  /** For the run's summary, always. */
  readonly summary: string;
  /** The issue to open when a row failed or a run left no results; absent when all passed. */
  readonly issue?: { readonly title: string; readonly body: string };
}

/** One failed test of a run: a behavior's (`N — title`), or one that names none (its title). */
interface Failure {
  readonly key: string;
  readonly line: string;
}

function failures(run: AgentRun): Failure[] {
  const behaviors = (run.results?.behaviors ?? [])
    .filter(({ result }) => result === 'fail')
    .map(({ number, title }: BehaviorResult) => ({
      key: String(number),
      line: `${number} — ${title}`,
    }));
  const others = (run.results?.otherFailures ?? []).map((title) => ({ key: title, line: title }));
  return [...behaviors, ...others];
}

/** A run's machine, as its results name it: results of a version before they did name none. */
function machineOf(run: AgentRun): ContractResults['machine'] | undefined {
  return (run.results as Partial<ContractResults> | undefined)?.machine;
}

function machineLine(label: string, run: AgentRun): string {
  const machine = machineOf(run);
  if (machine !== undefined) {
    return `- ${label}: ${machine.os}, tmux ${machine.tmux} (${machine.platform}, ${machine.arch})`;
  }
  return `- ${label}: ${run.results === undefined ? 'no results' : 'no machine recorded'}`;
}

function machines({ pinned, newest, minimum }: NightlyRuns): string[] {
  return [
    'Machines:',
    '',
    machineLine(`the pinned ${pinned.version}`, pinned),
    machineLine(`the newest ${newest.version}`, newest),
    machineLine(`the pinned ${minimum.version} on the minimum machine`, minimum),
    '',
  ];
}

/** What the minimum machine's run says beyond its failed rows: another tmux, or a failure elsewhere. */
function minimumProblems(minimum: MinimumRun, failedRows: number): string[] {
  if (minimum.results === undefined) return [];
  const problems: string[] = [];
  const tmux = machineOf(minimum)?.tmux ?? 'unknown';
  if (tmux !== minimum.minimumTmux) {
    problems.push(
      `### The minimum machine ran tmux ${tmux}, not the cockpit's minimum, ` +
        `${minimum.minimumTmux}: its rows prove nothing of ${minimum.minimumTmux}`,
      '',
    );
  }
  if (minimum.jobFailed && failedRows === 0) {
    problems.push(
      "### The minimum machine's run failed outside its contract rows: its integration tests " +
        "or its set-up, in the run's log",
      '',
    );
  }
  return problems;
}

function section(heading: string, rows: readonly Failure[]): string[] {
  return rows.length === 0
    ? []
    : [`### ${heading}`, '', ...rows.map(({ line }) => `- ${line}`), ''];
}

/**
 * Tells what the night found, from each run's results: its failed behaviors
 * and the failed tests that name none. A row failed on the newest release and passed
 * on the pinned agent changed with the release; one failed on both is not
 * the release's doing (the commit, the harness, or the runner); one failed
 * on the pinned agent alone is told too. A row failed on the minimum
 * machine and passed on the pinned agent on CI's runner is the oldest
 * tmux's; one failed on both is told once, as the pinned agent's. A
 * minimum machine that ran another tmux than the cockpit's minimum, or
 * whose run failed with no row failed, is told too. A run that left no
 * results is told as such: its rows are unknown.
 *
 * @param runs - The pinned agent's run, the newest release's, and the minimum machine's.
 * @param place - Where the run ran.
 * @returns The summary, and the issue when there is one to open.
 */
export function nightlyReport(runs: NightlyRuns, place: RunPlace): NightlyReport {
  const { pinned, newest, minimum } = runs;
  const onPinned = new Set(failures(pinned).map(({ key }) => key));
  const onNewest = new Set(failures(newest).map(({ key }) => key));
  const changed = failures(newest).filter(({ key }) => !onPinned.has(key));
  const both = failures(newest).filter(({ key }) => onPinned.has(key));
  const pinnedOnly = failures(pinned).filter(({ key }) => !onNewest.has(key));
  const minimumOnly = failures(minimum).filter(({ key }) => !onPinned.has(key));
  const minimumMachine = minimumProblems(minimum, failures(minimum).length);
  const missing = [
    { label: pinned.version, run: pinned },
    { label: newest.version, run: newest },
    { label: `${minimum.version} on the minimum machine`, run: minimum },
  ].filter(({ run }) => run.results === undefined);
  const where = `on \`${place.ref}\` at ${place.commit.slice(0, 12)}`;
  const intro = [
    `The contract suite ran ${where} on Claude Code ${newest.version}, npm's \`latest\`, ` +
      `beside the pinned ${pinned.version}: ${place.url}`,
    '',
  ];
  const body = [
    ...intro,
    ...section(
      `Changed with ${newest.version}: pass on the pinned ${pinned.version}, fail on ${newest.version}`,
      changed,
    ),
    ...section(`Failing on the pinned ${pinned.version} too: not this release's doing`, both),
    ...section(`Failing on the pinned ${pinned.version} alone`, pinnedOnly),
    ...section(
      `Failing on tmux ${minimum.minimumTmux}, the cockpit's minimum, alone: ` +
        `pass on the pinned ${pinned.version} on CI's runner`,
      minimumOnly,
    ),
    ...minimumMachine,
    ...(missing.length === 0
      ? []
      : [
          '### No results',
          '',
          ...missing.map(
            ({ label }) => `- ${label}: the run left no results; its rows are not known.`,
          ),
          '',
        ]),
    ...machines(runs),
  ].join('\n');
  const found =
    changed.length + both.length + pinnedOnly.length + minimumOnly.length + minimumMachine.length;
  if (found + missing.length === 0) {
    const count = newest.results?.behaviors.length ?? 0;
    return {
      summary: [
        ...intro,
        `Every row passed on each run: ${count} behaviors on ${newest.version}, ` +
          `and on tmux ${minimum.minimumTmux}, the cockpit's minimum.`,
        '',
        ...machines(runs),
      ].join('\n'),
    };
  }
  return {
    summary: body,
    // A run on another branch than main is a test of the job's: its issue is its own.
    issue: {
      title:
        place.ref === 'main'
          ? `Nightly contract run: Claude Code ${newest.version}`
          : `Nightly contract run on ${place.ref}: Claude Code ${newest.version}`,
      body,
    },
  };
}

function option(name: string, count = 1): string[] {
  const at = process.argv.indexOf(name);
  const values = at === -1 ? [] : process.argv.slice(at + 1, at + 1 + count);
  if (values.length !== count) throw new Error(`${name} takes ${count} value(s)`);
  return values;
}

function agentRun([version, file]: string[]): AgentRun {
  if (version === undefined || file === undefined)
    throw new Error('an agent takes a version and a file');
  return {
    version,
    results: existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as ContractResults)
      : undefined,
  };
}

function minimumRun(pinned: AgentRun, [file, jobResult]: string[]): MinimumRun {
  if (file === undefined || jobResult === undefined)
    throw new Error('the minimum machine takes a file and its job result');
  return {
    ...agentRun([pinned.version, file]),
    minimumTmux: MINIMUM_TMUX_VERSION.text,
    jobFailed: jobResult !== 'success',
  };
}

function main(): void {
  const [ref = '', commit = '', url = '', summary = '', issueFile = ''] = [
    ...option('--ref'),
    ...option('--commit'),
    ...option('--run'),
    ...option('--summary'),
    ...option('--issue'),
  ];
  const pinned = agentRun(option('--pinned', 2));
  const report = nightlyReport(
    {
      pinned,
      newest: agentRun(option('--newest', 2)),
      minimum: minimumRun(pinned, option('--minimum', 2)),
    },
    { ref, commit, url },
  );
  appendFileSync(summary, report.summary);
  if (report.issue !== undefined) {
    writeFileSync(issueFile, `${report.issue.title}\n\n${report.issue.body}`);
  }
}

// Run as a script; imported by its test, it only gives `nightlyReport`.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
