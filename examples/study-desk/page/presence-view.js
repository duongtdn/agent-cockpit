// The agent's place in the loop, as the cockpit reads it from the agent's
// calls alone, and how long an agent at work has said nothing. The cockpit
// draws no conclusion from a silence, and neither does this view: it shows
// it, and the person, who can look at the agent's terminal, decides.

/** How often the silence shown is counted again. */
const SECOND = 1000;

/**
 * Creates the view of an agent's presence, `absent` until told otherwise.
 *
 * @param element - Where it is written, the state kept as data (`data-state`).
 * @param serverTime - The client's: `silentSince` is by the server's clock,
 * whatever this machine's says.
 * @returns `show(presence)`, for each presence the cockpit tells.
 */
export function createPresenceView(element, serverTime) {
  let presence = { state: 'absent' };

  function draw() {
    element.dataset.state = presence.state;
    element.textContent = wordsOf(presence, serverTime());
  }

  draw();
  setInterval(draw, SECOND);
  return {
    show(told) {
      presence = told;
      draw();
    },
  };
}

function wordsOf({ state, silentSince }, now) {
  if (state === 'waiting') return 'waiting for work';
  if (state === 'absent') return 'absent';
  // At work with no silence to count: a request of the agent's is open.
  if (silentSince === undefined) return 'working — waits for your reply';
  return `working — silent for ${lengthOf(now - Date.parse(silentSince))}`;
}

/** A length of time in minutes and seconds: `1 min 12 s`. */
function lengthOf(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / SECOND));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${seconds % 60} s`;
}
