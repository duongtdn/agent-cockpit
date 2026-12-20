import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** The package the pinned agent is installed from, as a development dependency. */
const AGENT_PACKAGE = '@anthropic-ai/claude-code';

/**
 * Finds the agent the repository pins: the binary of the installed package,
 * never a `claude` of the `PATH`, which is the person's own and of any version.
 *
 * @returns The binary's absolute path.
 */
export function pinnedAgentBinary(): string {
  const manifestPath = createRequire(import.meta.url).resolve(`${AGENT_PACKAGE}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin: { claude: string } };
  return join(dirname(manifestPath), manifest.bin.claude);
}

/**
 * Gives the first token of a text that is three numbers joined by dots (and
 * what clings to it, as a pre-release suffix), wherever it stands in it:
 * what the agent says around its version is not read.
 *
 * @returns The version, such as `2.1.332`; `undefined` when the text holds none.
 */
export function versionIn(printed: string): string | undefined {
  return /\d+\.\d+\.\d+\S*/u.exec(printed)?.[0];
}

/**
 * Asks the pinned agent its version (`--version`), which starts no session
 * and calls no one.
 *
 * @returns The version, such as `2.1.332`.
 * @throws Error when the binary does not run (its package's install script
 * was not allowed to) or prints no version.
 */
export function pinnedAgentVersion(): string {
  const printed = execFileSync(pinnedAgentBinary(), ['--version'], {
    encoding: 'utf8',
    // Nothing of the person's: not their configuration folder, not their keys.
    env: { PATH: '/usr/bin:/bin' },
  });
  const version = versionIn(printed);
  if (version === undefined) throw new Error(`The pinned agent printed no version: ${printed}`);
  return version;
}

/** The SDK published with each release of the agent, naming the release it goes with. */
const AGENT_SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';

/**
 * Gives the hook events the pinned agent has, as the Agent SDK published
 * with its release declares them (`HOOK_EVENTS`): from 2.1.341 the agent's
 * program holds its code as bytecode, where no list can be read. The SDK
 * is a development dependency at the version whose `claudeCodeVersion` is
 * the pinned agent's; it is read, never run.
 *
 * @returns The names, each once.
 * @throws Error when the SDK installed goes with another release of the
 * agent: both move together, in the commit that moves the pin.
 */
export async function pinnedAgentHookEvents(): Promise<string[]> {
  // Its exports name no `package.json`: it sits beside the entry.
  const entry = createRequire(import.meta.url).resolve(AGENT_SDK_PACKAGE);
  const manifestPath = join(dirname(entry), 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { claudeCodeVersion?: string };
  const agent = pinnedAgentVersion();
  if (manifest.claudeCodeVersion !== agent) {
    throw new Error(
      `The Agent SDK installed goes with Claude Code ${manifest.claudeCodeVersion}, not with the pinned ${agent}.`,
    );
  }
  const { HOOK_EVENTS } = await import(AGENT_SDK_PACKAGE);
  return [...new Set<string>(HOOK_EVENTS)];
}
