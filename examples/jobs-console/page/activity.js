// A card's activity pane: what its session does, one line per event, as the
// cockpit tells it. It opens with the key's history up to where its follow
// starts (read from the agent's own record, across the key's
// conversations), then follows: the events the cockpit holds of the key,
// then each new one, across reconnections. An "Earlier" button reads the
// page before. A `gap` (the cockpit no longer held what the page missed) is
// filled from history.

/** The most lines a pane keeps: the oldest go first. */
const MOST_LINES = 500;

/**
 * Draws a key's activity pane, and follows the key's activity into it.
 *
 * @param key - The unit of work's key.
 * @param client - The cockpit client.
 * @returns Its element, and `stop()`, which stops the follow.
 */
export function drawActivity(key, client) {
  const details = Object.assign(document.createElement('details'), { className: 'activity' });
  const summary = document.createElement('summary');
  const list = document.createElement('ol');
  const earlier = drawEarlier((before) => client.activity.history(key, { before }), list);
  details.append(summary, earlier.element, list);
  const showCount = () => {
    summary.textContent = `Activity (${list.childElementCount})`;
  };
  showCount();
  const keepBound = () => {
    while (list.childElementCount > MOST_LINES) list.firstElementChild.remove();
    showCount();
  };
  let opened = false;
  const stop = client.activity.follow(
    key,
    (event) => {
      if (event.type === 'gap') {
        // What the page missed is in history, through the gap's place.
        list.replaceChildren(lineOf(event));
        earlier.readThrough(event.cursor, list.firstElementChild).then(keepBound);
      } else list.append(lineOf(event));
      keepBound();
    },
    (snapshot) => {
      if (opened) return;
      opened = true;
      // What came before the follow's first event, read through the place it opened at.
      earlier.readThrough(snapshot.cursor, null).then(keepBound);
    },
  );
  return { element: details, stop };
}

/**
 * Draws the "Earlier" button of a list of history: each click reads the
 * page before the oldest one read and puts its lines first.
 *
 * @param read - Reads the page ending through a place (`undefined`: the newest).
 * @param list - The list the lines go into.
 * @returns Its element, and `readThrough(place, after)`, which reads the
 * page through a place and puts its lines after an element of the list
 * (first when `null`).
 */
export function drawEarlier(read, list) {
  const element = Object.assign(document.createElement('button'), {
    type: 'button',
    textContent: 'Earlier',
    hidden: true,
  });
  let before;
  const show = (page, after) => {
    const lines = page.items.map(lineOf);
    if (after === null) list.prepend(...lines);
    else after.after(...lines);
    before = page.before;
    element.hidden = before === undefined;
  };
  element.addEventListener('click', async () => {
    element.disabled = true;
    try {
      show(await read(before), null);
    } finally {
      element.disabled = false;
    }
  });
  return {
    element,
    readThrough: async (place, after) => show(await read(place), after),
  };
}

/** An event's, or a history item's, line. */
function lineOf(event) {
  const line = document.createElement('li');
  line.dataset.type = event.type;
  line.textContent = activityLine(event);
  if (event.at !== undefined) line.title = new Date(event.at).toLocaleTimeString();
  return line;
}

/**
 * The one line an event is drawn as: its type, then what tells it apart.
 *
 * @param event - An event of the activity, a gap, or an item of history.
 * @returns The line.
 */
export function activityLine(event) {
  return [event.type, ...termsOf(event).filter((term) => term !== undefined && term !== '')].join(
    ' · ',
  );
}

function termsOf(event) {
  switch (event.type) {
    case 'prompt':
      return [event.source, event.text];
    case 'message':
      return [event.text];
    case 'tool-started':
      return [event.tool, event.summary];
    case 'tool-finished':
      return [event.tool, event.outcome, event.error];
    case 'ask-opened':
      return [event.ask.kind, event.ask.tool];
    case 'ask-settled':
      return [event.by];
    case 'channel-call':
      return [event.message, event.kind];
    case 'task-started':
      return [event.task.type, event.task.description];
    case 'task-finished':
      return [event.task.type, event.lastMessage];
    case 'compacted':
      return [event.trigger];
    case 'turn-ended':
      return event.error === undefined
        ? [event.durationMs === undefined ? undefined : `${event.durationMs / 1000} s`]
        : ['failed', event.error.kind];
    case 'gap':
      return ['older events were let go'];
    case 'conversation-began':
      return [event.reason];
    case 'conversation-gone':
      return [
        event.from === undefined && event.to === undefined
          ? undefined
          : `${event.from ?? '?'} – ${event.to ?? '?'}`,
      ];
    default:
      return [];
  }
}
