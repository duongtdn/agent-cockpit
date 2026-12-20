/**
 * The nightly run's report: reads what the contract suite found on the
 * pinned agent and on the newest release, on CI's runner, and on the
 * pinned agent on the machine of the oldest tmux the cockpit supports, the
 * same night, on the same commit, and tells it in the run's summary, with
 * the machine each ran on; when a row failed, a run left no results, the
 * minimum machine's run failed elsewhere or ran another tmux, it also
 * writes the issue to open, named with the newest version, each failed row
 * under what the pinned run says of it. The canary's findings, when the
 * newest release's rows recorded screens the driver's reader now reads
 * differently from the saved ones, are told in a section of their own, and
 * open the issue even when every row passed.
 *
 * Usage: `node ci/nightly-report.ts --pinned <version> <contract.json>
 * --newest <version> <contract.json> --minimum <contract.json> <job result>
 * --canary <version> <canary.json> --ref <ref> --commit <sha> --run <url> --summary <file> --issue <file>`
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

/** One case the agent now shows or writes differently, as `pnpm test:canary` writes it. */
export interface CanaryChange {
  readonly kind: 'screen' | 'transcript';
  readonly case: string;
  /** What the driver's reader concluded of the saved one, and concludes of the recorded one. */
  readonly was: unknown;
  readonly is: unknown;
  readonly oldVersion: string;
  readonly newVersion: string;
  /** A screen's text, saved and recorded; a transcript has none. */
  readonly oldText?: string;
  readonly newText?: string;
}

/** What the canary found, `canary.json`. */
export interface CanaryFindings {
  readonly compared: number;
  readonly comparedScreens: number;
  readonly comparedTranscripts: number;
  readonly changed: readonly CanaryChange[];
  /** Cases recorded with no saved one of that version or an earlier one. */
  readonly noReference: readonly string[];
  /** Cases saved for that version or an earlier one that the rows did not record again. */
  readonly notRecorded: readonly string[];
  /** Cases the canary leaves out of the comparison, each with why: told on every run. */
  readonly notCompared: readonly { readonly case: string; readonly reason: string }[];
}

/** The newest release's canary: its version, and what it found, or nothing when it left no file. */
export interface CanaryRun {
  readonly version: string;
  readonly findings: CanaryFindings | undefined;
}

/** The night's three runs, and the canary of the newest release's. */
export interface NightlyRuns {
  readonly pinned: AgentRun;
  readonly newest: AgentRun;
  readonly minimum: MinimumRun;
  readonly canary: CanaryRun;
}

/** The most of an issue's body the changed screens take: GitHub's limit is 65,536 characters. */
const BODY_LIMIT = 48_000;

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

/** A fenced block that its own text cannot close: the fence is longer than any run of backticks in it. */
function fenced(text: string): string[] {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(({ length }) => length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [fence, text.replace(/\n$/, ''), fence];
}

/** A changed screen or transcript, told with what the reader concluded of both, and the screens' text. */
function changeSection(change: CanaryChange, canary: CanaryRun): string {
  const what = change.kind === 'screen' ? 'screen' : 'transcript';
  const readings = [
    `The driver read the saved ${what} (Claude Code ${change.oldVersion}) as \`${JSON.stringify(change.was)}\``,
    `and reads the one recorded again (Claude Code ${change.newVersion}) as \`${JSON.stringify(change.is)}\`.`,
  ];
  const texts =
    change.oldText === undefined || change.newText === undefined
      ? [
          '',
          `Its entries are in the artifact \`canary-claude-code-${canary.version}\` of the run, not here.`,
        ]
      : [
          '',
          `Saved (Claude Code ${change.oldVersion}):`,
          '',
          ...fenced(change.oldText),
          '',
          `Recorded again (Claude Code ${change.newVersion}):`,
          '',
          ...fenced(change.newText),
        ];
  return [
    `### The agent's ${what} for \`${change.case}\` changed (Claude Code ${change.oldVersion} -> ${change.newVersion})`,
    '',
    readings.join(' '),
    ...texts,
    '',
  ].join('\n');
}

/**
 * The canary's sections: each changed screen or transcript its own, as many
 * as fit under the bound with the rest of the body, the others named only.
 */
function canarySections(canary: CanaryRun, restLength: number): string[] {
  const changed = canary.findings?.changed ?? [];
  const told: string[] = [];
  let length = restLength;
  let at = 0;
  for (; at < changed.length; at += 1) {
    const text = changeSection(changed[at] as CanaryChange, canary);
    if (length + text.length > BODY_LIMIT) break;
    told.push(text);
    length += text.length;
  }
  const left = changed.slice(at);
  if (left.length === 0) return told;
  return [
    ...told,
    [
      `### Canary: ${left.length} more changed, named only (their texts are in the artifact ` +
        `\`canary-claude-code-${canary.version}\`)`,
      '',
      ...left.map(({ kind, case: name }) => `- the ${kind} for \`${name}\``),
      '',
    ].join('\n'),
  ];
}

/** The cases the canary could not compare, apart from the ones that changed. */
function canaryLists(canary: CanaryRun): string[] {
  const { noReference = [], notRecorded = [], notCompared = [] } = canary.findings ?? {};
  const list = <Item>(
    heading: string,
    items: readonly Item[],
    show: (item: Item) => string,
  ): string[] =>
    items.length === 0
      ? []
      : [`### Canary: ${heading}`, '', ...items.map((item) => `- ${show(item)}`), ''];
  const named = (name: string) => `\`${name}\``;
  return [
    ...list('not recorded this night, so not compared with the saved one', notRecorded, named),
    ...list('no earlier saved one to compare with', noReference, named),
    ...list(
      'left out of the comparison, until their rows record what the saved one holds',
      notCompared,
      ({ case: name, reason }) => `${named(name)}: ${reason}`,
    ),
  ];
}

/** What the canary compared and found, in a sentence. */
function canaryCount(canary: CanaryRun): string {
  const findings = canary.findings;
  if (findings === undefined) return '';
  const compared = `${findings.comparedScreens} screens and ${findings.comparedTranscripts} transcripts`;
  return findings.changed.length === 0
    ? `The canary compared ${compared} the newest agent's rows recorded with the saved ones: none reads differently.`
    : `The canary compared ${compared}: ${findings.changed.length} read differently.`;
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
  const { pinned, newest, minimum, canary } = runs;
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
  const canaryMissing = canary.findings === undefined;
  const where = `on \`${place.ref}\` at ${place.commit.slice(0, 12)}`;
  const intro = [
    `The contract suite ran ${where} on Claude Code ${newest.version}, npm's \`latest\`, ` +
      `beside the pinned ${pinned.version}: ${place.url}`,
    '',
  ];
  const rest = [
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
    ...(missing.length === 0 && !canaryMissing
      ? []
      : [
          '### No results',
          '',
          ...missing.map(
            ({ label }) => `- ${label}: the run left no results; its rows are not known.`,
          ),
          ...(canaryMissing
            ? [
                `- the canary on ${canary.version}: it left no findings; the agent's screens were not compared with the saved ones.`,
              ]
            : []),
          '',
        ]),
  ].join('\n');
  const tail = [...canaryLists(canary), ...machines(runs)].join('\n');
  const canaryTold = canarySections(canary, rest.length + tail.length);
  const body = [rest, ...canaryTold, tail].join('\n');
  const changedScreens = canary.findings?.changed.length ?? 0;
  const found =
    changed.length +
    both.length +
    pinnedOnly.length +
    minimumOnly.length +
    minimumMachine.length +
    changedScreens;
  if (found + missing.length + (canaryMissing ? 1 : 0) === 0) {
    const count = newest.results?.behaviors.length ?? 0;
    return {
      summary: [
        ...intro,
        `Every row passed on each run: ${count} behaviors on ${newest.version}, ` +
          `and on tmux ${minimum.minimumTmux}, the cockpit's minimum.`,
        '',
        canaryCount(canary),
        '',
        ...canaryLists(canary),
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

function canaryRun([version, file]: string[]): CanaryRun {
  if (version === undefined || file === undefined)
    throw new Error('the canary takes a version and a file');
  return {
    version,
    findings: existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as CanaryFindings)
      : undefined,
  };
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
      canary: canaryRun(option('--canary', 2)),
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
