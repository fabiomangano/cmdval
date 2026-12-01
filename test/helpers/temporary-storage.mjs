import { mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";

export function redirectHome(home) {
  if (!home) {
    throw new Error("A temporary home directory is required.");
  }

  const original = os.homedir;
  os.homedir = () => home;
  syncBuiltinESMExports();

  return () => {
    os.homedir = original;
    syncBuiltinESMExports();
  };
}

export async function temporaryStorage(t) {
  const home = await mkdtemp(join(os.tmpdir(), "cmdval-test-"));
  const directory = join(home, ".cmdval");
  const restoreHome = redirectHome(home);

  t.after(async () => {
    restoreHome();
    await rm(home, { recursive: true, force: true });
  });

  return { home, directory, file: join(directory, "commands.json") };
}
