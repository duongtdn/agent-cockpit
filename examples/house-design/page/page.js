// The page of "House design": it runs the job, follows the sessions, draws
// each house the agent publishes, and shows the reviews the agent waits
// for (answered through the channel) or asked for later (sent through the
// app's own route). Plain browser JavaScript: the package's client, the
// channel's declaration and zod come through the page's import map.

import { cockpitHeaders, createCockpitClient } from '@duongtdn/agent-cockpit/client';
import { channel } from './channel.js';
import { explain } from './explain.js';
import { withModel, withReviewAsked, withServerView } from './house-rules.js';
import { showHouses } from './houses-view.js';
import { createReviewsView } from './reviews-view.js';
import { showSessions } from './sessions-table.js';

/** Where the app mounted the cockpit. */
const BASE_URL = '/cockpit';

// Takes the token from the link's fragment and clears it from the address bar.
const client = createCockpitClient({ baseUrl: BASE_URL, channel });

const connection = document.getElementById('connection');
const runForm = document.getElementById('run-form');
const runResult = document.getElementById('run-result');

/**
 * The page's view of each house, by key: `{ model?, awaited? }`, kept by
 * the rules the server's store keeps its own by. The server's store is the
 * truth, read back at each change of the sessions.
 */
const houses = new Map();

const reviews = createReviewsView(
  {
    list: document.getElementById('reviews'),
    empty: document.getElementById('no-reviews'),
    settled: document.getElementById('settled'),
    noSettled: document.getElementById('no-settled'),
  },
  houses,
  {
    respond: (id, review) => client.channel.respond(id, review),
    sendLater,
    say: (words) => {
      runResult.textContent = words;
    },
  },
);

function changed() {
  showHouses(document.getElementById('houses'), document.getElementById('no-houses'), houses);
  reviews.draw();
}

function update(key, rule) {
  houses.set(key, rule(houses.get(key) ?? {}));
  changed();
}

client.on('error', (error) => {
  connection.textContent = explain(error);
});

// A notice is told to the pages connected when it comes; the server keeps it for the others.
client.channel.on('publishModel', (call) => {
  if (call.session) update(call.session.key, (entry) => withModel(entry, call.input));
});
client.channel.on('reviewRequested', (call) => {
  if (!call.session) return;
  update(call.session.key, (entry) => withReviewAsked(entry, { ...call.input, since: call.since }));
});

// The pending requests first (a reloaded page finds its panels), then each new one, and each settlement.
client.channel.follow('awaitReview', reviews.requested, reviews.settled);

client.sessions.follow((sessions) => {
  connection.textContent = 'Following the sessions.';
  showSessions(
    document.getElementById('sessions'),
    document.getElementById('no-sessions'),
    sessions,
    {
      interrupt: (key) => act(key, () => client.interrupt(key)),
      end: (key) => act(key, () => client.end(key)),
    },
  );
  // A notice that came while this page's socket was down, or before it
  // opened, is read back from the app's store: a turn that published ends
  // with a change of its session, which this delivery is.
  void readBack();
});

/** How many read-backs were started: only the latest one's answer is drawn. */
let readBacks = 0;

/** Reads the houses back from the app's store, which wins over what the page holds. */
async function readBack() {
  const number = ++readBacks;
  let answer;
  try {
    answer = await fetch('/api/houses', { headers: cockpitHeaders() });
  } catch (error) {
    connection.textContent = `The houses could not be read back (${error.message}): trying again at the next change.`;
    return;
  }
  if (!answer.ok) {
    connection.textContent = `The houses could not be read back (${answer.status}): trying again at the next change.`;
    return;
  }
  const server = new Map((await answer.json()).map(({ key, ...entry }) => [key, entry]));
  if (number !== readBacks) return;
  for (const key of new Set([...houses.keys(), ...server.keys()])) {
    houses.set(key, withServerView(houses.get(key) ?? {}, server.get(key) ?? {}));
  }
  changed();
}

/**
 * Sends a review given later through the app's own route, which checks it
 * and sends it to the session as a prompt. Resolves when the review left;
 * rejects, with the words to show under its panel, when the panel stays.
 */
async function sendLater(key, version, review) {
  const answer = await fetch(`/api/houses/${encodeURIComponent(key)}/review`, {
    method: 'POST',
    headers: { ...cockpitHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ version, review }),
  });
  const body = await answer.json().catch(() => ({}));
  if (answer.ok) {
    runResult.textContent = `${key}: review sent: ${body.action} → ${body.state}.`;
    dropAwaited(key, version);
    return;
  }
  if (body.error === 'not-awaited' || body.error === 'stale-review') {
    runResult.textContent = `${key}: this review is no longer awaited.`;
    dropAwaited(key, version);
    void readBack();
    return;
  }
  throw new Error(refusalOf(answer.status, body));
}

/** What a refused later review says under its panel. */
function refusalOf(status, body) {
  if (body.error === 'invalid-review') {
    return `invalid-review: ${body.issues.map((issue) => issue.message).join(' ')}`;
  }
  if (body.error === 'wrong-state') {
    return 'wrong-state: The agent is busy: send it when the session is idle.';
  }
  return `${body.error ?? status}: ${body.message ?? 'the app refused the review.'}`;
}

/** Drops the awaited review of a version, and only it: a newer one may have come meanwhile. */
function dropAwaited(key, version) {
  const entry = houses.get(key);
  if (entry?.awaited?.version !== version) return;
  const { awaited: _sent, ...rest } = entry;
  houses.set(key, rest);
  changed();
}

/** Stops or ends a session, saying what it did, or why it was refused. */
async function act(key, call) {
  try {
    const result = await call();
    runResult.textContent = `${key}: ${result.action}.`;
  } catch (error) {
    runResult.textContent = explain(error);
  }
}

runForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(runForm);
  const house = form.get('house');
  runResult.textContent = 'Running…';
  try {
    const result = await client.run('design', { house, review: form.get('review') });
    runResult.textContent = `design on ${house}: ${result.action} → ${result.state}.`;
  } catch (error) {
    runResult.textContent = explain(error);
  }
});
