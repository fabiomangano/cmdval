#!/usr/bin/env node

const COMMANDS = {
  LIST: "list",
  ADD: "add",
  UPDATE: "update",
  DELETE: "delete",
  COMPLETE: "complete",
} as const;

type Command = (typeof COMMANDS)[keyof typeof COMMANDS];

const COMMAND_ARGUMENTS: Record<Command, number> = {
  [COMMANDS.LIST]: 0,
  [COMMANDS.ADD]: 1,
  [COMMANDS.UPDATE]: 2,
  [COMMANDS.DELETE]: 1,
  [COMMANDS.COMPLETE]: 1,
};

function isValidCommand(command: string): command is Command {
  const values: string[] = Object.values(COMMANDS);
  return values.includes(command);
}

function validateArguments(command: Command, args: string[]): void {
  const expected = COMMAND_ARGUMENTS[command];

  if (args.length !== expected) {
    throw new Error(
      `Il comando "${command}" richiede ${expected} argomenti, ricevuti ${args.length}`,
    );
  }
}

function parseTaskId(value: string | undefined): number {
  if (!value?.trim()) {
    throw new Error("Inserire id task");
  }

  if (!/^\d+$/.test(value)) {
    throw new Error("L'id deve essere un intero positivo");
  }

  const id = Number(value);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("L'id deve essere un intero positivo valido");
  }

  return id;
}

function parseTaskDescription(value: string | undefined): string {
  const description = value?.trim();

  if (!description) {
    throw new Error("Inserire nome task");
  }

  return description;
}

function callCommand(command: Command, args: string[]): void {
  validateArguments(command, args);

  switch (command) {
    case COMMANDS.LIST:
      listCommand();
      break;

    case COMMANDS.ADD:
      addCommand(parseTaskDescription(args[0]));
      break;

    case COMMANDS.UPDATE:
      updateCommand(parseTaskId(args[0]), parseTaskDescription(args[1]));
      break;

    case COMMANDS.DELETE:
      deleteCommand(parseTaskId(args[0]));
      break;

    case COMMANDS.COMPLETE:
      completeCommand(parseTaskId(args[0]));
      break;
  }
}

function initializeStorage() {}

function runCli(): void {
  const [command, ...args] = process.argv.slice(2);

  try {
    if (!command) {
      throw new Error("Comando mancante");
    }

    if (!isValidCommand(command)) {
      throw new Error("Comando non valido");
    }

    callCommand(command, args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);

    process.exitCode = 1;
  }
}

function listCommand(): void {
  console.log("list");
}

function addCommand(task: string): void {
  console.log("add", task);
}

function updateCommand(taskId: number, task: string): void {
  console.log("update", taskId, task);
}

function deleteCommand(taskId: number): void {
  console.log("delete", taskId);
}

function completeCommand(taskId: number): void {
  console.log("complete", taskId);
}

runCli();
