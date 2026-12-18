# ens core v0: contract

Part 1 of [REPLACEMENT.md](../docs/REPLACEMENT.md). One command, `ens`, owns every write to `ledger.jsonl` and every view derived from it. Agents stop writing the ledger with `jq >>`, and stop deciding by reading whether a wait has cleared.

TypeScript, run directly by Node 24 (type stripping), no dependencies, no build step. The fixtures and expected outputs under `test/` are language-neutral; the Rust kernel must pass them too.

## Layout

| Path | What |
|---|---|
| `ens` | Bash wrapper: `exec node "$(dirname "$(realpath "$0")")/ens.ts" "$@"` |
| `ens.ts` | CLI: argument parsing, exit codes, nothing else |
| `src/events.ts` | Event table, id patterns, validation. Pure. |
| `src/reduce.ts` | `reduce(lines) → State`. Pure: no clock, no I/O. |
| `src/check.ts` | `check(state, facts) → Anomaly[]`. Pure. `facts` carries `now` and file stats. |
| `src/board.ts` | `board(state, anomalies, now) → string`. Pure. |
| `src/ledger.ts` | The only I/O: read lines, locked append, file stats under `ENS_DIR`. |
| `test/unit/` | Per-module tests (`node --test`). |
| `test/e2e/` | Black-box tests of the CLI against fixture ledgers, including the journeys. |
| `test/chaos/` | Concurrency, torn writes, stale locks, hostile input. |
| `SKILL.md` | The agent-facing reference, installed next to the other ens skills. | <!-- polish:allow SESSION_REF -->

Tests run with `node --test core/test/*/*.test.ts`. The whole suite finishes in under 60 s on a slow laptop.

## Ledger line

```json
{"ts":"2026-12-18T10:59:37+05:30","by":"backend","ev":"TaskStarted","d":{...},"v":1}
```

- `ts`: local time with offset, seconds precision, from the tool's clock. Never from the caller.
- `by`: `lead` or `backend` (from `--by`, default `backend`).
- `v`: `1` on every line the tool writes. Lines without `v` are legacy (written before the switch).
- One line, at most 16 KiB. JSON escaping keeps newlines inside strings out of the file.

## CLI

`ENS_DIR` comes from `--dir <path>`, else the `ENS_DIR` environment variable, else the current directory. The ledger is `$ENS_DIR/ledger.jsonl`.

| Command | Does | Exit |
|---|---|---|
| `ens append <Ev> '<json d>' [--by lead\|backend]` | Validate, stamp, append one line under the lock. Prints the written line. | 0 written; 2 rejected (reason on stderr, nothing written); 3 I/O or lock failure |
| `ens state [--json]` | Reduce the ledger and print the state (JSON with `--json`, else a short summary). | 0; 3 I/O |
| `ens check [--json] [--run-minutes N]` | Print anomalies, one per line (`<severity> <code> <subject> <detail>`), or JSON. | 0 none at `error`; 1 at least one `error`; 3 I/O |
| `ens board [--write]` | Render the board. `--write` replaces `$ENS_DIR/BOARD.md` atomically (temp file in the same folder, then rename). | 0; 3 I/O |

A ledger or lock that is a symlink is refused (exit 3, message names it); the ledger is opened with `O_NOFOLLOW`, and a lock is `lstat`ed before anything is renamed, listed or removed. A missing ledger: `append` creates it; `state`, `check` and `board` exit 3 with a message that names the path and says to run `ens append`, and create nothing.

Rejections name the field and say what is allowed, in one line, so an agent can fix the call without reading this file. <!-- polish:allow SESSION_REF -->

## Validation (append)

1. `Ev` is in the event table. `by` may write it (`lead` writes only `Cmd*` except `CmdDone` and `CmdRefused`; `backend` writes everything else).
2. `d` is a JSON object. Required fields present with the right type; no field outside required + optional + the common optional fields `why` and `note`. `Note` takes any fields but needs `kind`.
3. Ids match their patterns: goal `^G\d+$`; task `^G\d+\.[A-Z][A-Za-z0-9]*$`; run `^r\d+$`; item `^I\d+$`.
4. `d` holds no `ts`, and no free-text field (`why`, `note`, `text`, `what`) starts with a clock time (`^\s*\d{1,2}:\d{2}\b`). Times come from the tool.
5. `TaskWaiting.on` is a typed wait (below). Strings are rejected.
6. The serialised line is at most 16 KiB.
7. `d` nests arrays and objects at most 32 levels deep (checked before anything recurses). A stored line nested deeper is a `bad-line`.

## Event table

`?` marks optional. Types: `s` string, `n` number, `b` boolean, `[s]` string array, `o` object, `any`.

| Event | Required | Optional |
|---|---|---|
| `GoalAdded` | `goal` | `cmd_ts` s, `rank` n, `text` s |
| `GoalDone` | `goal` | |
| `GoalFailed` | `goal`, `why` | |
| `GoalCancelled` | `goal` | `cmd_ts` s |
| `TaskAdded` | `task`, `goal` | `deps` [task], `owned_paths` [s], `rank` n, `state` s, `title` s, `items` [s], `plan` s |
| `TaskReady` | `task` | |
| `TaskStarted` | `task`, `run`, `agent` s | `model` s, `budget_min` n |
| `TaskWaiting` | `task`, `on` wait | |
| `TaskDone` | `task`, `check` s | |
| `TaskFailed` | `task`, `why` | |
| `TaskCancelled` | `task` | `cmd_ts` s |
| `PlanningMiss` | `task` | `item` |
| `RunEnded` | `task`, `run`, `status` (`done\|needs_owner\|needs_job\|blocked_by\|failed`) | `commit` s, `commits` [s], `verdict` s |
| `RunLost`, `RunError`, `RunStopped` | `task`, `run` | |
| `RunInterrupted` | `task`, `call` s | `run` |
| `RunArchived` | `agents` [s] | |
| `HoldSet` | `scope` s, `end` s | `cmd_ts` s |
| `HoldEnded` | `scope` s | |
| `PrioritySet` | `goal` | `cmd_ts` s |
| `OwnerItemQueued` | `item`, `kind` (`identity\|decision\|secret\|manual`), `title` s, `place` s, `minutes` n | `goal` s, `task`, `why_you` s, `options` o, `recommended` s, `blocks` s, `check` s, `preflight` s, `command` s |
| `OwnerItemSent` | `item` | `sitting` s |
| `OwnerItemAnswered` | `item` | `choice` s, `answer` s, `cmd_ts` s, `decided` s |
| `OwnerItemWithdrawn` | `item` | |
| `NoticeFailed` | | `card` s, `item` |
| `JudgeAsked` | `task`, `menu` [s] | `brief` s |
| `JudgeChose` | `task`, `choice` s | |
| `RuleAdopted` | `quoted` s | `rule` s, `cmd_ts` s, `where` s |
| `BackendInit`, `BackendHandoff` | | |
| `BackendTick` | `runs` n, `ready` n, `waiting_owner` n | |
| `CmdDone` | `cmd_ts` s | `applied` s |
| `CmdRefused` | `cmd_ts` s, `why` | |
| `Note` | `kind` s | any |
| `CmdGoal` (lead) | `text` s | `rank` n |
| `CmdHold` (lead) | `scope` s, `end` s, `now` b | |
| `CmdRelease`, `CmdCancel` (lead) | `scope` s | |
| `CmdPriority` (lead) | `goal` | |
| `CmdAnswer` (lead) | `item`, `choice` s | |
| `CmdAt` (lead) | `place` s, `minutes` n | |
| `CmdRule` (lead) | `quoted` s | |
| `CmdFeedback` (lead) | `text` s | `about` s, `fix` b |
| `CmdSet` (lead) | `key` s, `value` any | |

## Typed waits

`on` is one of these, or a non-empty array of them (all must hold):

| Wait | Holds when |
|---|---|
| `{"task": "G3.T2"}` | a later `TaskDone` for that task |
| `{"item": "I23"}` | a later `OwnerItemAnswered` or `OwnerItemWithdrawn` for that item |
| `{"run": "G3.T2/r1"}` | a later end line (`RunEnded`, `RunLost`, `RunError`, `RunStopped`) for that run |
| `{"at": "<ISO time with offset>"}` | `now` is at or past it |
| `{"file": "<path relative to ENS_DIR>"}` | the file exists and its mtime is at or after the next whole second following the wait line's `ts` (a file touched in the same second as the wait does not count) |
| `{"note": {"kind": "...", ...}}` | a later `Note` whose fields include every given key with the same value |
| `{"owner": "<what>"}` | never by itself: it waits for an owner item to be linked; `check` reports it as `warn untyped-wait` |

A `file` path must stay inside `ENS_DIR` after resolving `..` and symlinks; otherwise `append` rejects it.

## State (reduce)

Replay every parseable line in order. Lines that don't parse, or legacy lines that fail validation, are kept in `state.bad` with their line numbers and still applied where their fields allow (legacy tolerance: `id` is read as `item`, `ids` as a list of items, string `on` as an untyped wait).

- **Goals:** `open`, `done`, `failed`, `cancelled`.
- **Tasks:** `added`, `ready`, `running`, `waiting`, `done`, `failed`, `cancelled`, from the last task event; `waiting` keeps its wait and the wait's `ts`. `TaskAdded.state` sets the initial state when given.
- **Runs:** `task/run`, open from `TaskStarted` until an end line; keeps start `ts`, `agent`, `budget_min`.
- **Items:** `queued` → `sent` → `answered` or `withdrawn`.
- **Holds:** `HoldSet` until `HoldEnded` for the same scope. `end` is an ISO time with offset, like an `at` wait (both `HoldSet.end` and `CmdHold.end`).
- **Commands:** each `Cmd*` line is pending until a `CmdDone` or `CmdRefused` whose `cmd_ts` equals its `ts`. One `CmdDone` or `CmdRefused` settles exactly one command, the oldest still pending with that `ts`; two commands stamped in the same second need two settlements.
- **Backend:** `ts` of its last line and of its last `BackendTick`.

## Anomalies (check)

| Code | Severity | When |
|---|---|---|
| `cleared-wait` | error | A waiting task's wait holds, and no later `TaskReady`, `TaskStarted` or `TaskCancelled` |
| `dead-wait` | error | A waiting task has a `task`, `item` or `run` wait whose target is unknown, or was already closed before the wait line, so the wait can never hold. Found by `check` only; `append` does not read the ledger |
| `wait-cycle` | error | Waiting tasks (via `task` waits) or open tasks (via `deps`) form a cycle; subject lists the cycle |
| `open-run` | error | A run open longer than its `budget_min`, else `--run-minutes` (default 120) |
| `pending-cmd` | error | A command pending for more than 10 minutes |
| `stalled-goal` | error | An open goal with no running, ready or waiting task and no open owner item: nobody can say why it isn't moving. Skipped while a hold with scope `all` or that goal id is set |
| `stale-backend` | error | A run is open and the backend's last line is more than 40 minutes old |
| `bypass` | error | A JSON object line without `v` after the first line with `v`, whether or not it is event-shaped |
| `check-failed` | error | An internal failure inside one check; the other checks still run. Reads never exit 3 on ledger content |
| `bad-line` | error (warn for legacy) | A line that doesn't parse or validate. Legacy: it has no `v`; a line that doesn't parse takes the legacy-ness of the nearest earlier parseable line (the first line counts as not legacy) |
| `untyped-wait` | warn | A waiting task whose wait is a legacy string or `owner` |
| `old-item` | warn | An item sent more than 24 hours ago and still open |
| `time-backwards` | warn | A line's `ts` is earlier than the line before it by more than 5 minutes |

## Board

At most 40 columns, plain text, sections in order: `AS OF · <dd-Mon HH:MM>`, `CHECK` (error count and the first three error lines, or `clean`), `WAITING ON YOU`, `RUNNING` (task/run, minutes), `WAITING` (task, what it waits on), `HELD`, `LATE`, `TODAY`. Text wider than 40 columns is cut with `…`.

## Append under concurrency

- A lock older than 10 s whose owner is gone is renamed aside; the renamed folder's owner must still be the stale owner seen before, else it is renamed back and the breaker retries (a rival may have replaced it).
- Reading one line never throws out of `reduce`: any failure on a line becomes a `bad-line` for that line, and nesting depth is checked without recursion or argument spreads.

- Lock: `mkdir $ENS_DIR/.ledger.lock` (atomic). Holder writes its pid and start time into it. Waiters retry every 20 ms and give up (exit 3) after 5 s in which the lock did not change hands; the 5 s restarts each time a new holder takes it, so a long queue of writers is served in turn while a stuck holder still ends the wait. A lock older than 10 s whose pid is gone is broken and logged to stderr.
- Before writing, if the file doesn't end with `\n`, the tool writes `\n` first so a torn line from a crash never joins the next one.
- One `write` of the whole line with the file opened `O_APPEND`, then `fsync`, then the lock is released.

## Security

- Input comes from agents and is untrusted: JSON parsing only; no shell, no `eval`, no dynamic import, no network.
- File reads and stats stay inside `ENS_DIR` (realpath check). The tool never writes outside `ENS_DIR`.
- `--by` is self-declared. It stops honest mistakes, not a hostile agent; caller identity comes with the kernel. `check` still flags events written by the wrong side.
- Error messages quote at most 200 characters of input.
