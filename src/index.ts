#!/usr/bin/env node

import type { CommandEntry } from "./command-entry.js";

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

function requireArgument(value: string | undefined, label: string): string {
  if (!value?.trim()) {
    throw new Error(
      `The "${label}" argument must contain a non-whitespace character.`,
    );
  }

  return value;
}

function normalizeName(value: string | undefined): string {
  const name = requireArgument(value, "name");

  if (/[^A-Za-z0-9_-]/.test(name)) {
    throw new Error(
      'The "name" argument may contain only ASCII letters, digits, hyphens, and underscores.',
    );
  }

  return name.toLowerCase();
}

function parseCommandEntry(args: string[]): CommandEntry {
  return {
    name: normalizeName(args[0]),
    command: requireArgument(args[1], "command"),
  };
}

function callCommand(command: Command, args: string[]): void {
  validateArguments(command, args);

  switch (command) {
    case COMMANDS.ADD:
      addCommand(parseCommandEntry(args));
      break;

    case COMMANDS.LIST:
      listCommand();
      break;

    case COMMANDS.GET:
      getCommand(normalizeName(args[0]));
      break;

    case COMMANDS.UPDATE:
      updateCommand(parseCommandEntry(args));
      break;

    case COMMANDS.DELETE:
      deleteCommand(normalizeName(args[0]));
      break;

    case COMMANDS.SEARCH:
      searchCommand(requireArgument(args[0], "query"));
      break;
  }
}

function runCli(): void {
  const [command, ...args] = process.argv.slice(2);

  try {
    if (!command?.trim()) {
      const availableCommands = Object.values(COMMANDS).join(", ");
      throw new Error(`Missing command. Available commands are ${availableCommands}.`);
    }

    if (!isValidCommand(command)) {
      throw new Error(`Unknown command "${command}".`);
    }

    callCommand(command, args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);

    process.exitCode = 1;
  }
}

function addCommand({ name, command }: CommandEntry): void {
  console.log("add", name, command);
}

function listCommand(): void {
  console.log("list");
}

function getCommand(name: string): void {
  console.log("get", name);
}

function updateCommand({ name, command }: CommandEntry): void {
  console.log("update", name, command);
}

function deleteCommand(name: string): void {
  console.log("delete", name);
}

function searchCommand(query: string): void {
  console.log("search", query);
}

runCli();
