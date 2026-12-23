import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  isBindingElement,
  isCallExpression,
  isIdentifier,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
  isVariableDeclaration,
  type Node,
  type SourceFile,
} from 'typescript/unstable/ast';
import { lineAt, readParsed } from './parsed-sources.ts';

/**
 * The guard against a literal where a time is a bound.
 *
 * Every bound a test waits under is a {@link PATIENCE} entry, scaled by the
 * machine's slowness: a number written beside it does not scale, and a wait
 * that fits on a quick machine fails on a slow one (a probe command's 30
 * seconds under a bound that grew to 36). So code of the suites that wait
 * (`contract/`, `integration/`, `e2e/`, `browser/`, `smoke/`, `live/` and
 * `support/`) holds no number as a bound: not as the value of a name that
 * says it is a time, not as the last argument of a call that waits, not as
 * the timeout of a test or a hook, not as `curl -m`. A number times a
 * `PATIENCE` entry is not a literal. What is allowed is listed, each with
 * its reason, in {@link ALLOWED_LITERALS}.
 *
 * Not scanned: `unit/` (the cockpit's own bounds, under a fake clock),
 * `fixtures/` (recorded data), `support/patience.ts` (the table itself),
 * comments, quoted numbers (`'3000'` handed to the agent as an environment
 * value), shell texts other than `curl -m`, and `page.clock.runFor` (a
 * virtual clock).
 */

/** The folders of `test/` whose files are scanned. */
export const SCANNED_FOLDERS: readonly string[] = [
  'contract',
  'integration',
  'e2e',
  'browser',
  'smoke',
  'live',
  'support',
];

/** The table of bounds itself: where a number is the point. */
const TABLE = 'support/patience.ts';

/** A literal the guard found. */
export interface BoundFinding {
  /** The file, relative to `test/`, with forward slashes. */
  readonly file: string;
  /** The line, from 1. */
  readonly line: number;
  /** The text of the literal's place, white space made one space: `waitMs: 5000`, `PROBE = 30`, a call, `-m 45`. */
  readonly literal: string;
  /** The name of the place when it is a declaration, a property or a parameter. */
  readonly name?: string;
}

/** What a test may write as a number where a time shows, and why. */
export interface AllowedLiteral {
  /** A kind: every place with this name. */
  readonly kind?: string;
  /** Or one place: the file (relative to `test/`) and the exact text of the literal in it. */
  readonly file?: string;
  readonly literal?: string;
  /** Why it is no bound: what nothing waits on, or what is given to the thing under test to lapse. */
  readonly reason: string;
}

/** What the guard reports. */
export interface BoundViolation {
  readonly file: string;
  readonly line: number;
  readonly literal: string;
  /** `unlisted`: a literal not allowed; `stale`: an allowed entry that matches nothing; `no reason`: an entry with none. */
  readonly problem: 'unlisted' | 'stale' | 'no reason';
}

/** The words that make a name a time. */
const TIME_WORDS = /timeout|patience|bound|wait|deadline|delay|interval|settle|pause/u;

/** Whether a name says its value is a time: by a word of the list, or by its unit. */
function namesATime(name: string): boolean {
  return TIME_WORDS.test(name.toLowerCase()) || /(?:Ms|_MS|_S)$/u.test(name);
}

/** The calls whose last argument is how long to wait. */
const WAITING_CALLS: ReadonlySet<string> = new Set([
  'setTimeout',
  'setInterval',
  'pause',
  'sleep',
  'eventually',
  'cameTrue',
  'waitFor',
  'poll',
  'setDefaultTimeout',
]);

/** The calls of a test runner whose last argument is the test's own timeout. */
const RUNNER_CALLS: ReadonlySet<string> = new Set([
  'it',
  'test',
  'describe',
  'beforeAll',
  'beforeEach',
  'afterAll',
  'afterEach',
]);

/**
 * What is allowed. A kind is every place of that name; the other entries are
 * one literal in one file, by its text, so that lines may move. A literal
 * that outlasts something is never listed: it is a `PATIENCE` entry.
 */
export const ALLOWED_LITERALS: readonly AllowedLiteral[] = [
  {
    kind: 'gapMs',
    reason:
      'a scripted gap between the pieces of a reply the fake API streams; nothing waits on it',
  },
  {
    kind: 'durationMs',
    reason: 'a duration written into recorded data or an expected event; nothing waits on it',
  },
  {
    file: 'integration/claude-code-setup.test.ts',
    literal: 'timeout: 2_592_000_000',
    reason:
      "what the user's entry says to the agent, 30 days, read back as written; nothing waits on it",
  },
  {
    file: 'contract/mcp-calls.test.ts',
    literal: 'CHANNEL_PROGRESS_MS = 15_000',
    reason: 'the interval of the progress ticks the test plays, not a wait',
  },
  {
    file: 'contract/permission-replies.test.ts',
    literal: 'SHORT_HOOK_TIMEOUT = 2',
    reason:
      'a hook timeout given to the agent so that it lapses, short on purpose: the test waits for the lapse under its own bound',
  },
  {
    file: 'integration/app-lock.test.ts',
    literal: 'waitMs: 300',
    reason: 'a wait given to the lock so that it lapses, short on purpose',
  },
  {
    file: 'integration/app-lock.test.ts',
    literal: 'waitMs: 100',
    reason: 'a wait given to the lock so that it lapses, short on purpose',
  },
  {
    file: 'integration/fake-agent.test.ts',
    literal: 'timeout: 3_600_000',
    reason: 'a timeout given to the fake agent that means never: the test ends the wait itself',
  },
  {
    file: 'integration/session-host.test.ts',
    literal: 'pause(50)',
    reason:
      'a pause longer than the grain of the file system’s clock, so that a change shows: nothing is waited for',
  },
  {
    file: 'live/hosted-loop.ts',
    literal: 'runMs: 900_000',
    reason:
      'the limit past which the run on the real model is ended, a budget: the test’s own time outlasts it',
  },
  {
    file: 'live/hosted-loop.ts',
    literal: 'REAL_SPAN_MS = 60_000',
    reason:
      'how long each judgement gives the real model, part of what is judged: a slower machine does not change it',
  },
  {
    file: 'live/hosted-loop.ts',
    literal: 'terminalEndsAfterMs: 1_080_000',
    reason:
      'when the terminal ends an agent left on the real model, whatever became of the test: nothing waits on it',
  },
  {
    file: 'live/hosted-loop.ts',
    literal: 'quietMs: 20_000',
    reason:
      'how long the real model is watched for a call it is not to make, part of what is judged',
  },
  {
    file: 'live/hosted-loop.ts',
    literal: 'WATCH_EVERY_MS = 100',
    reason: 'how often a run looks at what it has come to: an interval, not a bound',
  },
  {
    file: 'support/agent-session.ts',
    literal: 'pauseMs: 5',
    reason: 'typing pacing: an interval between two writes, not a bound',
  },
  {
    file: 'support/channel-agent.ts',
    literal: 'THIRTY_DAYS_MS = 2_592_000_000',
    reason: 'a time given to the thing under test that means never',
  },
  {
    file: 'support/channel-client.ts',
    literal: 'PROGRESS_INTERVAL_MS = 20',
    reason: 'the interval of the progress ticks the test plays, not a wait',
  },
  {
    file: 'support/channel-sessions.ts',
    literal: 'WORLD_PROGRESS_INTERVAL_MS = 15_000',
    reason: 'the interval of the progress ticks the test plays, not a wait',
  },
  {
    file: 'support/driver-defaults.ts',
    literal: 'boundMs: 1_000',
    reason: 'the bound of a stub driver, advanced under a fake clock: never waited in real time',
  },
  {
    file: 'support/elicit-server.mjs',
    literal: 'GIVE_UP_POLL_MS = 50',
    reason: 'how often a server looks for a file: an interval, not a bound',
  },
  {
    file: 'support/fake-agent/main.ts',
    literal: 'RELEASE_CHECK_MS = 10',
    reason: 'how often the fake agent looks whether it was released: an interval, not a bound',
  },
  {
    file: 'support/hooks/hook-receiver.ts',
    literal: 'HOOK_TIMEOUT = 300',
    reason:
      'the hook timeout given to the agent, long so that it never lapses unless a test gives its event another',
  },
  {
    file: 'support/sessions-doubles.ts',
    literal: 'TYPING_PATIENCE_MS = 3000',
    reason: 'the bound of a stub driver, advanced under a fake clock: never waited in real time',
  },
];

/** The files the guard reads under `test/`, relative to it. */
function scannedFiles(testRoot: string): string[] {
  const files: string[] = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(join(testRoot, folder), { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:ts|mjs)$/u.test(entry.name)) files.push(path.split(sep).join('/'));
    }
  };
  for (const folder of SCANNED_FOLDERS) {
    try {
      visit(folder);
    } catch {
      // A folder the tree does not have has nothing to scan.
    }
  }
  return files.filter((file) => file !== TABLE).sort();
}

const collapse = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** A number written as a literal other than 0. */
function isBoundNumber(node: Node | undefined): boolean {
  return (
    node !== undefined && isNumericLiteral(node) && Number(node.text.replaceAll('_', '')) !== 0
  );
}

/** The text of a name that is an identifier or a string. */
function nameOf(node: Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  return isIdentifier(node) || isStringLiteral(node) ? node.text : undefined;
}

/** The first name of a chain of calls and property reads: `it` of `it.skip.each(table)`. */
function rootOf(node: Node): string | undefined {
  if (isIdentifier(node)) return node.text;
  if (isPropertyAccessExpression(node) || isCallExpression(node)) return rootOf(node.expression);
  return undefined;
}

/** The name a call is made by: `eventually` of `agent.eventually(...)`. */
function calleeOf(node: Node): string | undefined {
  if (isIdentifier(node)) return node.text;
  if (isPropertyAccessExpression(node)) return nameOf(node.name);
  return undefined;
}

/** Every literal bound in a parsed file. */
function findIn(file: string, source: SourceFile): BoundFinding[] {
  const found: BoundFinding[] = [];
  const add = (node: Node, literal: string, name?: string): void => {
    found.push({
      file,
      line: lineAt(source.text, node.getStart()),
      literal: collapse(literal),
      ...(name === undefined ? {} : { name }),
    });
  };
  const visit = (node: Node): void => {
    if (
      (isVariableDeclaration(node) ||
        isParameterDeclaration(node) ||
        isPropertyDeclaration(node) ||
        isBindingElement(node)) &&
      isBoundNumber(node.initializer)
    ) {
      const name = nameOf(node.name);
      if (name !== undefined && namesATime(name)) {
        add(node, node.getText(), name);
      }
    } else if (isPropertyAssignment(node) && isBoundNumber(node.initializer)) {
      const name = nameOf(node.name);
      if (name !== undefined && namesATime(name)) {
        add(node, node.getText(), name);
      }
    } else if (isCallExpression(node)) {
      const callee = calleeOf(node.expression);
      const root = rootOf(node.expression);
      const last = node.arguments.at(-1);
      const waits =
        (callee !== undefined && WAITING_CALLS.has(callee)) ||
        (root !== undefined && RUNNER_CALLS.has(root));
      if (waits && isBoundNumber(last)) add(node, node.getText());
    } else if (
      isStringLiteral(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isTemplateHead(node) ||
      isTemplateMiddle(node) ||
      isTemplateTail(node)
    ) {
      const curl = /\bcurl\b[^\n]*?\s(-m|--max-time)\s+(\d+)(?![\w$])/u.exec(node.text);
      if (curl !== null) add(node, `${curl[1]} ${curl[2]}`);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/**
 * Finds every literal bound in the suites' code that is not allowed, every
 * allowed entry that matches nothing, and every entry with no reason.
 *
 * @param testRoot - The `test/` folder.
 * @param allowed - What is allowed.
 * @returns What is wrong, in file order; empty when the code is as the list says.
 */
export function findBoundViolations(
  testRoot: string,
  allowed: readonly AllowedLiteral[] = ALLOWED_LITERALS,
): BoundViolation[] {
  const files = scannedFiles(testRoot);
  const parsed = readParsed(
    files.map((file) => join(testRoot, file)),
    (path, source) => findIn(relative(testRoot, path).split(sep).join('/'), source),
  );
  const findings = [...parsed.values()].flat();
  const used = new Set<AllowedLiteral>();
  const unlisted = findings.filter((finding) => {
    const entries = allowed.filter(
      (entry) =>
        (entry.kind !== undefined && entry.kind === finding.name) ||
        (entry.kind === undefined &&
          entry.file === finding.file &&
          entry.literal === collapse(finding.literal)),
    );
    for (const entry of entries) used.add(entry);
    return entries.length === 0;
  });
  const place = (entry: AllowedLiteral) => ({
    file: entry.file ?? '(a kind)',
    line: 0,
    literal: entry.literal ?? entry.kind ?? '',
  });
  return [
    ...unlisted.map(({ file, line, literal }) => ({
      file,
      line,
      literal,
      problem: 'unlisted' as const,
    })),
    ...allowed
      .filter((entry) => !used.has(entry))
      .map((entry) => ({ ...place(entry), problem: 'stale' as const })),
    ...allowed
      .filter((entry) => entry.reason.trim() === '')
      .map((entry) => ({ ...place(entry), problem: 'no reason' as const })),
  ];
}
