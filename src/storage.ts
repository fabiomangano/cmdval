import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseCommandEntry, type CommandEntry } from "./command-entry.js";

function getStoragePath(): string {
  return join(homedir(), ".cmdval", "commands.json");
}

export async function initializeStorage(): Promise<void> {
  const filePath = getStoragePath();
  await mkdir(dirname(filePath), { recursive: true });

  try {
    await writeFile(filePath, "[]\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error;
    }
  }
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

export async function saveCommands(commands: CommandEntry[]): Promise<void> {
  const content = JSON.stringify(commands, null, 2);
  await writeFile(getStoragePath(), `${content}\n`, "utf8");
}
