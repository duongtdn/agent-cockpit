import { describe, expect, it } from 'vitest';
import {
  behaviorResults,
  contractResults,
  liveResults,
  resultsOfRun,
} from '../contract/results.ts';

const AT = new Date('2026-11-26T05:00:00.000Z');
const AVAILABLE = { kind: 'available' } as const;
const MACHINE = {
  platform: 'linux',
  os: 'Ubuntu 22.04.5 LTS',
  kernel: '6.8.0-1017-azure',
  arch: 'x64',
  tmux: '3.2a',
} as const;
const RUN = { agentVersion: '2.1.332', endedAt: AT, sandbox: AVAILABLE, machine: MACHINE };

describe("the contract suite's results", () => {
  it('give each behavior its number, its title and whether its test passed', () => {
    const results = behaviorResults([
      { name: '7 — A normal turn end fires Stop', state: 'failed' },
      { name: '1 — SessionStart arrives as a command hook', state: 'passed' },
      { name: '12 — The TUI shows no question — until asked', state: 'passed' },
    ]);

    expect(results).toEqual([
      { number: 1, title: 'SessionStart arrives as a command hook', result: 'pass' },
      { number: 7, title: 'A normal turn end fires Stop', result: 'fail' },
      { number: 12, title: 'The TUI shows no question — until asked', result: 'pass' },
    ]);
  });

  it('leave out a test that is no behavior and a test that did not run', () => {
    const results = behaviorResults([
      { name: 'refuses to launch', state: 'passed' },
      { name: '3 — Resume keeps the conversation', state: 'skipped' },
      { name: '4 — Early keys lose their Enter', state: 'pending' },
    ]);

    expect(results).toEqual([]);
  });

  it('give each clause of a title that holds another row its own result', () => {
    const results = behaviorResults([
      {
        name: '215 — A text call answered. 19 — It offers no tools and no MCP server',
        state: 'passed',
      },
    ]);

    expect(results).toEqual([
      { number: 19, title: 'It offers no tools and no MCP server', result: 'pass' },
      { number: 215, title: 'A text call answered', result: 'pass' },
    ]);
  });

  it("give every clause the test's outcome", () => {
    const results = behaviorResults([{ name: '204 — a. 44 — b. 61 — c', state: 'failed' }]);

    expect(results).toEqual([
      { number: 44, title: 'b', result: 'fail' },
      { number: 61, title: 'c', result: 'fail' },
      { number: 204, title: 'a', result: 'fail' },
    ]);
  });

  it('read a number inside a clause, with no dash after it, as text', () => {
    expect(
      behaviorResults([{ name: '204 — after 2 turns. 3 files kept', state: 'passed' }]),
    ).toEqual([{ number: 204, title: 'after 2 turns. 3 files kept', result: 'pass' }]);
  });

  it('read no clause of a title that does not begin with a number', () => {
    expect(behaviorResults([{ name: 'refuses to launch. 19 — x', state: 'passed' }])).toEqual([]);
  });

  it('read no clause of a test that did not run', () => {
    expect(
      behaviorResults([
        { name: '215 — A text call. 19 — No tools', state: 'skipped' },
        { name: '218 — Failures. 21 — is_error', state: 'pending' },
      ]),
    ).toEqual([]);
  });

  it("carry the agent's version, the date of the run and the machine it ran on", () => {
    const results = contractResults(RUN, [
      { name: '5 — A submitted prompt fires UserPromptSubmit', state: 'passed' },
    ]);

    expect(results).toEqual({
      agent: 'claude-code',
      agentVersion: '2.1.332',
      date: '2026-11-26T05:00:00.000Z',
      behaviors: [
        { number: 5, title: 'A submitted prompt fires UserPromptSubmit', result: 'pass' },
      ],
      otherFailures: [],
      lostEnters: [],
      sandbox: { available: true },
      networkByMode: [],
      machine: MACHINE,
    });
  });

  it('list the failed tests that name no behavior, by title, and no other test', () => {
    const results = contractResults(RUN, [
      {
        name: 'the hook receiver registers every hook event the pinned agent has',
        state: 'failed',
      },
      { name: 'refuses to launch', state: 'passed' },
      { name: '7 — A normal turn end fires Stop', state: 'failed' },
      { name: 'a test that did not run', state: 'skipped' },
    ]);

    expect(results.otherFailures).toEqual([
      'the hook receiver registers every hook event the pinned agent has',
    ]);
    expect(results.behaviors).toEqual([
      { number: 7, title: 'A normal turn end fires Stop', result: 'fail' },
    ]);
  });

  it('list every Enter the agent lost, in any test, whatever its outcome', () => {
    const results = contractResults(RUN, [
      {
        name: '5 — A submitted prompt fires UserPromptSubmit',
        state: 'passed',
        lostEnters: [{ prompt: 'typed into the terminal', lost: 1 }],
      },
      { name: '7 — A normal turn end fires Stop', state: 'passed', lostEnters: [] },
      {
        name: 'a typed prompt, answered after a tool call',
        state: 'failed',
        lostEnters: [
          { prompt: 'touch it', lost: 2 },
          { prompt: 'go on', lost: 1 },
        ],
      },
    ]);

    expect(results.lostEnters).toEqual([
      {
        test: '5 — A submitted prompt fires UserPromptSubmit',
        prompt: 'typed into the terminal',
        lost: 1,
      },
      { test: 'a typed prompt, answered after a tool call', prompt: 'touch it', lost: 2 },
      { test: 'a typed prompt, answered after a tool call', prompt: 'go on', lost: 1 },
    ]);
  });

  it('say why the sandbox could not run: its rows failed', () => {
    const results = contractResults(
      { ...RUN, sandbox: { kind: 'missing', problem: 'no bwrap' } },
      [],
    );

    expect(results.sandbox).toEqual({ available: false, problem: 'no bwrap' });
  });

  it('list what a sandboxed command reached in each mode measured, in the order of the run', () => {
    const reaches = [
      {
        target: 'an unlisted loopback port',
        namedOnTheCommand: false,
        outcome: 'asked' as const,
        sandboxSaid: 'user denied',
      },
    ];
    const results = contractResults(RUN, [
      { name: '80 — In default, …', state: 'passed', networkReach: { mode: 'default', reaches } },
      { name: '7 — A normal turn end fires Stop', state: 'passed' },
      {
        name: '82 — In bypassPermissions, …',
        state: 'failed',
        networkReach: { mode: 'bypassPermissions', reaches: [] },
      },
    ]);

    expect(results.networkByMode).toEqual([
      { test: '80 — In default, …', mode: 'default', reaches },
      { test: '82 — In bypassPermissions, …', mode: 'bypassPermissions', reaches: [] },
    ]);
  });
});

describe("the live suite's results", () => {
  it('give each check its id, its title and whether its test passed; a check that did not run is left out', () => {
    expect(
      liveResults([
        { name: 'L2 — A compaction comes by itself', state: 'failed' },
        { name: 'L1 — The login works', state: 'passed' },
        { name: 'L3 — The channel', state: 'skipped' },
      ]),
    ).toEqual([
      { id: 'L1', title: 'The login works', result: 'pass' },
      { id: 'L2', title: 'A compaction comes by itself', result: 'fail' },
    ]);
  });

  it('keep what a check noted beside its verdict, failed or passed, and add nothing to a check that noted nothing', () => {
    const findings = { rounds: [{ calls: ['next_assignment', 'return_check'] }], sentTogether: 1 };

    const results = liveResults([
      { name: 'L5 — The loop', state: 'failed', findings },
      { name: 'L1 — The login works', state: 'passed' },
    ]);

    expect(results).toEqual([
      { id: 'L1', title: 'The login works', result: 'pass' },
      { id: 'L5', title: 'The loop', result: 'fail', findings },
    ]);
    expect(results[0]).not.toHaveProperty('findings');
  });

  it('never read a live check as a behavior, nor a behavior as a live check', () => {
    expect(behaviorResults([{ name: 'L1 — x', state: 'passed' }])).toEqual([]);
    expect(
      liveResults([
        { name: '215 — x', state: 'passed' },
        { name: '1 — x', state: 'passed' },
      ]),
    ).toEqual([]);
  });
});

describe("a run's results, by the project it ran", () => {
  const tests = [
    { name: 'L1 — The login works', state: 'passed' },
    { name: '5 — A submitted prompt fires UserPromptSubmit', state: 'passed' },
  ];

  it("write the contract suite's into contract.json, as they always were", () => {
    expect(resultsOfRun('contract', RUN, tests)).toEqual({
      file: 'test-results/contract.json',
      results: contractResults(RUN, tests),
    });
  });

  it("write the live suite's into live.json, with the agent's version", () => {
    expect(resultsOfRun('live', RUN, tests)).toEqual({
      file: 'test-results/live.json',
      results: {
        agent: 'claude-code',
        agentVersion: '2.1.332',
        date: '2026-11-26T05:00:00.000Z',
        checks: [{ id: 'L1', title: 'The login works', result: 'pass' }],
      },
    });
  });

  it('refuse any other project, naming it', () => {
    expect(() => resultsOfRun('integration', RUN, tests)).toThrow(/integration/);
  });
});
