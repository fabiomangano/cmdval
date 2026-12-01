# Changelog

## 2.3.0

- Added JSON import and export through files, stdin, and stdout. Imports validate up to 10 MiB of UTF-8 input before merging and preserve existing entries.
- Added `run <name>` for explicit execution of saved commands with inherited standard streams, environment, and working directory.
- Documented installation, storage, lock recovery, command execution risks, and platform limits.
- Added a tag-triggered GitHub Release workflow that tests the compiled build and attaches the npm tarball.

## 2.2.0

- Added atomic JSON replacement with file flushing and parent-directory synchronization where supported.
- Added cooperative interprocess locking across mutations and initial storage creation, with timeout diagnostics and manual stale-lock recovery.
- Added fault-injection and multiprocess tests for persistence and concurrency.

## 1.0.0

- Established the TypeScript CLI, command entry model, and shared name normalization and validation.
- Added local JSON storage, persistent create, list, get, update, and delete commands, and case-insensitive search.
- Added help and version flags, native Node.js tests, cross-platform CI, and local npm packaging.
