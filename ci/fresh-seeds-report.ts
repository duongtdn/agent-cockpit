/**
 * The report of a night's run on fresh seeds that did not end well: writes
 * the issue to open, from what the run kept of each seed
 * (`ci/fresh-seeds.ts`): the command of each seed that failed, and of each
 * that had not ended when the run was stopped. A run that kept nothing is
 * told as such.
 *
 * Usage: `node ci/fresh-seeds-report.ts --results <fresh-seeds.json>
 * --job <job result> --ref <ref> --commit <sha> --run <url> --issue <file>`
 * (the job result as GitHub gives it: `failure`, `cancelled`, …). The
 * issue file's first line is the title, then a blank line, then the body.
 * It runs with no dependency installed: it imports nothing but Node's own.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { SeedResult } from './fresh-seeds.ts';
import type { RunPlace } from './nightly-report.ts';

/** A run on fresh seeds that did not end well. */
export interface FailedRun {
  /** What came of each seed, or nothing when the run kept none. */
  readonly results: readonly SeedResult[] | undefined;
  /** How its job ended. */
  readonly job: string;
}

function commandsOf(heading: string, results: readonly SeedResult[]): string[] {
  return results.length === 0
    ? []
    : [`### ${heading}`, '', '```sh', ...results.map(({ command }) => command), '```', ''];
}

/**
 * Tells a run on fresh seeds that did not end well.
 *
 * @param run - What it kept, and how its job ended.
 * @param place - Where it ran.
 * @returns The issue. Its title is the same for every such run of a branch, so that a later one finds it.
 */
export function freshSeedsIssue(
  { results, job }: FailedRun,
  place: RunPlace,
): { readonly title: string; readonly body: string } {
  const failed = (results ?? []).filter(({ result }) => result === 'failed');
  const notEnded = (results ?? []).filter(({ result }) => result === 'not ended');
  const seeds = results?.length ?? 0;
  return {
    title:
      place.ref === 'main'
        ? 'Nightly fresh seeds failed'
        : `Nightly fresh seeds failed on ${place.ref}`,
    body: [
      `The generated tests ran on fresh random seeds, on \`${place.ref}\` at ` +
        `${place.commit.slice(0, 12)}; the job ended as \`${job}\`: ${place.url}`,
      '',
      ...commandsOf(
        `${failed.length} of ${seeds} seeds failed; each again, at that commit`,
        failed,
      ),
      ...commandsOf(
        `${notEnded.length} of ${seeds} seeds had not ended when the run was stopped; each again, at that commit`,
        notEnded,
      ),
      ...(results === undefined
        ? [
            'The run left no results: it stopped before its first seed, or was lost. Its log says more.',
            '',
          ]
        : []),
      ...(results !== undefined && failed.length + notEnded.length === 0
        ? [`All ${seeds} seeds passed: the job failed outside them, in its log.`, '']
        : []),
    ].join('\n'),
  };
}

function main(): void {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({
    options: { results: text, job: text, ref: text, commit: text, run: text, issue: text },
  });
  const given = (name: keyof typeof values): string => {
    const value = values[name];
    if (value === undefined) throw new Error(`--${name} is missing`);
    return value;
  };
  const file = given('results');
  const { title, body } = freshSeedsIssue(
    {
      results: existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as SeedResult[])
        : undefined,
      job: given('job'),
    },
    { ref: given('ref'), commit: given('commit'), url: given('run') },
  );
  writeFileSync(given('issue'), `${title}\n\n${body}`);
}

// Run as a script; imported by its test, it only gives `freshSeedsIssue`.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
