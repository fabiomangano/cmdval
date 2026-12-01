import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseCommandEntry, type CommandEntry } from "./command-entry.js";

const LOCK_TIMEOUT_MS = 5_000;
const LOCK_RETRY_MS = 100;

type LockOwner = {
  pid: number;
  acquiredAt: string;
  token: string;
};

function getStoragePath(): string {
  return join(homedir(), ".cmdval", "commands.json");
}

function hasErrorCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.includes(error.code)
  );
}

async function readLockOwner(lockPath: string): Promise<Partial<LockOwner>> {
  const info = await lstat(lockPath);
  if (!info.isFile() || info.size > 4096) {
    return {};
  }

  const content = await readFile(lockPath, "utf8");
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null) {
    return {};
  }

  const owner: Partial<LockOwner> = {};
  if ("pid" in data && typeof data.pid === "number" && Number.isSafeInteger(data.pid) && data.pid > 0) {
    owner.pid = data.pid;
  }
  if ("acquiredAt" in data && typeof data.acquiredAt === "string") {
    const time = Date.parse(data.acquiredAt);
    if (Number.isFinite(time)) {
      owner.acquiredAt = new Date(time).toISOString();
    }
  }
  if (
    "token" in data &&
    typeof data.token === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.token)
  ) {
    owner.token = data.token;
  }
  return owner;
}

async function acquireLockFile(lockPath: string): Promise<FileHandle> {
  const deadline = performance.now() + LOCK_TIMEOUT_MS;
  while (performance.now() < deadline) {
    try {
      return await open(lockPath, "wx", 0o600);
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) {
        throw error;
      }
    }

    const remaining = deadline - performance.now();
    if (remaining > 0) {
      await delay(Math.min(LOCK_RETRY_MS, remaining));
    }
  }

  const owner: Partial<LockOwner> = await readLockOwner(lockPath).catch(() => ({}));
  const details = [
    owner.pid && `PID ${owner.pid}`,
    owner.acquiredAt && `acquired ${owner.acquiredAt}`,
    owner.token && `token ${owner.token}`,
  ].filter(Boolean).join(", ");
  const diagnostic = details ? `Owner metadata (${details}).` : "Owner metadata is unavailable or malformed.";
  throw new Error(
    `Timed out after ${LOCK_TIMEOUT_MS / 1000} seconds waiting for the cmdval lock "${lockPath}". ` +
      `${diagnostic} Stop all cmdval instances before manually removing this lock.`,
  );
}

async function cleanupIncompleteLock(lockPath: string, handle: FileHandle): Promise<void> {
  let owned = false;
  try {
    // The metadata may be incomplete, so compare file identity while the original is still open.
    const created = await handle.stat({ bigint: true });
    const current = await lstat(lockPath, { bigint: true });
    owned = current.isFile() && created.ino !== 0n &&
      created.ino === current.ino && created.dev === current.dev;
  } catch {
    // Leave the path alone when ownership cannot be verified.
  }
  await handle.close().catch(() => undefined);
  if (owned) {
    await unlink(lockPath).catch(() => undefined);
  }
}

export async function withLock<T>(operation: () => Promise<T>): Promise<T> {
  const directory = dirname(getStoragePath());
  const lockPath = join(directory, "commands.lock");
  const token = randomUUID();
  await mkdir(directory, { recursive: true });
  const handle = await acquireLockFile(lockPath);

  let metadataWritten = false;
  let succeeded = false;
  try {
    const owner: LockOwner = { pid: process.pid, acquiredAt: new Date().toISOString(), token };
    await handle.writeFile(JSON.stringify(owner) + "\n", "utf8");
    metadataWritten = true;
    await handle.close();

    const result = await operation();
    succeeded = true;
    return result;
  } finally {
    if (!metadataWritten) {
      await cleanupIncompleteLock(lockPath, handle);
    } else {
      try {
        const owner = await readLockOwner(lockPath);
        if (owner.token !== token) {
          throw new Error(`Cannot release the cmdval lock "${lockPath}". Ownership no longer matches.`);
        }
        await unlink(lockPath);
      } catch (error) {
        if (succeeded) {
          throw error;
        }
      }
    }
  }
}

async function storeExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

export async function initializeStorage(): Promise<void> {
  const filePath = getStoragePath();
  if (await storeExists(filePath)) {
    return;
  }

  await withLock(async () => {
    if (!(await storeExists(filePath))) {
      await saveCommands([]);
    }
  });
}

export async function readCommands(): Promise<CommandEntry[]> {
  const filePath = getStoragePath();
  const content = await readFile(filePath, "utf8");

  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid JSON in "${filePath}".`, { cause: error });
  }

  return validateCommands(data, filePath);
}

function validateCommands(data: unknown, filePath: string): CommandEntry[] {
  if (!Array.isArray(data)) {
    throw new Error(`Invalid command data in "${filePath}". Expected an array.`);
  }

  const names = new Set<string>();
  return data.map((value: unknown, index): CommandEntry => {
    const location = `Invalid command entry at index ${index} in "${filePath}"`;

    if (
      typeof value !== "object" ||
      value === null ||
      !("name" in value) ||
      !("command" in value)
    ) {
      throw new Error(`${location}. Expected an object with "name" and "command" fields.`);
    }

    let entry: CommandEntry;
    try {
      entry = parseCommandEntry(value.name, value.command);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      throw new Error(`${location}. ${error.message}`, { cause: error });
    }

    if (names.has(entry.name)) {
      throw new Error(`${location}. Duplicate command name "${entry.name}".`);
    }

    names.add(entry.name);
    return entry;
  });
}

async function syncDirectory(directory: string): Promise<void> {
  if (platform() === "win32") {
    return;
  }

  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (!hasErrorCode(error, "EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP")) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }
  await handle.close();
}

export async function saveCommands(commands: CommandEntry[]): Promise<void> {
  const filePath = getStoragePath();
  const content = JSON.stringify(commands, null, 2);
  const data: unknown = content === undefined ? undefined : JSON.parse(content);
  validateCommands(data, filePath);

  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  const temporaryFile = await open(temporaryPath, "wx", 0o600);
  try {
    // Reserve the path first so only the operation that created it may clean it up.
    // Node's writeFile applies flush when it opens the path itself.
    await temporaryFile.close();
    await writeFile(temporaryPath, `${content}\n`, {
      encoding: "utf8",
      flag: "r+",
      flush: true,
    });
    await rename(temporaryPath, filePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }

  try {
    await syncDirectory(dirname(filePath));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The commands file "${filePath}" was replaced. Directory synchronization failed. ${detail}`,
      { cause: error },
    );
  }
}
