import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addCommand,
  deleteCommand,
  getCommand,
  listCommands,
  searchCommands,
  updateCommand,
} from "../dist/commands.js";
import { initializeStorage } from "../dist/storage.js";
import { temporaryStorage } from "./helpers/temporary-storage.mjs";

test("CRUD normalizes names, preserves command text, and keeps insertion order", async (t) => {
  await temporaryStorage(t);
  await initializeStorage();
  assert.deepEqual(await listCommands(), []);

  const first = { name: "git_status-1", command: " \tgit status  " };
  const second = { name: "git_log-2", command: "git log --oneline" };
  assert.deepEqual(await addCommand("Git_Status-1", first.command), first);
  assert.deepEqual(await addCommand("GIT_LOG-2", second.command), second);
  assert.deepEqual(await getCommand("GIT_STATUS-1"), first);
  assert.deepEqual(await listCommands(), [first, second]);

  const updated = { ...first, command: "  git status --short\r\n  git log " };
  assert.deepEqual(await updateCommand("Git_Status-1", updated.command), updated);
  assert.deepEqual(await listCommands(), [updated, second]);
  assert.deepEqual(await getCommand("GIT_STATUS-1"), updated);

  assert.equal(await deleteCommand("GIT_STATUS-1"), undefined);
  assert.deepEqual(await listCommands(), [second]);
});

test("duplicate names and missing entries fail without modifying saved commands", async (t) => {
  await temporaryStorage(t);
  await initializeStorage();
  const entry = await addCommand("Git_Status", "git status");

  await assert.rejects(() => addCommand("GIT_STATUS", "git log"), /"git_status" already exists/);
  await assert.rejects(() => getCommand("Git"), /"git" not found/);
  await assert.rejects(() => updateCommand("Missing", "git log"), /"missing" not found/);
  await assert.rejects(() => deleteCommand("Missing"), /"missing" not found/);
  assert.deepEqual(await listCommands(), [entry]);
});

test("search matches substrings in names and commands regardless of case", async (t) => {
  await temporaryStorage(t);
  await initializeStorage();
  assert.deepEqual(await searchCommands("git"), []);

  const first = await addCommand("Fetch_Repo", "git fetch origin");
  const second = await addCommand("Status", "echo FETCH_REPO and café");
  await addCommand("List", "git branch");

  assert.deepEqual(await searchCommands("fEtCh_RePo"), [first, second]);
  assert.deepEqual(await searchCommands("Fétch"), []);
  assert.deepEqual(await searchCommands("h Or"), [first]);
  assert.deepEqual(await searchCommands("AND CAFÉ"), [second]);
  await assert.rejects(() => searchCommands(" \t"), /"query" argument must contain/);
});
