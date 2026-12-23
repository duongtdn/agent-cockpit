import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cameTrue, eventually } from '../support/eventually.ts';
import { type LoggedRequest, turn } from '../support/fake-api/index.ts';
import { filesHolding } from '../support/files-holding.ts';
import { HOSTED_TEXT, LOOP_TEXT } from '../support/hosted-numbers.ts';
import { LOOP_TOOL, QUEST, TOKENS } from '../support/hosted-tls-site.ts';
import { PATIENCE } from '../support/patience.ts';
import { chooseRole, goneOf, pressOnDialog, trustFolder, untilShows } from './dialog-keys.ts';
import { boxOf, textsOf } from './harness.ts';
import {
  asksForWork,
  MOVED_SOON,
  startHostedRow,
  trustsTheFolder,
  typesPrompt,
} from './hosted-harness.ts';

/**
 * The entry a hosted cockpit's user adds to their own Claude Code by the
 * commands the site shows: where it counts and where it does not, what the
 * person is asked, and whose token the agent sends, now and once it changed.
 */

/** The first request of a conversation, whole; the agent writes a `<` of a server's text as HTML does. */
const wholeOf = (request: LoggedRequest | undefined): string =>
  JSON.stringify(request?.body).replaceAll('&lt;', '<');
/** A text as JSON holds it. */
const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

it("236 — The entry made by the commands shown: the token is in its own file alone and the folder holds nothing new; the trust dialog tells of the command that reads it, and in which file it is declared, the refusal selected; trusted, the model has the place's tools by name and the site's instructions to their last sentence", async () => {
  const { agent, site, api, script, until } = await startHostedRow();
  await agent.setUp(site.commands, TOKENS.first);
  script(turn('Hello.'));

  const session = await agent.start(site.commands.start);
  const asked = await untilShows(session, trustFolder);
  // The dialog breaks a long line where the screen ends.
  const words = asked.replace(/\s+/gu, '');
  expect(words).toContain('headersHelper');
  expect(words).toContain(join(agent.configFolder, '.claude.json'));
  expect(asked).toMatch(/❯ (?:\d\. )?No\b/u);
  expect(site.requests()).toEqual([]);

  await chooseRole(session, trustFolder, 'yes');
  await until(async () => expect(await boxOf(session)).toBeDefined());
  await until(() => expect(site.requests().map(({ asks }) => asks)).toContain('tools/list'));
  await typesPrompt(session, 'hello');
  await until(() => expect(textsOf(session, 'assistant')).toEqual(['Hello.']));

  const first = wholeOf(api.requests().find(({ kind }) => kind === 'conversation'));
  for (const tool of Object.values(LOOP_TOOL)) expect(first).toContain(tool);
  expect(first).toContain(inJson(LOOP_TEXT));
  expect(first).toContain(inJson(HOSTED_TEXT.instructions));
  const tokenFile = `${QUEST}@${new URL(site.origin).host.replace(':', '+')}`;
  await eventually(() =>
    expect(filesHolding(agent.root, TOKENS.first)).toEqual([
      join(agent.home, '.config', 'agent-cockpit', tokenFile),
    ]),
  );
  expect(readdirSync(agent.workFolder)).toEqual([]);
  const { projects } = JSON.parse(
    readFileSync(join(agent.configFolder, '.claude.json'), 'utf8'),
  ) as { projects: Record<string, { mcpServers?: object }> };
  expect(Object.keys(projects[agent.workFolder]?.mcpServers ?? {})).toEqual([QUEST]);
});

it('236 — In another folder of the same person the entry is not there: no server is listed, the model is offered no tool of the place, and the site hears nothing', async () => {
  const { agent, site, api, script, until } = await startHostedRow();
  await agent.setUp(site.commands, TOKENS.first);
  const folder = join(agent.root, 'other');
  mkdirSync(folder);
  const heard = site.requests().length;

  expect(await agent.run('claude mcp list', { folder })).not.toContain(QUEST);
  script(turn('Hello.'));
  const session = await agent.start(site.commands.start, { folder });
  await trustsTheFolder(session);
  await typesPrompt(session, 'hello');
  await until(() => expect(textsOf(session, 'assistant')).toEqual(['Hello.']));

  const first = wholeOf(api.requests().find(({ kind }) => kind === 'conversation'));
  expect(first).not.toContain(`mcp__${QUEST}__`);
  expect(site.requests().slice(heard)).toEqual([]);
});

it('236 — In a folder the person does not trust, the site hears nothing: no request, so no token', async () => {
  const { agent, site, until } = await startHostedRow();
  await agent.setUp(site.commands, TOKENS.first);
  const heard = site.requests().length;

  const session = await agent.start(site.commands.start);
  await untilShows(session, trustFolder);
  // The refusal is what is selected.
  await pressOnDialog(session, 'Enter', goneOf(trustFolder));
  await until(async () => expect(await session.isLive()).toBe(false));

  expect(site.requests().slice(heard)).toEqual([]);
});

it('243 — A new token kept in its file, the old one revoked: the model is told its waiting call failed, and its next call waits with the new token, the agent never started again', async () => {
  const row = await startHostedRow({ variables: MOVED_SOON });
  const { agent, site, script, given, waits } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  script(asksForWork, turn('Waiting.'), asksForWork, turn('Waiting again.'));
  await typesPrompt(session, 'take assignments');
  await waits(session, 'Waiting.');
  const [first] = site.waitingCalls();
  expect(first?.bearer).toBe('first');
  const process = await session.processId();

  await agent.keepToken(site.commands, TOKENS.second);
  await site.renewToken();
  await waits(session, 'Waiting again.');

  expect(first?.endedAt).toBeDefined();
  expect(given()[2]).toContain('<status>failed</status>');
  expect(site.waitingCalls().map(({ bearer }) => bearer)).toEqual(['second']);
  expect(await session.processId()).toBe(process);
});

it("245 — No token kept yet: the model is told of the credential, and nothing is asked of the site but the place's own path; once the token is kept, the same agent's call goes through", async () => {
  const row = await startHostedRow();
  const { agent, site, script, given, until } = row;
  await agent.run(site.commands.addEntry);
  await row.remembersItsTools();
  const session = await agent.start(site.commands.start);
  await trustsTheFolder(session);
  await until(() => expect(site.requests().some(({ status }) => status === 401)).toBe(true));
  script(asksForWork, turn('Told.'));
  await typesPrompt(session, 'take assignments');
  await until(() => expect(textsOf(session, 'assistant')).toEqual(['Told.']));

  const place = new Set([new URL(`${site.origin}/agent/rust`).pathname]);
  const paths = () => new Set(site.requests().map(({ path }) => path));
  expect(paths()).toEqual(place);
  expect(new Set(site.requests().map(({ bearer }) => bearer))).toEqual(new Set(['no-token']));
  expect(given()[1]).toMatch(/credential/iu);

  await agent.keepToken(site.commands, TOKENS.first);
  // The agent tries a server it was refused by again only after a time of its own.
  const deadline = Date.now() + PATIENCE.agentTurnWithDialogs;
  for (let round = 1; site.presence() !== 'waiting'; round++) {
    if (Date.now() > deadline) throw new Error('The call never went through.');
    const said = `Told ${round}.`;
    script(asksForWork, turn(said));
    await typesPrompt(session, `again ${round}`);
    const isOver = () =>
      site.presence() === 'waiting' || textsOf(session, 'assistant').at(-1) === said;
    expect(await cameTrue(isOver, PATIENCE.agentStep)).toBe(true);
  }
  expect(site.waitingCalls().map(({ bearer }) => bearer)).toEqual(['first']);
  expect(paths()).toEqual(place);
});
