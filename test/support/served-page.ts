import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);

/** What every page loads: the client's source, and what it shares with the server's. */
const CLIENT = /^\/src\/(client|shared)\/[a-z-]+\.js$/;

/**
 * Serves a page to a real browser, and the files it loads, from the
 * cockpit's own source: the browser modules have their types stripped
 * (Node's own stripping: no bundler).
 *
 * @param request - What the browser asks for: the page, at `/`, or a file.
 * @param response - Where it is written; 404 for what is neither.
 * @param page - The page's HTML.
 * @param more - The files the page may load beside the client's, by their path from the repository's root.
 */
export async function servePage(
  request: IncomingMessage,
  response: ServerResponse,
  page: string,
  more?: RegExp,
): Promise<void> {
  const path = new URL(request.url ?? '/', 'http://page').pathname;
  if (path === '/') return send(response, 'text/html', page);
  if (!CLIENT.test(path) && more?.test(path) !== true) return void response.writeHead(404).end();
  if (path.startsWith('/src/')) {
    const file = new URL(`.${path.replace(/\.js$/, '.ts')}`, root);
    const source = await readFile(fileURLToPath(file), 'utf8');
    return send(response, 'text/javascript', stripTypeScriptTypes(source));
  }
  const file = await readFile(fileURLToPath(new URL(`.${path}`, root)));
  send(response, path.endsWith('.css') ? 'text/css' : 'text/javascript', file);
}

function send(response: ServerResponse, contentType: string, body: string | Buffer): void {
  response.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
  response.end(body);
}
