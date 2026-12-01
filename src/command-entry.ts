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
