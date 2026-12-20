import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { compareScreens, compareTranscripts, readRecorded } from '../support/canary.ts';
import { corpus } from '../support/screen-corpus.ts';
import { transcripts } from '../support/transcript-corpus.ts';

/**
 * The nightly's canary: reads what a run recorded again (`CANARY_RECORDED`,
 * the folder `RECORD_INTO` named, on the agent's version `CANARY_VERSION`),
 * compares what the driver's reader concludes of each with what it concludes
 * of the corpus's, and writes the findings to `CANARY_OUT`. A difference is
 * not a failure here: the nightly's report tells it. It fails only when it
 * cannot read or write.
 */

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`The canary needs ${name}: see \`pnpm test:canary\` in CLAUDE.md`);
  }
  return value;
}

it('compares what the newest agent’s rows recorded with the corpus and writes the findings', () => {
  const recorded = required('CANARY_RECORDED');
  const version = required('CANARY_VERSION');
  const out = required('CANARY_OUT');

  const read = readRecorded(recorded, version);
  const screens = compareScreens(corpus(), read.screens, version);
  const conversations = compareTranscripts(transcripts(), read.transcripts, version);
  const findings = {
    version,
    compared: screens.compared + conversations.compared,
    comparedScreens: screens.compared,
    comparedTranscripts: conversations.compared,
    changed: [...screens.changed, ...conversations.changed],
    noReference: [...screens.noReference, ...conversations.noReference],
    notRecorded: [...screens.notRecorded, ...conversations.notRecorded],
    // The same list on both sides: told once.
    notCompared: screens.notCompared,
  };

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(findings, null, 2)}\n`);
  expect(existsSync(out)).toBe(true);
});
