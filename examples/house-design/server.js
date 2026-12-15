// House design: an app on Fastify that mounts the cockpit under `/cockpit`
// with a channel (`channel.js`): the agent publishes a house's model, drawn
// as a plan on the page, and waits for the person's review there, or asks
// for it later and ends its turn; a review given later goes through the
// app's own route, which sends it to the session as a prompt (`jobs.js`).
// The server keeps what the agent published (`houses.js`): the cockpit
// keeps no notice. It prints the link to open and how to reach a session's
// terminal.
//
//   node examples/house-design/server.js            the scripted agent (no model, no login)
//   node examples/house-design/server.js --real     your own `claude` and its login
//   --port <n>                                        the page's port (4340; 0 for any free one)
//
// See DEMO.md. It imports the package by its name, as an app does: run
// `pnpm build` first.

import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createCockpit, isCockpitError } from '@duongtdn/agent-cockpit';
import { claudeCode } from '@duongtdn/agent-cockpit/claude-code';
import { cockpitFastify } from '@duongtdn/agent-cockpit/fastify';
import Fastify from 'fastify';
import { channel, review } from './channel.js';
import { createHouses } from './houses.js';
import { jobsOf, reviewPrompt } from './jobs.js';

/** The app's name: its tmux socket (`agent-cockpit-house-design`), its state folder, its lock, its channel's server. */
const APP_NAME = 'house-design';

/** The tmux socket the cockpit runs the app's sessions on. */
const TMUX_SOCKET = `agent-cockpit-${APP_NAME}`;

const here = dirname(fileURLToPath(import.meta.url));

/** The page's own files, beside `index.html`: its style sheet and its modules. */
const PAGE_FILES = [
  'page.css',
  'page.js',
  'houses-view.js',
  'house-plan.js',
  'review-form.js',
  'reviews-view.js',
  'sessions-table.js',
  'explain.js',
];

/** The app's modules the page imports too: the very files the server imports. */
const SHARED_FILES = ['channel.js', 'house-rules.js'];

const { values: options } = parseArgs({
  options: {
    real: { type: 'boolean', default: false },
    port: { type: 'string', default: '4340' },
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

const houses = createHouses();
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
  console.log(`A session's terminal: ${agent.tmux} attach -t <key>`);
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
    jobs: jobsOf(),
    channel,
    // The page mounts no terminal: the cockpit's is off, and needs no node-pty.
    terminal: 'off',
    ...(agent.stateDirectory === undefined ? {} : { stateDirectory: agent.stateDirectory }),
  });
  keepWhatTheAgentPublishes(cockpit);
  app = Fastify();
  await app.register(cockpitFastify(cockpit), { prefix: '/cockpit' });
  await app.register(theApi, { prefix: '/api' });
  for (const [path, file] of pageFiles()) {
    app.get(path, async (_request, reply) =>
      reply.type(CONTENT_TYPES[extname(file)]).send(await readFile(file)),
    );
  }
  await app.listen({ host: '127.0.0.1', port: Number(options.port) });
}

/**
 * The server keeps every model and every review asked for later, as each
 * notice comes: the cockpit keeps none, and a page that was not open when
 * one came reads it back from here. A call with no session comes only from
 * an agent no session of this cockpit runs, and is not this app's.
 */
function keepWhatTheAgentPublishes(cockpit) {
  cockpit.channel.on('publishModel', (call) => {
    if (call.session) houses.published(call.session.key, call.input);
  });
  cockpit.channel.on('reviewRequested', (call) => {
    if (call.session) houses.reviewAsked(call.session.key, call.input, call.since);
  });
}

/**
 * The app's own API. Each route answers only the person's page, which
 * proves itself with the app's token (`cockpitHeaders()` on the page,
 * `cockpit.verify` here).
 */
async function theApi(api) {
  api.get('/houses', async (request, reply) => {
    if (!cockpit.verify(request)) return noToken(reply);
    return houses.list();
  });

  // A review given later: checked as the request's answer would be, then
  // sent to the session as the prompt the design prompt told the agent of.
  // It sends a prompt into a session, as the cockpit's own send does, so a
  // page of another origin is refused as the cockpit refuses one.
  api.post('/houses/:key/review', async (request, reply) => {
    if (!cockpit.verify(request)) return noToken(reply);
    const origin = request.headers.origin;
    if (origin !== undefined && !appOrigins().includes(origin)) {
      return reply
        .code(403)
        .send({ error: 'wrong-origin', message: `A page of ${origin} cannot send a review.` });
    }
    const { key } = request.params;
    const version = request.body?.version;
    if (!Number.isInteger(version) || version < 1) {
      return invalidReview(reply, [{ path: ['version'], message: 'A version: 1 or more.' }]);
    }
    const parsed = review.safeParse(request.body?.review);
    if (!parsed.success) {
      return invalidReview(
        reply,
        parsed.error.issues.map(({ path, message }) => ({ path, message })),
      );
    }
    // Taken out before the send, so that two posts of one review cannot both send it.
    const claimed = houses.claim(key, version);
    if (typeof claimed === 'string') {
      return reply
        .code(409)
        .send({ error: claimed, message: `No review of version ${version} of ${key} is awaited.` });
    }
    try {
      return await cockpit.send(key, reviewPrompt(key, version, parsed.data));
    } catch (error) {
      houses.restore(key, claimed);
      // `wrong-state` while the session is busy or waiting: the review stays awaited, to send at idle.
      if (isCockpitError(error)) {
        return reply.code(409).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });
}

function noToken(reply) {
  return reply.code(401).send({ error: 'no-token', message: 'Only the app’s page.' });
}

function invalidReview(reply, issues) {
  return reply.code(400).send({ error: 'invalid-review', issues });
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

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/**
 * The files the page loads, by the path it asks for: the page itself, the
 * app's modules it shares with the server, and the browser modules it
 * imports through its import map — the package's `client` and `channel`
 * entries (and the `shared` modules they import) as the package built them,
 * and zod's ES modules, since the declaration's schemas are zod's. An exact
 * map, built at start: no bundler, no folder served as a whole.
 */
function pageFiles() {
  const cockpitBuild = dirname(
    dirname(fileURLToPath(import.meta.resolve('@duongtdn/agent-cockpit/client'))),
  );
  const cockpitModules = ['client', 'shared', 'channel'].flatMap((folder) =>
    readdirSync(join(cockpitBuild, folder))
      .filter((file) => file.endsWith('.js'))
      .map((file) => [
        `/modules/agent-cockpit/${folder}/${file}`,
        join(cockpitBuild, folder, file),
      ]),
  );
  const zodFolder = dirname(fileURLToPath(import.meta.resolve('zod')));
  const zodModules = readdirSync(zodFolder, { recursive: true })
    .filter((file) => file.endsWith('.js'))
    .map((file) => [`/modules/zod/${file.split(sep).join('/')}`, join(zodFolder, file)]);
  return new Map([
    ['/', join(here, 'page', 'index.html')],
    ...PAGE_FILES.map((file) => [`/${file}`, join(here, 'page', file)]),
    ...SHARED_FILES.map((file) => [`/${file}`, join(here, file)]),
    ...cockpitModules,
    ...zodModules,
  ]);
}
