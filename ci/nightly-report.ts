/**
 * The nightly run's report: reads what the contract suite found on the
 * pinned agent and on the newest release, the same night, on the same
 * commit, and tells it in the run's summary; when a row failed, or a run
 * left no results, it also writes the issue to open, named with the newest
 * version, each failed row under what the pinned run says of it.
 *
 * Usage: `node ci/nightly-report.ts --pinned <version> <contract.json>
 * --newest <version> <contract.json> --ref <ref> --commit <sha> --run <url>
 * --summary <file> --issue <file>`. The summary is appended to; the issue
 * file is written only when there is one to open: its first line the
 * title, a blank line, then the body.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BehaviorResult, ContractResults } from '../test/contract/results.ts';

/** One agent's run: its version, and its results, or none when it left none. */
export interface AgentRun {
  readonly version: string;
  readonly results: ContractResults | undefined;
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
 * on the pinned agent alone is told too. A run that left no results is told
 * as such: its rows are unknown.
 *
 * @param pinned - The pinned agent's run.
 * @param newest - The newest release's run.
 * @param place - Where the run ran.
 * @returns The summary, and the issue when there is one to open.
 */
export function nightlyReport(pinned: AgentRun, newest: AgentRun, place: RunPlace): NightlyReport {
  const onPinned = new Set(failures(pinned).map(({ key }) => key));
  const onNewest = new Set(failures(newest).map(({ key }) => key));
  const changed = failures(newest).filter(({ key }) => !onPinned.has(key));
  const both = failures(newest).filter(({ key }) => onPinned.has(key));
  const pinnedOnly = failures(pinned).filter(({ key }) => !onNewest.has(key));
  const missing = [pinned, newest].filter(({ results }) => results === undefined);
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
    ...(missing.length === 0
      ? []
      : [
          '### No results',
          '',
          ...missing.map(
            ({ version }) => `- ${version}: the run left no results; its rows are not known.`,
          ),
          '',
        ]),
  ].join('\n');
  if (changed.length + both.length + pinnedOnly.length + missing.length === 0) {
    const count = newest.results?.behaviors.length ?? 0;
    return {
      summary: [
        ...intro,
        `Every row passed on both: ${count} behaviors on ${newest.version}.`,
        '',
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

function main(): void {
  const [ref = '', commit = '', url = '', summary = '', issueFile = ''] = [
    ...option('--ref'),
    ...option('--commit'),
    ...option('--run'),
    ...option('--summary'),
    ...option('--issue'),
  ];
  const report = nightlyReport(agentRun(option('--pinned', 2)), agentRun(option('--newest', 2)), {
    ref,
    commit,
    url,
  });
  appendFileSync(summary, report.summary);
  if (report.issue !== undefined) {
    writeFileSync(issueFile, `${report.issue.title}\n\n${report.issue.body}`);
  }
}

// Run as a script; imported by its test, it only gives `nightlyReport`.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
