/**
 * The checks a release tag passes before the release workflow publishes:
 * the tag is `v` and the package's version, `X.Y.Z`; `CHANGELOG.md` has a
 * section for that version, with something in it, stating the machines its
 * tests ran on (a line `Tested on …`), the oldest tmux the cockpit supports
 * among them; the tagged commit is on `main`.
 *
 * Usage: `node ci/release-checks.ts <tag>`, from the repository's folder,
 * with `origin/main` fetched. Exits 1, naming each problem, when one fails.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MINIMUM_TMUX_VERSION } from '../src/server/session-host/tmux-version.ts';

/** What the checks read. */
export interface ReleaseFacts {
  /** The tag pushed, such as `v0.1.0`. */
  readonly tag: string;
  /** `package.json`'s version. */
  readonly version: string;
  /** `CHANGELOG.md`'s text. */
  readonly changelog: string;
  /** Whether the tagged commit is on `main`. */
  readonly onMain: boolean;
  /** The oldest tmux the cockpit supports, which the machines a release states must include. */
  readonly minimumTmux: string;
}

/** The line of a release's section that states the machines its tests ran on. */
const TESTED_ON = /^Tested on .+/mu;

const RELEASE_TAG = /^v(\d+\.\d+\.\d+)$/;

/** A version's section begins with a second-level heading of the version, a date or nothing after it. */
function sectionOf(changelog: string, version: string): string | undefined {
  const lines = changelog.split('\n');
  const start = lines.findIndex(
    (line) => line === `## ${version}` || line.startsWith(`## ${version} `),
  );
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

/** What keeps a section from stating the machines a release's tests ran on, as docs/machines.md asks. */
function machineProblems(section: string, facts: ReleaseFacts): string[] {
  const [testedOn] = TESTED_ON.exec(section) ?? [];
  if (testedOn === undefined) {
    return [
      `CHANGELOG.md's section "## ${facts.version}" states no machines: a line "Tested on …" ` +
        'naming each system its tests ran on and its tmux.',
    ];
  }
  if (!testedOn.includes(`tmux ${facts.minimumTmux}`)) {
    return [
      `CHANGELOG.md's section "## ${facts.version}" names no machine of tmux ` +
        `${facts.minimumTmux}, the oldest the cockpit supports.`,
    ];
  }
  return [];
}

/**
 * Tells what keeps a tag from being released.
 *
 * @param facts - The tag, the version, the changelog, and where the commit is.
 * @returns Each problem, in words; none when the tag may be released.
 */
export function releaseProblems(facts: ReleaseFacts): string[] {
  const problems: string[] = [];
  const [, tagged] = RELEASE_TAG.exec(facts.tag) ?? [];
  if (tagged === undefined) {
    problems.push(`The tag ${facts.tag} is not a release's: vX.Y.Z.`);
  } else if (tagged !== facts.version) {
    problems.push(`The tag ${facts.tag} is not package.json's version, ${facts.version}.`);
  }
  const section = sectionOf(facts.changelog, facts.version);
  if (section === undefined) {
    problems.push(`CHANGELOG.md has no section "## ${facts.version}".`);
  } else if (section.trim() === '') {
    problems.push(`CHANGELOG.md's section "## ${facts.version}" says nothing.`);
  } else {
    problems.push(...machineProblems(section, facts));
  }
  if (!facts.onMain) problems.push(`The tagged commit is not on main.`);
  return problems;
}

function main(): void {
  const tag = process.argv[2];
  if (tag === undefined) throw new Error('Usage: node ci/release-checks.ts <tag>');
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const onMain =
    spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main']).status === 0;
  const problems = releaseProblems({
    tag,
    version,
    changelog: readFileSync('CHANGELOG.md', 'utf8'),
    onMain,
    minimumTmux: MINIMUM_TMUX_VERSION.text,
  });
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`${tag} may be released: package.json, CHANGELOG.md and main agree.`);
}

// Run as a script; imported by its test, it only gives `releaseProblems`.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
