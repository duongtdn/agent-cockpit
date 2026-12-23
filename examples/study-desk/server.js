// Study desk: an app on Fastify that mounts the cockpit under `/cockpit`
// with a channel (`channel.js`) of assignments: work the app hands the
// person's agent, a question to answer or an attempt to check, whose
// result comes back to the page. A page hands nothing itself: it posts to
// the app's own routes (`handing.js`), which decide what the agent is
// given. The server keeps the results (`work.js`): the cockpit does not. It
// prints the link to open and how to reach the agent's terminal.
//
//   node examples/study-desk/server.js            the scripted agent (no model, no login)
//   node examples/study-desk/server.js --real     your own `claude` and its login
//   --port <n>                                      the page's port (4350; 0 for any free one)
//
// See DEMO.md. It imports the package by its name, as an app does: run
// `pnpm build` first.

import { parseArgs } from 'node:util';
import { createCockpit } from '@duongtdn/agent-cockpit';
import { claudeCode } from '@duongtdn/agent-cockpit/claude-code';
import { cockpitFastify } from '@duongtdn/agent-cockpit/fastify';
import Fastify from 'fastify';
import { channel } from './channel.js';
import { addHandingRoutes } from './handing.js';
import { DESK, jobs } from './jobs.js';
import { servePage } from './page-files.js';
import { createWork } from './work.js';

/** The app's name: its tmux socket (`agent-cockpit-study-desk`), its state folder, its lock, its channel's server. */
const APP_NAME = 'study-desk';

/** The tmux socket the cockpit runs the app's sessions on. */
const TMUX_SOCKET = `agent-cockpit-${APP_NAME}`;

/** Whom the app hands work to: the agent of the desk's session. */
const TARGET = { key: DESK };

const { values: options } = parseArgs({
  options: {
    real: { type: 'boolean', default: false },
    port: { type: 'string', default: '4350' },
  },
});

// Ctrl+C, a `kill`, or the terminal closing — at any time, while it starts
// too: the stop waits for what is starting, then stops all that started. A
// second signal while stopping changes nothing: the first one's stop goes on.
let stopping;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping ??= starting
      .catch(() => {})
      .then(stop)
      .then(
        () => console.log('Stopped.'),
        (error) => {
          console.error(error);
          // What failed to stop may hold the process open.
          process.exit(1);
        },
      );
  });
}

const work = createWork();
let agent;
let cockpit;
let app;
const starting = start();
try {
  await starting;
} catch (error) {
  if (stopping === undefined) {
    // What started before the failure is stopped; the failure is what is told.
    await stop().catch(() => {});
    throw error;
  }
  // Stopped while it started: the stop under way removes what started.
  console.error(error);
  process.exitCode = 1;
}
if (stopping === undefined) {
  console.log(`The agent's terminal, once it works: ${agent.tmux} attach -t ${DESK}`);
  console.log(`Open ${cockpit.link(`http://127.0.0.1:${app.server.address().port}/`)}`);
}

async function start() {
  // The default is a stand-in for the agent's model, so that the example runs
  // with no login and costs nothing. It is the example's, not the package's.
  agent = options.real ? yourOwnAgent() : await scriptedAgent();
  console.log(agent.description);
  cockpit = await createCockpit({
    name: APP_NAME,
    directory: agent.directory,
    driver: agent.driver(claudeCode()),
    jobs,
    channel,
    // The page mounts no terminal: the cockpit's is off, and needs no node-pty.
    terminal: 'off',
    ...(agent.stateDirectory === undefined ? {} : { stateDirectory: agent.stateDirectory }),
  });
  // Each record as it comes: the cockpit tells a page that opens later the open assignments only.
  cockpit.channel.followAssignments('answer', work.told);
  cockpit.channel.followAssignments('check', work.told);
  app = Fastify();
  await app.register(cockpitFastify(cockpit), { prefix: '/cockpit' });
  await app.register(theApi, { prefix: '/api' });
  servePage(app, 'page/index.html', ['page/page.js', 'jobs.js']);
  await app.listen({ host: '127.0.0.1', port: Number(options.port) });
}

/** The app's own API: its store, and the routes that hand work (`handing.js`). */
async function theApi(api) {
  // Before a body is read: the caller has the app's token (`cockpitHeaders()`
  // on the page), and, since these routes put text before an agent, is no
  // page of another origin.
  api.addHook('onRequest', async (request, reply) => {
    if (!cockpit.verify(request)) {
      return reply.code(401).send({ error: 'no-token', message: 'Only the app’s page.' });
    }
    const { origin } = request.headers;
    if (origin !== undefined && !appOrigins().includes(origin)) {
      return reply
        .code(403)
        .send({ error: 'wrong-origin', message: `A page of ${origin} cannot hand work.` });
    }
  });

  api.get('/work', async () => work.list());

  const assign = (_request, message, input) => cockpit.channel.assign(TARGET, message, input);
  addHandingRoutes(api, assign);
}

/** The origins of the app's own pages: the loopback, at the port it listens on. */
function appOrigins() {
  const listening = app.server.address().port;
  return [`http://127.0.0.1:${listening}`, `http://localhost:${listening}`];
}

/**
 * Stops in order: the cockpit first (it closes the page's WebSockets, which
 * would hold the server open), then the server, then what the agent's mode
 * started. Each step is tried, whatever the one before did. The sessions of
 * your own agent go on in tmux; the scripted ones end with their stand-in.
 */
async function stop() {
  try {
    await cockpit?.close();
  } finally {
    try {
      await app?.close();
    } finally {
      await agent?.close();
    }
  }
}

function yourOwnAgent() {
  return {
    description: `Your own agent: \`claude\` from your PATH, with your login, in ${process.cwd()}.`,
    directory: process.cwd(),
    tmux: `tmux -L ${TMUX_SOCKET}`,
    driver: (driver) => driver,
    close: async () => {},
  };
}

async function scriptedAgent() {
  // Loaded only in this mode: it is the repository's test support, run from its development install.
  const { startScriptedAgent } = await import('../../test/support/scripted-agent.ts');
  const scripted = await startScriptedAgent(APP_NAME);
  return {
    description: `The scripted agent: the pinned Claude Code against a fake API, in ${scripted.root}.`,
    directory: scripted.workFolder,
    stateDirectory: scripted.stateFolder,
    // The scripted agent keeps the cockpit's tmux socket in its own folder.
    tmux: `TMUX_TMPDIR=${process.env.TMUX_TMPDIR} tmux -L ${TMUX_SOCKET}`,
    driver: (driver) => scripted.driver(driver),
    close: () => scripted.close(),
  };
}
