import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { on } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initializeStorage, readCommands, saveCommands } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

const workerPath = fileURLToPath(new URL("./helpers/locking-worker.mjs", import.meta.url));

function startWorker(t, home, task, ...args) {
  const child = fork(workerPath, [home, task, ...args], { silent: true, execArgv: [] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const messages = [];
  child.on("message", (message) => messages.push(message));
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
  done.catch(() => undefined);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done.catch(() => undefined);
  });
  return { child, messages, done };
}

async function waitFor(worker, type, count = 1) {
  const signal = AbortSignal.timeout(10_000);
  const find = () => worker.messages.filter((message) => message.type === type)[count - 1];
  if (find()) return find();
  if (worker.child.connected) {
    for await (const _message of on(worker.child, "message", { signal, close: ["disconnect"] })) {
      const received = find();
      if (received) return received;
    }
  }
  assert.fail("Worker exited before reporting " + type + " (" + count + ")");
}

async function expectSuccess(worker, stdout = "") {
  const result = await worker.done;
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
}

function resume(worker) {
  worker.child.send("resume");
}

test("independent owners acquire exclusively and contenders retry at 100 ms intervals", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  const lock = join(directory, "commands.lock");
  const first = startWorker(t, home, "hold");
  await waitFor(first, "holding");
  const firstOwner = JSON.parse(await readFile(lock, "utf8"));
  assert.equal(firstOwner.pid, first.child.pid);

  const second = startWorker(t, home, "hold");
  const contended = await waitFor(second, "contended");
  const retried = await waitFor(second, "attempt", 2);
  assert.ok(retried.time - contended.time >= 90, "retry happened before the advertised interval");
  await waitFor(second, "contended", 2);
  assert.equal(JSON.parse(await readFile(lock, "utf8")).token, firstOwner.token);

  resume(first);
  await expectSuccess(first);
  await waitFor(second, "holding");
  const secondOwner = JSON.parse(await readFile(lock, "utf8"));
  assert.equal(secondOwner.pid, second.child.pid);
  assert.notEqual(secondOwner.token, firstOwner.token);

  resume(second);
  await expectSuccess(second);
  await assert.rejects(stat(lock), { code: "ENOENT" });
});

test("5-second timeout preserves stale, incomplete and malformed locks", { timeout: 20_000 }, async (t) => {
  const { home } = await temporaryStorage(t);
  const owner = {
    pid: 424242,
    acquiredAt: "2000-01-01T00:00:00.000Z",
    token: "00000000-0000-4000-8000-000000000001",
  };
  const cases = [
    { contents: JSON.stringify(owner), expected: /PID 424242.*2000-01-01T00:00:00\.000Z.*00000000-0000-4000-8000-000000000001/ },
    { contents: '{"pid":17,"acquiredAt":"invalid-date","token":"invalid-token"}', expected: /Owner metadata \(PID 17\)\./ },
    { contents: '{"pid":', expected: /Owner metadata is unavailable or malformed/ },
    { contents: "", expected: /Owner metadata is unavailable or malformed/ },
  ];
  const workers = await Promise.all(cases.map(async ({ contents, expected }, index) => {
    const workerHome = join(home, "case-" + index);
    const directory = join(workerHome, ".cmdval");
    const lock = join(directory, "commands.lock");
    const file = join(directory, "commands.json");
    await mkdir(directory, { recursive: true });
    await writeFile(file, "[]\n", "utf8");
    await writeFile(lock, contents, "utf8");
    return { worker: startWorker(t, workerHome, "cli", "add", "new", "echo new"), lock, file, contents, expected };
  }));
  await Promise.all(workers.map(async ({ worker, lock, file, contents, expected }) => {
    const result = await worker.done;
    assert.equal(result.signal, null);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Timed out after 5 seconds.*commands\.lock/);
    assert.match(result.stderr, expected);
    assert.match(result.stderr, /Stop all cmdval instances before manually removing this lock/);
    assert.doesNotMatch(result.stderr, /invalid-date|invalid-token/);
    const first = worker.messages.find(({ type }) => type === "attempt");
    const finished = worker.messages.find(({ type }) => type === "finished");
    const elapsed = finished.time - first.time;
    assert.ok(elapsed >= 4_900 && elapsed < 12_000, "unexpected elapsed time: " + elapsed);
    assert.equal(await readFile(lock, "utf8"), contents);
    assert.equal(await readFile(file, "utf8"), "[]\n");
  }));
});

test("concurrent first-time invocations wait for complete initial JSON", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  const initializer = startWorker(t, home, "pause-rename", "list");
  await waitFor(initializer, "before-rename");
  await assert.rejects(stat(file), { code: "ENOENT" });

  const exporter = startWorker(t, home, "cli", "export");
  await expectSuccess(exporter, "[]\n");
  assert.ok(exporter.messages.every(({ type }) => type !== "attempt"));

  const second = startWorker(t, home, "cli", "list");
  await waitFor(second, "contended");
  await assert.rejects(stat(file), { code: "ENOENT" });
  resume(initializer);
  await expectSuccess(initializer, "No commands saved.\n");
  await expectSuccess(second, "No commands saved.\n");
  assert.deepEqual(await readCommands(), []);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("concurrent adds in separate CLI processes keep every update", async (t) => {
  const { home } = await temporaryStorage(t);
  await initializeStorage();
  const first = startWorker(t, home, "pause-rename", "add", "first", "echo first");
  await waitFor(first, "before-rename");
  const names = ["second", "third", "fourth"];
  const writers = names.map((name) => startWorker(t, home, "cli", "add", name, "echo " + name));
  await Promise.all(writers.map((writer) => waitFor(writer, "contended")));

  resume(first);
  await expectSuccess(first, 'Added "first".\n');
  await Promise.all(writers.map((writer, index) =>
    expectSuccess(writer, 'Added "' + names[index] + '".\n'),
  ));
  const entries = await readCommands();
  assert.equal(entries[0].name, "first");
  assert.deepEqual(
    entries.sort((a, b) => a.name.localeCompare(b.name)),
    ["first", "fourth", "second", "third"].map((name) => ({ name, command: "echo " + name })),
  );
});

test("a concurrent duplicate is rejected after the winner commits", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  await initializeStorage();
  const first = startWorker(t, home, "pause-rename", "add", "Git_Status", "git status");
  await waitFor(first, "before-rename");
  const duplicate = startWorker(t, home, "cli", "add", "GIT_STATUS", "git diff");
  await waitFor(duplicate, "contended");

  resume(first);
  await expectSuccess(first, 'Added "git_status".\n');
  const result = await duplicate.done;
  assert.deepEqual(result, {
    status: 1,
    signal: null,
    stdout: "",
    stderr: 'Command "git_status" already exists.\n',
  });
  assert.deepEqual(await readCommands(), [{ name: "git_status", command: "git status" }]);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("concurrent updates and deletes serialize their read-modify-write cycles", async (t) => {
  const { home } = await temporaryStorage(t);
  await initializeStorage();
  await saveCommands(["first", "second", "obsolete"].map((name) => ({ name, command: "old" })));
  const first = startWorker(t, home, "pause-rename", "update", "first", "new first");
  await waitFor(first, "before-rename");
  const second = startWorker(t, home, "cli", "update", "second", "new second");
  const deletion = startWorker(t, home, "cli", "delete", "obsolete");
  await Promise.all([waitFor(second, "contended"), waitFor(deletion, "contended")]);

  resume(first);
  await expectSuccess(first, 'Updated "first".\n');
  await expectSuccess(second, 'Updated "second".\n');
  await expectSuccess(deletion, 'Deleted "obsolete".\n');
  assert.deepEqual(await readCommands(), [
    { name: "first", command: "new first" },
    { name: "second", command: "new second" },
  ]);
});

test("list, get, search and export read complete snapshots while a writer holds the lock", async (t) => {
  const { home } = await temporaryStorage(t);
  await initializeStorage();
  await saveCommands([{ name: "git", command: "git status" }]);
  const writer = startWorker(t, home, "pause-rename", "update", "git", "git diff");
  await waitFor(writer, "before-rename");

  await Promise.all([
    [["list"], "git: git status\n"],
    [["get", "git"], "git status\n"],
    [["search", "STATUS"], "git: git status\n"],
    [["export"], JSON.stringify([{ name: "git", command: "git status" }], null, 2) + "\n"],
  ].map(async ([args, before]) => {
    const reader = startWorker(t, home, "cli", ...args);
    await expectSuccess(reader, before);
    assert.ok(reader.messages.every(({ type }) => type !== "attempt"));
  }));

  resume(writer);
  await expectSuccess(writer, 'Updated "git".\n');
  await expectSuccess(startWorker(t, home, "cli", "get", "git"), "git diff\n");
});

test("a slow piped import lets another writer commit before the import takes its lock", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  const importer = startWorker(t, home, "cli", "import");
  importer.child.stdin.write('[{"name":"SHARED","command":"skip this"},');
  await waitFor(importer, "input-ready");
  assert.ok(importer.messages.every(({ type }) => type !== "attempt"));
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await expectSuccess(startWorker(t, home, "cli", "add", "shared", "keep this"), 'Added "shared".\n');
  importer.child.stdin.end('{"name":"imported","command":"echo imported"}]');
  await expectSuccess(importer, "Imported 1, skipped 1.\n");
  assert.deepEqual(await readCommands(), [
    { name: "shared", command: "keep this" },
    { name: "imported", command: "echo imported" },
  ]);
});

test("concurrent imports and updates merge against the latest committed store", async (t) => {
  const { home } = await temporaryStorage(t);
  await initializeStorage();
  await saveCommands([{ name: "existing", command: "old content" }]);
  const first = startWorker(t, home, "pause-rename", "import");
  first.child.stdin.end('[{"name":"shared","command":"keep first"},{"name":"first","command":"echo first"}]');
  await waitFor(first, "before-rename");

  const second = startWorker(t, home, "cli", "import");
  second.child.stdin.end('[{"name":"SHARED","command":"skip second"},{"name":"second","command":"echo second"}]');
  const update = startWorker(t, home, "cli", "update", "existing", "new content");
  await Promise.all([waitFor(second, "contended"), waitFor(update, "contended")]);

  resume(first);
  await expectSuccess(first, "Imported 2, skipped 0.\n");
  await expectSuccess(second, "Imported 1, skipped 1.\n");
  await expectSuccess(update, 'Updated "existing".\n');
  assert.deepEqual(await readCommands(), [
    { name: "existing", command: "new content" },
    { name: "shared", command: "keep first" },
    { name: "first", command: "echo first" },
    { name: "second", command: "echo second" },
  ]);
});
