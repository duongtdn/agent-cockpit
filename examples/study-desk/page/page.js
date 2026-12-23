// The page of "Study desk": it asks the app's own routes to hand work to
// the agent, follows what becomes of it and where the agent stands in the
// loop, and offers to put the agent to work when it can be. Plain browser
// JavaScript: the package's client, the channel's declaration and zod come
// through the page's import map.

import { cockpitHeaders, createCockpitClient } from '@duongtdn/agent-cockpit/client';
import { channel } from './channel.js';
import { explain } from './explain.js';
import { DESK, LOOP_PROMPT } from './jobs.js';
import { TODAYS_EXERCISE } from './lesson.js';
import { createLineView } from './line-view.js';
import { createPresenceView } from './presence-view.js';
import { createWork, isOpen } from './work.js';

/** Where the app mounted the cockpit. */
const BASE_URL = '/cockpit';

// Takes the token from the link's fragment and clears it from the address bar.
const client = createCockpitClient({ baseUrl: BASE_URL, channel });

const byId = (id) => document.getElementById(id);
const connection = byId('connection');
const agentResult = byId('agent-result');

client.on('error', (error) => {
  connection.textContent = explain(error);
});

// The line: the open assignments come from the cockpit, first as they
// stand, then at each change; what settled before this page could be told
// comes from the app's store.

const work = createWork();
const line = createLineView(
  { line: byId('line'), empty: byId('nothing-handed'), otherQuestions: byId('other-questions') },
  { cancel, reply: (id, answer) => client.channel.respond(id, answer) },
);

function told(assignment) {
  work.told(assignment);
  line.draw(work.list());
}

client.channel.followAssignments('answer', told);
client.channel.followAssignments('check', told);
client.channel.follow('clarify', line.asked, line.settled);

/** Cancels an assignment. The row changes when the cockpit tells of it, as at any other change. */
async function cancel(id) {
  const { action } = await client.channel.cancel(id);
  // It settled before the page was told: the app's store says how.
  if (action === 'nothing-to-cancel') await readBack();
}

/**
 * Reads what settled back from the app's store. Its open records are left
 * out: they may be older than what the cockpit told since, and it alone
 * says what is open.
 */
async function readBack() {
  try {
    const answer = await fetch('/api/work', { headers: cockpitHeaders() });
    if (!answer.ok) throw new Error(`status ${answer.status}`);
    const settled = (await answer.json()).filter((assignment) => !isOpen(assignment));
    for (const assignment of settled) work.told(assignment);
    line.draw(work.list());
  } catch (error) {
    connection.textContent = `The results could not be read back (${error.message}): trying again at the next change.`;
  }
}

// The agent: its place in the loop, its session, and what is offered.

const presenceView = createPresenceView(byId('presence'));
let presence = { state: 'absent' };
let session;

client.channel.followPresence((told) => {
  if (told.session?.key !== DESK) return;
  presence = told;
  presenceView.show(presence);
  drawAgent();
});

client.sessions.follow((sessions) => {
  connection.textContent = 'Following.';
  session = sessions.find(({ key }) => key === DESK);
  drawAgent();
  // Given at each connection too: what settled while the page was away is read back.
  void readBack();
});

/**
 * Whether to offer the prompt that puts the agent in the loop: it does not
 * wait for work, and its session can take a prompt. The presence alone
 * does not tell: an agent stopped while it held an assignment still counts
 * as working, and the person must be able to send it back.
 */
function canBePutToWork() {
  const takesAPrompt = session === undefined || ['idle', 'ended'].includes(session.state);
  return takesAPrompt && presence.state !== 'waiting';
}

function drawAgent() {
  byId('session').textContent =
    session === undefined ? 'no session yet' : `session ${DESK}: ${session.state}`;
  byId('session-actions').hidden = session === undefined || session.state === 'ended';
  byId('offer').hidden = !canBePutToWork();
}

byId('loop-prompt').textContent = LOOP_PROMPT;
byId('work').addEventListener('click', () =>
  act(async () => {
    const { action, state } = await client.run('work', {});
    return `work on ${DESK}: ${action} → ${state}.`;
  }),
);
byId('stop').addEventListener('click', () =>
  act(async () => `${DESK}: ${(await client.interrupt(DESK)).action}.`),
);
byId('end').addEventListener('click', () =>
  act(async () => `${DESK}: ${(await client.end(DESK)).action}.`),
);

/** Does something to the agent's session, and says what it did, or why it was refused. */
async function act(call) {
  agentResult.textContent = '';
  try {
    agentResult.textContent = await call();
  } catch (error) {
    agentResult.textContent = explain(error);
  }
}

// The forms: each posts to its own route of the app's, which hands the work.

byId('task').textContent = TODAYS_EXERCISE.task;
handOnSubmit(byId('ask'), 'question', '/api/questions', (question) => ({ question }));
handOnSubmit(byId('check'), 'attempt', '/api/checks', (attempt) => ({
  exercise: TODAYS_EXERCISE.id,
  attempt,
}));

/**
 * Posts what a form's field holds when it is submitted. The field is
 * emptied at once, for the next one, never when the answer comes: that
 * would erase what is typed meanwhile. A refused text is put back, unless
 * another was begun.
 */
function handOnSubmit(form, fieldName, route, bodyOf) {
  const field = form.elements.namedItem(fieldName);
  const refusal = form.querySelector('.refusal');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = field.value;
    field.value = '';
    refusal.textContent = '';
    try {
      await post(route, bodyOf(text));
    } catch (error) {
      refusal.textContent = error.message;
      if (field.value === '') field.value = text;
    }
  });
}

/** Posts to a route of the app's; rejects with the words to show when it refuses. */
async function post(route, body) {
  const answer = await fetch(route, {
    method: 'POST',
    headers: { ...cockpitHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (answer.ok) return;
  if (answer.status === 413) throw new Error('This is too long.');
  const { error, message, issues } = await answer.json().catch(() => ({}));
  const why = issues?.map((issue) => issue.message).join(' ') ?? message;
  throw new Error(`${error ?? answer.status}: ${why ?? 'the app refused it.'}`);
}
