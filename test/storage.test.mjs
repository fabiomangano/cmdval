import assert from "node:assert/strict";
import fs, { readFile, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { initializeStorage, readCommands, saveCommands } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

test("initialization creates an empty store and preserves an existing file", async (t) => {
  const { directory, file } = await temporaryStorage(t);
  await assert.rejects(stat(directory), { code: "ENOENT" });
  await initializeStorage();
  assert.ok((await stat(directory)).isDirectory());
  assert.equal(await readFile(file, "utf8"), "[]\n");
  assert.deepEqual(await readCommands(), []);

  const original = '[{"name":"git","command":"git status"}]';
  await writeFile(file, original, "utf8");
  await initializeStorage();
  assert.equal(await readFile(file, "utf8"), original);
});

test("storage round-trips formatted UTF-8 JSON and normalizes names on read", async (t) => {
  const { file } = await temporaryStorage(t);
  await initializeStorage();
  const commands = [{ name: "Git_Status-1", command: " \tprintf '%s' café\r\n  " }];
  const serialized = JSON.stringify(commands, null, 2) + "\n";

  await saveCommands(commands);
  assert.equal(await readFile(file, "utf8"), serialized);
  assert.deepEqual(await readCommands(), [{ ...commands[0], name: "git_status-1" }]);
  assert.equal(await readFile(file, "utf8"), serialized);
});

test("reading malformed JSON reports the file and preserves its contents", async (t) => {
  const { file } = await temporaryStorage(t);
  await initializeStorage();
  const malformed = "[";
  await writeFile(file, malformed, "utf8");

  await assert.rejects(readCommands, (error) => {
    assert.match(error.message, /Invalid JSON/);
    assert.ok(error.message.includes(file));
    assert.ok(error.cause instanceof SyntaxError);
    return true;
  });
  await initializeStorage();
  assert.equal(await readFile(file, "utf8"), malformed);
});

test("storage rejects invalid entries and case-insensitive duplicates", async (t) => {
  const { file } = await temporaryStorage(t);
  await initializeStorage();

  for (const [data, reason] of [
    [null, /Expected an array/],
    [{ name: "a", command: "echo a" }, /Expected an array/],
    [[null], /entry at index 0.*Expected an object/],
    [[{ name: "a" }], /Expected an object with "name" and "command"/],
    [[{ command: "echo a" }], /Expected an object with "name" and "command"/],
    [[{ name: 7, command: "echo a" }], /"name" argument must be a string/],
    [[{ name: "a", command: false }], /"command" argument must be a string/],
    [[{ name: "", command: "echo a" }], /"name" argument must contain/],
    [[{ name: "a.b", command: "echo a" }], /only ASCII letters/],
    [[{ name: "a", command: " \n" }], /"command" argument must contain/],
    [
      [{ name: "A", command: "echo a" }, { name: "a", command: "echo b" }],
      /entry at index 1.*Duplicate command name "a"/,
    ],
  ]) {
    const serialized = JSON.stringify(data);
    await writeFile(file, serialized, "utf8");
    await assert.rejects(readCommands, reason);
    assert.equal(await readFile(file, "utf8"), serialized);
  }
});

test("filesystem errors from directory creation, reads, and writes propagate", async (t) => {
  const { directory } = await temporaryStorage(t);
  await assert.rejects(readCommands, { code: "ENOENT" });
  await assert.rejects(() => saveCommands([]), { code: "ENOENT" });

  await writeFile(directory, "blocking file", "utf8");
  await assert.rejects(initializeStorage, (error) =>
    error.syscall === "lstat" || error.syscall === "mkdir",
  );
  assert.equal(await readFile(directory, "utf8"), "blocking file");
});

test("initialization propagates unexpected exclusive-write errors", async (t) => {
  const { directory, file } = await temporaryStorage(t);
  const realOpen = fs.open;
  const failure = Object.assign(new Error("I/O failure"), { code: "EIO" });
  fs.open = async (target, flags, mode) => {
    if (target.startsWith(file + ".")) {
      assert.equal(flags, "wx");
      throw failure;
    }
    return realOpen(target, flags, mode);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.open = realOpen;
    syncBuiltinESMExports();
  });

  await assert.rejects(initializeStorage, (error) => error === failure);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await assert.rejects(stat(join(directory, "commands.lock")), { code: "ENOENT" });
});
