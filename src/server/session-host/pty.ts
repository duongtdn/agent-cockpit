/**
 * What the session host uses of a pseudo-terminal: node-pty's, described by
 * the cockpit's own types, so that no declaration of the package names
 * node-pty and an app without it type-checks them.
 */
export interface Pty {
  /** The process id of the program the pty runs. */
  readonly pid: number;
  /** Hears what the program writes. */
  onData(listener: (data: string) => void): unknown;
  /** Hears the program's exit. */
  onExit(listener: () => void): unknown;
  /** Writes to the program, as typed keys. */
  write(data: string): void;
  /** Gives the terminal a new size, in cells. */
  resize(cols: number, rows: number): void;
  /** Hangs the terminal up. */
  kill(): void;
}

/** Starts a program in a new pty: node-pty's `spawn`. */
export type SpawnPty = (
  file: string,
  args: string[],
  options: {
    readonly name: string;
    readonly cols: number;
    readonly rows: number;
    readonly env: NodeJS.ProcessEnv;
  },
) => Pty;

/**
 * Loads node-pty, an optional peer the app declares only when it mounts a
 * terminal. This is the one place that names it: nothing else of the
 * package loads it, so an app without it installs and starts the cockpit.
 *
 * @returns node-pty's `spawn`.
 * @throws Whatever the load rejects with, untouched: node-pty is not
 * installed, or its native build is missing.
 */
export async function loadPty(): Promise<SpawnPty> {
  const { spawn } = await import('node-pty');
  return spawn;
}
