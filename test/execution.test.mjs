import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { on } from "node:events";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executeCommand } from "../dist/execution.js";
import { initializeStorage, saveCommands } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

const launcher = fileURLToPath(new URL("./helpers/run-cli.mjs", import.meta.url));
const nodeExecutable = process.platform === "win32"
  ? '"' + process.execPath + '"'
  : "'" + process.execPath.replaceAll("'", "'\\''") + "'";
const fixtureCommand = nodeExecutable + " execution-fixture.mjs";

function startCli(t, home, args, { cwd = home, env } = {}) {
  const child = spawn(process.execPath, [launcher, home, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 15_000,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
  t.after(async () => {
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done.catch(() => undefined);
  });
  return { child, done, stdout: () => stdout };
}

async function runCli(t, home, args, { input, ...options } = {}) {
  const { child, done } = startCli(t, home, args, options);
  child.stdin.end(input);
  return done;
}

async function waitForOutput(session, text) {
  if (session.stdout().includes(text)) return;
  const signal = AbortSignal.timeout(10_000);
  for await (const _chunk of on(session.child.stdout, "data", { signal, close: ["end"] })) {
    if (session.stdout().includes(text)) return;
  }
  assert.fail("Command ended before writing " + JSON.stringify(text));
}

function expectResult(result, status, stdout, stderr = "") {
  assert.deepEqual(result, { status, signal: null, stdout, stderr });
}

async function seed(entries) {
  await initializeStorage();
  await saveCommands(entries);
}

test("run normalizes the name and executes shell operators without adding output", async (t) => {
  const { home } = await temporaryStorage(t);
  await seed([{ name: "shell_test", command: "echo first&&echo second" }]);
  const result = await runCli(t, home, ["run", "SHELL_TEST"]);
  expectResult({ ...result, stdout: result.stdout.replaceAll("\r\n", "\n") }, 0, "first\nsecond\n");
});

test("run propagates a nonzero shell exit code", async (t) => {
  const { home } = await temporaryStorage(t);
  await seed([{ name: "failed", command: "exit 37" }]);
  expectResult(await runCli(t, home, ["run", "failed"]), 37, "");
});

test("run reports missing entries through stderr", async (t) => {
  const { home } = await temporaryStorage(t);
  expectResult(await runCli(t, home, ["run", "Missing"]), 1, "", 'Command "missing" not found.\n');
});

test("spawn failures reject and remove the temporary signal handlers", async (t) => {
  const { home } = await temporaryStorage(t);
  const originalSpawn = childProcess.spawn;
  const originalInt = process.listeners("SIGINT");
  const originalTerm = process.listeners("SIGTERM");
  childProcess.spawn = (command, options) => {
    assert.equal(command, "echo should not execute");
    assert.deepEqual(options, { shell: true, stdio: "inherit" });
    return originalSpawn(command, { ...options, shell: join(home, "missing-shell.exe") });
  };
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  });

  await assert.rejects(() => executeCommand("echo should not execute"), { code: "ENOENT" });
  assert.deepEqual(process.listeners("SIGINT"), originalInt);
  assert.deepEqual(process.listeners("SIGTERM"), originalTerm);
});

test("a synchronous spawn error uses the standard CLI error handler", async (t) => {
  const { home } = await temporaryStorage(t);
  await seed([{ name: "invalid", command: "echo \0invalid" }]);
  const result = await runCli(t, home, ["run", "invalid"]);
  assert.equal(result.status, 1);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /null byte/);
});

test("run inherits stdin, stdout, stderr, the working directory and environment", async (t) => {
  const { home } = await temporaryStorage(t);
  const cwd = join(home, "working directory");
  await mkdir(cwd);
  await writeFile(join(cwd, "execution-fixture.mjs"), [
    'import { readFileSync } from "node:fs";',
    'const input = readFileSync(0, "utf8");',
    'process.stdout.write(JSON.stringify({ cwd: process.cwd(), env: process.env.CMDVAL_EXEC_TEST_VALUE, input }));',
    'process.stderr.write("child diagnostic\\n");',
  ].join("\n"));
  await seed([{ name: "inherited", command: fixtureCommand }]);
  const input = "piped text café\n";
  const result = await runCli(t, home, ["run", "inherited"], {
    cwd,
    input,
    env: { CMDVAL_EXEC_TEST_VALUE: "inherited value" },
  });
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(result.stdout);
  expectResult(result, 0, JSON.stringify(observed), "child diagnostic\n");
  assert.equal(await realpath(observed.cwd), await realpath(cwd));
  assert.deepEqual({ env: observed.env, input: observed.input }, { env: "inherited value", input });
});

test("output streams live and mutations can finish while a command is still running", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  await writeFile(join(home, "execution-fixture.mjs"), [
    'import { readFileSync } from "node:fs";',
    'process.stdout.write("ready\\n");',
    'readFileSync(0);',
    'process.stdout.write("x".repeat(2 * 1024 * 1024));',
  ].join("\n"));
  await seed([{ name: "stream", command: fixtureCommand }]);
  const session = startCli(t, home, ["run", "stream"]);
  await waitForOutput(session, "ready\n");
  assert.equal(session.child.exitCode, null);
  await assert.rejects(stat(join(directory, "commands.lock")), { code: "ENOENT" });

  expectResult(await runCli(t, home, ["add", "other", "echo other"]), 0, 'Added "other".\n');
  session.child.stdin.end();
  expectResult(await session.done, 0, "ready\n" + "x".repeat(2 * 1024 * 1024));
});

test("run works while another writer holds the storage lock", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  await seed([{ name: "available", command: "exit 0" }]);
  const lock = join(directory, "commands.lock");
  await writeFile(lock, "another owner", { flag: "wx" });
  expectResult(await runCli(t, home, ["run", "available"]), 0, "");
  assert.equal(await readFile(lock, "utf8"), "another owner");
});

test("signal termination maps to 128 plus the signal number", {
  skip: process.platform === "win32",
}, async (t) => {
  const { home } = await temporaryStorage(t);
  await seed([{ name: "signal", command: 'kill -TERM "$$"' }]);
  expectResult(await runCli(t, home, ["run", "signal"]), 143, "");
});

test("SIGINT sent to cmdval reaches the shell and cmdval waits for its exit", {
  skip: process.platform === "win32",
}, async (t) => {
  const { home } = await temporaryStorage(t);
  const command = "trap 'echo interrupted; exit 130' INT; echo ready; read -r line";
  await seed([{ name: "interrupt", command }]);
  const session = startCli(t, home, ["run", "interrupt"]);
  await waitForOutput(session, "ready\n");
  assert.equal(session.child.kill("SIGINT"), true);
  expectResult(await session.done, 130, "ready\ninterrupted\n");
});

test("import and catalog commands leave saved text inert until an explicit run", async (t) => {
  const { home } = await temporaryStorage(t);
  const marker = join(home, "executed.txt");
  const command = "echo executed>executed.txt";
  expectResult(
    await runCli(t, home, ["import"], { input: JSON.stringify([{ name: "imported", command }]) }),
    0,
    "Imported 1, skipped 0.\n",
  );
  expectResult(await runCli(t, home, ["add", "added", command]), 0, 'Added "added".\n');
  expectResult(await runCli(t, home, ["update", "added", command]), 0, 'Updated "added".\n');
  expectResult(await runCli(t, home, ["list"]), 0, "imported: " + command + "\nadded: " + command + "\n");
  expectResult(await runCli(t, home, ["get", "imported"]), 0, command + "\n");
  expectResult(await runCli(t, home, ["search", "imported"]), 0, "imported: " + command + "\n");
  await assert.rejects(stat(marker), { code: "ENOENT" });
  expectResult(await runCli(t, home, ["run", "imported"]), 0, "");
  assert.equal((await readFile(marker, "utf8")).trim(), "executed");
});
