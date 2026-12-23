// The files a page of the app's loads, by the path it asks for: an exact
// map, built at start. No bundler, no folder served as a whole.

import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** What every page of the app's loads: its style, the desk, and the modules the page shares with the server. */
const DESK_FILES = [
  'page/page.css',
  'page/desk.js',
  'page/line-view.js',
  'page/presence-view.js',
  'page/explain.js',
  'channel.js',
  'lesson.js',
  'work.js',
];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/**
 * Serves a page and all it loads.
 *
 * @param app - The Fastify server.
 * @param html - The page, served at `/`: its file, from this folder.
 * @param files - What it loads beside the desk's own files, from this
 * folder too. Each is served under its name alone.
 */
export function servePage(app, html, files) {
  const served = [
    ['/', join(here, html)],
    ...[...DESK_FILES, ...files].map((file) => [`/${basename(file)}`, join(here, file)]),
    ...browserModules(),
  ];
  for (const [path, file] of served) {
    app.get(path, async (_request, reply) =>
      reply.type(CONTENT_TYPES[extname(file)]).send(await readFile(file)),
    );
  }
}

/**
 * The browser modules the pages import through their import map: the
 * package's `client` and `channel` entries (and the `shared` modules they
 * import) as the package built them, and zod's ES modules, since the
 * declaration's schemas are zod's.
 */
function browserModules() {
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
  return [...cockpitModules, ...zodModules];
}
