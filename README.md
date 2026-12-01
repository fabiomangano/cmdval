# cmdval

cmdval is a lightweight CLI for saving frequently used terminal commands by name and finding them later. It runs on macOS, Linux, and Windows.

## Requirements

Node.js 22 or later and npm. The installed CLI has no runtime dependencies.

## Installation

From the repository root, create a local npm package and install it globally.

```sh
npm ci
npm pack
npm install --global ./cmdval-2.2.0.tgz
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

### Atomic saves and durability

Each save validates the JSON before creating a temporary file beside `commands.json`. cmdval writes and flushes the complete temporary file, then renames it over the destination in one operation. On filesystems that provide atomic same-directory rename, readers opening `commands.json` see either the previous complete file or the replacement. On POSIX systems the replacement is created with mode `0600`, subject to the process umask.

- **Linux and macOS.** After rename, cmdval opens and synchronizes the parent directory to help persist the new directory entry. It treats `EINVAL`, `ENOSYS`, `ENOTSUP`, and `EOPNOTSUPP` from directory sync as lack of support. [Linux fsync documentation](https://man7.org/linux/man-pages/man2/fsync.2.html) · [Node.js 22 libuv implementation](https://github.com/nodejs/node/blob/v22.x/deps/uv/src/unix/fs.c)
- **Windows.** cmdval flushes the replacement file and uses Node.js rename. The parent-directory sync is skipped, so persistence of the rename across a crash depends on the filesystem. Windows access restrictions can cause the rename to fail. [Node.js 22 Windows rename implementation](https://github.com/nodejs/node/blob/v22.x/deps/uv/src/win/fs.c) · [Microsoft MoveFileExW documentation](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw)

Before a successful rename, cmdval leaves the destination alone and attempts to remove any temporary file it created for the failed save. An unexpected directory synchronization error is reported after the replacement is already in place. A crash or failed cleanup can leave a `commands.json.<uuid>.tmp` file. Power-loss durability depends on the filesystem, operating system, and storage hardware.

### Concurrent access

`add`, `update`, and `delete` take an exclusive `~/.cmdval/commands.lock` before reading the store and hold it through validation and save. First-time initialization uses the same lock and publishes the empty JSON file with an atomic rename. Once the store exists, `list`, `get`, and `search` run without the lock and can see the previous complete snapshot while a save is in progress. [Node.js exclusive file creation](https://nodejs.org/docs/latest-v22.x/api/fs.html#file-system-flags)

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

## Architecture

- The CLI parses and validates arguments, initializes storage, dispatches commands, and formats output. [src/index.ts](src/index.ts)
- The application layer handles CRUD and search. [src/commands.ts](src/commands.ts)
- The storage layer handles filesystem access, JSON validation, atomic replacement, and interprocess locking. [src/storage.ts](src/storage.ts)
- The model defines a command entry and its shared validation rules. [src/command-entry.ts](src/command-entry.ts)

## Known limitations

- cmdval never executes stored commands.
- Concurrent mutations require cooperating cmdval processes on a local filesystem.
- Malformed or invalid storage produces an error and requires manual recovery.
