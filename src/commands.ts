import {
  normalizeName,
  parseCommandDocument,
  parseCommandEntry,
  requireArgument,
  type CommandEntry,
} from "./command-entry.js";
import { readCommands, saveCommands, withLock } from "./storage.js";

function findCommand(entries: CommandEntry[], name: string): CommandEntry {
  const entry = entries.find((candidate) => candidate.name === name);
  if (!entry) {
    throw new Error(`Command "${name}" not found.`);
  }
  return entry;
}

export async function addCommand(name: string, command: string): Promise<CommandEntry> {
  const entry = parseCommandEntry(name, command);
  return withLock(async () => {
    const entries = await readCommands();

    if (entries.some((candidate) => candidate.name === entry.name)) {
      throw new Error(`Command "${entry.name}" already exists.`);
    }

    entries.push(entry);
    await saveCommands(entries);
    return entry;
  });
}

export async function listCommands(): Promise<CommandEntry[]> {
  return readCommands();
}

export async function getCommand(name: string): Promise<CommandEntry> {
  const normalizedName = normalizeName(name);
  return findCommand(await readCommands(), normalizedName);
}

export async function updateCommand(name: string, command: string): Promise<CommandEntry> {
  const update = parseCommandEntry(name, command);
  return withLock(async () => {
    const entries = await readCommands();
    const entry = findCommand(entries, update.name);

    entry.command = update.command;
    await saveCommands(entries);
    return entry;
  });
}

export async function deleteCommand(name: string): Promise<void> {
  const normalizedName = normalizeName(name);
  await withLock(async () => {
    const entries = await readCommands();
    const entry = findCommand(entries, normalizedName);

    await saveCommands(entries.filter((candidate) => candidate !== entry));
  });
}

export async function searchCommands(query: string): Promise<CommandEntry[]> {
  const normalizedQuery = requireArgument(query, "query").toLowerCase();
  const entries = await readCommands();
  return entries.filter(
    ({ name, command }) =>
      name.includes(normalizedQuery) || command.toLowerCase().includes(normalizedQuery),
  );
}

export async function exportCommands(): Promise<string> {
  const entries = await readCommands({ allowMissing: true });
  return JSON.stringify(entries, null, 2) + "\n";
}

export async function importCommands(
  content: string,
  source: string,
): Promise<{ imported: number; skipped: number }> {
  const incoming = parseCommandDocument(content, source);
  if (incoming.length === 0) {
    return { imported: 0, skipped: 0 };
  }

  return withLock(async () => {
    const entries = await readCommands({ allowMissing: true });
    const existingNames = new Set(entries.map(({ name }) => name));
    const additions = incoming.filter(({ name }) => !existingNames.has(name));
    if (additions.length > 0) {
      await saveCommands([...entries, ...additions]);
    }

    return { imported: additions.length, skipped: incoming.length - additions.length };
  });
}
