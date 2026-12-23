// What the app keeps of the assignments it handed: the last record told of
// each, in the order they were handed. The server keeps one, since the
// cockpit remembers no result for a page that opens later; the page keeps
// another, of what it was told and what it read back from the server's. In
// memory: a real app keeps its results in its own storage.

/**
 * Whether an assignment may still change: it waits in line, or the agent
 * is on it.
 */
export function isOpen({ state }) {
  return state === 'queued' || state === 'taken';
}

/**
 * Creates an empty record of the work handed.
 *
 * @returns `told(assignment)`, which takes a record of an assignment, and
 * `list()`, which gives the last one of each, in the order handed.
 */
export function createWork() {
  const kept = new Map();

  return {
    /**
     * Takes a record. A settled one is final, and whatever comes late for
     * its assignment is dropped; `lost` alone gives way to another settled
     * one. On a page it may only say that the cockpit no longer knows how
     * the assignment ended: the app's store then does.
     */
    told(assignment) {
      const before = kept.get(assignment.id);
      const givesWay =
        before === undefined || isOpen(before) || (before.state === 'lost' && !isOpen(assignment));
      if (givesWay) kept.set(assignment.id, assignment);
    },
    list() {
      return [...kept.values()].sort(byWhenHanded);
    },
  };
}

/**
 * Orders by when each was handed, not by which record came first: a page
 * is told the open ones by the cockpit and the settled ones by the app.
 * Of two handed in one millisecond, the one still in line came later.
 */
function byWhenHanded(a, b) {
  return (
    compare(a.since, b.since) || compare(placeInLine(a), placeInLine(b)) || compare(a.id, b.id)
  );
}

/** 0 for one that left the line, or never waited in it. */
function placeInLine(assignment) {
  return assignment.state === 'queued' ? assignment.place : 0;
}

function compare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
