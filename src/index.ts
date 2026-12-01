#!/usr/bin/env node

import {
  normalizeName,
  parseCommandEntry,
  requireArgument,
  type CommandEntry,
} from "./command-entry.js";
import {
  addCommand,
  deleteCommand,
  getCommand,
  listCommands,
  searchCommands,
  updateCommand,
} from "./commands.js";
import { initializeStorage } from "./storage.js";

const COMMANDS = {
  ADD: "add",
  LIST: "list",
  GET: "get",
  UPDATE: "update",
  DELETE: "delete",
  SEARCH: "search",
} as const;

type Command = (typeof COMMANDS)[keyof typeof COMMANDS];

const COMMAND_ARGUMENTS: Record<Command, number> = {
  [COMMANDS.ADD]: 2,
  [COMMANDS.LIST]: 0,
  [COMMANDS.GET]: 1,
  [COMMANDS.UPDATE]: 2,
  [COMMANDS.DELETE]: 1,
  [COMMANDS.SEARCH]: 1,
};

function isValidCommand(command: string): command is Command {
  const values: string[] = Object.values(COMMANDS);
  return values.includes(command);
}

function validateArguments(command: Command, args: string[]): void {
  const expected = COMMAND_ARGUMENTS[command];

  if (args.length !== expected) {
    const argumentLabel = expected === 1 ? "argument" : "arguments";
    throw new Error(
      `"${command}" expects exactly ${expected} ${argumentLabel} (received ${args.length}).`,
    );
  }
}

function prepareCommand(command: Command, args: string[]): () => Promise<void> {
  validateArguments(command, args);

  switch (command) {
    case COMMANDS.ADD: {
      const { name, command: content } = parseCommandEntry(args[0], args[1]);
      return async () => {
        const entry = await addCommand(name, content);
        console.log(`Added "${entry.name}".`);
      };
    }

    case COMMANDS.LIST:
      return async () => printEntries(await listCommands(), "No commands saved.");

    case COMMANDS.GET: {
      const name = normalizeName(args[0]);
      return async () => {
        const entry = await getCommand(name);
        console.log(entry.command);
      };
    }

    case COMMANDS.UPDATE: {
      const { name, command: content } = parseCommandEntry(args[0], args[1]);
      return async () => {
        const entry = await updateCommand(name, content);
        console.log(`Updated "${entry.name}".`);
      };
    }

    case COMMANDS.DELETE: {
      const name = normalizeName(args[0]);
      return async () => {
        await deleteCommand(name);
        console.log(`Deleted "${name}".`);
      };
    }

    case COMMANDS.SEARCH: {
      const query = requireArgument(args[0], "query");
      return async () => printEntries(await searchCommands(query), "No matching commands.");
    }
  }
}

function printEntries(entries: CommandEntry[], emptyMessage: string): void {
  if (entries.length === 0) {
    console.log(emptyMessage);
    return;
  }

  for (const { name, command } of entries) {
    console.log(`${name}: ${command}`);
  }
}

async function runCli(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  try {
    if (!command?.trim()) {
      const availableCommands = Object.values(COMMANDS).join(", ");
      throw new Error(`Missing command. Available commands are ${availableCommands}.`);
    }

    if (!isValidCommand(command)) {
      throw new Error(`Unknown command "${command}".`);
    }

    const execute = prepareCommand(command, args);
    await initializeStorage();
    await execute();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);

    process.exitCode = 1;
  }
}

await runCli();
