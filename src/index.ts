#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  normalizeName,
  parseCommandEntry,
  requireArgument,
  type CommandEntry,
} from "./command-entry.js";
import {
  addCommand,
  deleteCommand,
  exportCommands,
  getCommand,
  importCommands,
  listCommands,
  searchCommands,
  updateCommand,
} from "./commands.js";
import { executeCommand } from "./execution.js";
import { initializeStorage } from "./storage.js";
import { readImport, writeExport } from "./transfer.js";

const COMMANDS = {
  ADD: "add",
  LIST: "list",
  GET: "get",
  UPDATE: "update",
  DELETE: "delete",
  SEARCH: "search",
  EXPORT: "export",
  IMPORT: "import",
  RUN: "run",
} as const;

type Command = (typeof COMMANDS)[keyof typeof COMMANDS];

const COMMAND_ARGUMENTS: Record<Command, number | "optional-path"> = {
  [COMMANDS.ADD]: 2,
  [COMMANDS.LIST]: 0,
  [COMMANDS.GET]: 1,
  [COMMANDS.UPDATE]: 2,
  [COMMANDS.DELETE]: 1,
  [COMMANDS.SEARCH]: 1,
  [COMMANDS.EXPORT]: "optional-path",
  [COMMANDS.IMPORT]: "optional-path",
  [COMMANDS.RUN]: 1,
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
  export [path]           Export JSON to a new file or stdout.
  import [path]           Merge JSON from a file or stdin (up to 10 MiB).
  run <name>              Execute a saved command in the default shell.

Options
  --help                  Show this help.
  --version               Show the installed version.

Examples
  cmdval add git-status "git status --short"
  cmdval list
  cmdval get git-status
  cmdval run git-status
  cmdval update git-status "git status --branch"
  cmdval search "git status"
  cmdval delete git-status
  cmdval export backup.json
  cmdval import backup.json
  cmdval export | cmdval import`;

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
  const expected = COMMAND_ARGUMENTS[command];
  if (expected === "optional-path") {
    if (args.length > 1) {
      throw new Error(`"${command}" expects zero or one path argument (received ${args.length}).`);
    }
  } else {
    validateArguments(command, args, expected);
  }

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

    case COMMANDS.EXPORT: {
      const destination = resolveOptionalPath(args[0]);
      return async () => writeExport(await exportCommands(), destination ?? process.stdout);
    }

    case COMMANDS.IMPORT: {
      const source = resolveOptionalPath(args[0]);
      if (source === undefined && process.stdin.isTTY) {
        throw new Error("Import requires a file path or JSON piped to stdin.");
      }

      return async () => {
        const content = await readImport(source ?? process.stdin);
        const { imported, skipped } = await importCommands(content, source ?? "stdin");
        console.log(`Imported ${imported}, skipped ${skipped}.`);
      };
    }

    case COMMANDS.RUN: {
      const name = normalizeName(args[0]);
      return async () => {
        const { command: content } = await getCommand(name);
        process.exitCode = await executeCommand(content);
      };
    }
  }
}

function resolveOptionalPath(value: string | undefined): string | undefined {
  return value === undefined ? undefined : resolve(requireArgument(value, "path"));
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
    if (command !== COMMANDS.IMPORT && command !== COMMANDS.EXPORT) {
      await initializeStorage();
    }
    await execute();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);

    process.exitCode = 1;
  }
}

await runCli();
