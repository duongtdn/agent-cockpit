import type { DriverEvent, RecordEntry, RecordReading } from '../../src/server/driver.ts';

/**
 * Doubles of what a driver's `readRecord` resolves with: a conversation's
 * entries, each given after an `await`, as a reader of a file gives them.
 * A test can hold a reading before an entry (as a slow read) and append
 * entries while it is read (as an agent writing).
 */

/** A conversation's record as a double: its entries, a gate, and what was read. */
export interface RecordDouble {
  /** The entries, in file order; a test may push more. */
  readonly entries: RecordEntry[];
  /** A new reading of the entries, from the first. */
  reading(): RecordReading;
  /**
   * Holds every reading before its entry of this index (counted from 0)
   * until the function given back is called.
   */
  holdBefore(index: number): () => void;
  /** Appends entries, as the agent writes them: a reading under way reads them too. */
  append(...entries: RecordEntry[]): void;
  /** How many entries every reading so far has given, in total. */
  readonly given: number;
}

/**
 * Makes a record double of entries.
 *
 * @param entries - The entries, in file order.
 */
export function recordOf(entries: readonly RecordEntry[]): RecordDouble {
  const all = [...entries];
  const holds = new Map<number, Promise<void>>();
  let given = 0;
  return {
    entries: all,
    reading: () => ({
      async *[Symbol.asyncIterator]() {
        for (let index = 0; index < all.length; index += 1) {
          await Promise.resolve();
          await holds.get(index);
          given += 1;
          yield all[index] as RecordEntry;
        }
      },
    }),
    holdBefore(index) {
      let open = () => {};
      holds.set(
        index,
        new Promise<void>((resolve) => {
          open = resolve;
        }),
      );
      return () => {
        holds.delete(index);
        open();
      };
    },
    append: (...more) => void all.push(...more),
    get given() {
      return given;
    },
  };
}

/** A request of a conversation's record, as the history makes one. */
export interface RecordRequest {
  readonly key: string;
  readonly conversation: string;
  readonly task?: string;
}

/**
 * Makes a `readRecord` of the history over doubles: the records of a key's
 * conversations, a task's under `<conversation>:<task>`; none for any
 * other, as a record the agent does not keep. Every request is kept.
 *
 * @param records - The doubles, by conversation (or `<conversation>:<task>`).
 */
export function recordsOf(records: Readonly<Record<string, RecordDouble>>) {
  const requests: RecordRequest[] = [];
  let failure: Error | undefined;
  return {
    requests,
    /** Makes every later read reject with this error, as a file that cannot be read. */
    failWith(error: Error) {
      failure = error;
    },
    readRecord: async (request: RecordRequest): Promise<RecordReading | undefined> => {
      requests.push(request);
      await Promise.resolve();
      if (failure !== undefined) throw failure;
      const name =
        request.task === undefined
          ? request.conversation
          : `${request.conversation}:${request.task}`;
      return records[name]?.reading();
    },
  };
}

/** Lays facts out as entries, each a span of its size in bytes, from a first offset. */
export function entriesOf(
  from: number,
  ...each: readonly (readonly [readonly DriverEvent[], { size?: number; at?: string }?])[]
): RecordEntry[] {
  let offset = from;
  return each.map(([facts, { size = 100, at } = {}]) => {
    const entry: RecordEntry = {
      from: offset,
      to: offset + size,
      ...(at === undefined ? {} : { at }),
      facts,
    };
    offset += size;
    return entry;
  });
}
