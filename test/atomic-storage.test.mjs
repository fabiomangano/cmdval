import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs, { readFile, readdir, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { basename, dirname } from "node:path";
import { test } from "node:test";
import { initializeStorage, readCommands, saveCommands } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

const original = '[{"name":"old","command":"echo old"}]';
const replacement = [{ name: "new", command: " \tprintf '%s' café\r\n  " }];
const serialized = JSON.stringify(replacement, null, 2) + "\n";

function patchBuiltin(t, target, methods) {
  const originals = Object.fromEntries(
    Object.keys(methods).map((name) => [name, target[name]]),
  );
  Object.assign(target, methods);
  syncBuiltinESMExports();
  t.after(() => {
    Object.assign(target, originals);
    syncBuiltinESMExports();
  });
}

async function existingStorage(t) {
  const storage = await temporaryStorage(t);
  await initializeStorage();
  await writeFile(storage.file, original, "utf8");
  return storage;
}

function mockDirectoryHandle(t, directory, handle) {
  patchBuiltin(t, os, { platform: () => "linux" });
  const realOpen = fs.open;
  patchBuiltin(t, fs, {
    async open(path, flags, mode) {
      if (path === directory) {
        assert.equal(flags, "r");
        return handle;
      }
      return realOpen(path, flags, mode);
    },
  });
}

test("saves complete flushed UTF-8 data with a same-directory rename", async (t) => {
  const { directory, file } = await existingStorage(t);
  const { open: realOpen, rename: realRename, writeFile: realWrite } = fs;
  const steps = [];
  let temporaryPath;
  patchBuiltin(t, fs, {
    async open(path, flags, mode) {
      if (path !== directory) {
        assert.equal(dirname(path), directory);
        assert.match(basename(path), /^commands\.json\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/);
        assert.equal(flags, "wx");
        temporaryPath = path;
        steps.push("create");
      }
      return realOpen(path, flags, mode);
    },
    async writeFile(path, content, options) {
      assert.equal(path, temporaryPath);
      assert.equal(content, serialized);
      assert.equal(options.encoding, "utf8");
      assert.equal(options.flush, true);
      await realWrite(path, content, options);
      steps.push("write and flush");
    },
    async rename(from, to) {
      assert.equal(from, temporaryPath);
      assert.equal(to, file);
      assert.equal(await readFile(file, "utf8"), original);
      assert.equal(await readFile(from, "utf8"), serialized);
      await realRename(from, to);
      steps.push("rename");
    },
  });

  await saveCommands(replacement);
  assert.deepEqual(steps, ["create", "write and flush", "rename"]);
  assert.equal(await readFile(file, "utf8"), serialized);
  assert.deepEqual(await readCommands(), replacement);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("validates the serialized payload before opening any temporary file", async (t) => {
  const { directory, file } = await existingStorage(t);
  const circular = [];
  circular.push(circular);
  patchBuiltin(t, fs, { open: () => assert.fail("Storage was opened before validation") });

  for (const [value, reason] of [
    [undefined, /Expected an array/],
    [circular, /circular structure/],
    [[{ name: "bad name", command: "echo" }], /only ASCII letters/],
    [[{ name: "A", command: "echo a" }, { name: "a", command: "echo b" }], /Duplicate command name/],
    [[{ ...replacement[0], toJSON: () => ({ name: "new", command: " " }) }], /non-whitespace/],
  ]) {
    await assert.rejects(() => saveCommands(value), reason);
  }
  assert.equal(await readFile(file, "utf8"), original);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("exclusive creation preserves the original and a temporary file owned by another operation", async (t) => {
  const { directory, file } = await existingStorage(t);
  const uuid = "00000000-0000-4000-8000-000000000001";
  const otherFile = file + "." + uuid + ".tmp";
  await writeFile(otherFile, "another operation", "utf8");
  patchBuiltin(t, crypto, { randomUUID: () => uuid });

  await assert.rejects(() => saveCommands(replacement), { code: "EEXIST" });
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(await readFile(otherFile, "utf8"), "another operation");
  assert.deepEqual((await readdir(directory)).sort(), [basename(file), basename(otherFile)].sort());
});

for (const [phase, code] of [["partial write", "ENOSPC"], ["file flush", "EIO"]]) {
  test(phase + " failure preserves the original and cleans up the temporary file", async (t) => {
    const { directory, file } = await existingStorage(t);
    const realWrite = fs.writeFile;
    const failure = Object.assign(new Error(phase + " failed"), { code });
    patchBuiltin(t, fs, {
      async writeFile(path, content, options) {
        const written = phase === "partial write" ? content.slice(0, 3) : content;
        assert.equal(options.flush, true);
        await realWrite(path, written, { ...options, flush: false });
        throw failure;
      },
    });

    await assert.rejects(() => saveCommands(replacement), (error) => error === failure);
    assert.equal(await readFile(file, "utf8"), original);
    assert.deepEqual(await readdir(directory), [basename(file)]);
  });
}

test("rename failure preserves the original and cleans up the temporary file", async (t) => {
  const { directory, file } = await existingStorage(t);
  const failure = Object.assign(new Error("rename failed"), { code: "EPERM" });
  patchBuiltin(t, fs, {
    async rename(from, to) {
      assert.equal(to, file);
      assert.equal(await readFile(to, "utf8"), original);
      assert.equal(await readFile(from, "utf8"), serialized);
      throw failure;
    },
  });

  await assert.rejects(() => saveCommands(replacement), (error) => error === failure);
  assert.equal(await readFile(file, "utf8"), original);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("cleanup failure preserves the original operation error", async (t) => {
  const { file } = await existingStorage(t);
  const failure = Object.assign(new Error("rename failed"), { code: "EPERM" });
  let ownedTemporaryFile;
  let cleanupTarget;
  patchBuiltin(t, fs, {
    async rename(from) {
      ownedTemporaryFile = from;
      throw failure;
    },
    async unlink(path) {
      cleanupTarget = path;
      throw new Error("cleanup failed");
    },
  });

  await assert.rejects(() => saveCommands(replacement), (error) => error === failure);
  assert.ok(ownedTemporaryFile);
  assert.equal(cleanupTarget, ownedTemporaryFile);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(await readFile(ownedTemporaryFile, "utf8"), serialized);
});

test("unexpected directory sync errors report that the file was already replaced", async (t) => {
  const { directory, file } = await existingStorage(t);
  const failure = Object.assign(new Error("directory I/O failed"), { code: "EIO" });
  let closeCount = 0;
  const cleanupTargets = [];
  mockDirectoryHandle(t, directory, {
    async sync() {
      assert.equal(await readFile(file, "utf8"), serialized);
      throw failure;
    },
    async close() {
      closeCount++;
      throw new Error("directory close also failed");
    },
  });
  patchBuiltin(t, fs, {
    async unlink(path) {
      cleanupTargets.push(path);
    },
  });

  await assert.rejects(() => saveCommands(replacement), (error) => {
    assert.match(error.message, /was replaced\. Directory synchronization failed\./);
    assert.match(error.message, /directory I\/O failed/);
    assert.equal(error.cause, failure);
    return true;
  });
  assert.equal(closeCount, 1);
  assert.deepEqual(cleanupTargets, []);
  assert.equal(await readFile(file, "utf8"), serialized);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

test("explicitly unsupported directory sync closes the handle and keeps the replacement", async (t) => {
  const { directory, file } = await existingStorage(t);
  const codes = ["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"];
  let syncCount = 0;
  let closeCount = 0;
  mockDirectoryHandle(t, directory, {
    async sync() {
      throw Object.assign(new Error("directory sync unsupported"), { code: codes[syncCount++] });
    },
    async close() {
      closeCount++;
    },
  });

  for (const _code of codes) {
    await saveCommands(replacement);
  }
  assert.equal(syncCount, codes.length);
  assert.equal(closeCount, codes.length);
  assert.equal(await readFile(file, "utf8"), serialized);
});

test("Windows skips the directory sync after replacing the file", async (t) => {
  const { directory, file } = await existingStorage(t);
  const realOpen = fs.open;
  patchBuiltin(t, os, { platform: () => "win32" });
  patchBuiltin(t, fs, {
    open(path, flags, mode) {
      assert.notEqual(path, directory);
      return realOpen(path, flags, mode);
    },
  });

  await saveCommands(replacement);
  assert.equal(await readFile(file, "utf8"), serialized);
});
