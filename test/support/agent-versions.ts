import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { corpus, SCREENS } from './screen-corpus.ts';
import { transcripts } from './transcript-corpus.ts';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** What `claude --version` printed on each version the repository holds a fixture of. */
export const VERSION_LINES: Readonly<Record<string, string>> = {
  '2.1.332': '2.1.332 (Claude Code)\n',
  '2.1.346': '2.1.346 (Claude Code)\n',
  '2.1.351': '2.1.351 (Claude Code)\n',
  '2.1.352': '2.1.352 (Claude Code)\n',
  '2.1.353': '2.1.353 (Claude Code)\n',
};

/** The `version` of a recorded JSON fixture of the agent's hooks or one-shot endings. */
function versionOfRecording(file: string): string {
  return (JSON.parse(readFileSync(`${FIXTURES}${file}`, 'utf8')) as { version: string }).version;
}

/**
 * Gives every version of the agent the repository holds a fixture of: those
 * of the saved screens, of the input box's screens and of the transcripts,
 * of the recorded hook payloads and one-shot endings, and of the version
 * lines. A version a reading claims to have seen is one of these.
 *
 * @returns The versions, each once, oldest first.
 */
export function knownVersions(): string[] {
  const versions = new Set<string>([
    ...corpus(SCREENS).map(({ version }) => version),
    ...corpus(`${FIXTURES}input-box/`).map(({ version }) => version),
    ...transcripts().map(({ version }) => version),
    versionOfRecording('hooks/claude-code.json'),
    versionOfRecording('one-shot/claude-code.json'),
    ...Object.keys(VERSION_LINES),
  ]);
  return [...versions].sort((a, b) => {
    const [x, y] = [a, b].map((version) => version.split('.').map(Number));
    return [0, 1, 2].reduce((order, at) => order || (x?.[at] ?? 0) - (y?.[at] ?? 0), 0);
  });
}
