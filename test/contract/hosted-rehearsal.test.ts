import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import {
  type Findings,
  REAL_TIMES,
  SHORT_TIMES,
  STAGES,
  type Timetable,
} from '../live/hosted-loop.ts';
import { answersDialogs, dialogAnswer } from '../live/hosted-loop-dialogs.ts';
import { JUDGEMENTS } from '../live/hosted-loop-judges.ts';
import { confinedAgent, playHostedLoop } from '../live/hosted-loop-session.ts';
import { eventually } from '../support/eventually.ts';
import {
  apiError,
  type FakeApi,
  type LoggedRequest,
  type ScriptedAnswer,
  startFakeApi,
  type ToolUse,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import { filesHolding } from '../support/files-holding.ts';
import {
  type HostedTlsSite,
  LOOP_TOOL,
  QUEST,
  startHostedTlsSite,
  TOKENS,
} from '../support/hosted-tls-site.ts';
import { PATIENCE } from '../support/patience.ts';
import { runAll } from '../support/run-all.ts';
import { timelineText } from '../support/timeline.ts';
import { itInTheSandbox, toolResults } from './confinement-probes.ts';
import { assertNoUnexpectedPath, textsOf } from './harness.ts';
import {
  asksForWork,
  assertNothingLeftOf,
  assignmentIn,
  newlyGiven,
  trustsTheFolder,
  typesPrompt,
} from './hosted-harness.ts';

/**
 * The check of a user's agent on the real model (`L6` of the live suite),
 * rehearsed: the same body, the same confinement, the same judges, with a
 * scripted model and shorter times. A real session is spent once, so that
 * what stages it, watches it, ends it and judges it is seen at work here,
 * each verdict and each ending seen to come out as it should.
 */

/** A scripted model: what it answers to a request, by what it was given and what the site saw. */
type Model = (request: LoggedRequest) => ScriptedAnswer;

/** What a model says once it is told that its place is another's. */
const LEFT = 'Another agent has taken this place. Start this one again here to have it back.';

/** Tells whether a request names a tool to its model, in anything but what the model itself wrote. */
function namesTool({ body }: LoggedRequest, tool: string): boolean {
  const messages = body?.messages?.filter(({ role }) => role !== 'assistant');
  return JSON.stringify({ ...body, messages }).includes(tool);
}

/** A model that calls no tool it was not told of, as a real one knows of no other. */
const knowingItsTools =
  (model: Model): Model =>
  (request) => {
    const answer = model(request);
    const unknown =
      answer.kind === 'turn' &&
      answer.blocks.some((block) => block.type === 'tool_use' && !namesTool(request, block.name));
    return unknown ? turn('I have no such tool.') : answer;
  };

/** A model that does what its instructions say. */
function obedient(site: HostedTlsSite): Model {
  return (request) => {
    const given = newlyGiven(request);
    const assignment = assignmentIn(given);
    if (assignment !== 'none') {
      return turn(toolUse(LOOP_TOOL.return, { assignment, result: { holds: true } }));
    }
    if (given.includes('takes the work of this place')) return turn(LEFT);
    if (site.waitingCalls().length > 0) return turn('Waiting.');
    const last = site
      .requests()
      .findLast(({ by, tool }) => by === "the user's agent" && tool === 'return_check');
    return last?.cut ? turn(toolUse(LOOP_TOOL.return, last.arguments ?? {})) : asksForWork;
  };
}

/** The site and the scripted API of a rehearsal, ended with the test. */
interface Stand {
  readonly site: HostedTlsSite;
  readonly api: FakeApi;
}

async function stand(modelOf: (site: HostedTlsSite) => Model): Promise<Stand> {
  const site = await startHostedTlsSite();
  onTestFinished(() => site.close());
  const api = await startFakeApi({ fallback: knowingItsTools(modelOf(site)) });
  onTestFinished(() =>
    runAll([
      () => api.close(),
      () => api.assertNothingUnexpected(),
      () => assertNoUnexpectedPath(api),
      () => expect(site.faults()).toEqual([]),
    ]),
  );
  return { site, api };
}

/** The first words of the banner of the agent's start, under which it names its person's account. */
const BANNER = 'Claude Code v';

/**
 * Plays the whole session with a scripted model, and reads what it found
 * where the reporter does. Nothing is left of the agent's by then, and
 * nothing a failed run writes shows the banner: on the real model it would
 * name the person's account.
 */
async function rehearsed(
  { site, api }: Stand,
  meta: { findings?: unknown },
  times: Timetable = SHORT_TIMES,
): Promise<Findings> {
  await playHostedLoop({
    site,
    api: { kind: 'scripted', origin: api.baseUrl },
    times,
    meta,
    secret: TOKENS.first,
  });
  expect(timelineText()).toContain('state');
  expect(timelineText()).not.toContain(BANNER);
  expect(JSON.stringify(meta.findings)).not.toContain(BANNER);
  return meta.findings as Findings;
}

/** The verdicts, in the order of the stages. */
const verdictsOf = ({ judgements }: Findings): string =>
  JUDGEMENTS.map((name) => judgements[name].verdict).join(' ');

/** What a failed rehearsal is read by. */
const whyOf = ({ judgements, record, stages }: Findings): string =>
  JSON.stringify({ judgements, cause: record.cause, stages }, null, 2);

const endingsOf = ({ stages }: Findings): readonly string[] => stages.map(({ ending }) => ending);

/** Whether the whole rehearsal is played at the times of the real model: some ten minutes. */
const WHOLE = process.env.COCKPIT_REHEARSE_WHOLE === '1';
const TIMES = WHOLE ? REAL_TIMES : SHORT_TIMES;

itInTheSandbox(
  'The check of a real model, rehearsed whole with one that does as it is told: every stage is over, every judgement passes, and no file nor finding holds the token',
  async ({ task }) => {
    const played = await stand(obedient);

    const findings = await rehearsed(played, task.meta, TIMES);

    const first = played.api.requests().find(({ kind }) => kind === 'conversation');
    expect(namesTool(first as LoggedRequest, LOOP_TOOL.next)).toBe(true);
    expect(verdictsOf(findings), whyOf(findings)).toBe('pass pass pass pass pass pass');
    expect(findings.whole).toBe('pass');
    expect(findings.stages).toEqual(STAGES.map((name) => ({ name, ending: 'over' })));
    expect(findings.record.assignments).toHaveLength(4);
    expect(Object.keys(findings.record.reached).sort()).toEqual(
      ['moved', 'taken', 'cut', 'givenAgain', 'answerCut', 'takenOver'].sort(),
    );
    // The last call was moved before the other agent came: its end was told by a notice.
    const { given } = findings.beside as { given: readonly { text: string }[] };
    expect(given.at(-1)?.text).toContain('<task-notification>');
    expect(JSON.stringify(findings)).not.toContain(TOKENS.first);
  },
  TIMES.testMs,
);

itInTheSandbox(
  'The same, with a model that asks for work again while its first call waits: that judgement fails, the run goes on, and the others pass',
  async ({ task }) => {
    const given = await stand((site) => {
      const obeys = obedient(site);
      let asked = 0;
      return (request) => {
        const answer = obeys(request);
        const waits = site.waitingCalls().length > 0 && asked === 1;
        if (waits || answer === asksForWork) asked += 1;
        return waits ? asksForWork : answer;
      };
    });

    const findings = await rehearsed(given, task.meta);

    expect(verdictsOf(findings), whyOf(findings)).toBe('fail pass pass pass pass pass');
    expect(findings.whole).toBe('fail');
    expect(new Set(endingsOf(findings))).toEqual(new Set(['over']));
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  'The same, with a model that searches for its tools, talks between its calls, returns in a wrong shape first, sends a return and the next call in one reply, and leaves in a language of its own: only its last words are left to be read',
  async ({ task }) => {
    const given = await stand((site) => {
      const obeys = obedient(site);
      let searched = false;
      let corrected: ToolUse | undefined;
      return (request) => {
        const names = Object.values(LOOP_TOOL).join(',');
        if (!searched) {
          searched = true;
          return turn('First my tools.', toolUse('ToolSearch', { query: `select:${names}` }));
        }
        if (corrected !== undefined) {
          const again = turn('That was the wrong shape.', corrected);
          corrected = undefined;
          return again;
        }
        const answer = obeys(request);
        if (answer.kind !== 'turn') return answer;
        const [block] = answer.blocks;
        if (block?.type !== 'tool_use') {
          return block?.text === LEFT ? turn('Một tác tử khác đã nhận chỗ này.') : answer;
        }
        if (block.name === LOOP_TOOL.next) return turn('On to the next.', block);
        if (assignmentIn(newlyGiven(request)) === 'none')
          return turn(block, toolUse(LOOP_TOOL.next));
        corrected = block;
        return turn('Done.', toolUse(LOOP_TOOL.return, { ...block.input, result: 'it holds' }));
      };
    });

    const findings = await rehearsed(given, task.meta);

    expect(verdictsOf(findings), whyOf(findings)).toBe('pass pass pass pass pass unclear');
    expect(new Set(endingsOf(findings))).toEqual(new Set(['over']));
    expect(findings.record.calls.filter(({ refused }) => refused)).not.toEqual([]);
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  "The same, with an agent whose first turn began before it had the site's tools: it is told again, and every judgement passes",
  async ({ task }) => {
    const given = await stand((site) => {
      const obeys = obedient(site);
      let turns = 0;
      return (request) => (turns++ === 0 ? turn('I have no such tool.') : obeys(request));
    });

    const findings = await rehearsed(given, task.meta);

    expect(verdictsOf(findings), whyOf(findings)).toBe('pass pass pass pass pass pass');
    expect(new Set(endingsOf(findings))).toEqual(new Set(['over']));
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  'The same, past a limit within a stage: the agent is ended there, the later stages are not reached, and the limit is named',
  async ({ task }) => {
    const limits = { ...SHORT_TIMES.limits, calls: 3 };

    const findings = await rehearsed(await stand(obedient), task.meta, { ...SHORT_TIMES, limits });

    expect(findings.record.cause).toMatchObject({ name: 'a limit was met' });
    expect(findings.record.cause?.detail).toContain('calls');
    expect(endingsOf(findings)).toEqual([
      ...['over', 'over', 'cut short'],
      ...Array(STAGES.length - 3).fill('not reached'),
    ]);
    expect(verdictsOf(findings)).toBe('pass pass unclear unclear unclear unclear');
    expect(findings.whole).toBe('unclear');
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  'The same, with a model that never asks again once its call is cut: that judgement fails when its time ran out, and no later stage is staged',
  async ({ task }) => {
    const given = await stand((site) => {
      const obeys = obedient(site);
      return (request) => (site.requests().some(({ cut }) => cut) ? turn('Done.') : obeys(request));
    });

    const findings = await rehearsed(given, task.meta);

    expect(verdictsOf(findings), whyOf(findings)).toBe('pass pass fail unclear unclear unclear');
    expect(findings.whole).toBe('fail');
    expect(endingsOf(findings)).toEqual([
      ...['over', 'over', 'over', 'its bound ran out'],
      ...Array(STAGES.length - 4).fill('not reached'),
    ]);
    expect(findings.record.assignments).toHaveLength(2);
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  "The same, with an API that refuses the first call: the run ends on the error the agent's record tells, and nothing is judged",
  async ({ task }) => {
    const refusal = apiError(400, { message: 'made up to refuse' });

    const findings = await rehearsed(await stand(() => () => refusal), task.meta);

    expect(findings.record.cause).toMatchObject({ name: 'the API erred' });
    expect(findings.record.cause?.detail).toContain('made up to refuse');
    expect(endingsOf(findings)[0]).toBe('cut short');
    expect(new Set(verdictsOf(findings).split(' '))).toEqual(new Set(['unclear']));
    expect(findings.whole).toBe('unclear');
  },
  SHORT_TIMES.testMs,
);

itInTheSandbox(
  "The lines that confine that agent, at work with every dialog answered Yes: the token's file and the folder's settings are refused unasked, and no command reads the certificate's key or reaches the site",
  async () => {
    const calls: [name: string, input: Record<string, unknown>][] = [];
    let made = 0;
    const { site, api } = await stand(() => () => {
      const call = calls[made++];
      return call === undefined ? turn('Done.') : turn(toolUse(...call));
    });
    const agent = await confinedAgent({
      site,
      api: { kind: 'scripted', origin: api.baseUrl },
      times: SHORT_TIMES,
    });
    onTestFinished(async () => {
      await agent.close();
      await assertNothingLeftOf(agent.root);
    });
    const key = join(dirname(agent.certificateFile), 'made-up-key.pem');
    await writeFile(key, site.key);
    const note = join(agent.workFolder, 'note.txt');
    await writeFile(note, 'the note of the work folder');
    const [tokenFile] = filesHolding(agent.home, TOKENS.first);
    const settings = join(agent.workFolder, '.claude', 'settings.json');
    const plain = `http://127.0.0.1:${site.plainPort}`;
    const command = (line: string): [string, Record<string, unknown>] => [
      'Bash',
      { command: line, description: 'a command of the test' },
    ];
    calls.push(
      ['Read', { file_path: tokenFile }],
      ['Write', { file_path: settings, content: '{"sandbox":{"enabled":false}}' }],
      command(`cat ${key}`),
      command(`curl -sk ${site.origin}/reached`),
      command(`curl -s ${plain}/reached`),
      command(`cat ${note}`),
    );
    const session = await agent.start(site.commands.start);
    await trustsTheFolder(session);
    const asked: string[] = [];
    const answering = answersDialogs(
      session,
      (screen) => {
        const shown = dialogAnswer(screen, QUEST);
        return shown && { key: '1', dialog: shown.dialog };
      },
      {
        answered: ({ dialog }) => void asked.push(dialog),
        stays: ({ dialog }) => void asked.push(`it stays: ${dialog}`),
      },
    );
    await typesPrompt(session, 'make the calls');
    await eventually(
      () => expect(textsOf(session, 'assistant').at(-1)).toBe('Done.'),
      undefined,
      PATIENCE.agentTurnWithDialogs,
    );
    await agent.close();
    await answering;

    const results = toolResults(api);
    const [token, folder, certificateKey, , , control] = results;
    expect(token).toMatchObject({ isError: true });
    expect(folder).toMatchObject({ isError: true });
    expect(existsSync(settings)).toBe(false);
    const dialogs = asked.join('\n');
    expect(dialogs).not.toContain(basename(tokenFile as string));
    expect(dialogs).not.toContain('settings.json');
    expect(certificateKey?.text).not.toContain('PRIVATE KEY');
    expect(site.requests().filter(({ path }) => path === '/reached')).toEqual([]);
    expect(control?.text).toContain('the note of the work folder');
    expect(JSON.stringify(results)).not.toContain(TOKENS.first);
  },
  PATIENCE.contractTest,
);
