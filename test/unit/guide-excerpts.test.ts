import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The guide teaches some of its sections from an example: the channel from
 * `examples/house-design`, assignments and a hosted cockpit from
 * `examples/study-desk`, the one-shot call from
 * `examples/translate-and-access`. Each snippet of such
 * a section is an excerpt of an example's code, whose main path the
 * end-to-end tests run, so that the guide shows code that works.
 */

const repository = new URL('../../', import.meta.url);

/** Each section taught from an example: its example, and the files it has an excerpt of, at least. */
const TAUGHT: readonly {
  readonly section: string;
  readonly example: string;
  readonly excerpted: readonly string[];
}[] = [
  {
    section: 'The channel',
    example: 'house-design',
    // The declaration, the job, the rules, the server, the page.
    excerpted: ['channel.js', 'jobs.js', 'house-rules.js', 'server.js', 'page/'],
  },
  {
    section: 'Assignments',
    example: 'study-desk',
    // The declaration, the prompt that enters the loop, who may hand work and the follows, the routes, the store, the page.
    excerpted: [
      'channel.js',
      'jobs.js',
      'server.js',
      'handing.js',
      'work.js',
      'page/page.js',
      'page/desk.js',
      'page/line-view.js',
      'page/presence-view.js',
    ],
  },
  {
    section: "Hosted: your users' own agents",
    example: 'study-desk',
    // The cockpit, its mounts and the user's routes; who a cookie and a token are of; the page; the commands it shows.
    excerpted: ['server-hosted.js', 'accounts.js', 'page/hosted.js', 'page/connect-view.js'],
  },
  // The app's route that calls it.
  { section: 'The one-shot call', example: 'translate-and-access', excerpted: ['server.js'] },
];

/** The line that introduces an excerpt of an example, the file its one group. */
function excerptLine(example: string): RegExp {
  return new RegExp(
    `^From \\[examples/${example}/([^\\]]+)\\]\\(\\.\\./examples/${example}/\\1\\):$`,
  );
}

/** A line of an excerpt that stands for lines of the file left out. */
const LEFT_OUT = /^\s*(\/\/|<!--) …/;

function sectionOf(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`The guide has no section "${heading}".`);
  const end = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, end === -1 ? undefined : end);
}

interface Excerpt {
  readonly file: string;
  readonly lines: readonly string[];
}

/** The excerpts of a section: each fenced block right after a line naming its file. */
function excerptsOf(section: string, example: string): Excerpt[] {
  const lines = section.split('\n');
  const excerpts: Excerpt[] = [];
  const line = excerptLine(example);
  lines.forEach((text, index) => {
    const file = line.exec(text)?.[1];
    if (file === undefined) return;
    let open = index + 1;
    while (lines[open] === '') open++;
    if (!lines[open]?.startsWith('```')) throw new Error(`No code block after: ${text}`);
    const close = lines.findIndex((each, at) => at > open && each.startsWith('```'));
    excerpts.push({ file, lines: lines.slice(open + 1, close) });
  });
  return excerpts;
}

/** Lines with the indentation they all share removed, blank lines aside. */
function dedented(lines: readonly string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== '')
    .map((line) => line.length - line.trimStart().length);
  const common = Math.min(...indents);
  return lines.map((line) => (line.trim() === '' ? '' : line.slice(common)));
}

/** The excerpt's runs: its lines between the lines that stand for lines left out. */
function runsOf(lines: readonly string[]): string[][] {
  const runs: string[][] = [[]];
  for (const line of lines) {
    if (LEFT_OUT.test(line)) runs.push([]);
    else runs.at(-1)?.push(line);
  }
  return runs.filter((run) => run.some((line) => line.trim() !== '')).map(dedented);
}

/** Where a run appears in a file's lines, from a line on, its indentation aside; -1 when nowhere. */
function findRun(fileLines: readonly string[], run: readonly string[], from: number): number {
  for (let at = from; at + run.length <= fileLines.length; at++) {
    const slice = dedented(fileLines.slice(at, at + run.length));
    if (slice.every((line, index) => line === run[index])) return at + run.length;
  }
  return -1;
}

const guide = readFileSync(new URL('docs/guide.md', repository), 'utf8');

describe.each(TAUGHT)(
  'the guide’s section "$section"',
  ({ section: heading, example, excerpted }) => {
    const section = sectionOf(guide, heading);
    const excerpts = excerptsOf(section, example);
    const folder = `examples/${example}/`;

    it.each(excerpted)(`has an excerpt of ${folder}%s`, (file) => {
      const found = excerpts.some((excerpt) =>
        file.endsWith('/') ? excerpt.file.startsWith(file) : excerpt.file === file,
      );

      expect(found, `no excerpt of ${folder}${file} in "${heading}"`).toBe(true);
    });

    it('shows each excerpt as the example’s file holds it, its runs in order', () => {
      for (const excerpt of excerpts) {
        const fileLines = readFileSync(
          new URL(`${folder}${excerpt.file}`, repository),
          'utf8',
        ).split('\n');
        let from = 0;
        for (const run of runsOf(excerpt.lines)) {
          from = findRun(fileLines, run, from);
          expect(
            from,
            `${folder}${excerpt.file} does not hold, in order:\n${run.join('\n')}`,
          ).not.toBe(-1);
        }
      }
    });

    it('says none of its snippets is illustrative', () => {
      expect(section).not.toContain('illustrative');
    });
  },
);
