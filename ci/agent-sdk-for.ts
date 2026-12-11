/**
 * Finds the Agent SDK published for a release of Claude Code: the version
 * whose `claudeCodeVersion` names it. The contract suite reads the agent's
 * hook events from that SDK, so the nightly run installs it beside the
 * newest release.
 *
 * Usage: `npm view '@anthropic-ai/claude-agent-sdk@*' version
 * claudeCodeVersion --json | node ci/agent-sdk-for.ts <claude-code version>`.
 * Prints the SDK's version, or nothing when none is published for it yet.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** One published version of the SDK, as `npm view … --json` gives it. */
export interface PublishedSdk {
  readonly version: string;
  readonly claudeCodeVersion?: string;
}

/**
 * Picks the SDK published for a release of Claude Code.
 *
 * @param published - npm's answer: a list, or one version alone as an object.
 * @param claudeCode - The release, such as `2.1.341`.
 * @returns The last version published that names the release; none when
 * no version does.
 */
export function agentSdkFor(
  published: readonly PublishedSdk[] | PublishedSdk,
  claudeCode: string,
): string | undefined {
  const versions = Array.isArray(published) ? published : [published as PublishedSdk];
  return versions.findLast((sdk) => sdk.claudeCodeVersion === claudeCode)?.version;
}

function main(): void {
  const [claudeCode] = process.argv.slice(2);
  if (claudeCode === undefined) throw new Error('Usage: node ci/agent-sdk-for.ts <version>');
  const published = JSON.parse(readFileSync(0, 'utf8')) as readonly PublishedSdk[] | PublishedSdk;
  process.stdout.write(agentSdkFor(published, claudeCode) ?? '');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
