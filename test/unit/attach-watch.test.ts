import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACH_INTERVAL_MS,
  type AttachWatch,
  createAttachWatch,
} from '../../src/server/sessions/attach-watch.ts';
import type { TimerHandle, Timers } from '../../src/server/sessions/idle-timeout.ts';

const KEY = 'explain-readme';

/** A count the test settles: the key it was of, and its resolve and reject. */
interface Count {
  readonly key: string;
  resolve(attached: number): void;
  reject(error: unknown): void;
}

let counts: Count[];
let attached: string[];
let watch: AttachWatch;

function build(timers?: Timers): AttachWatch {
  return createAttachWatch({
    count: (key) =>
      new Promise<number>((resolve, reject) => {
        counts.push({ key, resolve, reject });
      }),
    onAttached: (key) => void attached.push(key),
    intervalMs: ATTACH_INTERVAL_MS,
    ...(timers === undefined ? {} : { timers }),
  });
}

/** Settles the last count made, and lets what follows it run. */
async function settleLast(outcome: number | Error): Promise<void> {
  const count = counts.at(-1);
  if (count === undefined) throw new Error('No count was made.');
  if (outcome instanceof Error) count.reject(outcome);
  else count.resolve(outcome);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  counts = [];
  attached = [];
  watch = build();
});

afterEach(() => {
  watch.close();
  vi.useRealTimers();
});

describe('the attach watch', () => {
  it('counts every second', () => {
    expect(ATTACH_INTERVAL_MS).toBe(1000);
  });

  it('counts a watched key once per interval from the watch on, none at once', async () => {
    watch.watch(KEY);
    expect(counts).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS - 1);
    expect(counts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(counts).toHaveLength(1);

    await settleLast(0);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    expect(counts.map((count) => count.key)).toEqual([KEY, KEY]);
  });

  it('calls nothing on a count of none, and onAttached once on a count above none', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    await settleLast(0);
    expect(attached).toEqual([]);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    await settleLast(2);
    expect(attached).toEqual([KEY]);
  });

  it('makes one count of a key at a time: one still out when the interval passes is not doubled', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 3);

    expect(counts).toHaveLength(1);
  });

  it('decides nothing on a count that failed: the next tick counts again', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    await settleLast(new Error('tmux failed.'));
    expect(attached).toEqual([]);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    await settleLast(1);
    expect(attached).toEqual([KEY]);
  });

  it('starts no second timer for a key watched already', async () => {
    watch.watch(KEY);
    watch.watch(KEY);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);

    expect(counts).toHaveLength(1);
  });

  it('stops counting a key unwatched; a count out when it was unwatched calls nothing', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);

    watch.unwatch(KEY);
    await settleLast(1);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 3);

    expect(attached).toEqual([]);
    expect(counts).toHaveLength(1);
  });

  it('counts a watched key at once when checked now, the next tick a whole interval after', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS / 2);

    watch.checkNow(KEY);
    expect(counts).toHaveLength(1);
    await settleLast(0);

    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS - 1);
    expect(counts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(counts).toHaveLength(2);
  });

  it('counts nothing when an unwatched key is checked now', () => {
    watch.checkNow(KEY);

    expect(counts).toHaveLength(0);
  });

  it('watches two keys apart: one counted above none calls only its own', async () => {
    watch.watch(KEY);
    watch.watch('other');
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);

    const ofOther = counts.find((count) => count.key === 'other');
    const ofKey = counts.find((count) => count.key === KEY);
    ofOther?.resolve(1);
    ofKey?.resolve(0);
    await vi.advanceTimersByTimeAsync(0);

    expect(attached).toEqual(['other']);
  });

  it('stops every count once closed: none after, a watch after counts nothing, a count out calls nothing', async () => {
    watch.watch(KEY);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);

    watch.close();
    watch.watch('other');
    await settleLast(1);
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS * 3);

    expect(counts).toHaveLength(1);
    expect(attached).toEqual([]);
  });
});

describe("the attach watch's timers", () => {
  it('keep no process alive', () => {
    vi.useRealTimers();
    const handles: ReturnType<typeof setTimeout>[] = [];
    const real: Timers = {
      now: () => Date.now(),
      setTimeout: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handles.push(handle);
        return handle;
      },
      clearTimeout: (handle: TimerHandle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const watched = build(real);

    watched.watch(KEY);

    expect(handles.length).toBeGreaterThan(0);
    expect(handles.map((handle) => handle.hasRef())).toEqual(handles.map(() => false));
    watched.close();
  });
});
