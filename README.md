# cmdval

cmdval is a lightweight CLI for saving frequently used terminal commands by name and finding them later. It runs on macOS, Linux, and Windows.

## Requirements

Node.js 22 or later and npm. The installed CLI has no runtime dependencies.

## Installation

From the repository root, create a local npm package and install it globally.

```sh
npm ci
npm pack
npm install --global ./cmdval-1.0.0.tgz
cmdval --version
```

`npm pack` compiles the CLI and prints the tarball filename. Use that filename if the version changes.

## Usage

| Syntax | Result |
| --- | --- |
| `cmdval add <name> <command>` | Save a command under a unique name. |
| `cmdval list` | List saved names and commands in insertion order. |
| `cmdval get <name>` | Print the saved command text by itself. |
| `cmdval update <name> <command>` | Replace the saved command text. |
| `cmdval delete <name>` | Remove a saved command. |
| `cmdval search <query>` | Match a case-insensitive substring in names and command text. |
| `cmdval --help` | Show usage and examples. |
| `cmdval --version` | Show the installed version. |

Names use ASCII letters, digits, hyphens, and underscores. cmdval normalizes them to lowercase. Pass command text and search queries as single arguments and quote them as needed for your shell. Blank command text and queries are rejected.

```sh
cmdval add git-status "git status --short"
cmdval list
cmdval get git-status
cmdval update git-status "git status --branch"
cmdval search "git status"
cmdval delete git-status
```

## Storage

cmdval stores commands as an indented UTF-8 JSON array at `~/.cmdval/commands.json`, with `~` resolved to your home directory. The first valid data command creates the file as an empty array. Command text is stored exactly as received.

```json
[
  {
    "name": "git-status",
    "command": "git status --short"
  }
]
```

## Local development and testing

```sh
npm ci
npm run build
node dist/index.js --help
npm test
```

Use `npm run dev` to rebuild on changes. `npm test` compiles the project and runs the native Node.js test suite. Tests use temporary home directories. GitHub Actions runs the build and suite on Node.js 22 across Ubuntu, macOS, and Windows.

## Architecture

- The CLI parses and validates arguments, initializes storage, dispatches commands, and formats output. [src/index.ts](src/index.ts)
- The application layer handles CRUD and search. [src/commands.ts](src/commands.ts)
- The storage layer handles filesystem access and JSON validation. [src/storage.ts](src/storage.ts)
- The model defines a command entry and its shared validation rules. [src/command-entry.ts](src/command-entry.ts)

## Known limitations

- cmdval never executes stored commands.
- Concurrent modifications are unsupported. Writes are non-atomic and use no file locking.
- Malformed or invalid storage produces an error and requires manual recovery.
