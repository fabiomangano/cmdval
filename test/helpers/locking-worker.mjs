import { once } from "node:events";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { redirectHome } from "./temporary-storage.mjs";

const [home, task, ...args] = process.argv.slice(2);
const directory = join(home, ".cmdval");
const lock = join(directory, "commands.lock");
const { open, rename } = fs;
redirectHome(home);

function report(type) {
  process.send({ type, time: performance.now() });
}

async function pause(type) {
  const resumed = once(process, "message");
  report(type);
  await resumed;
}

fs.open = async (path, flags, mode) => {
  if (path !== lock || flags !== "wx") {
    return open(path, flags, mode);
  }
  report("attempt");
  try {
    return await open(path, flags, mode);
  } catch (error) {
    if (error.code === "EEXIST") report("contended");
    throw error;
  }
};

if (task === "pause-rename") {
  fs.rename = async (from, to) => {
    if (to === join(directory, "commands.json")) {
      await pause("before-rename");
    }
    return rename(from, to);
  };
}
if (args.length === 1 && args[0] === "import") {
  process.stdin.once("readable", () => report("input-ready"));
}
syncBuiltinESMExports();

try {
  if (task === "hold") {
    const { withLock } = await import("../../dist/storage.js");
    await withLock(() => pause("holding"));
  } else {
    const entry = new URL("../../dist/index.js", import.meta.url);
    process.argv = [process.execPath, fileURLToPath(entry), ...args];
    await import(entry);
  }
} finally {
  report("finished");
  process.disconnect();
}
