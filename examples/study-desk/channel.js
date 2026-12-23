// The channel of "Study desk": what the app hands the agent, and what the
// agent may ask meanwhile, declared once and imported by the server and by
// the page alike. For each assignment the agent has a tool that returns
// its result, `mcp__study-desk__return_<name>`, checked against the
// `output` here before the app is told it.

import { assignment, defineChannel, request } from '@duongtdn/agent-cockpit/channel';
import { z } from 'zod';

export const channel = defineChannel({
  answer: assignment({
    description:
      'Answer the person’s question in a few sentences. If it is unclear, ask what they mean with clarify first.',
    input: z.object({ question: z.string().min(1).max(500) }),
    output: z.object({ answer: z.string().min(1).max(2000) }),
  }),
  check: assignment({
    description:
      'Check the person’s attempt at an exercise: passed says whether it meets the task, note says why in one sentence. An attempt that does not meet the task is a result with passed false, not a failure.',
    input: z.object({
      task: z.string().min(1).max(500),
      attempt: z.string().min(1).max(2000),
    }),
    output: z.object({ passed: z.boolean(), note: z.string().min(1).max(500) }),
  }),
  clarify: request({
    description:
      'Ask the person what they mean, while you hold a question of theirs that is unclear, and wait for their reply.',
    input: z.object({ question: z.string().min(1).max(300) }),
    output: z.object({ reply: z.string().min(1).max(500) }),
  }),
});
