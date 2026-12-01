import assert from "node:assert/strict";
import fs, { readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { test } from "node:test";
import { addCommand } from "../dist/commands.js";
import { initializeStorage, readCommands, withLock } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

function patchFs(t, method, replacement) {
  const original = fs[method];
  fs[method] = replacement;
  syncBuiltinESMExports();
  t.after(() => {
    fs[method] = original;
    syncBuiltinESMExports();
  });
}

test("withLock creates the directory, publishes owner metadata and returns the result", async (t) => {
  const { directory } = await temporaryStorage(t);
  const lock = join(directory, "commands.lock");

  const result = await withLock(async () => {
    const owner = JSON.parse(await readFile(lock, "utf8"));
    assert.equal(owner.pid, process.pid);
    assert.equal(new Date(owner.acquiredAt).toISOString(), owner.acquiredAt);
    assert.match(owner.token, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    return "operation result";
  });
  assert.equal(result, "operation result");
  assert.deepEqual(await readdir(directory), []);
});

test("acquisition propagates unexpected filesystem errors without retrying", async (t) => {
  const { directory } = await temporaryStorage(t);
  const failure = Object.assign(new Error("exclusive open denied"), { code: "EACCES" });
  let attempts = 0;
  patchFs(t, "open", async (path, flags) => {
    assert.equal(path, join(directory, "commands.lock"));
    assert.equal(flags, "wx");
    attempts++;
    throw failure;
  });
  await assert.rejects(() => withLock(async () => assert.fail()), (error) => error === failure);
  assert.equal(attempts, 1);
});

test("application and persistence errors both release the lock", async (t) => {
  const { directory, file } = await temporaryStorage(t);
  const lock = join(directory, "commands.lock");
  await initializeStorage();
  const original = await addCommand("git_status", "git status");

  await assert.rejects(() => addCommand("GIT_STATUS", "git diff"), /already exists/);
  await assert.rejects(stat(lock), { code: "ENOENT" });

  const failure = Object.assign(new Error("rename failed"), { code: "EIO" });
  patchFs(t, "rename", async () => { throw failure; });
  await assert.rejects(() => addCommand("git_diff", "git diff"), (error) => error === failure);
  assert.deepEqual(await readCommands(), [original]);
  assert.deepEqual(await readdir(directory), [basename(file)]);
});

for (const replaceLock of [false, true]) {
  const description = replaceLock ? "keeps a different lock" : "removes its own partial lock";
  test("metadata write failure closes the handle and " + description, async (t) => {
    const { directory } = await temporaryStorage(t);
    const lock = join(directory, "commands.lock");
    const previous = join(directory, "previous.lock");
    const otherOwner = '{"pid":42,"token":"00000000-0000-4000-8000-000000000001"}';
    const failure = Object.assign(new Error("metadata write failed"), { code: "ENOSPC" });
    const realOpen = fs.open;
    let closed = 0;
    patchFs(t, "open", async (path, flags, mode) => {
      assert.equal(path, lock);
      assert.equal(flags, "wx");
      const handle = await realOpen(path, flags, mode);
      const write = handle.writeFile.bind(handle);
      const close = handle.close.bind(handle);
      handle.writeFile = async () => {
        await write('{"pid":', "utf8");
        if (replaceLock) {
          await rename(lock, previous);
          await writeFile(lock, otherOwner, { flag: "wx" });
        }
        throw failure;
      };
      handle.close = async () => {
        closed++;
        await close();
      };
      return handle;
    });

    await assert.rejects(() => withLock(async () => assert.fail()), (error) => error === failure);
    assert.equal(closed, 1);
    if (replaceLock) {
      assert.equal(await readFile(lock, "utf8"), otherOwner);
      assert.equal(await readFile(previous, "utf8"), '{"pid":');
    } else {
      assert.deepEqual(await readdir(directory), []);
    }
  });
}

test("release refuses to remove a lock with a different token", async (t) => {
  const { directory } = await temporaryStorage(t);
  const lock = join(directory, "commands.lock");
  const otherOwner = '{"pid":42,"token":"00000000-0000-4000-8000-000000000001"}';

  await assert.rejects(
    () => withLock(async () => {
      await rename(lock, join(directory, "previous.lock"));
      await writeFile(lock, otherOwner, { flag: "wx" });
    }),
    /Cannot release the cmdval lock.*Ownership no longer matches/,
  );
  assert.equal(await readFile(lock, "utf8"), otherOwner);
});

test("release errors surface only when the operation succeeded", async (t) => {
  const { directory } = await temporaryStorage(t);
  const lock = join(directory, "commands.lock");
  const cleanup = Object.assign(new Error("unlink failed"), { code: "EIO" });
  const operation = new Error("operation failed");
  const realUnlink = fs.unlink;
  patchFs(t, "unlink", async (path) => {
    assert.equal(path, lock);
    throw cleanup;
  });

  await assert.rejects(() => withLock(async () => { throw operation; }), (error) => error === operation);
  assert.ok((await stat(lock)).isFile());
  await realUnlink(lock);
  await assert.rejects(() => withLock(async () => 42), (error) => error === cleanup);
  assert.ok((await stat(lock)).isFile());
});
