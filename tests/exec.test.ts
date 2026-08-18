import assert from "node:assert/strict";
import test from "node:test";
import type { ExecResult, JournalEntry } from "../src/workflow.js";
import { runWorkflow } from "../src/workflow.js";

const noopAgent = {
  async run() {
    return "ok";
  },
};

test("exec(): runs a shell command and returns code/stdout/stderr", async () => {
  const journal: JournalEntry[] = [];
  const script = `export const meta = { name: 'e', description: 'exec' }
const ok = await exec('echo hello')
const bad = await exec('exit 3')
return { ok, bad }`;
  const res = await runWorkflow<{ ok: ExecResult; bad: ExecResult }>(script, {
    agent: noopAgent,
    persistLogs: false,
    onAgentJournal: (e) => journal.push(e),
  });
  assert.equal(res.result.ok.code, 0);
  assert.equal(res.result.ok.stdout.trim(), "hello");
  assert.equal(res.result.bad.code, 3, "non-zero exit resolves instead of throwing");
  assert.equal(journal.length, 2, "both exec results journaled");
});

test("exec(): honors cwd and env options", async () => {
  const script = `export const meta = { name: 'e', description: 'exec' }
const dir = await exec('pwd', { cwd: '/' })
const env = await exec('printf "%s" "$EXEC_TEST_VALUE"', { env: { EXEC_TEST_VALUE: 'injected' } })
return { dir: dir.stdout.trim(), env: env.stdout }`;
  const res = await runWorkflow<{ dir: string; env: string }>(script, { agent: noopAgent, persistLogs: false });
  assert.equal(res.result.dir, "/");
  assert.equal(res.result.env, "injected");
});

test("exec(): truncates output past maxOutputChars", async () => {
  const script = `export const meta = { name: 'e', description: 'exec' }
return await exec('printf "%01000d" 7', { maxOutputChars: 100 })`;
  const res = await runWorkflow<ExecResult>(script, { agent: noopAgent, persistLogs: false });
  assert.equal(res.result.stdout.length, 100);
  assert.equal(res.result.truncated, true);
});

test("exec(): times out and throws without journaling", async () => {
  const journal: JournalEntry[] = [];
  const script = `export const meta = { name: 'e', description: 'exec' }
return await exec('sleep 30', { timeoutMs: 200 })`;
  await assert.rejects(
    () => runWorkflow(script, { agent: noopAgent, persistLogs: false, onAgentJournal: (e) => journal.push(e) }),
    /timed out/i,
  );
  assert.equal(journal.length, 0, "a timed-out exec must not be journaled");
});

test("exec(): resume replays a journaled result without re-running the command", async () => {
  const script = `export const meta = { name: 'e', description: 'exec' }
const marker = await exec('echo run-$PPID-$RANDOM')
return marker.stdout.trim()`;
  const journal = new Map<string, JournalEntry>();
  const runId = "run-exec-test";
  const first = await runWorkflow<string>(script, {
    agent: noopAgent,
    persistLogs: false,
    runId,
    onAgentJournal: (e) => journal.set(`${e.runId}:${e.index}`, e),
  });
  const second = await runWorkflow<string>(script, {
    agent: noopAgent,
    persistLogs: false,
    runId,
    resumeFromRunId: runId,
    resumeJournal: journal,
  });
  assert.equal(second.result, first.result, "replayed from journal, not re-executed");
});

test("exec(): an edited command cache-misses and runs live", async () => {
  const journal = new Map<string, JournalEntry>();
  const runId = "run-exec-edit";
  await runWorkflow<string>(
    `export const meta = { name: 'e', description: 'exec' }
return (await exec('echo one')).stdout.trim()`,
    {
      agent: noopAgent,
      persistLogs: false,
      runId,
      onAgentJournal: (e) => journal.set(`${e.runId}:${e.index}`, e),
    },
  );
  const second = await runWorkflow<string>(
    `export const meta = { name: 'e', description: 'exec' }
return (await exec('echo two')).stdout.trim()`,
    {
      agent: noopAgent,
      persistLogs: false,
      runId,
      resumeFromRunId: runId,
      resumeJournal: journal,
    },
  );
  assert.equal(second.result, "two");
});

test("exec(): counts against maxAgents", async () => {
  const script = `export const meta = { name: 'e', description: 'exec' }
await exec('true')
await exec('true')
return 1`;
  await assert.rejects(
    () => runWorkflow(script, { agent: noopAgent, persistLogs: false, maxAgents: 1 }),
    /Agent limit exceeded/,
  );
});
