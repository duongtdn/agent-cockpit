// Study desk as an app's own site: each user signs in, and connects the
// Claude Code of their own machine to the site with a token. The channel,
// the routes that hand work and the desk are those of `server.js`: what
// changes is the cockpit, which starts no agent, and that everything is some
// user's.
//
//   node examples/study-desk/server-hosted.js
//   --port <n>                                  the site's port (4360)
//
// See DEMO.md. It imports the package by its name, as an app does: run
// `pnpm build` first.

import { parseArgs } from 'node:util';
import { claudeCodeSetup } from '@duongtdn/agent-cockpit/claude-code';
import { agentFastify, cockpitFastify } from '@duongtdn/agent-cockpit/fastify';
import { createHostedCockpit } from '@duongtdn/agent-cockpit/hosted';
import Fastify from 'fastify';
import { createAccounts } from './accounts.js';
import { channel } from './channel.js';
import { addHandingRoutes } from './handing.js';
import { DESK } from './jobs.js';
import { servePage } from './page-files.js';
import { createWork } from './work.js';

/** The app's name: its channel's server, on its users' machines too. */
const APP_NAME = 'study-desk';

const { values: options } = parseArgs({ options: { port: { type: 'string', default: '4360' } } });
const port = Number(options.port);
if (!(port > 0)) {
  throw new Error('--port takes a port of your choice: the cockpit is told it before it starts.');
}

/** Where the site is, for its users' browsers and agents. Yours is `https:`: a token goes in every request. */
const ORIGIN = `http://127.0.0.1:${port}`;

const accounts = createAccounts(['ann', 'ben']);

const cockpit = createHostedCockpit({
  name: APP_NAME,
  channel,
  authenticate: accounts.userOfToken,
  browserUser: accounts.userOf,
  origins: [ORIGIN],
});

// Each user's results, kept apart: the cockpit tells the server everybody's.
const stores = new Map();
function workOf(user) {
  if (!stores.has(user)) stores.set(user, createWork());
  return stores.get(user);
}
for (const message of ['answer', 'check']) {
  cockpit.channel.followAssignments(message, (assignment) =>
    workOf(assignment.target.user).told(assignment),
  );
}

/** What a user runs on their machine to connect their Claude Code. It holds no token. */
const setup = claudeCodeSetup({ name: APP_NAME, url: `${ORIGIN}/agent`, key: DESK });

const app = Fastify();
await app.register(agentFastify(cockpit), { prefix: '/agent' });
await app.register(cockpitFastify(cockpit), { prefix: '/cockpit' });
await app.register(theApi, { prefix: '/api' });
servePage(app, 'page/hosted.html', ['page/hosted.js', 'page/connect-view.js']);

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, async () => {
    // First: it ends the agents' calls and the pages' WebSockets, which would hold the server open.
    cockpit.close();
    await app.close();
    console.log('Stopped.');
  });
}
await app.listen({ host: '127.0.0.1', port });

for (const [name, password] of accounts.passwords()) {
  console.log(`Sign in as ${name}, password ${password}`);
}
console.log('An agent that calls no model, to connect with the commands of the page:');
console.log(`  node test/support/users-terminal.ts ${ORIGIN}`);
console.log(`Open ${ORIGIN}/`);

/** The app's own API: signing in, and then what is one user's. */
async function theApi(api) {
  api.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    // A browser sends the cookie whoever wrote the page: what changes something is asked by the app's own.
    if (request.method !== 'GET' && request.headers.origin !== ORIGIN) {
      return reply.code(403).send({ error: 'wrong-origin', message: `Only a page of ${ORIGIN}.` });
    }
  });

  api.get('/account', async (request) => {
    const user = accounts.userOf(request);
    return user === undefined ? {} : { user, hasToken: accounts.hasToken(user), setup };
  });

  // Yours limits how often it may be tried: nothing here stops a password from being guessed.
  api.post('/sign-in', async (request, reply) => {
    const { name, password } = request.body ?? {};
    const cookie = accounts.signIn(request, name, password);
    if (cookie === undefined) {
      return reply.code(401).send({ error: 'wrong-sign-in', message: 'Wrong name or password.' });
    }
    return reply.header('set-cookie', cookie).code(204).send();
  });

  await api.register(theUsersApi);
}

/** What is one user's: the signed-in one's, asked by a page that was drawn for them. */
async function theUsersApi(api) {
  api.decorateRequest('user');
  api.addHook('onRequest', async (request, reply) => {
    const user = accounts.userOf(request);
    // A page left open may be another user's by now: what they typed there is not for this one's agent.
    if (user === undefined || request.headers['study-desk-user'] !== user) {
      return reply
        .code(401)
        .send({ error: 'no-user', message: 'This page is not the signed-in user’s: reload it.' });
    }
    request.user = user;
  });

  api.get('/work', async ({ user }) => workOf(user).list());

  // The user is the cookie's, never one the page names.
  const assign = ({ user }, message, input) =>
    cockpit.channel.assign({ user, key: DESK }, message, input);
  addHandingRoutes(api, assign);

  api.post('/token', async ({ user }) => {
    const token = accounts.newToken(user);
    // After the old one is forgotten: before, an agent that holds it would connect again at once.
    await cockpit.revoke(user);
    return { token };
  });

  api.delete('/token', async ({ user }, reply) => {
    accounts.forgetToken(user);
    await cockpit.revoke(user);
    return reply.code(204).send();
  });

  api.post('/sign-out', async (request, reply) =>
    reply.header('set-cookie', accounts.signOut(request)).code(204).send(),
  );
}
