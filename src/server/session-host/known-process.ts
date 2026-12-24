import { readFileSync } from 'node:fs';

/** A session's process, known apart from a later one the system gives the same id. */
export interface KnownProcess {
  /** Its process id. */
  readonly pid: number;
  /** When it started, in the system's own count; none where the system does not tell. */
  readonly startTime?: string;
}

/**
 * What the system's process table says of an id: no process of it runs; one
 * does, started then; or nothing, the table being unreadable (another system
 * than Linux, or one short of memory or of files).
 */
type TableEntry = 'none' | 'untold' | { readonly startTime: string };

/** Where the start time stands after the command's name, the state being the first field. */
const START_TIME_FIELD = 19;

function tableEntry(pid: number): TableEntry {
  if (process.platform !== 'linux') return 'untold';
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === 'ENOENT' || code === 'ESRCH' ? 'none' : 'untold';
  }
  // The fields follow the command's name, in parentheses that may hold anything.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const [state] = fields;
  const startTime = fields[START_TIME_FIELD];
  // A zombie has ended: tmux may reap it late, and a container's first process never.
  if (state === 'Z' || state === 'X') return 'none';
  return startTime === undefined ? 'untold' : { startTime };
}

/** Whether a signal could be sent to a process of the id. */
function takesSignals(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Knows the process that has an id now.
 *
 * @param pid - The process id.
 * @returns The process; `undefined` when none runs.
 */
export function knownProcess(pid: number): KnownProcess | undefined {
  const entry = tableEntry(pid);
  if (entry === 'none') return undefined;
  if (entry === 'untold') return takesSignals(pid) ? { pid } : undefined;
  return { pid, startTime: entry.startTime };
}

/**
 * Tells whether a process known earlier still runs: a zombie does not, nor
 * does one whose id another process has since.
 *
 * @param known - The process, from {@link knownProcess}.
 */
export function stillRuns(known: KnownProcess): boolean {
  const now = knownProcess(known.pid);
  if (now === undefined) return false;
  return (
    now.startTime === undefined ||
    known.startTime === undefined ||
    now.startTime === known.startTime
  );
}
