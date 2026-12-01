import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initializeStorage, saveCommands } from "../dist/storage.js";
import { readImport, writeExport } from "../dist/transfer.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

const launcher = fileURLToPath(new URL("./helpers/run-cli.mjs", import.meta.url));

function startCli(t, home, args, { cwd = home, tty = false } = {}) {
  const child = spawn(process.execPath, [launcher, home, ...args], {
    cwd,
    env: { ...process.env, CMDVAL_TEST_TTY_STDIN: tty ? "1" : "0" },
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
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done.catch(() => undefined);
  });
  return { child, done };
}

async function runCli(t, home, args, { input, ...options } = {}) {
  const { child, done } = startCli(t, home, args, options);
  const sending = pipeline(Readable.from(input === undefined ? [] : [input]), child.stdin);
  const [result, sent] = await Promise.all([done, sending.catch((error) => error)]);
  if (sent && !(result.status === 1 && ["EPIPE", "ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"].includes(sent.code))) {
    throw sent;
  }
  return result;
}

function expectOutput(result, stdout) {
  assert.deepEqual(result, { status: 0, signal: null, stdout, stderr: "" });
}

function expectError(result, pattern) {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, pattern);
}

test("exports an empty snapshot and validates optional paths without creating storage", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  expectOutput(await runCli(t, home, ["export"]), "[]\n");
  for (const command of ["import", "export"]) {
    expectError(await runCli(t, home, [command, "one", "two"]), /expects zero or one path/);
    expectError(await runCli(t, home, [command, " \t"]), /"path" argument must contain/);
  }
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

test("file export is exclusive and round-trips through a path relative to cwd", async (t) => {
  const { home, file } = await temporaryStorage(t);
  const cwd = join(home, "work");
  const restoredHome = join(home, "restored");
  await mkdir(cwd);
  await mkdir(restoredHome);
  const entries = [
    { name: "git_status", command: " \tgit status\r\n  " },
    { name: "unicode", command: "printf 'café 🧪'" },
  ];
  await initializeStorage();
  await saveCommands(entries);
  const expected = JSON.stringify(entries, null, 2) + "\n";

  expectOutput(await runCli(t, home, ["export", "backup é.json"], { cwd }), "");
  const backup = join(cwd, "backup é.json");
  assert.equal(await readFile(backup, "utf8"), expected);
  expectError(await runCli(t, home, ["export", "backup é.json"], { cwd }), /EEXIST/);
  assert.equal(await readFile(backup, "utf8"), expected);
  expectOutput(
    await runCli(t, restoredHome, ["import", "backup é.json"], { cwd }),
    "Imported 2, skipped 0.\n",
  );
  assert.equal(await readFile(join(restoredHome, ".cmdval", "commands.json"), "utf8"), expected);
  assert.equal(await readFile(file, "utf8"), expected);
});

test("stdout export pipes directly into stdin import across independent processes", async (t) => {
  const { home } = await temporaryStorage(t);
  const restoredHome = join(home, "pipe-destination");
  await mkdir(restoredHome);
  await initializeStorage();
  const entries = [
    { name: "greet", command: "printf '日本語 🌍\\n'" },
    { name: "list", command: "git log" },
  ];
  await saveCommands(entries);
  const expected = JSON.stringify(entries, null, 2) + "\n";
  const producer = startCli(t, home, ["export"]);
  const consumer = startCli(t, restoredHome, ["import"]);
  producer.child.stdin.end();

  await Promise.all([pipeline(producer.child.stdout, consumer.child.stdin), producer.done, consumer.done]);
  expectOutput(await producer.done, expected);
  expectOutput(await consumer.done, "Imported 2, skipped 0.\n");
  assert.equal(await readFile(join(restoredHome, ".cmdval", "commands.json"), "utf8"), expected);
});

test("imports normalize names, skip existing entries and append in input order", async (t) => {
  const { home, file } = await temporaryStorage(t);
  await initializeStorage();
  const existing = [{ name: "git_status", command: " git status " }];
  await saveCommands(existing);
  const document = JSON.stringify([
    { name: "GIT_STATUS", command: "do not replace" },
    { name: "First", command: " printf 'é' " },
    { name: "Second", command: "echo two" },
  ]);
  expectOutput(await runCli(t, home, ["import"], { input: document }), "Imported 2, skipped 1.\n");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), [
    ...existing,
    { name: "first", command: " printf 'é' " },
    { name: "second", command: "echo two" },
  ]);
});

test("empty or fully skipped imports leave the stored JSON untouched", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  expectOutput(await runCli(t, home, ["import"], { input: "[]" }), "Imported 0, skipped 0.\n");
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await mkdir(directory);
  const original = '[{"name":"git","command":"git status"}]';
  await writeFile(file, original);
  expectOutput(await runCli(t, home, ["import"], { input: "[]" }), "Imported 0, skipped 0.\n");
  expectOutput(
    await runCli(t, home, ["import"], { input: '[{"name":"GIT","command":"git diff"}]' }),
    "Imported 0, skipped 1.\n",
  );
  assert.equal(await readFile(file, "utf8"), original);
});

test("invalid inputs fail before initializing or altering storage", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  const goodEntry = '{"name":"good","command":"echo good"}';
  const invalid = [
    ["", /Invalid JSON in "stdin"/],
    ["[", /Invalid JSON in "stdin"/],
    ["{}", /Expected an array/],
    ["[" + goodEntry + ',{"name":"bad name","command":"echo bad"}]', /entry at index 1.*only ASCII letters/],
    ["[" + goodEntry + ',{"name":"GOOD","command":"echo two"}]', /Duplicate command name "good"/],
    [Buffer.from([0x5b, 0x22, 0xff, 0x22, 0x5d]), /not valid UTF-8/],
  ];
  for (const [input, message] of invalid) {
    expectError(await runCli(t, home, ["import"], { input }), message);
  }
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await mkdir(directory);
  const original = '[{"name":"git","command":"git status"}]';
  await writeFile(file, original);
  const lock = join(directory, "commands.lock");
  await writeFile(lock, "existing lock");
  expectError(await runCli(t, home, ["import"], { input: "[broken" }), /Invalid JSON/);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(await readFile(lock, "utf8"), "existing lock");
});

test("file and stdin limits count UTF-8 bytes and accept exactly 10 MiB", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  const limit = 10 * 1024 * 1024;
  const path = join(home, "backup.json");
  const content = Buffer.from('[{"name":"bounded","command":"éé"}]');
  const oversized = Buffer.concat([content, Buffer.alloc(limit + 1 - content.length, 32)]);
  assert.ok(oversized.toString("utf8").length < limit);
  await writeFile(path, oversized);

  expectError(await runCli(t, home, ["import", "backup.json"]), /maximum size of 10 MiB/);
  expectError(await runCli(t, home, ["import"], { input: oversized }), /maximum size of 10 MiB/);
  await assert.rejects(stat(directory), { code: "ENOENT" });

  await writeFile(path, oversized.subarray(0, limit));
  expectOutput(await runCli(t, home, ["import", "backup.json"]), "Imported 1, skipped 0.\n");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), [{ name: "bounded", command: "éé" }]);
});

test("TTY input needs a path and file stream errors use the CLI error handler", async (t) => {
  const { home, directory } = await temporaryStorage(t);
  expectError(await runCli(t, home, ["import"], { tty: true }), /requires a file path or JSON piped to stdin/);
  expectError(await runCli(t, home, ["import", "missing.json"]), /ENOENT/);
  expectError(await runCli(t, home, ["export", "missing/backup.json"]), /ENOENT/);
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

test("corrupted storage aborts an import and prevents creating an export file", async (t) => {
  const { home, directory, file } = await temporaryStorage(t);
  const corrupted = "[";
  await mkdir(directory);
  await writeFile(file, corrupted);
  expectError(
    await runCli(t, home, ["import"], { input: '[{"name":"new","command":"echo new"}]' }),
    /Invalid JSON.*commands\.json/,
  );
  expectError(await runCli(t, home, ["export", "backup.json"]), /Invalid JSON.*commands\.json/);
  assert.equal(await readFile(file, "utf8"), corrupted);
  await assert.rejects(stat(join(directory, "commands.lock")), { code: "ENOENT" });
  await assert.rejects(stat(join(home, "backup.json")), { code: "ENOENT" });
});

test("export reports a broken stdout pipe through stderr", async (t) => {
  const { home } = await temporaryStorage(t);
  await initializeStorage();
  await saveCommands([{ name: "large", command: "x".repeat(2 * 1024 * 1024) }]);
  const { child, done } = startCli(t, home, ["export"]);
  child.stdout.destroy();
  child.stdin.end();
  expectError(await done, /EPIPE|ECONNRESET|broken pipe/i);
});

test("byte-stream reading handles split UTF-8 and propagates read errors", async () => {
  const bytes = Buffer.from("é🧪");
  const chunks = Array.from(bytes, (byte) => Buffer.from([byte]));
  assert.equal(await readImport(Readable.from(chunks)), "é🧪");
  const failure = new Error("read failed");
  const input = new Readable({ read() { this.destroy(failure); } });
  await assert.rejects(() => readImport(input), (error) => error === failure);
  await assert.rejects(() => readImport(Readable.from(["text mode"])), /raw bytes/);
});

test("export waits for a backpressured sink and propagates write errors", async () => {
  const written = Promise.withResolvers();
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, callback) {
      written.resolve({ chunk, callback });
    },
  });
  let exported = false;
  const exporting = writeExport("[]\n", sink).then(() => { exported = true; });
  const { chunk, callback } = await written.promise;
  try {
    assert.equal(chunk.toString("utf8"), "[]\n");
    assert.ok(sink.writableLength >= sink.writableHighWaterMark);
    assert.equal(exported, false);
  } finally {
    callback();
    await exporting;
  }
  assert.equal(sink.writableFinished, true);

  const failure = new Error("write failed");
  const failing = new Writable({ write(_chunk, _encoding, done) { done(failure); } });
  await assert.rejects(() => writeExport("[]\n", failing), (error) => error === failure);
});
