// The page of "Study desk" on the app's own site: signing in, then the desk
// (`desk.js`) of whoever did, their agent's place in the loop, and how to
// connect it. The page is drawn once, for one user: whenever that may be
// another, it is loaded again, and nothing of one is left for the next.

import { createHostedCockpitClient } from '@duongtdn/agent-cockpit/client';
import { channel } from './channel.js';
import { createConnectView } from './connect-view.js';
import { createDesk } from './desk.js';
import { explain } from './explain.js';
import { createPresenceView } from './presence-view.js';

const byId = (id) => document.getElementById(id);

/** What a refusal means to a person here, where it is not the cockpit's own words. */
const REFUSALS = {
  'agent-absent':
    'Your agent is not here to take it. See “Connect your Claude Code”, above: start it, and tell it the sentence.',
};

const account = await (await fetch('/api/account')).json();
if (account.user === undefined) showSignIn();
else showDesk();

function showSignIn() {
  const form = byId('sign-in');
  form.hidden = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const answer = await fetch('/api/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    if (answer.ok) location.reload();
    else form.querySelector('.refusal').textContent = (await answer.json()).message;
  });
}

function showDesk() {
  byId('user').textContent = account.user;
  byId('account').hidden = false;
  byId('desk').hidden = false;

  const client = createHostedCockpitClient({ baseUrl: '/cockpit', channel });
  client.on('error', (error) => {
    if (error.code === 'no-user') location.reload();
    else byId('connection').textContent = explain(error);
  });
  const presence = createPresenceView(byId('presence'), client.serverTime);
  client.channel.followPresence(presence.show);

  const desk = createDesk({ client, askApp, refusals: REFUSALS });
  client.on('connected', () => {
    byId('connection').textContent = 'Following.';
    // What settled while the page was not connected, the app's store alone can tell. And the
    // read says whom the page was drawn for: were another signed in before the page first
    // connected, the cockpit would take it for theirs, and only this refusal loads it again.
    void desk.readBack();
  });

  createConnectView({ ...account, askApp });
  byId('sign-out').addEventListener('click', async () => {
    await askApp('/api/sign-out', { method: 'POST' });
    location.reload();
  });
}

/**
 * Asks the app's own API, saying whom this page was drawn for: the cookie is
 * that of whoever signed in to the browser last, in any tab. Where they
 * differ, or nobody is signed in, the page is loaded again.
 */
async function askApp(path, init) {
  const headers = { ...init?.headers, 'study-desk-user': account.user };
  const answer = await fetch(path, { ...init, headers });
  if (answer.status === 401) location.reload();
  return answer;
}
