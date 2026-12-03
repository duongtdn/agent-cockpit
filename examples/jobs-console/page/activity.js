// A card's activity pane: what its session does, one line per event, as the
// cockpit tells it. The follow starts with the events the cockpit holds of
// the key and goes on across reconnections; a `gap` line says when the
// cockpit no longer held what the page missed.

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
  details.append(summary, list);
  let count = 0;
  const showCount = () => {
    summary.textContent = `Activity (${count})`;
  };
  showCount();
  const stop = client.activity.follow(key, (event) => {
    const line = document.createElement('li');
    line.dataset.type = event.type;
    line.textContent = activityLine(event);
    line.title = new Date(event.at).toLocaleTimeString();
    list.append(line);
    while (list.childElementCount > MOST_LINES) list.firstElementChild.remove();
    count += 1;
    showCount();
  });
  return { element: details, stop };
}

/**
 * The one line an event is drawn as: its type, then what tells it apart.
 *
 * @param event - An event of the activity, or a gap.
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
    default:
      return [];
  }
}
