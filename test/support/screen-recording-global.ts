import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pinnedAgentVersion } from './real-agent/binary.ts';
import { MANIFEST } from './screen-corpus.ts';
import { isRecording, isRecordingElsewhere, registerFamily } from './screen-recording.ts';

/** The repository's formatter. */
const BIOME = new URL('../../node_modules/.bin/biome', import.meta.url).pathname;

/**
 * Joins the pinned agent's version to the manifest of the saved screens
 * before a recording run (`RECORD_SCREENS=1`), once, in vitest's main
 * process, so that the workers writing screens race for nothing. Does
 * nothing when `RECORD_INTO` sends the recordings elsewhere: no manifest
 * is kept there.
 */
export default function setup(): void {
  if (!isRecording() || isRecordingElsewhere()) return;
  const version = pinnedAgentVersion();
  const before = readFileSync(MANIFEST, 'utf8');
  const after = registerFamily(before, `v${version}`, version);
  if (after === before) return;
  writeFileSync(MANIFEST, after);
  // Formatted as the repository's other files are, so that the lint passes on what was recorded.
  execFileSync(BIOME, ['format', '--write', MANIFEST], { stdio: 'ignore' });
}
