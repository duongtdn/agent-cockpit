import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/claude-code.ts';
import type { AskOfCall } from '../../src/server/driver.ts';
import type { AskAnswer } from '../../src/shared/ask.ts';
import { recordedPayload, SAMPLE_VALUES } from '../support/recorded-hooks.ts';

// Every ask starts from a PermissionRequest the pinned Claude Code sent, as the contract suite
// recorded it; a test changes the tool's name or input only to try a value of its own.
const driver = claudeCode();
const { cwd } = SAMPLE_VALUES;

/**
 * The ask of a recorded PermissionRequest of a tool, its input's fields changed as given; for
 * another tool, its input is the one given alone.
 */
function askOf(
  recordedTool: 'Bash' | 'Read' | 'Write',
  change: { tool?: string; input?: Record<string, unknown> } = {},
): AskOfCall {
  const payload = recordedPayload(
    'PermissionRequest',
    (each) => each.tool_name === recordedTool && !('agent_id' in each),
  );
  const recordedInput =
    change.tool === undefined ? (payload.tool_input as Record<string, unknown>) : {};
  const input = { ...recordedInput, ...change.input };
  return {
    ref: 'call-1',
    content: { kind: 'permission', tool: change.tool ?? recordedTool, input },
    interrupt: 'reply',
    held: { hook: 'PermissionRequest', input },
  };
}

const bash = (command: unknown) => askOf('Bash', { input: { command } });
const fileTool = (tool: string, filePath: unknown) =>
  askOf('Write', { tool, input: { file_path: filePath } });

/** The decision the agent reads from the PermissionRequest hook's reply. */
function decision(behavior: 'allow' | 'deny', fields: Record<string, unknown> = {}) {
  return {
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior, ...fields } },
  };
}

const ALLOW = decision('allow');
const REMEMBER: AskAnswer = { allow: true, remember: 'session' };

/** An `allow` that adds this one rule for the rest of the session. */
function allowRemembering(rule: { toolName: string; ruleContent?: string }) {
  return decision('allow', {
    updatedPermissions: [
      { type: 'addRules', rules: [rule], behavior: 'allow', destination: 'session' },
    ],
  });
}

describe("Claude Code's reply to a permission's answer", () => {
  it('allows the call once', () => {
    expect(driver.answerReply(bash('touch asked.txt'), { allow: true })).toEqual(ALLOW);
  });

  it('denies with the message, which the agent gives the model', () => {
    expect(
      driver.answerReply(bash('touch asked.txt'), { allow: false, message: 'Not that file.' }),
    ).toEqual(decision('deny', { message: 'Not that file.' }));
  });

  it('denies bare without a message: the agent then tells the model "Permission denied by hook"', () => {
    expect(driver.answerReply(bash('touch asked.txt'), { allow: false })).toEqual(decision('deny'));
  });
});

describe('what "remember" adds for a Bash command', () => {
  it.each([
    ['the recorded one', 'touch asked.txt'],
    ['a program alone', 'ls'],
    ['one with a dot, a dash and an underscore in its name', 'my_tool-2.sh --check'],
    ['one led by spaces, kept as the agent sent it', '  git status'],
    ['one naming a variable', 'echo $HOME'],
    ['a shell running a command line', "bash -c 'rm -rf build'"],
    ['a shell alone', 'sh'],
    ['env', 'env FOO=1 make'],
    ['sudo', 'sudo ls'],
    ['xargs', 'xargs rm'],
    ['nohup', 'nohup npm start'],
    ['timeout', 'timeout 5 make'],
    ['an interpreter running code', 'python3 -c pass'],
    ['node running code', 'node -e 1'],
    ['npx', 'npx prettier --write .'],
    ['find running a command', 'find . -name x -exec rm'],
    ['git with a setting', 'git -c core.pager=less log'],
    ['two commands joined by &&', 'cd build && rm -rf dist'],
    ['two commands joined by ;', 'rm d2; touch e'],
    ['a pipe', 'cat notes.txt | wc -l'],
    ['a command in the background', 'npm start &'],
    ['a redirection out', 'echo hi > out.txt'],
    ['a redirection in', 'wc -l < in.txt'],
    ['a command in backquotes', 'echo `whoami`'],
    ['an assignment first', 'FOO=1 make'],
    ['a path first', './run.sh'],
    ['an absolute path first', '/usr/bin/env node'],
    ['a quoted program first', '"$X" go'],
    ['a quote around a plain word first', "'ls' -la"],
  ])('remembers that exact command, whatever its first word, never a prefix: %s', (_, command) => {
    expect(driver.answerReply(bash(command), REMEMBER)).toEqual(
      allowRemembering({ toolName: 'Bash', ruleContent: command }),
    );
  });

  it.each([
    ['a glob', 'ls *.txt'],
    ['a question mark', 'ls file?.txt'],
    ['brackets', 'ls [ab].txt'],
    ['braces', 'touch {a,b}.txt'],
    ['a subshell', '(cd build && make)'],
    ['a command substitution', 'echo $(whoami)'],
    ['a backslash', 'echo a\\ b'],
    ['a line break between two commands', 'touch a\nrm b'],
    ['a tab', 'echo\tx'],
  ])(
    'allows once, adding no rule, a command holding a character a rule reads as its own: %s',
    (_, command) => {
      expect(driver.answerReply(bash(command), REMEMBER)).toEqual(ALLOW);
    },
  );

  it.each([
    ['empty', ''],
    ['only spaces', '   '],
    ['missing', undefined],
    ['not a string', ['touch', 'a']],
  ])(
    'allows once, adding no rule, a command it cannot spell, which could read as every command: %s',
    (_, command) => {
      expect(driver.answerReply(bash(command), REMEMBER)).toEqual(ALLOW);
    },
  );
});

describe('what "remember" adds for a file tool', () => {
  it.each([
    ['Write', 'Edit'],
    ['Edit', 'Edit'],
    ['Read', 'Read'],
  ])('remembers a %s as a rule of %s on the absolute path, spelled with //', (tool, ruleTool) => {
    const path = `${cwd}/written.txt`;
    expect(driver.answerReply(fileTool(tool, path), REMEMBER)).toEqual(
      allowRemembering({ toolName: ruleTool, ruleContent: `/${path}` }),
    );
  });

  it('remembers the recorded Read outside the working folder as a rule on that file alone', () => {
    const ask = askOf('Read');
    const file = String(ask.content.kind === 'permission' ? ask.content.input.file_path : '');

    expect(file.startsWith(`${SAMPLE_VALUES.root}/outside/`)).toBe(true);
    expect(driver.answerReply(ask, REMEMBER)).toEqual(
      allowRemembering({ toolName: 'Read', ruleContent: `/${file}` }),
    );
  });

  it.each([
    ['a glob', `${cwd}/*.txt`],
    ['brackets', `${cwd}/[draft].md`],
    ['parentheses', `${cwd}/notes (1).txt`],
    ['braces', `${cwd}/{a}.txt`],
    ['a question mark', `${cwd}/why?.txt`],
    ['a backslash', `${cwd}/a\\b.txt`],
    ['a line break', `${cwd}/a\nb.txt`],
  ])(
    'allows once, adding no rule, a path holding a character a rule reads as its own: %s',
    (_, path) => {
      expect(driver.answerReply(fileTool('Edit', path), REMEMBER)).toEqual(ALLOW);
    },
  );

  it.each([
    ['relative to the working folder', 'written.txt'],
    ['relative, above it', '../outside/o.txt'],
    ['from the home folder', '~/notes.txt'],
    ['absolute but not normal: a parent step', `${cwd}/../outside/o.txt`],
    ['absolute but not normal: a doubled slash', `${cwd}//written.txt`],
    ['absolute but not normal: a trailing slash', `${cwd}/folder/`],
    ['empty', ''],
    ['missing', undefined],
  ])('allows once, adding no rule, a path that is not one normal absolute path: %s', (_, path) => {
    expect(driver.answerReply(fileTool('Read', path), REMEMBER)).toEqual(ALLOW);
  });

  it.each([
    ['NotebookEdit', { notebook_path: `${cwd}/n.ipynb`, new_source: 'x' }],
    ['MultiEdit', { file_path: `${cwd}/written.txt`, edits: [] }],
    ['Grep', { pattern: 'x', path: `${SAMPLE_VALUES.root}/outside` }],
    ['LS', { path: `${SAMPLE_VALUES.root}/outside` }],
  ])(
    'allows once, adding no rule, another tool on a file (%s): no rule of it is known to hold',
    (tool, input) => {
      expect(driver.answerReply(askOf('Write', { tool, input }), REMEMBER)).toEqual(ALLOW);
    },
  );

  it.each([
    ['Grep', { pattern: 'x' }],
    ['Glob', { pattern: `${SAMPLE_VALUES.root}/outside/**` }],
  ])(
    'allows once, adding no rule, a %s that names no path: its name alone would reach every file',
    (tool, input) => {
      expect(driver.answerReply(askOf('Write', { tool, input }), REMEMBER)).toEqual(ALLOW);
    },
  );

  it.each([
    ['a path', 'mcp__files__list', { path: `${SAMPLE_VALUES.root}/outside` }],
    ['a local file', 'mcp__docs__upload', { local_path: `${cwd}/doc.md` }],
  ])(
    'allows once, adding no rule, a tool not known to work on files whose input names %s',
    (_, tool, input) => {
      expect(driver.answerReply(askOf('Write', { tool, input }), REMEMBER)).toEqual(ALLOW);
    },
  );
});

describe('what "remember" adds for any other tool', () => {
  it('remembers the tool by its name alone', () => {
    const ask = askOf('Bash', {
      tool: 'WebFetch',
      input: { url: 'http://localhost/', prompt: 'read it' },
    });
    expect(driver.answerReply(ask, REMEMBER)).toEqual(allowRemembering({ toolName: 'WebFetch' }));
  });

  it("remembers an MCP server's tool by its name alone", () => {
    const ask = askOf('Bash', { tool: 'mcp__notes__save', input: { text: 'x' } });
    expect(driver.answerReply(ask, REMEMBER)).toEqual(
      allowRemembering({ toolName: 'mcp__notes__save' }),
    );
  });

  it("remembers a channel's tool, as the person's ask rule on it asked, by its name: never refused", () => {
    const payload = recordedPayload(
      'PermissionRequest',
      (each) => each.tool_name === 'mcp__house__publishModel' && 'mcp_server' in each,
    );
    const input = payload.tool_input as Record<string, unknown>;
    const ask: AskOfCall = {
      ref: 'call-1',
      content: { kind: 'permission', tool: 'mcp__house__publishModel', input },
      interrupt: 'reply',
      held: { hook: 'PermissionRequest', input },
    };

    expect(driver.answerReply(ask, REMEMBER)).toEqual(
      allowRemembering({ toolName: 'mcp__house__publishModel' }),
    );
  });

  it('allows once, adding no rule, a tool whose name holds a character a rule reads as its own', () => {
    const ask = askOf('Bash', { tool: 'mcp__odd__name(x)', input: {} });
    expect(driver.answerReply(ask, REMEMBER)).toEqual(ALLOW);
  });
});

/** A question's input as the agent gave it: a field the cockpit does not read kept in it. */
const QUESTION_INPUT = {
  questions: [
    { question: 'Which fruit?', options: [{ label: 'Durian' }, { label: 'Mango' }] },
    {
      question: 'Which colors?',
      options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
      multiSelect: true,
    },
  ],
  metadata: { source: 'agent' },
};

/** A question held on a hook, read from the input the agent gave. */
function questionHeldOn(hook: 'PermissionRequest' | 'PreToolUse'): AskOfCall {
  return {
    ref: 'call-q',
    content: {
      kind: 'question',
      questions: [
        {
          text: 'Which fruit?',
          options: [{ label: 'Durian' }, { label: 'Mango' }],
          multiple: false,
        },
        {
          text: 'Which colors?',
          options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
          multiple: true,
        },
      ],
    },
    interrupt: hook === 'PermissionRequest' ? 'reply' : 'keys',
    held: { hook, input: QUESTION_INPUT },
  };
}

/** A plan held on its PermissionRequest, with the input the agent gave. */
function planOf(input: Record<string, unknown>): AskOfCall {
  return {
    ref: 'call-p',
    content: { kind: 'plan', plan: typeof input.plan === 'string' ? input.plan : '' },
    interrupt: 'reply',
    held: { hook: 'PermissionRequest', input },
  };
}

const ANSWERS = { answers: [{ text: 'When ripe.' }, { choices: ['Blue', 'Red'] }] } as const;

/** The input the agent goes on with: the one it gave, and each question's answer by its text. */
const ANSWERED_INPUT = {
  ...QUESTION_INPUT,
  answers: { 'Which fruit?': 'When ripe.', 'Which colors?': 'Blue, Red' },
};

describe("Claude Code's reply to a question's answer", () => {
  it("allows the call with the agent's input as it gave it and the answers, each question's choices joined in the app's order or its free text", () => {
    expect(driver.answerReply(questionHeldOn('PermissionRequest'), ANSWERS)).toEqual(
      decision('allow', { updatedInput: ANSWERED_INPUT }),
    );
  });

  it("answers a question held on its PreToolUse (dontAsk) in that hook's envelope", () => {
    expect(driver.answerReply(questionHeldOn('PreToolUse'), ANSWERS)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: ANSWERED_INPUT,
      },
    });
  });
});

describe("Claude Code's reply to a plan's answer", () => {
  it.each([{}, { plan: '# Plan', planFilePath: '/config/plans/p.md' }])(
    "approves it with the agent's input as it gave it, no other permission: %j",
    (input) => {
      expect(driver.answerReply(planOf(input), { approve: true })).toEqual(
        decision('allow', { updatedInput: input }),
      );
    },
  );

  it('approves it into a mode, set for the session', () => {
    expect(driver.answerReply(planOf({}), { approve: true, mode: 'acceptEdits' })).toEqual(
      decision('allow', {
        updatedInput: {},
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      }),
    );
  });

  it('rejects it with the message when given, bare without', () => {
    expect(
      driver.answerReply(planOf({}), { approve: false, message: 'Keep the old API.' }),
    ).toEqual(decision('deny', { message: 'Keep the old API.' }));
    expect(driver.answerReply(planOf({}), { approve: false })).toEqual(decision('deny'));
  });
});

describe("how Claude Code's driver stops a turn waiting on an ask", () => {
  it('answers the oldest ask the app can answer with a deny that interrupts, no message: the agent would show it nowhere', () => {
    expect(driver.interrupting.appAsk.reply).toEqual(decision('deny', { interrupt: true }));
  });

  it('presses one Esc for an ask answerable only in the terminal, as for a busy turn', () => {
    expect(driver.interrupting.terminalAsk).toEqual({ keys: ['Escape'] });
    expect(driver.interrupting.terminalAsk).toEqual(driver.interrupting.busy);
  });
});

describe("Claude Code's reply to an input request's answer", () => {
  /** The ask the driver reads from a recorded Elicitation of a form or a URL. */
  function inputAsk(mode: 'form' | 'url'): AskOfCall {
    const asked = driver.readHook({
      key: 'k',
      path: '/hooks',
      body: recordedPayload('Elicitation', { mode }),
    }).ask;
    if (asked === undefined) throw new Error(`No ask of a ${mode}'s Elicitation.`);
    return asked;
  }

  const elicitation = (fields: Record<string, unknown>) => ({
    hookSpecificOutput: { hookEventName: 'Elicitation', ...fields },
  });

  it("gives a form's accept the values as its content, in the app's order", () => {
    const values = { roof: 'pitched', floors: 2 };
    const reply = driver.answerReply(inputAsk('form'), { action: 'accept', values });

    expect(reply).toEqual(elicitation({ action: 'accept', content: values }));
    expect(
      Object.keys(
        (reply as { hookSpecificOutput: { content: object } }).hookSpecificOutput.content,
      ),
    ).toEqual(['roof', 'floors']);
  });

  it("gives a URL's accept no content", () => {
    expect(driver.answerReply(inputAsk('url'), { action: 'accept' })).toEqual(
      elicitation({ action: 'accept' }),
    );
  });

  it.each(['decline', 'cancel'] as const)('gives a %s alone', (action) => {
    expect(driver.answerReply(inputAsk('form'), { action })).toEqual(elicitation({ action }));
  });

  it("answers in the Elicitation hook's envelope, whatever the session's mode", () => {
    const reply = driver.answerReply(inputAsk('form'), { action: 'decline' }) as {
      hookSpecificOutput: { hookEventName: string };
    };
    expect(reply.hookSpecificOutput.hookEventName).toBe('Elicitation');
    expect(reply).not.toHaveProperty('hookSpecificOutput.decision');
  });
});
