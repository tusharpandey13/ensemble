---
name: ens-core
description: Write the ensemble ledger and read derived views with the `ens` command; never edit ledger.jsonl by hand.
---

# ens core

`ens` owns every write to `$ENS_DIR/ledger.jsonl`. `ENS_DIR` comes from `--dir <path>`, else the environment variable, else the current directory. Full contract: `core/SPEC.md`.

## Commands

- `ens append <Event> '<json d>' [--by lead|backend]` validates, stamps `ts`, appends under a lock and prints the written line. `--by` defaults to `backend`; `lead` writes only `Cmd*` events (not `CmdDone` or `CmdRefused`).
- `ens state [--json]` prints the state derived from the ledger.
- `ens check [--json] [--run-minutes N]` prints anomalies, one per line: `<severity> <code> <subject> <detail>`.
- `ens board [--write]` prints the 40-column board; `--write` replaces `$ENS_DIR/BOARD.md`.

Never put `ts` or a leading clock time ("10:30 ...") in `d`, `why`, `note`, `text` or `what`: the tool stamps times.

## Events

The event table (required and optional fields, who may write each) is in `core/SPEC.md`. A rejection names the field and what is allowed; fix the call and retry.

Ids: goal `G1`, task `G1.T2`, run `r1`, item `I23`.

## Typed waits

`TaskWaiting.on` is one wait or a non-empty array (all must hold). Strings are rejected.

| Wait | Holds when |
|---|---|
| `{"task":"G3.T2"}` | a later `TaskDone` for it |
| `{"item":"I23"}` | a later `OwnerItemAnswered` or `OwnerItemWithdrawn` |
| `{"run":"G3.T2/r1"}` | a later `RunEnded`, `RunLost`, `RunError` or `RunStopped` |
| `{"at":"2026-12-18T10:59:37+05:30"}` | now is at or past the time |
| `{"file":"out/done.txt"}` | the file (inside ENS_DIR) changed in a later whole second than the wait line |
| `{"note":{"kind":"k"}}` | a later `Note` with those same fields |
| `{"owner":"what"}` | never; link an owner item (`check` warns `untyped-wait`) |

When `check` reports `cleared-wait`, the wait holds: write `TaskReady` (or `TaskStarted`) for that task.

When `check` reports `dead-wait`, the wait names a task, item or run that does not exist or had already closed before the wait line: it can never clear. Write a new `TaskWaiting` on a real target, or `TaskReady` if the condition already held.

When `check` reports `stalled-goal`, an open goal has no running, ready or waiting task and no open owner item: add or ready a task, queue an owner item, or close the goal.

`state`, `check` and `board` exit 3 when there is no ledger yet; the first `append` creates it.

## Exit codes

- `append`: 0 written; 2 rejected (reason on stderr, nothing written); 3 I/O or lock failure.
- `state`, `board`: 0; 3 I/O.
- `check`: 0 no errors; 1 at least one `error`; 3 I/O.
- Usage mistakes exit 2.

## Examples

```
ens append TaskStarted '{"task":"G3.T2","run":"r1","agent":"w1","budget_min":45}'
ens append TaskWaiting '{"task":"G3.T3","on":[{"task":"G3.T2"},{"item":"I23"}]}'
ens append CmdHold '{"scope":"G3","end":"2026-12-19T09:00:00+05:30","now":true}' --by lead
ens check --json
```
