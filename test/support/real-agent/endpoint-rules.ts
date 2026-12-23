import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  aRealFileInsideTheRoot,
  configurationFileProblem,
  isRecord,
  mcpServerProblem,
  readJson,
} from './launch-rules.ts';

/**
 * The rules of a launch that names an endpoint: the run's own site over
 * TLS, which an agent started as a user starts one reaches by an entry, a
 * helper and a certificate (`certificate-rule.ts`) of one form each; or one of
 * this machine's without TLS, by the same entry and helper and no
 * certificate. Without an endpoint none of them is asked, and the rules of
 * `launch-rules.ts` stand alone.
 */

/** Over TLS, a loopback address by number, and its port; without, 127.0.0.1 alone, and its port. */
const ENDPOINT = /^(?:https:\/\/127(?:\.\d{1,3}){3}|http:\/\/127\.0\.0\.1):\d{1,5}$/;

/**
 * Tells why a launch may not name an endpoint. A name is refused, as for
 * the API: what it resolves to is the machine's to say.
 *
 * @param endpoint - The endpoint, as the launch names it.
 */
export function endpointProblem(endpoint: string): string | undefined {
  // Its origin is how the agent will read it: no number written another way.
  return ENDPOINT.test(endpoint) && URL.canParse(endpoint) && new URL(endpoint).origin === endpoint
    ? undefined
    : `the endpoint ${JSON.stringify(endpoint)} is neither https:, a loopback address by number and its port, nor http://127.0.0.1 and its port`;
}

/**
 * Tells whether an endpoint is one without TLS.
 *
 * @param endpoint - The endpoint, which passed {@link endpointProblem}.
 */
export function isWithoutTls(endpoint: string): boolean {
  return endpoint.startsWith('http:');
}

/** What the rules of an entry are asked with. */
export interface AtTheEndpoint {
  /** The launch's endpoint, which passed {@link endpointProblem}. */
  readonly endpoint: string;
  /** The agent's `HOME`, a real folder inside the root. */
  readonly home: string;
  /** The temporary folder the run owns. */
  readonly root: string;
}

/** What an entry says, and nothing else. */
const ENTRY_KEYS: readonly string[] = ['type', 'url', 'headers', 'headersHelper', 'timeout'];

/** The one header of an entry: the text sent while no token is kept. */
const ENTRY_HEADERS = '{"Authorization":"Bearer no-token-kept-yet"}';

/** A server's name that a shell reads as it is, in the helper's command, and that leads to no other folder. */
const SERVER_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

/** What `keepToken` writes of a token made up, to the letter: nothing twice, nothing beside it. */
const KEPT_TOKEN = /^\{"Authorization":"Bearer made-up-[a-z0-9-]+"\}\n?$/;

/**
 * Tells why a server reached by an address is refused: it is at another
 * address than the endpoint's, or anything of it could send the agent
 * elsewhere, run a program, or hold a token that is not made up.
 */
function entryProblem(
  name: string,
  server: Readonly<Record<string, unknown>>,
  { endpoint, home, root }: AtTheEndpoint,
): string | undefined {
  if (!SERVER_NAME.test(name)) return 'whose name a shell may read as more than a word';
  const other = Object.keys(server).find((key) => !ENTRY_KEYS.includes(key));
  if (other !== undefined) return `which says ${JSON.stringify(other)}, which has no rule`;
  const problem = addressProblem(server.url, endpoint);
  if (problem !== undefined) return `whose url ${problem}`;
  if (JSON.stringify(server.headers) !== ENTRY_HEADERS) {
    return 'whose headers are not the one that is no token';
  }
  if (typeof server.timeout !== 'number') return 'whose timeout is no number';
  const file = `.config/agent-cockpit/${name}@${new URL(endpoint).host.replace(':', '+')}`;
  const helper = `cat ~/${file}`;
  if (server.headersHelper !== helper) {
    return `whose headersHelper is not ${JSON.stringify(helper)}`;
  }
  return tokenFileProblem(join(home, file), root);
}

function addressProblem(address: unknown, endpoint: string): string | undefined {
  const elsewhere = `is not at the endpoint ${endpoint}`;
  if (typeof address !== 'string' || !URL.canParse(address)) return elsewhere;
  const { origin, username, password, href } = new URL(address);
  if (origin !== endpoint) return elsewhere;
  if (username !== '' || password !== '') return 'holds a user';
  if (address.includes('?')) return 'holds a query';
  if (address.includes('#')) return 'holds a fragment';
  // The agent puts variables in an address (`${NAME}`), which is then another than was read here.
  return href === address ? undefined : 'is not written as it is read';
}

/** The token's file is absent, or the run's own with a made-up token; what it holds is never told. */
function tokenFileProblem(file: string, root: string): string | undefined {
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return undefined;
  const problem = aRealFileInsideTheRoot(file, root);
  if (problem !== undefined) return `whose token's file ${file} is ${problem}`;
  return KEPT_TOKEN.test(readFileSync(file, 'utf8'))
    ? undefined
    : `whose token's file ${file} holds anything but one header with a made-up token`;
}

/**
 * Tells why the configuration folder's own `.claude.json` is refused: as
 * any configuration file, but that a folder's server may be at the
 * endpoint. `claude mcp` writes the file, so it is no link.
 *
 * @param file - The file.
 * @param at - See {@link AtTheEndpoint}.
 */
export function endpointConfigurationProblem(file: string, at: AtTheEndpoint): string | undefined {
  const problem = aRealFileInsideTheRoot(file, at.root);
  if (problem !== undefined) return `it is ${problem}`;
  if (saysAThingTwice(readFileSync(file, 'utf8'))) return 'it says a thing twice';
  return configurationFileProblem(file, (name, server) =>
    isRecord(server) && server.type === 'http'
      ? entryProblem(name, server, at)
      : mcpServerProblem(server),
  );
}

/**
 * Tells why a configuration file is refused beside an endpoint for what it
 * says beside its servers: variables of its own (`env`), which the agent
 * may take as it starts, the certificate it trusts among them, and which no
 * rule reads.
 *
 * @param file - The file.
 */
export function configurationVariablesProblem(file: string): string | undefined {
  const content = readJson(file);
  return isRecord(content) && Object.hasOwn(content, 'env')
    ? 'it gives variables ("env"), which have no rule there'
    : undefined;
}

/**
 * Lists the servers reached by an address that a configuration file gives
 * its folders: those at the endpoint, once the file passed its rule.
 *
 * @param file - The file.
 * @returns Their names.
 */
export function serversAtTheEndpoint(file: string): string[] {
  const names: string[] = [];
  configurationFileProblem(file, (name, server) => {
    if (isRecord(server) && server.type === 'http') names.push(name);
    return undefined;
  });
  return names;
}

/**
 * Tells whether a JSON text holds more than is read of it: a key given
 * twice, of which another reader may take the first. The agent writes its
 * files as `JSON.stringify` does, so only the spaces may differ.
 *
 * @param text - The text; one that is no JSON says nothing twice.
 */
export function saysAThingTwice(text: string): boolean {
  const withoutSpaces = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (part) =>
    part.startsWith('"') ? part : '',
  );
  try {
    return JSON.stringify(JSON.parse(text)) !== withoutSpaces;
  } catch {
    return false;
  }
}

/** The commands of `claude mcp` that have a rule, and what each is given after `--scope local`. */
const MCP_COMMANDS: Readonly<Record<string, { scoped: boolean; words: readonly string[] }>> = {
  list: { scoped: false, words: [] },
  get: { scoped: false, words: ['name'] },
  'add-json': { scoped: true, words: ['name', 'entry'] },
  remove: { scoped: true, words: ['name'] },
};

/**
 * Tells why a command of the agent's own for its servers (`claude mcp …`),
 * given in place of a session, is refused: any but the four a user's setup
 * needs, each in one form, and an entry that could not stand in the
 * configuration file.
 *
 * @param args - The arguments, `mcp` the first.
 * @param at - See {@link AtTheEndpoint}.
 */
export function mcpCommandProblem(args: readonly string[], at: AtTheEndpoint): string | undefined {
  const [, name = '', ...rest] = args;
  const command = Object.hasOwn(MCP_COMMANDS, name) ? MCP_COMMANDS[name] : undefined;
  if (command === undefined) return `claude mcp ${name}, which has no rule`;
  const isScoped = rest[0] === '--scope' && rest[1] === 'local';
  if (command.scoped && !isScoped) return `claude mcp ${name} without --scope local in those words`;
  const words = command.scoped ? rest.slice(2) : rest;
  const option = words.find((word) => word.startsWith('-'));
  if (option !== undefined) {
    return `claude mcp ${name} with ${JSON.stringify(option)}: only --scope local, once, has a rule`;
  }
  if (words.length !== command.words.length) {
    return `claude mcp ${name} with other words than ${command.words.join(', ') || 'none'}`;
  }
  const [server = '', entry] = words;
  const problem = entry === undefined ? undefined : addedEntryProblem(server, entry, at);
  return problem === undefined ? undefined : `claude mcp ${name} with ${problem}`;
}

function addedEntryProblem(name: string, text: string, at: AtTheEndpoint): string | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(text);
  } catch {
    return 'an entry that is no JSON';
  }
  if (!isRecord(entry) || entry.type !== 'http') return 'no server of type "http"';
  if (saysAThingTwice(text)) return 'an entry that says a thing twice';
  const problem = entryProblem(name, entry, at);
  return problem === undefined ? undefined : `the MCP server ${JSON.stringify(name)}, ${problem}`;
}
