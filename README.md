# cmdval

A lightweight, cross-platform CLI for managing and executing reusable terminal commands.

Built with TypeScript and Node.js, cmdval provides reliable local command storage and execution without runtime dependencies.

## Highlights

- Zero runtime dependencies.

- Atomic filesystem operations and crash-aware persistence.

- Interprocess locking and concurrent access management.

- Cross-platform shell execution and signal forwarding.

- Validated JSON import and export.

- Automated testing across Linux, macOS and Windows.

- Automated build and release workflows.

## Requirements

Node.js 22 or later and npm. The installed CLI has no runtime dependencies.

## Installation

Download `cmdval-2.3.0.tgz` from GitHub Releases and install it globally. [GitHub Releases](https://github.com/fabiomangano/cmdval/releases)

```sh
npm install --global ./cmdval-2.3.0.tgz
cmdval --version
```

To build the tarball from source, run these commands from the repository root. `npm pack` compiles the CLI and prints the filename to use in the install command above.

```sh
npm ci
npm pack
```

## Usage

| Syntax | Result |
| --- | --- |
| `cmdval add <name> <command>` | Save a command under a unique name. |
| `cmdval list` | List saved names and commands in insertion order. |
| `cmdval get <name>` | Print the saved command text by itself. |
| `cmdval update <name> <command>` | Replace the saved command text. |
| `cmdval delete <name>` | Remove a saved command. |
| `cmdval search <query>` | Match a case-insensitive substring in names and command text. |
| `cmdval export [path]` | Export formatted JSON to a new file or stdout. |
| `cmdval import [path]` | Merge JSON from a file or stdin. |
| `cmdval run <name>` | Execute a saved command in the platform's default shell. |
| `cmdval --help` | Show usage and examples. |
| `cmdval --version` | Show the installed version. |

Names use ASCII letters, digits, hyphens, and underscores. cmdval normalizes them to lowercase. Pass command text and search queries as single arguments and quote them as needed for your shell. Blank command text and queries are rejected.

```sh
cmdval add git-status "git status --short"
cmdval list
cmdval get git-status
cmdval update git-status "git status --branch"
cmdval search "git status"
cmdval run git-status
cmdval delete git-status
```

### Run a saved command

`run` takes exactly one command name. cmdval passes the stored text directly to the shell, which interprets its operators and expansions. The child inherits the current working directory, environment, stdin, stdout, and stderr. This lets you pipe input and redirect output as you would with a command typed directly into a shell. cmdval waits for the shell to finish and returns its exit code. Execution holds no storage lock and adds nothing to stdout. [Node.js spawn and stdio options](https://nodejs.org/docs/latest-v22.x/api/child_process.html#child_processspawncommand-args-options)

**Run only commands you trust.** An imported command can contain arbitrary shell code. Inspect unfamiliar entries with `cmdval get <name>` before running them. The shell executes with your current user's privileges and can access files, credentials, and network resources available to that user. Shell execution provides no sandbox. Only an explicit `run` invocation starts a saved command.

Node uses `/bin/sh` on macOS and Linux and `ComSpec` on Windows, with `cmd.exe` as the Windows fallback. Shell syntax and installed programs can differ by platform. [Node.js shell requirements](https://nodejs.org/docs/latest-v22.x/api/child_process.html#shell-requirements)

While the command runs, cmdval forwards `SIGINT` and `SIGTERM` it receives to the immediate shell process. If Node reports that the shell exited due to a signal, cmdval returns `128 + signal number`, such as `130` for `SIGINT`. On POSIX, terminal Ctrl+C normally reaches the foreground process group. A signal sent only to cmdval may leave shell descendants running. Windows console handling differs, and Node's forwarded signals can terminate the shell abruptly. [Node.js signal events](https://nodejs.org/docs/latest-v22.x/api/process.html#signal-events) · [Node.js ChildProcess.kill](https://nodejs.org/docs/latest-v22.x/api/child_process.html#subprocesskillsignal)

### Import and export

```sh
cmdval export backup.json
cmdval import backup.json
cmdval export
cmdval import < backup.json
```

Relative paths resolve from the current working directory. File export creates a new file exclusively and fails if the destination already exists. With no path, export writes only JSON to stdout. Export reads a complete snapshot without taking a lock and emits `[]` when the store is absent. An I/O error can leave an incomplete export file.

Import reads UTF-8 JSON with a limit of 10 MiB of input bytes. With no path, pipe or redirect input into stdin. Interactive stdin is rejected. Import validates the whole document before touching storage and rejects duplicate names within the input after normalization. Existing names are skipped, with their command text and position preserved. New names are appended in input order. The CLI reports imported and skipped counts. An import with no additions leaves the stored JSON as it was.

The JSON document is accumulated in memory before parsing. Streams enforce the byte limit as input arrives, but streams alone do not provide constant-memory processing. Raw bytes, decoded text, and parsed entries can require more memory than the input size. Export also builds the JSON document in memory, and an export can exceed the import limit.

## Storage

cmdval stores commands as an indented UTF-8 JSON array at `~/.cmdval/commands.json`, with `~` resolved to your home directory. Ordinary commands initialize an absent store as an empty array. A first import with additions creates the store with those entries. Command text is stored exactly as received.

```json
[
  {
    "name": "git-status",
    "command": "git status --short"
  }
]
```

### Atomic saves and durability

Each save validates the JSON before creating a temporary file beside `commands.json`. cmdval writes and flushes the complete temporary file, then renames it over the destination in one operation. On filesystems that provide atomic same-directory rename, readers opening `commands.json` see either the previous complete file or the replacement. On POSIX systems the replacement is created with mode `0600`, subject to the process umask.

- **Linux and macOS.** After rename, cmdval opens and synchronizes the parent directory to help persist the new directory entry. It treats `EINVAL`, `ENOSYS`, `ENOTSUP`, and `EOPNOTSUPP` from directory sync as lack of support. [Linux fsync documentation](https://man7.org/linux/man-pages/man2/fsync.2.html) · [Node.js 22 libuv implementation](https://github.com/nodejs/node/blob/v22.x/deps/uv/src/unix/fs.c)
- **Windows.** cmdval flushes the replacement file and uses Node.js rename. The parent-directory sync is skipped, so persistence of the rename across a crash depends on the filesystem. Windows access restrictions can cause the rename to fail. [Node.js 22 Windows rename implementation](https://github.com/nodejs/node/blob/v22.x/deps/uv/src/win/fs.c) · [Microsoft MoveFileExW documentation](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw)

Before a successful rename, cmdval leaves the destination alone and attempts to remove any temporary file it created for the failed save. An unexpected directory synchronization error is reported after the replacement is already in place. A crash or failed cleanup can leave a `commands.json.<uuid>.tmp` file. Power-loss durability depends on the filesystem, operating system, and storage hardware.

### Concurrent access

`add`, `update`, `delete`, and nonempty imports take an exclusive `~/.cmdval/commands.lock` before reading the store and hold it through merge or validation and save. First-time initialization uses the same lock and publishes the empty JSON file with an atomic rename. Once the store exists, `list`, `get`, `search`, `export`, and `run` read without the lock and can see the previous complete snapshot while a save is in progress. [Node.js exclusive file creation](https://nodejs.org/docs/latest-v22.x/api/fs.html#file-system-flags)

The lock records the owner's PID, UTC acquisition time, and UUID token. On contention, cmdval retries every 100 milliseconds for up to five seconds using a monotonic clock. A timeout reports the lock path and any readable owner fields. An old timestamp or a missing PID is insufficient to identify a lock as abandoned.

#### Recovering a stale lock

1. **Stop all cmdval instances**, including scripts that invoke it. Keep them stopped until recovery is complete.
2. Inspect `~/.cmdval/commands.lock` if useful. Metadata can be incomplete after a crash, and operating systems can reuse PIDs.
3. Remove only `commands.lock` from the storage directory. Keep `commands.json` in place, then retry the command.

Automatic stale-lock removal is disabled. A crash or failed cleanup can leave a lock behind. Cooperative locking applies to cmdval processes using this protocol on a local filesystem. Older clients, manual changes, and network filesystems fall outside that guarantee. Removing a lock during an active operation can break exclusion because ownership verification and deletion are separate filesystem operations. Lock acquisition order is unspecified.

## Local development and testing

```sh
npm ci
npm run build
node dist/index.js --help
npm test
```

Use `npm run dev` to rebuild on changes. `npm test` compiles the project and runs the native Node.js test suite. Tests use temporary home directories. GitHub Actions runs the build and suite on Node.js 22 across Ubuntu, macOS, and Windows.

Pushing a version tag triggers the release workflow. It verifies the tag against the npm version, builds and tests the compiled JavaScript, and attaches the tested tarball to the GitHub Release. [Release workflow](.github/workflows/release.yml) · [Changelog](CHANGELOG.md)

## Architecture

- The CLI parses and validates arguments, initializes storage, dispatches commands, and formats output. [src/index.ts](src/index.ts)
- The application layer handles CRUD, search, import merges, and export snapshots. [src/commands.ts](src/commands.ts)
- Transfer I/O handles file and standard stream reads and writes. [src/transfer.ts](src/transfer.ts)
- The execution module manages the child shell, exit status, and signals. [src/execution.ts](src/execution.ts)
- The storage layer handles store access, atomic replacement, and interprocess locking. [src/storage.ts](src/storage.ts)
- The model defines a command entry and the shared validation rules for entries and JSON documents. [src/command-entry.ts](src/command-entry.ts)

## Known limitations

- Saved commands depend on the platform's shell syntax and installed tools. Background processes and shell descendants follow the operating system's lifecycle rules.
- Concurrent mutations require cooperating cmdval processes on a local filesystem.
- Malformed or invalid storage produces an error and requires manual recovery.
