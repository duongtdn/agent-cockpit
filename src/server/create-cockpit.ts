import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { z } from 'zod';
import {
  createFailureReport,
  type FailureReport,
  type InternalFailure,
} from '../channel-server/failures.js';
import { PACKAGE_VERSION } from '../channel-server/package-version.js';
import type { FollowedChannel } from '../channel-server/page-channel.js';
import type {
  ActivityHistoryOptions,
  ActivityPage,
  ActivitySnapshot,
  LiveActivityEvent,
} from '../shared/activity.js';
import type { Ask, AskAnswer, AskSettled } from '../shared/ask.js';
import type { ServerChannelMembers, ServerChannelMembersOf } from '../shared/channel.js';
import { type ChannelShape, callKindOf, toolNamesOf } from '../shared/channel-shape.js';
import { CockpitError } from '../shared/cockpit-error.js';
import type { Choice, JobDescription } from '../shared/job.js';
import type {
  EndResult,
  InterruptResult,
  OpenOptions,
  OpenResult,
  RemoveResult,
  RunOptions,
  RunResult,
  SendResult,
  Session,
} from '../shared/session.js';
import { createActivity } from './activity/activity.js';
import { createActivityHistory } from './activity/history.js';
import { type AgentListener, openAgentListener } from './agent-listener/agent-listener.js';
import {
  type AgentStatus,
  type CockpitStatus,
  createAgentStatus,
  type UntestedVersion,
} from './agent-status.js';
import { APP_PORT_SOURCE, createAppPorts, type LearnsAppPorts } from './app-ports.js';
import { answerRulesOf } from './asks/answer-rules.js';
import { Asks } from './asks/asks.js';
import {
  type CheckedCockpitOptions,
  type CockpitOptions,
  checkCockpitOptions,
  jobPartIssues,
  unitsOfWorkLimits,
} from './cockpit-options.js';
import { confinementReader, givenAndRealPaths, holdsRuleSyntax } from './confinement.js';
import { CHANNEL_PATH } from './driver.js';
import { createHandler } from './http/handler.js';
import { carriesAppToken, type RequestHeaders } from './http/request-token.js';
import { describeJob } from './job-descriptions.js';
import { choicesOf } from './job-options.js';
import { type Job, jobOf } from './jobs.js';
import { makeOneShot, type OneShotOptions, type OneShotResult } from './one-shot.js';
import { runProgram } from './program-run.js';
import { loadPty, type SpawnPty } from './session-host/pty.js';
import type { SessionHost } from './session-host/session-host.js';
import { SessionHostError } from './session-host/session-host-error.js';
import { createTmuxSessionHost } from './session-host/tmux-session-host.js';
import { createJobRuns } from './sessions/job-runs.js';
import { findLiveSession, findLiveSessions } from './sessions/live-sessions.js';
import {
  createSessionChannels,
  noChannel,
  type SessionChannels,
  type UntypedChannelMembers,
} from './sessions/session-channels.js';
import { createSessions, type Sessions } from './sessions/sessions.js';
import { openUnitsOfWork, type UnitsOfWork } from './sessions/units-of-work.js';
import { openAppToken } from './state/app-token.js';
import { takeAppLock } from './state/lock.js';
import { UntrustedStateError } from './state/own-files.js';
import { openRecordStore } from './state/records.js';
import { openStateFolder, stateFolderPath } from './state/state-folder.js';
import { cockpitStateRoot } from './state/state-root.js';
import { createTerminalHolds } from './terminal-hold.js';

/** The fragment's key that carries the app's token in the page's link. */
const LINK_KEY = 'cockpit';

/** What a cockpit has whatever its channel's declaration. */
export interface CockpitCore {
  /**
   * Runs a job: checks its arguments against the job's schema and each
   * value against its field's option source, derives the key and the
   * folder, and acts by the state of the key's unit of work. Calls on one
   * key run one at a time, each on the state the one before left.
   *
   * | State | Run |
   * |---|---|
   * | no record | Starts the agent with the prompt (`started`). |
   * | `ended` | Resumes the conversation with the prompt (`resumed`); starts a new one when the job is `fresh` (`started`, `fresh`), or when the agent no longer keeps it (`conversation-gone`). |
   * | `idle` | Types the prompt, the person's draft kept (`sent`). Launched with other settings (another job of the key, or the job changed): ended (`restarted`), then resumed with the run's settings and prompt (`resumed`, `settings-changed`). |
   * | `starting`, `busy`, `waiting` | Refused `wrong-state`. |
   *
   * A job with no prompt starts or resumes with none, and on a live
   * session has nothing to send (`nothing-to-send`, with the state),
   * unless its settings differ from an `idle` session's: then it is
   * restarted with none (`resumed`, `settings-changed`). With `fresh`, a
   * new conversation (`started`, `fresh-on-request`): a live `idle`,
   * `busy` or `waiting` session is ended first (a turn interrupted first,
   * as `end` does), `starting` refused. A fresh start, either way, records
   * the folder its job gives now.
   * A launch resolves once the session leaves `starting`: `busy` once the
   * agent took the prompt, `idle` for a job without one, `waiting` while a
   * start-up dialog waits for the person in the terminal, `ended` when the
   * agent exited before it took the prompt (`declined` when the person
   * left a dialog). A prompt too long for the agent's command line is
   * typed once the agent started: the run settles once the agent took it,
   * or the session ended (`ended`, whatever ended it), and fails as a send
   * does when it did not (the session `idle`, in its conversation, the run
   * not kept in the key's history). A start-up dialog shown before it is
   * typed parks the run: the session, `waiting`, is recorded at once and
   * the key's turn freed, so that the calls asked meanwhile act on it (a
   * `fresh` run or open ends it); the run's history entry is written once
   * it settles, in the order the calls were asked. A start that ended a session lists the background
   * tasks it stopped (`stoppedTasks`).
   *
   * @param jobId - The job's id.
   * @param args - The job's arguments.
   * @param options - `fresh`: start a new conversation for the key.
   * @returns What the run did, and the state it left the session in.
   * @throws `CockpitError` `unknown-job`, `invalid-arguments` (also for a
   * prompt that is empty or only whitespace); `not-a-choice` for a value
   * not among its field's choices; `folder-outside-app` when the job's
   * folder lies outside the app's; `folder-changed` when it is not the
   * folder the key's record keeps (never on a fresh start);
   * `prompt-too-long` over 100,000 characters; `wrong-state`;
   * `prompt-not-taken`; `session-cap-reached` at the cap with no session
   * to end; `invalid-options` when the job's driver part does not fit, or
   * opens the network of a cockpit opened beyond loopback that the app did
   * not accept, or when the environment the launch starts from keeps the
   * driver from confining its agent (500 on the wire); `agent-not-found`
   * when no agent is found on the launch's `PATH`, or the one found cannot
   * be run (it fails, hangs or prints no version to `--version`);
   * `agent-too-old` when it is older than the driver's tested range (a
   * newer one, or a suffixed build, runs, and `untested-version` tells it
   * once); `sandbox-unavailable` when the app asked for the agent's
   * sandbox and it cannot run; `unobservable` when the agent reported
   * nothing and its session was ended; `no-app-port` when no port of the
   * app's browser-facing server is known, so the session's sandbox could
   * not be kept from it. What the job's option sources and `directory`
   * throw. An `Error` with no code when the cockpit is closed before the
   * run settles, or was closed before it (500 on the wire): an agent
   * already started goes on in tmux.
   */
  run(jobId: string, args: unknown, options?: RunOptions): Promise<RunResult>;
  /**
   * Sends a prompt to a unit of work: typed into its `idle` session, the
   * person's draft kept (`sent`); an `ended` one resumed with the prompt at
   * launch and the settings of the key's last run, its job as the app
   * defines it now with its recorded arguments, every check of a run made
   * again (`resumed`; `started`, `conversation-gone` when the agent no
   * longer keeps the conversation). A send never begins a unit of work.
   *
   * @param key - The unit of work's key.
   * @param prompt - The prompt, at most 100,000 characters.
   * @returns What the send did and the state it left the session in.
   * @throws `CockpitError` `invalid-arguments` for a prompt that is empty
   * or only whitespace; `prompt-too-long`; `unknown-key` for a key with
   * no record, or whose history keeps no run; `unknown-job` when the job
   * of its last run is gone; `wrong-state` on `starting`, `busy` or
   * `waiting`, on a session being ended, or when the typing met anything
   * but the input box (its message says where the person's draft is when
   * it could not be put back); `prompt-not-taken`; and what a run throws.
   */
  send(key: string, prompt: string): Promise<SendResult>;
  /**
   * Opens a unit of work to type in: its `ended` session resumed with no
   * prompt and the settings of its last run, every check of a run made
   * again (`resumed`; `started`, `conversation-gone`). A live session, or a
   * key with no record, has nothing to open (`nothing-to-open`, with the
   * state when there is one). The open is kept in the key's history.
   *
   * @param key - The unit of work's key.
   * @param options - `fresh`: start a new conversation for the key
   * (`started`, `fresh-on-request`), ending its live session first.
   * @returns What the open did and the state it left the session in.
   * @throws `CockpitError` `unknown-job` when the job of its last run is
   * gone; `wrong-state` with `fresh` on `starting`; and what a run throws.
   */
  open(key: string, options?: OpenOptions): Promise<OpenResult>;
  /**
   * Interrupts the turn of a unit of work's session, once the calls asked
   * before it on the key settled: a send under way is waited for, and the
   * turn it began is the one interrupted. The turn is stopped once, never
   * again whatever follows: a turn that holds an ask the app can answer by
   * the driver's reply to the oldest such ask (for Claude Code, a denial
   * that interrupts), no key pressed, every ask of the turn settled
   * `cancelled`; else, one waiting on an ask answerable in the terminal
   * only, by the driver's keys for it (one Esc); else by its keys for a
   * `busy` turn (one Esc). A reply not confirmed within the driver's bound
   * is followed by the `busy` turn's keys, once, and the bound again: after
   * a person's Yes in the terminal the agent no longer reads the hook the
   * reply went to, though the ask stays pending until the tool has run.
   *
   * | State | Interrupt |
   * |---|---|
   * | `busy`, `waiting` on an ask, or on a channel request | The turn stopped: `interrupted` once the driver confirms the session `idle`. |
   * | `waiting` in the terminal on no ask (a start-up dialog, a panel, a screen the driver cannot read) | Nothing to interrupt, no key pressed: a person must act there. |
   * | `idle`, `ended`, no record | Nothing to interrupt. |
   * | `starting` | Refused `wrong-state`. |
   *
   * A prompt the agent took but had not begun on, withdrawn by the
   * interrupt into an empty input box, is cleared from the box; so is one
   * a person's Esc in the terminal withdrew while the interrupt waited,
   * which cannot be told from the cockpit's. A draft the person had in the
   * box is never touched. The background tasks go on: the `idle` session
   * lists those it listed before the turn and the subagents the turn
   * started; a shell or a monitor the turn started is listed only from the
   * next end of a turn.
   *
   * @param key - The unit of work's key.
   * @returns `interrupted` with the state `idle` it confirmed (a turn may
   * have begun since: the list tells the state now); `nothing-to-interrupt`
   * with the session's state (none for a key with no record), also when
   * the session ended meanwhile.
   * @throws `CockpitError` `wrong-state` on `starting`;
   * `interrupt-unconfirmed` (`key`, the last state known) when the session
   * was not seen `idle` within the driver's bound (for Claude Code, 5
   * seconds; twice that after an unconfirmed reply): nothing more was
   * pressed, and the asks the reply settled stay `cancelled`.
   * @throws The session host's error, with no code, when the host fails
   * while the keys are pressed. On the wire, a 500 with no body, and the
   * failure goes to `on('error')` as `internal-failure`. An `Error` with
   * no code once the cockpit is closed (500 on the wire).
   */
  interrupt(key: string): Promise<InterruptResult>;
  /**
   * Ends a unit of work's session, once the calls asked before it on the
   * key settled: its agent's process ended (for Claude Code, SIGTERM; after
   * 5 seconds its tmux session killed, then its process group), the session
   * `ended` with `reason: 'app'`, its conversation and record kept for a
   * later run, send or open to resume.
   *
   * | State | End |
   * |---|---|
   * | `idle`, `waiting` in the terminal on no ask | Ended at once, no key pressed. |
   * | `busy`, `waiting` on an ask, or on a channel request | Its turn interrupted first, as `interrupt` does (up to twice the driver's bound when a reply goes unconfirmed), then ended whether or not the interrupt was confirmed: the partial answer is kept in the conversation, and an ask or a channel request still pending is settled `cancelled` (a request as the end begins, before the signal). A prompt the interrupt withdraws is left in the box: no key is pressed once the end was asked but the interrupt's own. |
   * | `ended`, no record | Nothing to end. |
   * | `starting` | Refused `wrong-state`. |
   *
   * A session the cockpit is ending already (the cap's end, a restart's,
   * the idle timeout's) has that end awaited, its reason kept. If that
   * end's kill fails, this end then ends the session as the table says
   * for its state then: a `busy` one has its turn interrupted first.
   *
   * @param key - The unit of work's key.
   * @returns `ended` once the agent's process is gone, with the background
   * tasks known running as it went, stopped with it (empty when none ran);
   * `nothing-to-end` with the session's state, none for a key with no
   * record.
   * @throws `CockpitError` `wrong-state` on `starting`.
   * @throws The session host's error, with no code, when the session
   * outlived the bound and could not be killed: the session is left live,
   * and a later end may kill it. On the wire, a 500 with no body, and the
   * failure goes to `on('error')` as `internal-failure`. An `Error` with no
   * code once the cockpit is closed.
   */
  end(key: string): Promise<EndResult>;
  /**
   * Removes a unit of work, once the calls asked before it on the key
   * settled: a live session ended first as `end` ends it, then everything
   * the cockpit wrote for the key deleted (its record, its session's
   * folder) and the key forgotten: it is no longer listed, followers are
   * told, and its next run starts a new conversation. The agent's own
   * files, its transcripts, are left where the agent keeps them.
   *
   * | State | Remove |
   * |---|---|
   * | `idle`, `busy`, `waiting` | Ended first as `end` ends it (`reason: 'app'`), then removed. |
   * | `ended` | Removed. |
   * | no record and no session | Nothing to remove. |
   * | `starting` | Refused `wrong-state`. |
   *
   * A key listed with no record (a first launch that failed) is removed as
   * any other. A remove that fails keeps the key's record, and a remove
   * asked again finishes.
   *
   * @param key - The unit of work's key.
   * @returns `removed`, with the background tasks stopped with the session
   * ended first (absent when none ran); `nothing-to-remove`.
   * @throws `CockpitError` `wrong-state` on `starting`.
   * @throws The session host's error, with no code, when the session could
   * not be killed, as `end` throws it: the session is left live, its
   * record kept. The file system's error when a file cannot be deleted:
   * the session ended, its record kept. On the wire either is a 500 with
   * no body, and goes to `on('error')` as `internal-failure`. An `Error`
   * with no code once the cockpit is closed.
   */
  remove(key: string): Promise<RemoveResult>;
  /**
   * Describes the app's jobs for the browser: each one's id, title,
   * description, schema as JSON Schema (the input it takes, each field's
   * `label` and `hint` kept), which fields have an option source and of
   * which kind, and whether it has a prompt. Never a job's key, prompt,
   * folder or driver part.
   *
   * @returns The jobs, in the order the app gave them.
   */
  jobs(): readonly JobDescription[];
  /**
   * Reads a field's choices from its job's option source, given the
   * arguments filled so far: the source sees the other fields' values, as
   * it does when a run is checked.
   *
   * @param jobId - The job's id.
   * @param field - The field.
   * @param argsSoFar - The arguments filled so far, checked against the
   * job's schema made partial; none when left out.
   * @returns The choices.
   * @throws `CockpitError` `unknown-job`; `invalid-arguments` for a field
   * with no source, or arguments that do not fit; `invalid-options` when
   * the source gives no list of choices. What the source throws.
   */
  options(jobId: string, field: string, argsSoFar?: unknown): Promise<readonly Choice[]>;
  /** The sessions of the units of work. */
  readonly sessions: {
    /**
     * Lists the sessions: each one's key, state, since when, what its state
     * carries, and its unit of work's record (its conversation, the earlier
     * ones, the history of its runs and opens). A key with a record and no
     * live session is listed `ended`; one recorded before the server
     * started, `lost`.
     */
    list(): readonly Session[];
    /**
     * Follows the sessions: the handler gets the list now, then at every
     * change. A handler that throws stops neither the others nor the
     * change: what it threw goes to `console.error`.
     *
     * @returns A function that stops following.
     */
    follow(handler: (sessions: readonly Session[]) => void): () => void;
  };
  /** The agent's asks, of every session: followed, answered, and told settled. */
  readonly asks: {
    /**
     * Follows the asks of one unit of work, or of every one: the handler
     * gets each pending ask of the scope at once, in the order they
     * opened, then each new one; never a settled one. A key with no
     * session is followed all the same. Whether anyone follows never
     * changes what the agent is answered.
     *
     * @param key - The unit of work's key, or `'*'` for every one.
     * @param handler - Receives each ask; what it throws goes to
     * `console.error`, and it stays subscribed.
     * @returns A function that stops following.
     */
    follow(key: string, handler: (ask: Ask) => void): () => void;
    /**
     * Answers an ask: the answer is given to the agent, the ask settled
     * `app`, and every `on('settled')` handler told.
     *
     * @param id - The ask's id.
     * @param answer - The answer, of the ask's kind.
     * @returns A promise fulfilled, with nothing, once the answer is handed
     * to the agent.
     * @throws `CockpitError`, checked in this order: `unknown-id` for an id
     * the cockpit does not know, or no longer remembers; `already-settled`
     * with `by` for an ask settled before; `terminal-only` for an ask
     * answerable in the terminal only; `invalid-answer` with `issues` for
     * an answer that does not fit the ask's kind.
     * @throws An error with no code once `close()` began: nothing is
     * written to the agent, nobody told.
     */
    answer(id: string, answer: AskAnswer): Promise<void>;
    /**
     * Tells each ask settled, once, the app's own answers included.
     *
     * @param event - `'settled'`.
     * @param handler - Receives the ask's id, its key and what settled it;
     * what it throws goes to `console.error`, and the others are still told.
     * @returns A function that removes the handler.
     * @throws `TypeError` for an event the asks do not have.
     */
    on(event: 'settled', handler: (settled: AskSettled) => void): () => void;
  };
  /** What each session does, told as events: its prompts, messages, tool calls, asks, tasks and turns. */
  readonly activity: {
    /**
     * Follows one key's activity: the handler gets each event the cockpit
     * holds of the key (the newest 1 MiB of them, oldest first), then each
     * new one; never a gap. A key with no session is followed all the
     * same, and a follow goes on across the key's later sessions. The
     * events held of a key are let go when it is removed.
     *
     * @param key - The key followed.
     * @param handler - Receives each event, with its cursor; what it
     * throws goes to `console.error`, and it stays subscribed.
     * @param snapshot - Receives, in the call and before the held events,
     * where the key stands, its `cursor` the place they follow: what
     * `history(key, { before: snapshot.cursor })` ends through.
     * @returns A function that stops following.
     * @throws `TypeError` for a text that is no session key.
     */
    follow(
      key: string,
      handler: (event: LiveActivityEvent) => void,
      snapshot?: (snapshot: ActivitySnapshot) => void,
    ): () => void;
    /**
     * Reads a page of a key's history from the agent's own record: the
     * key's conversations, oldest to newest, a `conversation-began` marker
     * before each newer one, a `conversation-gone` item for one the agent no
     * longer keeps; newest page first, at most 256 KiB of items, whole
     * entries. `before` names where the page ends: a page's `before` (the
     * next older page), or a live cursor (an event's, a snapshot's, a
     * gap's): the page then holds what the stream told through it and
     * nothing after. `conversation` reads one conversation alone;
     * `task` a background task's own activity.
     *
     * @param key - The unit of work's key.
     * @param options - Where the page ends; one conversation; a task.
     * @returns The page, oldest first; its `before` while older history remains.
     * @throws `TypeError` for a text that is no session key, or options that do not fit.
     * @throws `CockpitError` `unknown-key` (rejected) when no unit of work has the key;
     * `unknown-id` when `conversation` is not the key's, or `before` names no place.
     */
    history(key: string, options?: ActivityHistoryOptions): Promise<ActivityPage>;
  };
  /**
   * Gives the link the person opens: the page's URL with the app's token in
   * its fragment (`#cockpit=…`), which is never sent to a server.
   *
   * @param pageUrl - The app's page, an `http:` or `https:` URL; a fragment
   * it has is replaced.
   * @throws `CockpitError` `invalid-options` for any other URL.
   */
  link(pageUrl: string): string;
  /**
   * Tells whether a request carries the app's token, compared in constant
   * time: an HTTP request in its `cockpit-token` header (the client's
   * `cockpitHeaders()` gives it), a WebSocket handshake in its subprotocol.
   * It checks no address, so the app may guard its own routes with it, and
   * `authorize: (req) => cockpit.verify(req)` opens remote access by the
   * link.
   *
   * @param request - The request: Node's, or a framework's that keeps
   * Node's headers (Fastify's).
   * @returns `true` when it carries the app's token.
   */
  verify(request: RequestHeaders): boolean;
  /**
   * Tells the app of a failure the browser or the agent is not told of: the
   * handler's own (it answered 500, or closed the socket), an `authorize`
   * that threw or rejected (the request was refused), the agent-facing
   * listener's (it answered 500). Each is an `internal-failure` whose `cause` is what was thrown.
   * While the app has no handler, they go to `console.error`.
   *
   * @param event - `'error'`.
   * @param handler - Receives each failure.
   * @returns A function that removes the handler.
   */
  on(event: 'error', handler: (error: InternalFailure) => void): () => void;
  /**
   * Tells the app, once per version in the process, that the agent a launch
   * runs is one the driver was not tested on — newer than any tested, or a
   * suffixed build (`2.1.340-beta`) not older than the tested range: the
   * session runs, and `status()` says the same.
   *
   * @param event - `'untested-version'`.
   * @param handler - Receives the version and the tested range; what it
   * throws goes to `console.error`, and the others are still told.
   * @returns A function that removes the handler.
   * @throws `TypeError` for an event the cockpit does not have.
   */
  on(event: 'untested-version', handler: (event: UntestedVersion) => void): () => void;
  /**
   * Tells the agent's version as last read — when the cockpit was created,
   * then at each launch — whether the driver was tested on it, and the
   * driver's tested range. No agent found leaves no version.
   *
   * @returns The status now.
   */
  status(): CockpitStatus;
  /**
   * Calls the agent once, from the server, with no session, no terminal
   * and no tool: a prompt in, the model's text out, or, with `output`, an
   * object the schema checked. The agent runs headless in the state folder,
   * with none of the person's or the project's settings, instructions, MCP
   * servers or hooks, on the login and the API the agent has. A call is
   * the app's own: nothing of it reaches `sessions`, `activity` or `asks`,
   * and the cockpit keeps nothing of it.
   *
   * @param prompt - The user's message, sent as it is.
   * @param options - `model` (required), `system`, `output`, `signal`.
   * @returns The text, its cost in US dollars, its tokens and its duration.
   * @throws `CockpitError` `invalid-options` for arguments that do not fit
   * (each issue at its path); `agent-not-found` or `agent-too-old` as a
   * launch; `not-logged-in`; `model-unavailable`; `api-error`; `aborted`
   * when the signal ended it. An `Error` with no code once the cockpit is
   * closed, before or during the call.
   */
  oneShot(prompt: string, options: OneShotOptions): Promise<OneShotResult<string>>;
  /**
   * Calls the agent once, as above, for an object the schema describes.
   *
   * @param prompt - The user's message, sent as it is.
   * @param options - `model` (required) and `output`, a zod schema of an
   * object; `system`, `signal`.
   * @returns The schema's parse of the model's object, its cost, tokens and duration.
   * @throws As above, and `CockpitError` `invalid-output` when the model gave
   * no object the schema takes, with each issue and the object as it came.
   */
  oneShot<S extends z.ZodType>(
    prompt: string,
    options: OneShotOptions<S> & { readonly output: S },
  ): Promise<OneShotResult<z.output<S>>>;
  /**
   * Renews the app's token: a new one is written to the state folder and
   * put in force, and the one before is refused at once (`no-token`). Every
   * browser-facing WebSocket is closed, the asks' followers and the
   * terminals among them, so that
   * each page that reconnects is checked again: pages need the new link,
   * which `link` then gives. A request or handshake whose admission
   * overlaps the renewal — the old token compared, or the app's `authorize`
   * still out — is never admitted: it is answered 503 with `Retry-After`
   * and a body that asks for it again, and comes back as a new request,
   * checked afresh (the client makes a request again once, its streams
   * and the terminal reconnect, none reporting an error).
   *
   * @returns A promise fulfilled once the new token is in force and every
   * socket closed.
   * @throws The file system's error when the new token cannot be written:
   * the token in force then stays, and no socket is closed. An `Error` with
   * no code once the cockpit is closed.
   */
  renewToken(): Promise<void>;
  /**
   * Serves an HTTP request of the browser's, mounted: the app gives it the
   * requests under its prefix, the prefix removed from `req.url`.
   */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Serves a WebSocket upgrade of the browser's, mounted as `handle` is. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /**
   * Closes the cockpit: refuses every later request and call from the
   * moment it is called (`run`, `send`, `open`, `interrupt`, `end` and
   * `remove` reject with `SessionsClosedError`; one under way makes no folder and writes no
   * record from then on; `asks.answer` rejects with an error with no code,
   * and no asks' handler is called again), answers 503 to each request
   * whose admission is still pending (an `authorize` still out among them),
   * settles every run still pending (it rejects), ends every one-shot call
   * under way (it rejects with an error with no code, its agent ended and
   * its folder removed before the lock is released), closes every WebSocket
   * and detaches every terminal, waits for the records being written, stops
   * the agent-facing listener, dropping every hook it held for a pending
   * ask (settled by nobody: the agent keeps its dialog in the terminal),
   * and releases the app's lock. The sessions go on in tmux: nothing is
   * killed, and no timer of the cockpit's is left.
   */
  close(): Promise<void>;
}

/**
 * The cockpit, created: the app's sessions, run from its jobs, and the
 * handler its server mounts for the browser; generic over the app's
 * channel declaration. A bare `Cockpit` takes a cockpit of any declaration.
 */
export type Cockpit<C extends ChannelShape | undefined = ChannelShape | undefined> = CockpitCore & {
  /**
   * The app's channel, as its declaration types it: every call the agents
   * make (`on`), the requests pending and new (`follow`, with each
   * settlement), and the app's answer (`respond`). A request makes its
   * session `waiting`, listed `{ kind: 'request', id }` beside the asks; it
   * is settled `app` by an answer, `cancelled` when the agent cancels it
   * (an interrupt), its connection closes, or its session's end begins.
   * The cockpit stores no notice: `on` is told each as it comes. A call or
   * a settlement is told with its session's key (`session`), and a
   * background task's request with its task. A handler that throws goes to
   * `console.error`, and the others are still told. With no channel, every
   * message name is refused `TypeError`, and every answer `unknown-id`.
   * After `close()`, `respond` rejects with an error with no code.
   *
   * A declaration with assignments adds the loop: `assign` hands work to
   * the agent of a key's session, which takes it at its `next_assignment`
   * call (the session `waiting`, listed `{ kind: 'next-assignment' }`
   * while that call is open) and returns its result; `followAssignments`
   * tells each change (`queued`, `taken`, then `done`, `failed`,
   * `cancelled` or `lost`), `cancel` cancels one, `presence` and
   * `followPresence` tell whether an agent is in the loop. An assignment
   * is kept in memory: a session that ends, and a restart of the app's
   * server, settle the open ones `lost`. After `close()`, `assign` and
   * `cancel` reject with an error with no code.
   */
  readonly channel: ServerChannelMembersOf<C>;
};

/**
 * Creates the cockpit: checks the options, the platform and Node, loads
 * `node-pty` unless the terminal is `'off'`, checks tmux, opens the state
 * folder, takes the app's lock (waiting a few seconds for a predecessor to
 * exit), opens the app's token and the agent-facing listener, reads the
 * agent's version for `status()` (no agent is no failure here: a launch
 * refuses it), loads the units of work's records (each key with no live
 * session listed `ended`), then resolves.
 *
 * @param options - See {@link CockpitOptions}.
 * @returns The cockpit.
 * @throws `CockpitError` `invalid-options` with every issue of the options,
 * or with one issue when the state folder, or a file the cockpit reads in
 * it, is not the cockpit's own (a symbolic link, not a folder or a regular
 * file, another user's) — on `stateDirectory` when the app named the
 * folder; with an issue for each state root whose path, as given or as
 * the system resolves it, holds a character a permission rule reads as
 * its own (`*`, `?`, `[`, `]`, `{`, `}`, `(`, `)`, `\`, a control
 * character), whose deny rules could miss it; with the driver's issues
 * (an empty path) when the server's environment keeps it from confining
 * its agent (for Claude Code, its configuration folder, `CLAUDE_CONFIG_DIR`
 * or the home's `.claude`, or the home, `HOME`, itself, that is relative
 * or holds such a character);
 * `unsupported-machine` when the machine is not Linux or its Node is older
 * than 22; `terminal-unavailable` when the terminal is not `'off'` and
 * `node-pty` could not be loaded (not installed, or its build failed),
 * before anything is opened; `unsupported-machine` when its tmux is missing
 * or too old; `cockpit-locked` when another process of the app runs a
 * cockpit.
 */
export async function createCockpit<C extends ChannelShape | undefined = ChannelShape | undefined>(
  options: CockpitOptions<C>,
): Promise<Cockpit<C>> {
  const checked = await checkCockpitOptions(options);
  checkPlatform(process.platform);
  checkNode(process.versions.node);
  const spawnPty = await loadTerminal(checked.terminal);
  const host = createTmuxSessionHost({
    appName: checked.name,
    hiddenVariables: checked.hiddenEnv,
    ...(spawnPty === undefined ? {} : { spawnPty }),
  });
  await host.checkMachine();
  const statePath = stateFolderPath(checked.name, checked.stateDirectory);
  await refuseStateRootsRulesMisread(checked, statePath);
  await refuseUnconfinableEnvironment(checked);
  try {
    return (await openCockpit(checked, host, statePath)) as unknown as Cockpit<C>;
  } catch (error) {
    if (!(error instanceof UntrustedStateError)) throw error;
    throw untrustedState(error, statePath, checked.stateDirectory !== undefined);
  }
}

/** Opens the state folder, takes the lock, and assembles the cockpit around them. */
async function openCockpit(
  checked: CheckedCockpitOptions,
  host: SessionHost,
  statePath: string,
): Promise<Cockpit<ChannelShape> & LearnsAppPorts> {
  const folder = await openStateFolder(statePath);
  const lock = await takeAppLock(folder.path);
  // What a later step's failure closes, in reverse.
  const opened: { listener?: AgentListener; sessions?: Sessions } = {};
  try {
    // Only now: until the lock was taken, another cockpit's calls could be under way in it.
    await folder.oneShots.removeLeftovers();
    const appToken = await openAppToken(folder.path);
    const failures = createFailureReport();
    const agentStatus = createAgentStatus(checked.driver.testedRange);
    const environment = () => serverEnvironment(checked.hiddenEnv);
    await readAgentVersion(checked.driver, environment(), agentStatus);
    const records = await openRecordStore(folder.path);
    const found = await onTheHost(() =>
      findLiveSessions({
        host,
        folders: folder.sessions,
        records,
        appFolder: checked.directory,
      }),
    );
    // The listener takes hooks only with a session's token, and none is
    // granted before the sessions exist: nothing reaches `receive` early.
    const receiver: { sessions?: Sessions; channels?: SessionChannels } = {};
    const listener = await openAgentListener({
      folder: folder.path,
      ...(checked.agentPort === undefined ? {} : { agentPort: checked.agentPort }),
      receive: (request, hold) => receiver.sessions?.receive(request, hold),
      reportFailure: (cause) => failures.report('agent-listener', cause),
      ...(checked.channel === undefined
        ? {}
        : {
            // Its calls need a session's token, and none is granted before the channel exists.
            channel: (request: IncomingMessage, response: ServerResponse) =>
              receiver.channels?.handle(request, response),
          }),
    });
    opened.listener = listener;
    const channels =
      checked.channel === undefined
        ? undefined
        : createSessionChannels({
            declaration: checked.channel,
            serverInfo: { name: checked.name, version: PACKAGE_VERSION },
            url: `${listener.url}${CHANNEL_PATH}`,
            callRefOf: (meta) => checked.driver.callRefOf(meta),
            reportFailure: (cause) => failures.report('agent-listener', cause),
            assignments: checked.assignmentLimits,
          });
    if (channels !== undefined) receiver.channels = channels;
    const appPorts = createAppPorts(checked.ports);
    // The core holds a key while it types a prompt; the pty bridge's terminals join it.
    const holds = createTerminalHolds();
    const asks = new Asks({
      clock: () => new Date(),
      answerIssues: answerRulesOf(checked.driver, checked.authorize),
    });
    // The sessions and their units are made after it: it reads them once they exist.
    const read: { sessions?: Sessions; units?: UnitsOfWork } = {};
    const activity = createActivity({
      session: (key) => read.units?.list().find((each) => each.key === key),
      conversationOf: (key) => read.sessions?.conversationOf(key),
      asks,
      ...(channels === undefined ? {} : { channel: channels }),
      // Written in the key's turn among its operations: a write that fails leaves the turn the terminal's.
      appTurnTaken: (key, turn) => void read.units?.appTurnTaken(key, turn).catch(() => {}),
    });
    const sessions = createSessions({
      host,
      driver: checked.driver,
      hooks: listener.hooks,
      folders: folder.sessions,
      environment,
      admitAgent: async (launchEnvironment) =>
        agentStatus.admit(await checked.driver.agentVersion(launchEnvironment)),
      confinement: confinementReader({
        stateRoots: stateRootsOf(checked, folder.path),
        appPorts: appPorts.current,
        listener: { host: '127.0.0.1', port: listener.port },
      }),
      holds,
      asks,
      elicitations: checked.elicitations,
      ...(channels === undefined ? {} : { channel: channels }),
      activity,
    });
    opened.sessions = sessions;
    receiver.sessions = sessions;
    read.sessions = sessions;
    channels?.bind(sessions);
    // At once: the sessions found hold their tokens before anything is awaited, so that a hook
    // they send meanwhile is kept, not refused.
    const adopting = sessions.adopt(found, listener.url);
    adopting.catch(() => {});
    await listener.rememberPort();
    const channel: UntypedChannelMembers = channels ?? noChannel();
    const jobs = new Map<string, Job>(checked.jobs.map((job) => [job.id, job]));
    const jobRuns = createJobRuns({
      jobs,
      appFolder: checked.directory,
      partIssues: (job) => jobPartIssues(checked, job),
    });
    await onTheHost(() => adopting);
    const units = await openUnitsOfWork({
      sessions,
      records,
      jobs: jobRuns,
      driver: checked.driver,
      environment,
      folders: folder.sessions,
      found: {
        sessions: found,
        appFolder: checked.directory,
        takeBack: async (key) => {
          const left = await findLiveSession(key, {
            host,
            folders: folder.sessions,
            records,
            appFolder: checked.directory,
          });
          if (left !== undefined) await sessions.adopt([left], listener.url);
          return left;
        },
      },
      ...unitsOfWorkLimits(checked),
    });
    read.units = units;
    const declared = checked.channel;
    const history = createActivityHistory({
      records,
      sessions: {
        session: (key) => sessions.session(key),
        conversationOf: (key) => sessions.conversationOf(key),
      },
      appTurnsOf: (key) => units.appTurnsOf(key),
      activity,
      readRecord: async ({ conversation, task, directory }) =>
        checked.driver.readRecord(
          {
            conversationId: conversation,
            directory: (await jobRuns.recordedFolder(directory)).path,
            environment: environment(),
          },
          {
            ...(task === undefined ? {} : { task }),
            ...(declared === undefined
              ? {}
              : { channel: { server: checked.name, messages: toolNamesOf(declared) } }),
          },
        ),
      channelKind: (tool) => callKindOf(declared, tool),
    });
    const descriptions = checked.jobs.map(describeJob);
    const operations = {
      run: (jobId: string, args: unknown, options?: RunOptions): Promise<RunResult> =>
        units.run(jobId, args, options),
      send: (key: string, prompt: string): Promise<SendResult> => units.send(key, prompt),
      open: (key: string, options?: OpenOptions): Promise<OpenResult> => units.open(key, options),
      interrupt: (key: string): Promise<InterruptResult> => units.interrupt(key),
      end: (key: string): Promise<EndResult> => units.end(key),
      remove: (key: string): Promise<RemoveResult> => units.remove(key),
      jobs: (): readonly JobDescription[] => descriptions,
      options: async (jobId: string, field: string, argsSoFar?: unknown) =>
        choicesOf(jobOf(jobs, jobId), field, argsSoFar),
    } satisfies Pick<
      Cockpit,
      'run' | 'send' | 'open' | 'interrupt' | 'end' | 'remove' | 'jobs' | 'options'
    >;
    const handler = createHandler({
      tokenMatches: appToken.matches,
      // The handler's answer takes the body as parsed: the asks check its shape.
      operations: {
        ...operations,
        answer: (id, answer) => asks.answer(id, answer),
        respond: (id, output) => channel.respond(id, output),
        cancel: (id) => channel.cancel(id),
        history,
      },
      sessions: units,
      asks,
      channel: channels ?? noFollowedChannel(),
      activity,
      terminals: {
        attach: (key, size) => sessions.attach(key, size),
        isLive: (key) => host.isLive(key),
        joinHold: (key, terminal) => holds.join(key, terminal),
      },
      keyRules: checked.driver.terminalKeys,
      ...(checked.authorize === undefined ? {} : { authorize: checked.authorize }),
      origins: checked.origins,
      terminal: checked.terminal,
      reportFailure: failures.report,
    });
    let closing: Promise<void> | undefined;
    const oneShots = makeOneShot({
      driver: checked.driver,
      environment,
      agentStatus,
      stateFolder: folder.path,
      folders: folder.oneShots,
      closing: () => closing !== undefined,
      run: runProgram,
    });
    let renewing: Promise<void> = Promise.resolve();
    const renewToken = async (): Promise<void> => {
      // Once closed the lock is another process's to take, and the token's file with it.
      if (closing !== undefined) throw new Error('The cockpit is closed: it renews no token.');
      await handler.renewToken(appToken.renew);
    };
    return {
      ...operations,
      sessions: { list: () => units.list(), follow: (handler) => units.follow(handler) },
      // The app's three calls only: opening, settling and closing are the core's and the cockpit's.
      asks: {
        follow: (key, handler) => asks.follow(key, handler),
        answer: (id, answer) => asks.answer(id, answer),
        on: (event, handler) => asks.on(event, handler),
      },
      activity: {
        follow: (key, handler, snapshot) => activity.follow(key, handler, snapshot),
        history,
      },
      // Typed by the declaration only here: the core holds them by name and value.
      channel: channel as unknown as ServerChannelMembers<ChannelShape>,
      link: (pageUrl) => linkTo(pageUrl, appToken.value),
      verify: (request) => carriesAppToken(request, appToken.matches),
      on: eventsOf(failures, agentStatus),
      status: () => agentStatus.current(),
      // The overloads type the result; the core's call checks what it is given.
      oneShot: oneShots.oneShot as Cockpit['oneShot'],
      renewToken() {
        const renewal = renewToken();
        renewing = Promise.all([renewing, renewal.catch(() => undefined)]).then(() => undefined);
        return renewal;
      },
      [APP_PORT_SOURCE]: appPorts.addSource,
      handle: handler.handle,
      upgrade: handler.upgrade,
      close() {
        closing ??= (async () => {
          // Before any wait: nothing asked from now on begins while the rest closes.
          const unitsClosed = units.close();
          const callsClosed = oneShots.closeCalls();
          asks.close();
          channels?.close();
          activity.close();
          // A renewal under way writes the token's file: it ends before the lock is released.
          await renewing;
          await handler.close();
          sessions.close();
          // So does a record under way: once the lock is released, the folder may be another process's.
          await unitsClosed;
          // A call's agent runs in the state folder, and its folder is in it.
          await callsClosed;
          await listener.close();
          await lock.release();
        })();
        return closing;
      },
    };
  } catch (error) {
    // The sessions found go on in tmux, untouched, as at any close.
    opened.sessions?.close();
    await opened.listener?.close();
    await lock.release();
    throw error;
  }
}

/**
 * Runs a step that lists or ends the app's sessions on the host as the
 * cockpit starts: a host that fails it fails the start, as
 * `host-unavailable`, the host's error its cause.
 */
async function onTheHost<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (!(error instanceof SessionHostError)) throw error;
    throw new CockpitError(
      'host-unavailable',
      "The session host could not list or end the app's sessions: the cockpit cannot know which it keeps.",
      { cause: error },
    );
  }
}

/**
 * Reads the agent's version as the cockpit is created, for `status()`. A
 * read that fails leaves the status unread: the cockpit runs no agent yet,
 * and a launch reads it again, failing then.
 */
async function readAgentVersion(
  driver: CheckedCockpitOptions['driver'],
  environment: Readonly<Record<string, string>>,
  agentStatus: AgentStatus,
): Promise<void> {
  try {
    agentStatus.record(await driver.agentVersion(environment));
  } catch {
    // Left unread: the first launch reads it, and rejects with the failure.
  }
}

/** The wire's follower of a cockpit with no channel: nothing pending, nobody in the loop, nothing ever told. */
function noFollowedChannel(): FollowedChannel {
  return {
    snapshot: () => ({
      pending: [],
      settled: [],
      at: new Date().toISOString(),
      assignments: [],
      assignmentsSettled: [],
      presence: [],
    }),
    watch: () => () => {},
  };
}

/** The cockpit's `on`: each event's handlers to the part that tells it. */
function eventsOf(failures: FailureReport, agentStatus: AgentStatus): Cockpit['on'] {
  function on(event: 'error', handler: (error: InternalFailure) => void): () => void;
  function on(event: 'untested-version', handler: (event: UntestedVersion) => void): () => void;
  function on(
    event: string,
    handler: ((error: InternalFailure) => void) | ((event: UntestedVersion) => void),
  ): () => void {
    // The overloads pair each event with its handler's type.
    if (event === 'error') return failures.on(handler as (error: InternalFailure) => void);
    if (event === 'untested-version') {
      return agentStatus.onUntested(handler as (event: UntestedVersion) => void);
    }
    throw new TypeError(`The cockpit has no event ${JSON.stringify(event)}.`);
  }
  return on;
}

/**
 * Refuses a state root whose path, as given or as the system resolves it
 * (the folder made if missing), holds a character a deny rule reads as its
 * own: its rules could miss the folder. Checked before anything is
 * written.
 */
async function refuseStateRootsRulesMisread(
  checked: CheckedCockpitOptions,
  statePath: string,
): Promise<void> {
  const roots = [
    { root: cockpitStateRoot(), issuePath: [] as string[], what: 'The default state root' },
  ];
  if (checked.stateDirectory !== undefined) {
    roots.push({ root: statePath, issuePath: ['stateDirectory'], what: 'The state folder' });
  }
  const issues = [];
  for (const { root, issuePath, what } of roots) {
    for (const path of await givenAndRealPaths([root])) {
      if (!holdsRuleSyntax(path)) continue;
      issues.push({
        path: issuePath,
        message: `${what} ${path} holds a character a permission rule reads as its own (* ? [ ] { } ( ) \\ or a control character), so the rule keeping the agent out of it could miss it.`,
      });
    }
  }
  if (issues.length === 0) return;
  const message = "The cockpit's state folder cannot be kept from the agent.";
  throw new CockpitError('invalid-options', message, { issues });
}

/**
 * Refuses an environment in which the driver could not confine its agent
 * (for Claude Code, a configuration folder or a home its deny rules could
 * miss).
 * Checked before anything is written; each launch checks it again.
 */
async function refuseUnconfinableEnvironment(checked: CheckedCockpitOptions): Promise<void> {
  const issues = await checked.driver.environmentIssues(serverEnvironment(checked.hiddenEnv));
  if (issues.length === 0) return;
  throw new CockpitError(
    'invalid-options',
    "The agent's files cannot be kept from it in the environment it is launched with.",
    { issues },
  );
}

/**
 * The state roots no session may reach: the default one, which holds every
 * app's state folder, and the folder the app names, wherever it lies.
 */
function stateRootsOf({ stateDirectory }: CheckedCockpitOptions, statePath: string): string[] {
  return stateDirectory === undefined ? [cockpitStateRoot()] : [cockpitStateRoot(), statePath];
}

/**
 * The refusal of a state folder the cockpit cannot call its own: an issue on
 * `stateDirectory` when the app named the folder, else on the options as a
 * whole, naming the default folder.
 */
function untrustedState(
  error: UntrustedStateError,
  statePath: string,
  named: boolean,
): CockpitError<'invalid-options'> {
  const why = `${error.message} The state folder must be the cockpit's own: a folder of the app's user, which no other user can write, and its files the user's.`;
  const issue = named
    ? { path: ['stateDirectory'], message: why }
    : { path: [], message: `The default state folder ${statePath}: ${why}` };
  return new CockpitError('invalid-options', "The cockpit's state folder cannot be trusted.", {
    issues: [issue],
  });
}

/**
 * Checks that the machine is one the cockpit runs on: Linux, WSL2 included,
 * where its tests run. macOS comes once its tests pass.
 *
 * @param platform - The machine's platform, as Node names it.
 * @throws `CockpitError` `unsupported-machine` on any other.
 */
export function checkPlatform(platform: NodeJS.Platform): void {
  if (platform === 'linux') return;
  throw new CockpitError('unsupported-machine', `The cockpit runs on Linux, not on ${platform}.`, {
    what: 'platform',
    found: platform,
    required: 'linux',
  });
}

/** The oldest Node the cockpit runs on, by its major version: the package's `engines`. */
export const MINIMUM_NODE_MAJOR = 22;

/**
 * Checks that the machine's Node is one the cockpit runs on: 22 or later,
 * as the package's `engines` says, which a package manager only warns of.
 *
 * @param version - Node's version, as `process.versions.node` gives it.
 * @throws `CockpitError` `unsupported-machine` (`what: 'node'`) for an
 * older one, or a version that does not begin with its major number.
 */
export function checkNode(version: string): void {
  const major = /^(\d+)\./.exec(version)?.[1];
  if (major !== undefined && Number(major) >= MINIMUM_NODE_MAJOR) return;
  throw new CockpitError(
    'unsupported-machine',
    `The cockpit needs Node ${MINIMUM_NODE_MAJOR} or later; this machine has ${version}.`,
    { what: 'node', found: version, required: `${MINIMUM_NODE_MAJOR} or later` },
  );
}

/**
 * Loads what the terminal needs, `node-pty`, unless the terminal is off. It
 * comes before tmux and every step that opens something: a machine whose
 * install lacks it is told so before anything is run on it, and a refusal
 * leaves nothing to release.
 *
 * @param terminal - The terminal's switch.
 * @returns node-pty's `spawn`; nothing when the terminal is off.
 * @throws `CockpitError` `terminal-unavailable`, the load's error its `cause`.
 */
async function loadTerminal(terminal: 'on' | 'loopback' | 'off'): Promise<SpawnPty | undefined> {
  if (terminal === 'off') return undefined;
  try {
    return await loadPty();
  } catch (cause) {
    throw new CockpitError(
      'terminal-unavailable',
      "The cockpit's terminal needs node-pty, which could not be loaded: install node-pty in the app (on Linux and WSL it compiles, with python3, make and a C++ compiler), or set terminal: 'off' if the app mounts no terminal.",
      { cause },
    );
  }
}

/**
 * The environment a launch starts from: the server's, read at each launch,
 * without the variables the app hides. The driver removes what its agent
 * must not inherit.
 */
function serverEnvironment(hidden: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !hidden.includes(entry[0]),
    ),
  );
}

/**
 * Puts the app's token in a page's URL, as the fragment's `cockpit`.
 *
 * @throws `CockpitError` `invalid-options` for a URL that is not `http:` or `https:`.
 */
export function linkTo(pageUrl: string, token: string): string {
  let url: URL | undefined;
  try {
    url = new URL(pageUrl);
  } catch {
    url = undefined;
  }
  if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new CockpitError('invalid-options', 'The link needs the page’s URL, http: or https:.', {
      issues: [{ path: ['pageUrl'], message: 'Expected an absolute http: or https: URL.' }],
    });
  }
  url.hash = `${LINK_KEY}=${token}`;
  return url.href;
}
