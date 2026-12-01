import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

const launcher = fileURLToPath(new URL("./helpers/run-cli.mjs", import.meta.url));

function runCli(home, ...args) {
  const { error, signal, status, stdout, stderr } = spawnSync(
    process.execPath,
    [launcher, home, ...args],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.ifError(error);
  assert.equal(signal, null);
  return { status, stdout, stderr };
}

function expectOutput(result, output) {
  assert.deepEqual(result, { status: 0, stdout: output + "\n", stderr: "" });
}

function expectError(result, pattern) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, pattern);
}

test("help and version work without storage", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  const packagePath = new URL("../package.json", import.meta.url);
  const { version } = JSON.parse(await readFile(packagePath, "utf8"));

  const help = runCli(home, "--help");
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  for (const usage of [
    "cmdval --help",
    "cmdval --version",
    "add <name> <command>",
    "list",
    "get <name>",
    "update <name> <command>",
    "delete <name>",
    "search <query>",
    "export [path]",
    "import [path]",
    "run <name>",
    "cmdval add git-status",
  ]) {
    assert.ok(help.stdout.includes(usage), usage);
  }
  expectOutput(runCli(home, "--version"), version);
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await writeFile(directory, "blocks storage initialization", "utf8");
  assert.deepEqual(runCli(home, "--help"), help);
  expectOutput(runCli(home, "--version"), version);
});

test("rejects invalid arguments before touching storage", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  for (const [args, message] of [
    [[], /Missing command/],
    [[" "], /Missing command/],
    [["complete"], /Unknown command/],
    [["add", "git"], /expects exactly 2 arguments/],
    [["list", "extra"], /expects exactly 0 arguments/],
    [["get"], /expects exactly 1 argument/],
    [["update", "git", "git status", "extra"], /received 3/],
    [["delete", "git.status"], /only ASCII letters/],
    [["get", ""], /"name" argument must contain/],
    [["add", "git_status", ""], /"command" argument must contain/],
    [["update", "git_status", " \t"], /"command" argument must contain/],
    [["search", " \t"], /"query" argument must contain/],
    [["run"], /expects exactly 1 argument/],
    [["run", "git", "extra"], /received 2/],
    [["run", "git status"], /only ASCII letters/],
    [["--help", "extra"], /expects exactly 0 arguments/],
    [["--version", "extra"], /expects exactly 0 arguments/],
  ]) {
    expectError(runCli(home, ...args), message);
  }
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await mkdir(directory);
  const existing = '[{"name":"git","command":"git status"}]';
  await writeFile(file, existing, "utf8");
  expectError(runCli(home, "update", "git", ""), /"command" argument must contain/);
  assert.equal(await readFile(file, "utf8"), existing);
});

test("commands persist across separate CLI invocations", async (t) => {
  const { home } = await temporaryStorage(t);
  const command = " \tgit status --short  ";
  const updated = "git STATUS --branch\nprintf '%s' café";

  expectOutput(runCli(home, "list"), "No commands saved.");
  expectOutput(runCli(home, "add", "Git_Status", command), 'Added "git_status".');
  expectOutput(runCli(home, "get", "GIT_STATUS"), command);
  expectError(runCli(home, "add", "GIT_STATUS", "git log"), /already exists/);
  expectOutput(runCli(home, "update", "GIT_STATUS", updated), 'Updated "git_status".');
  expectOutput(runCli(home, "list"), "git_status: " + updated);
  expectOutput(runCli(home, "search", "GIT_STATUS"), "git_status: " + updated);
  expectOutput(runCli(home, "search", "status --BRANCH"), "git_status: " + updated);
  expectOutput(runCli(home, "search", "absent"), "No matching commands.");
  expectOutput(runCli(home, "delete", "GIT_STATUS"), 'Deleted "git_status".');
  expectError(runCli(home, "get", "git_status"), /Command "git_status" not found/);
  expectOutput(runCli(home, "list"), "No commands saved.");
});

test("reports corrupted storage on stderr and preserves its contents", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  await mkdir(directory);
  const corrupted = "[";
  await writeFile(file, corrupted, "utf8");

  expectError(runCli(home, "list"), /Invalid JSON/);
  expectError(runCli(home, "add", "git", "git status"), /Invalid JSON/);
  assert.equal(await readFile(file, "utf8"), corrupted);
});
