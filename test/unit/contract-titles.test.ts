import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { behaviorClauses } from '../contract/results.ts';

const folder = new URL('../contract/', import.meta.url);

/** The contract suite's test files, by name, with their text. */
const files = readdirSync(folder)
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => ({ name, text: readFileSync(new URL(name, folder), 'utf8') }));

/** Every string written in a file's text that begins as a behavior's title does. */
function titlesIn(text: string): string[] {
  return [...text.matchAll(/(['"`])(\d+ — (?:\\.|(?!\1)[^\\])*)\1/g)].map(([, , title]) =>
    String(title).replaceAll("\\'", "'").replaceAll('\\"', '"'),
  );
}

/** The rows of the behaviors table: 1 to 225, but those that have no test and those never given. */
const ROWS = Array.from({ length: 225 }, (_, index) => index + 1).filter(
  // 17 and 18: relied on by nothing; 100 to 102: never given.
  (row) => ![17, 18, 100, 101, 102].includes(row),
);

/** A test of a file given its title and the options written beside it: `it(title, { … }, …)`. */
const TEST_WITH_OPTIONS = /\bit\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*,\s*\{([^}]*)\}/g;

describe("the contract suite's titles", () => {
  it('give every row of the behaviors table a test, as a clause of its title', () => {
    const held = new Set(
      files.flatMap(({ text }) =>
        titlesIn(text).flatMap((title) => behaviorClauses(title).map(({ number }) => number)),
      ),
    );

    expect(ROWS.filter((row) => !held.has(row))).toEqual([]);
  });

  it('tag slow only the rows that wait on the agent’s own clock, each of them an agent row', () => {
    const slow = files.flatMap(({ name, text }) => {
      const fileIsAgents = /@module-tag agent\b/.test(text);
      const tagged = [...text.matchAll(TEST_WITH_OPTIONS)]
        .filter(([, , , options]) => String(options).includes("'slow'"))
        .map(([, , title, options]) => ({
          name,
          rows: behaviorClauses(String(title)).map(({ number }) => number),
          isAgents: fileIsAgents || String(options).includes("'agent'"),
        }));
      // A tag written where the reading above misses it would leave a row out unseen.
      expect(tagged.length, name).toBe(text.split("'slow'").length - 1);
      return tagged;
    });

    expect(slow.filter((test) => !test.isAgents)).toEqual([]);
    expect(slow.flatMap((test) => test.rows).sort((one, other) => one - other)).toEqual([
      34, 35, 36, 43,
    ]);
  });
});
