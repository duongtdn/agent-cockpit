import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';

/**
 * The machine a run of the contract suite ran on, as its results record it:
 * a release states the platforms and the tmux versions its contract tests
 * ran on, and reads them here.
 */
export interface MachineFacts {
  /** Node's name for the platform: `linux`. */
  readonly platform: string;
  /** The system, as its `/etc/os-release` names it, such as `Ubuntu 22.04.5 LTS`; `unknown` without one. */
  readonly os: string;
  /** The kernel's release; in a container, its host's. */
  readonly kernel: string;
  /** Node's name for the architecture: `x64`, `arm64`. */
  readonly arch: string;
  /** The tmux of the `PATH`, the one the suite runs, as `tmux -V` names it: `3.2a`; `none` without one. */
  readonly tmux: string;
}

/** What the facts are read from: the machine's own words, before they are read. */
export interface MachineSources {
  readonly platform: string;
  readonly arch: string;
  readonly kernel: string;
  /** `/etc/os-release`'s text, or nothing where there is none. */
  readonly osRelease: string | undefined;
  /** What `tmux -V` printed, or nothing where it could not run. */
  readonly tmuxPrinted: string | undefined;
}

function osReleaseField(text: string, name: string): string | undefined {
  const line = text.split('\n').find((candidate) => candidate.startsWith(`${name}=`));
  if (line === undefined) return undefined;
  const value = line.slice(name.length + 1).trim();
  return value.replace(/^"(.*)"$/u, '$1') || undefined;
}

/**
 * Names the system from `/etc/os-release`: its `PRETTY_NAME`, else its
 * `NAME` and `VERSION_ID`.
 *
 * @param text - The file's text, or nothing where there is none.
 * @returns The name, or `unknown`.
 */
export function osNameOf(text: string | undefined): string {
  if (text === undefined) return 'unknown';
  const pretty = osReleaseField(text, 'PRETTY_NAME');
  if (pretty !== undefined) return pretty;
  const name = osReleaseField(text, 'NAME');
  if (name === undefined) return 'unknown';
  const version = osReleaseField(text, 'VERSION_ID');
  return version === undefined ? name : `${name} ${version}`;
}

/**
 * Reads tmux's version from what `tmux -V` printed (`tmux 3.2a`).
 *
 * @param printed - Its output, or nothing where it could not run.
 * @returns The version as tmux names it, or `none`.
 */
export function tmuxVersionOf(printed: string | undefined): string {
  const version = (printed ?? '').trim().replace(/^tmux /u, '');
  return version === '' ? 'none' : version;
}

/**
 * Gathers the facts of a machine from its own words.
 *
 * @param sources - What the machine said.
 * @returns The facts.
 */
export function machineFacts(sources: MachineSources): MachineFacts {
  return {
    platform: sources.platform,
    os: osNameOf(sources.osRelease),
    kernel: sources.kernel,
    arch: sources.arch,
    tmux: tmuxVersionOf(sources.tmuxPrinted),
  };
}

function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The machine this process runs on. */
export function thisMachine(): MachineFacts {
  const tmux = spawnSync('tmux', ['-V'], { encoding: 'utf8' });
  return machineFacts({
    platform: platform(),
    arch: arch(),
    kernel: release(),
    osRelease: readIfThere('/etc/os-release'),
    tmuxPrinted: tmux.status === 0 ? tmux.stdout : undefined,
  });
}
