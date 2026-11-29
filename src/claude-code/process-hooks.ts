/**
 * Which of Claude Code's hooks tell its process started or ended: what
 * every session's reader forgets of the process before.
 *
 * @packageDocumentation
 */

/**
 * How a session came to take input that is the start of a launch. A
 * `SessionStart` of another source (after `/clear` or a compaction) is the
 * same process going on, in the conversation it names.
 */
export const LAUNCH_SOURCES: readonly unknown[] = ['startup', 'resume'];

/**
 * The `SessionEnd` reason of a `/clear`: the process goes on, under a new
 * conversation, and starts again with `SessionStart` (`source: clear`).
 */
export const CLEARED = 'clear';

/** Tells a `SessionStart` of a launch: a new process, which runs none of the tasks of one before. */
export function startsAProcess(payload: Record<string, unknown>): boolean {
  return payload.hook_event_name === 'SessionStart' && LAUNCH_SOURCES.includes(payload.source);
}

/** Tells a `SessionEnd` of the process: one of a `/clear` is the same process going on. */
export function endsTheProcess(payload: Record<string, unknown>): boolean {
  return payload.hook_event_name === 'SessionEnd' && payload.reason !== CLEARED;
}
