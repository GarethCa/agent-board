// `claude -p --output-format json`: one turn with no screen, printed as the real Claude prints it, one JSON result
// object on stdout. What it answers, what it costs and how long it takes are scripted; nothing calls a model.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { appendJsonl } from './jsonl.ts';

export interface PrintRequest {
  /** The prompt from the command line; undefined to read all of stdin, as `claude -p` does. */
  prompt: string | undefined;
  /** Every argument it was given, as given. */
  args: string[];
  model: string;
  sessionId: string;
  /** `--max-budget-usd`: past it the turn ends as an error. */
  budget: number | undefined;
  /** Where its transcript goes, unless `--no-session-persistence` keeps none (undefined). */
  transcript: string | undefined;
}

async function readStdin(): Promise<string> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk as string;
  return text;
}

/**
 * Answers with `FAKE_HARNESS_PRINT_RESULT` (default `yes`), costing `FAKE_HARNESS_PRINT_COST` dollars (default 0.001),
 * after `FAKE_HARNESS_PRINT_DELAY_MS`. With `FAKE_HARNESS_PRINT_LOG`, it first writes what it was given there, as
 * `{ args, prompt, pid }`, so a test can read what reached it and check the process was stopped. A cost past
 * `--max-budget-usd` ends it as the real Claude does, an error result with the cost so far.
 */
export async function runPrint(request: PrintRequest, env: NodeJS.ProcessEnv): Promise<void> {
  const prompt = request.prompt ?? (await readStdin());
  if (env.FAKE_HARNESS_PRINT_LOG) writeFileSync(env.FAKE_HARNESS_PRINT_LOG, JSON.stringify({ args: request.args, prompt, pid: process.pid }));
  const delayMs = Number(env.FAKE_HARNESS_PRINT_DELAY_MS ?? 0);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  const result = env.FAKE_HARNESS_PRINT_RESULT ?? 'yes';
  const cost = Number(env.FAKE_HARNESS_PRINT_COST ?? 0.001);
  const overBudget = request.budget !== undefined && cost > request.budget;
  if (request.transcript !== undefined) {
    const base = { sessionId: request.sessionId, timestamp: new Date().toISOString() };
    appendJsonl(request.transcript, { ...base, uuid: randomUUID(), type: 'user', message: { role: 'user', content: prompt } });
    appendJsonl(request.transcript, { ...base, uuid: randomUUID(), type: 'assistant', message: { role: 'assistant', model: request.model, content: [{ type: 'text', text: result }] } });
  }
  const shared = { duration_ms: delayMs, num_turns: 1, session_id: request.sessionId, total_cost_usd: cost };
  const out = overBudget
    ? { type: 'result', subtype: 'error_max_budget_usd', is_error: true, ...shared }
    : { type: 'result', subtype: 'success', is_error: false, result, ...shared };
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = overBudget ? 1 : 0;
}
