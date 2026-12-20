import { expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import type { TranscriptEntry } from '../support/agent-session.ts';
import { eventually } from '../support/eventually.ts';
import { apiError, heldTurn, turn } from '../support/fake-api/index.ts';
import type { AgentSession } from '../support/real-agent/runner.ts';
import { recordTranscript } from '../support/transcript-recording.ts';
import {
  type ContractCockpit,
  type HookPayload,
  SAID_KEY,
  sessionAfter,
  startContractCockpit,
} from './cockpit-harness.ts';
import {
  isRecordOf,
  localCommandCaveat,
  localCommandError,
  localCommandName,
  localCommandOutput,
  localCommandTags,
  type RecordSignal,
  recordedIn,
  untilRecorded,
} from './dialog-keys.ts';
import { inputBoxText, spinnerRow } from './harness.ts';

const driver = claudeCode();

/** Waits until the agent shows that it works: the spinner's row above the input box. */
function untilBusy(session: AgentSession): Promise<void> {
  return eventually(async () => expect(spinnerRow(await session.screen())).toBeDefined());
}

/** A person's draft typed while the agent compacts. */
const DRAFT = 'my draft';

/** Types {@link DRAFT} into the box of an agent at work, and waits for the box to show it. */
async function typeADraft(session: AgentSession): Promise<void> {
  await session.type(DRAFT);
  await eventually(async () => expect(inputBoxText(await session.screen())).toBe(DRAFT));
}

/** A compaction a person asks for, met by a cockpit with the driver's own launch and hooks. */

it('16 — /compact fires PreCompact and PostCompact, and no turn hooks', async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the summary each of the compaction's two requests writes.
  cockpit.api.script(turn('Something to compact.'), turn('The summary.'), turn('The summary.'));

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  const began = await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const busy = await sessionAfter(cockpit, 'busy', from);
  const after = await sessionAfter(cockpit, 'idle', from);
  const hooks = cockpit.timeline
    .slice(from)
    .flatMap((moment) => ('hook' in moment ? [moment.hook] : []));

  expect(began).toMatchObject({ hook_event_name: 'PreCompact', trigger: 'manual' });
  expect(hooks.map((hook) => hook.hook_event_name)).toEqual(
    expect.arrayContaining(['PreCompact', 'PostCompact']),
  );
  expect(hooks.map((hook) => hook.hook_event_name)).not.toContain('UserPromptSubmit');
  expect(hooks.map((hook) => hook.hook_event_name)).not.toContain('Stop');
  expect(hooks.find((hook) => hook.hook_event_name === 'PostCompact')).toMatchObject({
    trigger: 'manual',
  });
  // The compaction kept the idle session it found, with its idle time.
  expect(busy.state).toBe('busy');
  expect(after).toMatchObject({ state: 'idle', since: before.since });
});

it('94 — Esc while /compact runs ends it with no PostCompact, and the input box comes back with no spinner above it; the session returns to the idle session it left', async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the compaction's first request, held until the Esc.
  cockpit.api.script(turn('Something to compact.'), heldTurn());

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const held = await cockpit.api.heldRequest();
  const session = cockpit.terminal(SAID_KEY);
  await untilBusy(session);
  const escAt = cockpit.timeline.length;
  await session.press('Escape');
  const after = await sessionAfter(cockpit, 'idle', escAt);
  const hooks = cockpit.timeline
    .slice(from)
    .flatMap((moment) => ('hook' in moment ? [moment.hook.hook_event_name] : []));
  const statesBeforeTheEsc = cockpit.timeline
    .slice(from, escAt)
    .flatMap((moment) => ('session' in moment ? [moment.session.state] : []));

  expect(await held.ended).toBe('client-gone');
  expect(hooks).toContain('PreCompact');
  expect(hooks).not.toContain('PostCompact');
  expect(statesBeforeTheEsc).toEqual(['busy']);
  const screenAfter = await session.screen();
  expect(inputBoxText(screenAfter)).toBeDefined();
  expect(spinnerRow(screenAfter)).toBeUndefined();
  // The compaction kept the idle session it found, with its idle time.
  expect(after).toEqual(before);
});

/** The text of a transcript's entry: a `system` entry's own, a `user` message's when it is one text. */
function entryText(entry: TranscriptEntry): string | undefined {
  if (typeof entry.content === 'string') return entry.content;
  const message = entry.message as { content?: unknown } | undefined;
  return typeof message?.content === 'string' ? message.content : undefined;
}

/** Waits until the transcript holds a record of each of the kinds given, one after the other. */
async function untilRecordedAs(session: AgentSession, ...kinds: RecordSignal[]): Promise<void> {
  for (const kind of kinds) await untilRecorded(session, kind);
}

/** Every record a local command leaves, its own entry too: what the row reads in the order it was written. */
const COMMAND_RECORDS: RecordSignal = {
  ...localCommandTags,
  name: 'a local command’s records',
  words: [...localCommandTags.words, ...localCommandName.words],
};

/** What a record of a local command is, by the signal that reads it. */
const KINDS = [
  ['caveat', localCommandCaveat],
  ['command', localCommandName],
  ['output', localCommandOutput],
  ['error', localCommandError],
] as const;

/** The records of the local commands a session's transcript holds, each by its kind, in order. */
function commandRecords(session: AgentSession): string[] {
  return recordedIn(session, COMMAND_RECORDS).map(
    (text) => KINDS.find(([, signal]) => isRecordOf(text, signal))?.[0] ?? 'other',
  );
}

/** The hooks read since a moment of the timeline. */
function hooksSince(cockpit: ContractCockpit, from: number): HookPayload[] {
  return cockpit.timeline.slice(from).flatMap((moment) => ('hook' in moment ? [moment.hook] : []));
}

it("123 — A /compact that fails on an API error fires PreCompact, then StopFailure carrying an agent_id that no SubagentStart named, and no PostCompact; the transcript records the command with <local-command-stderr>; the driver reads the StopFailure as the compaction's end: the session returns to the idle session it left", async () => {
  // The compaction's request is not tried again.
  const cockpit = await startContractCockpit({
    shim: { variables: { CLAUDE_CODE_MAX_RETRIES: '0' } },
  });
  cockpit.api.script(turn('Something to compact.'), apiError(500));

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const after = await sessionAfter(cockpit, 'idle', from);
  const hooks = hooksSince(cockpit, from);
  await untilRecordedAs(
    cockpit.terminal(SAID_KEY),
    localCommandCaveat,
    localCommandName,
    localCommandError,
  );
  const entries = commandRecords(cockpit.terminal(SAID_KEY));

  expect(hooks.map((hook) => hook.hook_event_name)).toEqual(['PreCompact', 'StopFailure']);
  expect(hooks[1]).toMatchObject({ error: 'server_error', agent_id: expect.any(String) });
  expect(hooks[1]).not.toHaveProperty('agent_type');
  expect(entries).toEqual(['caveat', 'command', 'error']);
  expect(cockpit.states(SAID_KEY).slice(-2)).toEqual(['busy', 'idle']);
  // The compaction kept the idle session it found, with its idle time.
  expect(after).toEqual(before);
});

it("124 — Esc while /compact runs, the input box empty, fires no PostCompact and no StopFailure, and the transcript records nothing of it; the command is back in the box, the driver's sign of the compaction's end: the session returns to the idle session it left, the command left in the box", async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the compaction's first request, held until the Esc; then the next turn.
  cockpit.api.script(turn('Something to compact.'), heldTurn(), turn('Going on.'));

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const held = await cockpit.api.heldRequest();
  const session = cockpit.terminal(SAID_KEY);
  await untilBusy(session);
  await session.press('Escape');
  const after = await sessionAfter(cockpit, 'idle', from);
  const screen = await session.screen();
  const hooks = hooksSince(cockpit, from).map((hook) => hook.hook_event_name);
  // The app's next prompt is taken; an entry of the command's, written late, would come before its own.
  const fromNext = cockpit.timeline.length;
  const next = await cockpit.say('go on');
  await sessionAfter(cockpit, 'idle', fromNext);

  expect(await held.ended).toBe('client-gone');
  expect(hooks).toEqual(['PreCompact']);
  // The compaction kept the idle session it found, with its idle time.
  expect(after).toEqual(before);
  expect(driver.screenStateSigns.compactionWithdrawn(screen)).toBe(true);
  expect(next).toMatchObject({ action: 'sent' });
  expect(commandRecords(session)).toEqual([]);
});

it("124 — Esc while /compact runs, a draft in the input box, fires no PostCompact and no StopFailure; the transcript records the command, its caveat first; the driver reads it as the compaction's end: the session returns to the idle session it left, the draft kept", async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the compaction's first request, held until the Esc.
  cockpit.api.script(turn('Something to compact.'), heldTurn());

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const held = await cockpit.api.heldRequest();
  const session = cockpit.terminal(SAID_KEY);
  await typeADraft(session);
  await session.press('Escape');
  const after = await sessionAfter(cockpit, 'idle', from);
  await untilRecordedAs(session, localCommandCaveat, localCommandName, localCommandOutput);
  const entries = commandRecords(session);

  expect(await held.ended).toBe('client-gone');
  expect(hooksSince(cockpit, from).map((hook) => hook.hook_event_name)).toEqual(['PreCompact']);
  expect(entries).toEqual(['caveat', 'command', 'output']);
  expect(inputBoxText(await session.screen())).toBe(DRAFT);
  // The compaction kept the idle session it found, with its idle time.
  expect(after).toEqual(before);
});

it('226 — cockpit.interrupt while /compact runs: interrupted, the session back to the idle session it left, the command cleared from the input box', async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the compaction's first request, held until the interrupt.
  cockpit.api.script(turn('Something to compact.'), heldTurn());

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const held = await cockpit.api.heldRequest();
  const session = cockpit.terminal(SAID_KEY);
  await untilBusy(session);
  const interrupted = await cockpit.interrupt(SAID_KEY);
  const after = await sessionAfter(cockpit, 'idle', from);

  expect(await held.ended).toBe('client-gone');
  expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
  expect(after).toEqual(before);
  expect(inputBoxText(await session.screen())).toBe('');
});

it("125 — /context, then /compact submitted at once: /context records its output, with no caveat, whenever it lands, and the session stays busy while the compaction runs; an Esc's caveat, a draft in the input box, recorded after the compaction began, is what returns the session to the idle session it left", async () => {
  const cockpit = await startContractCockpit();
  // A turn to compact, then the compaction's first request, held until the Esc.
  cockpit.api.script(turn('Something to compact.'), heldTurn());

  await cockpit.say('say one line');
  const before = await cockpit.sessionIn(SAID_KEY, 'idle');
  const session = cockpit.terminal(SAID_KEY);
  const fromContext = cockpit.timeline.length;
  await session.type('/context');
  await session.press('Enter');
  // Taken once the box lets it go: /compact typed now is a command of its own.
  await eventually(async () =>
    expect(inputBoxText(await session.screen()) ?? '/context').not.toContain('/context'),
  );
  const from = cockpit.timeline.length;
  await cockpit.submitInTerminal(SAID_KEY, '/compact', 'PreCompact');
  const held = await cockpit.api.heldRequest();
  const compacting = await sessionAfter(cockpit, 'busy', from);
  // The driver has read /context's output, whenever it was written.
  await eventually(() =>
    expect(
      cockpit.timeline
        .slice(fromContext)
        .some(
          (moment) =>
            'told' in moment &&
            moment.told.some((event) => event.type === 'command-done' && event.entry === 'result'),
        ),
    ).toBe(true),
  );
  // Over a draft: the Esc's end is the transcript's to tell.
  await typeADraft(session);
  const escAt = cockpit.timeline.length;
  await session.press('Escape');
  const after = await sessionAfter(cockpit, 'idle', escAt);
  await untilRecordedAs(session, localCommandName, localCommandOutput, localCommandCaveat);
  const caveat = await eventually(() => {
    const written = session
      .transcript()
      .filter((entry) => isRecordOf(entryText(entry) ?? '', localCommandCaveat));
    expect(written).toHaveLength(1);
    return written[0];
  });
  const statesBeforeTheEsc = cockpit.timeline
    .slice(from, escAt)
    .flatMap((moment) => ('session' in moment ? [moment.session.state] : []));

  expect(await held.ended).toBe('client-gone');
  await eventually(() => expect(commandRecords(session)).toHaveLength(5));
  recordTranscript('local-commands', session, cockpit.root);
  expect(commandRecords(session)).toEqual(['command', 'output', 'caveat', 'command', 'output']);
  expect(statesBeforeTheEsc).toEqual(['busy']);
  expect(Date.parse(String(caveat?.timestamp))).toBeGreaterThanOrEqual(
    Date.parse(compacting.since),
  );
  // The compaction kept the idle session it found, with its idle time.
  expect(after).toEqual(before);
});
