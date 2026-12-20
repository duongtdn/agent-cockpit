import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCorpus, corpus, MANIFEST, SCREENS, versionOf } from '../support/screen-corpus.ts';
import {
  RECORD_INTO_VARIABLE,
  RECORDING_VARIABLE,
  recordScreen,
  registerFamily,
} from '../support/screen-recording.ts';
import setupRecording from '../support/screen-recording-global.ts';

vi.mock('../support/real-agent/binary.ts', async (original) => ({
  ...(await original<typeof import('../support/real-agent/binary.ts')>()),
  pinnedAgentVersion: () => '9.9.9',
}));

const VERSION = /^\d+\.\d+\.\d+\S*$/;

const saved = () =>
  readdirSync(SCREENS)
    .filter((file) => file.endsWith('.txt'))
    .sort();

describe('the corpus of saved screens, each with the version of the agent that drew it', () => {
  it('holds every saved screen, each with a version', () => {
    const screens = corpus();

    expect(screens.map(({ name }) => `${name}.txt`)).toEqual(saved());
    for (const { name, version, text } of screens) {
      expect(version, name).toMatch(VERSION);
      expect(text, name).toBe(readFileSync(join(SCREENS, `${name}.txt`), 'utf8'));
    }
  });

  it('refuses a screen that belongs to no family, naming the file', () => {
    expect(() => buildCorpus({ 'x-trust-0.txt': '…' }, { s1: '2.1.332' })).toThrow(/x-trust-0/);
  });

  it('refuses a family that has no file, naming the family', () => {
    expect(() => buildCorpus({ 's1-a-0.txt': '…' }, { s1: '2.1.332', s2: '2.1.332' })).toThrow(
      /s2/,
    );
  });

  it('gives a screen the longest family its name starts with, followed by a dash', () => {
    const manifest = {
      s1: '2.1.332',
      s10: '2.1.346',
      s11: '2.1.353',
      'v2.1.360': '2.1.360',
      'v2.1.360-beta.1': '2.1.360-beta.1',
    };
    const files = Object.fromEntries(
      [
        's1-a-0',
        's10-compact-0',
        's11-trust-0',
        'v2.1.360-trust-folder-0',
        'v2.1.360-beta.1-trust-folder-0',
      ].map((name) => [`${name}.txt`, name]),
    );

    expect(
      Object.fromEntries(buildCorpus(files, manifest).map(({ name, version }) => [name, version])),
    ).toEqual({
      's1-a-0': '2.1.332',
      's10-compact-0': '2.1.346',
      's11-trust-0': '2.1.353',
      'v2.1.360-trust-folder-0': '2.1.360',
      'v2.1.360-beta.1-trust-folder-0': '2.1.360-beta.1',
    });
    expect(() => buildCorpus({ 's1x-a-0.txt': '…', 's1-a-0.txt': '…' }, { s1: '2.1.332' })).toThrow(
      /s1x-a-0/,
    );
  });

  it('keeps in the manifest only versions of the agent', () => {
    const manifest: unknown = JSON.parse(readFileSync(MANIFEST, 'utf8'));

    expect(manifest).toEqual(expect.any(Object));
    expect(Array.isArray(manifest)).toBe(false);
    for (const [family, version] of Object.entries(manifest as Record<string, unknown>)) {
      expect(version, family).toEqual(expect.stringMatching(VERSION));
    }
  });

  it("gives a screen that shows the agent's banner the version of its family", () => {
    const withBanner = corpus().flatMap(({ name, version, text }) => {
      const shown = /Claude Code v(\d+\.\d+\.\d+\S*)/.exec(text)?.[1];
      return shown === undefined ? [] : [{ name, version, shown }];
    });

    expect(withBanner.length).toBeGreaterThan(0);
    expect(withBanner.filter(({ version, shown }) => version !== shown)).toEqual([]);
  });

  it('attaches the screens of the families without a banner to the version they were recorded on', () => {
    expect(versionOf('s11-trust-0')).toBe('2.1.353');
    expect(versionOf('s9-trust-0')).toBe('2.1.341');
    expect(versionOf('s10-compact-interrupted-instructions')).toBe('2.1.346');
    expect(versionOf('s1-trust-0')).toBe('2.1.332');
    expect(() => versionOf('nope-0')).toThrow(/nope-0/);
  });
});

describe('the corpus of another folder', () => {
  const folders: string[] = [];
  const folder = () => {
    const made = mkdtempSync(join(tmpdir(), 'corpus-'));
    folders.push(made);
    return made;
  };

  afterEach(() => {
    for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it('reads that folder’s manifest, not the saved screens’', () => {
    const into = folder();
    writeFileSync(join(into, 'a1-first.txt'), 'one');
    writeFileSync(join(into, 'b2-second.txt'), 'two');
    writeFileSync(join(into, 'versions.json'), '{"a1":"2.1.360","b2":"2.1.361"}');

    expect(corpus(into)).toEqual([
      { name: 'a1-first', version: '2.1.360', text: 'one' },
      { name: 'b2-second', version: '2.1.361', text: 'two' },
    ]);
  });

  it('refuses a folder with no manifest, naming the folder', () => {
    const into = folder();
    writeFileSync(join(into, 'a1-first.txt'), 'one');

    expect(() => corpus(into)).toThrow(into);
  });
});

describe('joining a family of a new version to the manifest', () => {
  const MANIFEST_TEXT = '{\n  "s1": "2.1.332"\n}\n';

  it('adds the family last, the keys in their order, indented by two, with a final newline', () => {
    const unsorted = '{\n  "s9": "2.1.341",\n  "s1": "2.1.332"\n}\n';

    expect(registerFamily(unsorted, 'v2.1.360', '2.1.360')).toBe(
      '{\n  "s9": "2.1.341",\n  "s1": "2.1.332",\n  "v2.1.360": "2.1.360"\n}\n',
    );
  });

  it('leaves the text as it was for the same family and version', () => {
    const once = registerFamily(MANIFEST_TEXT, 'v2.1.360', '2.1.360');

    expect(registerFamily(once, 'v2.1.360', '2.1.360')).toBe(once);
  });

  it.each([
    ['not JSON', 'nope'],
    ['an array', '["s1"]'],
    ['an object of other than strings', '{"s1": 2}'],
  ])('refuses a manifest that is %s, naming the family', (_what, text) => {
    expect(() => registerFamily(text, 'v2.1.360', '2.1.360')).toThrow(/v2\.1\.360/);
  });

  it.each(['', '2.1', 'v2.1.353', '2.1.353 x'])(
    'refuses %j for a version, naming the family',
    (version) => {
      expect(() => registerFamily(MANIFEST_TEXT, 'v2.1.360', version)).toThrow(/v2\.1\.360/);
    },
  );

  it('refuses a family that is there already with another version', () => {
    expect(() => registerFamily('{"v2.1.360":"2.1.360"}', 'v2.1.360', '2.1.361')).toThrow(
      /v2\.1\.360/,
    );
  });

  it('takes a version with a prerelease suffix', () => {
    expect(registerFamily('{}', 'v2.1.360-beta.1', '2.1.360-beta.1')).toContain(
      '"v2.1.360-beta.1": "2.1.360-beta.1"',
    );
  });
});

describe('recording a start-up dialog screen into the corpus', () => {
  const folders: string[] = [];
  const folder = () => {
    const made = mkdtempSync(join(tmpdir(), 'screens-'));
    folders.push(made);
    return made;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it.each([undefined, '0', 'true'])('writes nothing unless the variable is 1: %j', (value) => {
    vi.stubEnv(RECORDING_VARIABLE, value);
    const into = folder();

    recordScreen('trust-folder-0', 'a screen', { folder: into, version: '2.1.360' });

    expect(readdirSync(into)).toEqual([]);
  });

  it('writes v<version>-<case>.txt with the screen exactly as given when the variable is 1', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    const into = folder();
    const text = ' ❯ No, exit  \n   Yes, I trust this folder';

    recordScreen('trust-folder-0', text, { folder: into, version: '2.1.360' });

    const file = join(into, 'v2.1.360-trust-folder-0.txt');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('writes into the folder RECORD_INTO names, the corpus left as it is', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    const into = folder();
    vi.stubEnv(RECORD_INTO_VARIABLE, into);
    const before = readdirSync(SCREENS);

    recordScreen('trust-folder-0', 'a screen', { version: '2.1.360' });

    expect(readdirSync(into)).toEqual(['v2.1.360-trust-folder-0.txt']);
    expect(readdirSync(SCREENS)).toEqual(before);
  });

  it('writes nothing for RECORD_INTO alone, when the run does not record', () => {
    const into = folder();
    vi.stubEnv(RECORD_INTO_VARIABLE, into);

    recordScreen('trust-folder-0', 'a screen', { version: '2.1.360' });

    expect(readdirSync(into)).toEqual([]);
  });

  it('keeps no manifest in the folder RECORD_INTO names: the global setup leaves the corpus manifest as it is', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    vi.stubEnv(RECORD_INTO_VARIABLE, folder());
    const before = readFileSync(MANIFEST, 'utf8');

    try {
      setupRecording();
      expect(readFileSync(MANIFEST, 'utf8')).toBe(before);
    } finally {
      writeFileSync(MANIFEST, before);
    }
  });
});
