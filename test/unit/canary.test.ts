import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareScreens,
  compareTranscripts,
  NOT_COMPARED,
  readRecorded,
} from '../support/canary.ts';

/**
 * The canary compares what the driver's reader concludes of a recorded
 * screen or transcript with what it concludes of the corpus's, never their
 * characters. A reader here is a stand-in: the first word of a screen.
 */

const word = (text: string) => text.split(' ')[0];
const screen = (version: string, name: string, text: string) => ({
  name: `v${version}-${name}`,
  version,
  text,
});

describe('comparing recorded screens with the corpus', () => {
  it('finds no change when a recorded screen is read as its reference is', () => {
    const result = compareScreens(
      [screen('2.1.346', 'box', 'free a')],
      [{ case: 'box', text: 'free a' }],
      '2.1.346',
      word,
    );

    expect(result).toEqual({
      compared: 1,
      changed: [],
      noReference: [],
      notRecorded: [],
      notCompared: NOT_COMPARED,
    });
  });

  it('finds no change when the characters changed and the reading did not', () => {
    const result = compareScreens(
      [screen('2.1.346', 'box', 'free a')],
      [{ case: 'box', text: 'free quite another text' }],
      '2.1.353',
      word,
    );

    expect(result.changed).toEqual([]);
    expect(result.compared).toBe(1);
  });

  it('finds one change, with both readings, both versions and both texts, when the reading differs', () => {
    const result = compareScreens(
      [screen('2.1.346', 'box', 'free a')],
      [{ case: 'box', text: 'dialog b' }],
      '2.1.353',
      word,
    );

    expect(result.changed).toEqual([
      {
        kind: 'screen',
        case: 'box',
        was: 'free',
        is: 'dialog',
        oldVersion: '2.1.346',
        newVersion: '2.1.353',
        oldText: 'free a',
        newText: 'dialog b',
      },
    ]);
  });

  it('takes as reference the greatest version at or below the recorded one', () => {
    const saved = [
      screen('2.1.346', 'box', 'old a'),
      screen('2.1.352', 'box', 'mid a'),
      screen('2.1.353', 'box', 'new a'),
    ];

    const result = compareScreens(saved, [{ case: 'box', text: 'x' }], '2.1.352', word);
    const above = compareScreens(saved, [{ case: 'box', text: 'x' }], '2.1.351', word);

    expect(result.changed.map(({ oldVersion }) => oldVersion)).toEqual(['2.1.352']);
    expect(above.changed.map(({ oldVersion }) => oldVersion)).toEqual(['2.1.346']);
  });

  it('takes the reference between 2.1.346 and 2.1.352 for a run on 2.1.353', () => {
    const saved = [screen('2.1.346', 'box', 'a'), screen('2.1.352', 'box', 'b')];

    const result = compareScreens(saved, [{ case: 'box', text: 'x' }], '2.1.353', word);

    expect(result.changed[0]?.oldVersion).toBe('2.1.352');
  });

  it('orders versions by their numbers: 2.1.9 is below 2.1.10', () => {
    const saved = [screen('2.1.10', 'box', 'ten'), screen('2.1.9', 'box', 'nine')];

    const result = compareScreens(saved, [{ case: 'box', text: 'x' }], '2.2.0', word);

    expect(result.changed[0]?.oldVersion).toBe('2.1.10');
  });

  it('lists a recorded case with no reference apart, as no change', () => {
    const result = compareScreens(
      [screen('2.1.353', 'box', 'a')],
      [{ case: 'box', text: 'b' }],
      '2.1.346',
      word,
    );

    expect(result).toEqual({
      compared: 0,
      changed: [],
      noReference: ['box'],
      notRecorded: [],
      notCompared: NOT_COMPARED,
    });
  });

  it('lists a reference the run did not record', () => {
    const result = compareScreens(
      [screen('2.1.346', 'box', 'a'), screen('2.1.346', 'panel', 'a')],
      [{ case: 'box', text: 'a' }],
      '2.1.353',
      word,
    );

    expect(result.notRecorded).toEqual(['panel']);
    expect(result.changed).toEqual([]);
  });

  it('never takes a family without a version in its name for a reference', () => {
    const result = compareScreens(
      [{ name: 's11-trust-0', version: '2.1.353', text: 'a' }],
      [{ case: 'trust-0', text: 'b' }],
      '2.1.353',
      word,
    );

    expect(result).toEqual({
      compared: 0,
      changed: [],
      noReference: ['trust-0'],
      notRecorded: [],
      notCompared: NOT_COMPARED,
    });
  });
});

describe('comparing recorded transcripts with the corpus', () => {
  const counts = (entries: readonly Record<string, unknown>[]) => ({ entries: entries.length });
  const transcript = (version: string, name: string, size: number) => ({
    name: `v${version}-${name}`,
    version,
    entries: Array.from({ length: size }, () => ({ type: 'user' })),
  });

  it('finds a change with both readings and no text when the counts differ', () => {
    const result = compareTranscripts(
      [transcript('2.1.346', 'turns', 2)],
      [{ case: 'turns', entries: [{ type: 'user', text: 'new' }] }],
      '2.1.353',
      counts,
    );

    expect(result.changed).toEqual([
      {
        kind: 'transcript',
        case: 'turns',
        was: { entries: 2 },
        is: { entries: 1 },
        oldVersion: '2.1.346',
        newVersion: '2.1.353',
      },
    ]);
  });

  it('finds no change when only the entries’ text differs', () => {
    const result = compareTranscripts(
      [transcript('2.1.346', 'turns', 1)],
      [{ case: 'turns', entries: [{ type: 'user', text: 'other words' }] }],
      '2.1.353',
      counts,
    );

    expect(result.changed).toEqual([]);
  });
});

describe('the cases left out of the comparison', () => {
  const left = [{ case: 'panel', reason: 'its row records another scenario' }];

  it('reports a left-out case with its reason, read differently or not recorded, and counts it nowhere else', () => {
    const saved = [screen('2.1.346', 'panel', 'free a'), screen('2.1.346', 'box', 'free a')];

    const differently = compareScreens(
      saved,
      [{ case: 'panel', text: 'dialog' }],
      '2.1.346',
      word,
      left,
    );
    const absent = compareScreens(saved, [{ case: 'box', text: 'free' }], '2.1.346', word, left);

    expect(differently).toEqual({
      compared: 0,
      changed: [],
      noReference: [],
      notRecorded: ['box'],
      notCompared: left,
    });
    expect(absent).toEqual({
      compared: 1,
      changed: [],
      noReference: [],
      notRecorded: [],
      notCompared: left,
    });
  });

  it('leaves a transcript out the same way, with its reason', () => {
    const counts = (entries: readonly unknown[]) => entries.length;
    const result = compareTranscripts(
      [{ name: 'v2.1.346-panel', version: '2.1.346', entries: [{}, {}] }],
      [{ case: 'panel', entries: [{}] }],
      '2.1.346',
      counts,
      left,
    );

    expect(result.changed).toEqual([]);
    expect(result.compared).toBe(0);
    expect(result.notCompared).toEqual(left);
  });

  it('holds each of its cases to a reason', () => {
    expect(NOT_COMPARED.length).toBeGreaterThan(0);
    expect(NOT_COMPARED.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });
});

describe('reading what a run recorded', () => {
  const folders: string[] = [];
  const folder = () => {
    const made = mkdtempSync(join(tmpdir(), 'canary-'));
    folders.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it('reads the screens and the transcripts of the version, by case, and leaves another version’s alone', () => {
    const into = folder();
    writeFileSync(join(into, 'v2.1.353-box-0.txt'), 'a screen');
    writeFileSync(join(into, 'v2.1.353-turns.jsonl'), '{"type":"user"}\n{"type":"system"}\n');
    writeFileSync(join(into, 'v2.1.346-stray-0.txt'), 'another version');

    const read = readRecorded(into, '2.1.353');

    expect(read.screens).toEqual([{ case: 'box-0', text: 'a screen' }]);
    expect(read.transcripts).toEqual([
      { case: 'turns', entries: [{ type: 'user' }, { type: 'system' }] },
    ]);
  });

  it('throws naming the folder when it holds no recording of the version', () => {
    const into = folder();
    writeFileSync(join(into, 'v2.1.346-stray-0.txt'), 'another version');

    expect(() => readRecorded(into, '2.1.353')).toThrow(into);
  });

  it('throws naming the folder when it does not exist', () => {
    const missing = join(folder(), 'nothing-here');
    mkdirSync(join(missing, '..'), { recursive: true });

    expect(() => readRecorded(missing, '2.1.353')).toThrow(missing);
  });
});
