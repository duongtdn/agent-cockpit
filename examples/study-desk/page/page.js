// The page of "Study desk" for the person at this machine: the desk
// (`desk.js`), where the agent stands in the loop, and the offer to put it
// to work when it can be. Plain browser JavaScript: the package's client,
// the channel's declaration and zod come through the page's import map.

import { cockpitHeaders, createCockpitClient } from '@duongtdn/agent-cockpit/client';
import { channel } from './channel.js';
import { createDesk } from './desk.js';
import { explain } from './explain.js';
import { DESK, LOOP_PROMPT } from './jobs.js';
import { createPresenceView } from './presence-view.js';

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

const desk = createDesk({
  client,
  askApp: (path, init) =>
    fetch(path, { ...init, headers: { ...cockpitHeaders(), ...init?.headers } }),
});

// The agent: its place in the loop, its session, and what is offered.

const presenceView = createPresenceView(byId('presence'), client.serverTime);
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
  void desk.readBack();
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
