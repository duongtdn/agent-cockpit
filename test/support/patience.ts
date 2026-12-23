/**
 * Every bound a test waits under, in one table, multiplied by the machine's
 * slowness factor.
 *
 * A test waits for the effect it needs, never for a time: a bound here is
 * only how long that effect may take before the test fails, saying what it
 * saw. The values are what the person's machine (20 cores) needs with room
 * to spare; a slower machine says how much slower it is in
 * `COCKPIT_TEST_SLOWNESS` (1 by default). `pnpm check:ci`, CI and the nightly
 * run run at 2, on fewer CPUs than the person's machine has.
 *
 * How often a wait looks again is in {@link POLL}: an interval, not a
 * bound, never scaled.
 */

/** How much slower than the person's machine this one is: `COCKPIT_TEST_SLOWNESS`, at least 1. */
export const SLOWNESS: number = slownessOf(process.env.COCKPIT_TEST_SLOWNESS);

/**
 * Reads a slowness factor.
 *
 * @param value - The variable's value; none means 1.
 * @returns The factor.
 * @throws Error when the value is not a number of at least 1: a typo must not make every wait shorter.
 */
export function slownessOf(value: string | undefined): number {
  if (value === undefined || value === '') return 1;
  const factor = Number(value);
  if (!Number.isFinite(factor) || factor < 1) {
    throw new Error(`COCKPIT_TEST_SLOWNESS must be a number of at least 1, not "${value}"`);
  }
  return factor;
}

const scaled = (ms: number): number => Math.round(ms * SLOWNESS);

/** The bounds, in milliseconds, already scaled. */
export const PATIENCE = {
  /** Something the cockpit's own code, tmux or a test double does: a screen, a file, a state. */
  condition: scaled(5_000),
  /** The real agent's next step: a hook, what it draws, a state it reaches. */
  agentStep: scaled(15_000),
  /** Many rows of a long prompt typed by the driver into the real agent's input box. */
  longPromptTyped: scaled(30_000),
  /** A whole turn of the real agent in which a person answers its dialogs. */
  agentTurnWithDialogs: scaled(45_000),
  /** The `UserPromptSubmit` that follows an Enter, before the Enter counts as lost. */
  submit: scaled(3_000),
  /** A key on a start-up dialog, taken as the screen shows, before it counts as dropped. */
  dialogKey: scaled(1_000),
  /**
   * A start-up dialog's redraw, which puts its selection back on its first
   * option: about 150 ms after it showed, seen of 2.1.332. Watched through,
   * since no sign tells the redraw came.
   */
  dialogRedraw: scaled(500),
  /**
   * A key the real agent is expected to draw nothing for (one Esc on an
   * idle session, its input box empty), watched through: an absence has no
   * sign to wait for. It must outlast both the agent's redraw after the key
   * and its double-press window: of 2.1.332, a second Esc within about
   * 800 ms of the first pairs with it (two quick Escs open the rewind menu),
   * the window its own code sets and the rewind menu's opening shows. Past
   * the bound, the next Esc is a key of its own.
   */
  keyWithoutEffect: scaled(1_500),
  /**
   * The `Notification` the real agent sends about 6.5 s after an ask it
   * holds on a hook (2.1.332), watched through where none may come: an
   * absence has no sign to wait for.
   */
  heldAskNotification: scaled(10_000),
  /** A dialog answered, gone from the screen. */
  dialogAnswered: scaled(3_000),
  /**
   * How long a probe command's request waits before the command gives up.
   * It must outlast {@link PATIENCE.dialogAnswered}: a version of the agent
   * holds the command for the person's answer to its network ask, and an
   * answer it dropped is pressed again only after that; a request that gave
   * up first would leave the ask unanswered with the next one taking the
   * re-press.
   */
  probeRequest: scaled(5_000),
  /**
   * How long a probe command's request may wait where a network ask holds
   * it for the answer of a person at the terminal. It must outlast
   * {@link PATIENCE.agentStep} plus {@link PATIENCE.dialogAnswered}: a request
   * that gave up first would turn the ask's Esc into the turn's interruption.
   */
  heldProbeRequest: scaled(30_000),
  /**
   * How long a channel request is held with nothing settling it, watched
   * through: twice the `MCP_TOOL_TIMEOUT` the test gives the agent, which
   * the channel server's own `timeout` must outlast.
   */
  toolTimeoutOutlived: scaled(10_000),
  /** A process the test ended, gone. */
  exit: scaled(5_000),
  /** An example app started as its `DEMO.md` says, or a browser's step through it. */
  exampleApp: scaled(20_000),
  /**
   * A bound of Node's on a server's connections (a request's arrival, a
   * kept-alive connection's idle time), shortened by a test that shows a
   * held reply outlives it: room for a request sent at once to arrive whole.
   */
  serverTimeout: scaled(100),
  /**
   * When the terminal of an agent a user starts ends itself, given short by a
   * test that shows it does: time for the agent to be seen running before.
   */
  terminalsOwnEnd: scaled(1_000),
  /** A test of real tmux, processes or sockets, or of source files the compiler parses, whole. */
  integrationTest: scaled(15_000),
  /** A generated test but for its sequences: its start-up, and the shrinking of a failure. */
  generatedTest: scaled(15_000),
  /**
   * One sequence of a generated test, of the thousands it tries: the heaviest,
   * a hosted cockpit's, takes 9 ms alone, and took 32 with as many run at once
   * as the machine has threads, as a run of fresh seeds does.
   */
  generatedSequence: scaled(40),
  /** A test of the real agent, whole. */
  contractTest: scaled(60_000),
  /** A test of the real agent over a long prompt, or several sessions, whole. */
  longContractTest: scaled(120_000),
  /**
   * How long a test watches remote MCP calls the agent must keep open: past
   * where earlier versions cut one (60 s with no byte, about 5 minutes with
   * no progress), neither of which 2.1.332 shows within 7 minutes.
   */
  mcpCallWatched: scaled(360_000),
  /**
   * The agent's notice of a server that died mid-call, a tool error: about
   * 1.5 to 2 minutes on 2.1.332, which no setting shortens, and a margin.
   */
  mcpDeadServerNoticed: scaled(300_000),
  /**
   * The agent's default moment to move a running MCP call to the
   * background: 120 s of 2.1.332, and a margin. Watched through where a call
   * must stay in its turn past it.
   */
  autoBackground: scaled(135_000),
  /**
   * The hosted cockpit's second ping of a call it holds, answered by the real
   * agent: the cockpit asks every 40 s, which no option shortens, and a margin.
   */
  hostedBeat: scaled(55_000),
  /** A contract row that waits on one of the agent's own clocks above, whole (tagged `slow`). */
  slowContractTest: scaled(600_000),
  /** A real model's turn, through the live suite's cockpit. */
  liveTurn: scaled(180_000),
  /** A check of the live suite, whole: several real turns. */
  liveTest: scaled(900_000),
  /**
   * The live check of an agent a user starts, whole: past the check's own
   * limit and past the end its agent's terminal gives itself, so that no
   * runner cuts it before its record is written.
   */
  liveLoopTest: scaled(1_200_000),
  /** How long each judgement of that check gives what is to come, when it is rehearsed on the scripted API. */
  rehearsalSpan: scaled(10_000),
  /** A measure of what a sandboxed command reaches in a mode, whole. */
  measureTest: scaled(90_000),
  /** A test in a real browser, whole. */
  browserTest: scaled(30_000),
  /** A test through an example app, whole, and its setup. */
  endToEndTest: scaled(60_000),
  /**
   * The install test, whole: the image of a machine with no build tools
   * built (from Docker's cache after the first run), the packed cockpit
   * installed from npm's registry in it, and started.
   */
  install: scaled(300_000),
} as const;

/**
 * How long, in seconds, a test double takes to answer when it must not
 * answer at all: twice the longest wait of a condition, so that a wait
 * that ends is surely the code's own bound, never the double's answer.
 */
export const NEVER_S: number = Math.ceil((2 * PATIENCE.condition) / 1000);

/** How often a wait looks again, in milliseconds: not bounds, never scaled. */
export const POLL = {
  /** A condition of the cockpit's own code or of a test double. */
  condition: 20,
  /** What a terminal shows. */
  screen: 20,
  /** The hooks a receiver has read. */
  hooks: 25,
  /** Whether a session of the real agent still lives. */
  session: 50,
  /** A dialog of the real agent, which draws itself late. */
  dialog: 200,
} as const;
