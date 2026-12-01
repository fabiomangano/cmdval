export type CommandEntry = {
  name: string;
  command: string;
};

export function requireArgument(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`The "${label}" argument must be a string.`);
  }

  if (!value.trim()) {
    throw new Error(
      `The "${label}" argument must contain a non-whitespace character.`,
    );
  }

  return value;
}

export function normalizeName(value: unknown): string {
  const name = requireArgument(value, "name");

  if (/[^A-Za-z0-9_-]/.test(name)) {
    throw new Error(
      'The "name" argument may contain only ASCII letters, digits, hyphens, and underscores.',
    );
  }

  return name.toLowerCase();
}

export function parseCommandEntry(name: unknown, command: unknown): CommandEntry {
  return {
    name: normalizeName(name),
    command: requireArgument(command, "command"),
  };
}

export function parseCommandDocument(content: string, source: string): CommandEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid JSON in "${source}".`, { cause: error });
  }
  return validateCommands(data, source);
}

export function validateCommands(data: unknown, source: string): CommandEntry[] {
  if (!Array.isArray(data)) {
    throw new Error(`Invalid command data in "${source}". Expected an array.`);
  }

  const names = new Set<string>();
  return data.map((value: unknown, index): CommandEntry => {
    const location = `Invalid command entry at index ${index} in "${source}"`;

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
