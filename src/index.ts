#!/usr/bin/env node

import { readFile } from "node:fs/promises";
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

const HELP_TEXT = `Usage
  cmdval <command> [arguments]
  cmdval --help
  cmdval --version

Commands
  add <name> <command>     Save a command under a unique name.
  list                    List all saved commands.
  get <name>              Print the saved command.
  update <name> <command> Replace the saved command text.
  delete <name>           Remove a saved command.
  search <query>          Find matches in names and command text.

Options
  --help                  Show this help.
  --version               Show the installed version.

Examples
  cmdval add git-status "git status --short"
  cmdval list
  cmdval get git-status
  cmdval update git-status "git status --branch"
  cmdval search "git status"
  cmdval delete git-status`;

function isValidCommand(command: string): command is Command {
  const values: string[] = Object.values(COMMANDS);
  return values.includes(command);
}

function validateArguments(command: string, args: string[], expected: number): void {
  if (args.length !== expected) {
    const argumentLabel = expected === 1 ? "argument" : "arguments";
    throw new Error(
      `"${command}" expects exactly ${expected} ${argumentLabel} (received ${args.length}).`,
    );
  }
}

function prepareCommand(command: Command, args: string[]): () => Promise<void> {
  validateArguments(command, args, COMMAND_ARGUMENTS[command]);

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

async function printVersion(): Promise<void> {
  const packagePath = new URL("../package.json", import.meta.url);
  const metadata: unknown = JSON.parse(await readFile(packagePath, "utf8"));

  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("version" in metadata) ||
    typeof metadata.version !== "string"
  ) {
    throw new Error("Missing version in package metadata.");
  }

  console.log(metadata.version);
}

async function runCli(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  try {
    if (!command?.trim()) {
      const availableCommands = Object.values(COMMANDS).join(", ");
      throw new Error(`Missing command. Available commands are ${availableCommands}.`);
    }

    if (command === "--help" || command === "--version") {
      validateArguments(command, args, 0);
      if (command === "--help") {
        console.log(HELP_TEXT);
      } else {
        await printVersion();
      }
      return;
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
