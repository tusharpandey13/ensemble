# Changelog

## Unreleased

- The README now has lines that update an installed `pre-push` copy of `main-gate.sh`. They replace only a file that matches a version of the script from the history of `origin/main`, and keep the old hook until the new copy is written and checked. (CH-20270102-22)
- The README's `pre-push` install lines now leave no hook file when `git show` fails and do not replace an existing hook. `main-gate.sh --run` removes its temp directory when it fails early. The test that the turn header does not sleep on a dead sub-ledger now records the sleeps instead of timing the command, so it runs without `ENS_PERF_TESTS` and does not fail on a loaded machine. (CH-20270102-10)
- New `core/tools/main-gate.sh`: runs the suites for `HEAD` and records a green run; installed as a `pre-push` hook it refuses a push to `main` of a commit with no record. `run-suites.sh` is no longer green when a test folder is empty or no test passed. (CH-20270102-2)
- The test suites no longer run in a GitHub Actions workflow (`core-tests.yml` is removed). They run as a Mac container job through the new `core/tools/run-suites.sh`, and a merge to main needs that run green on its commit; README.md, "Tests", has the command.
- `install.sh` no longer installs `ens-core/SKILL.md`, and `--check` no longer expects it. The file stays in the repository as `core/SKILL.md`, and the role skills point there. A copy left in a skills folder by an earlier install is not removed. (CH-20270101-92)
- The `ens-lead`, `ens-backend` and `ens-worker` skill texts no longer assume a job queue (with none, a worker runs heavy commands in its own worktree, one at a time), and no longer tell an agent to route around a refused call.
- The `ens-lead`, `ens-backend`, `ens-worker` and core skill texts hold general rules only: host-specific tools (dispatcher, spawn gate, message bus, job queue, issue route) are named as "where the host runs one". New in the texts: how a new goal is accepted and given to a backend, how a dispatcher and a hand start share the work, that independent work starts at once within the host limit, and the `ens change go` and `ens change ship` flow as the code has it (`ens` sets a go line's `by`; `main_repo_check` decides whether a switched line off main is refused).

- The board now shows a goal that was asked and not yet accepted. `GOALS` lists each pending `CmdGoal` that no `GoalAdded` names by `cmd_ts`, with its age; it says `none` only when there is no open goal and no asked one. `ens check` reports such a `CmdGoal` as `pending-cmd` after 5 minutes instead of 10; every other command, and a `CmdGoal` already accepted but not yet settled, keeps 10.
- `RUNNING` shows the host's limit (`RUNNING 1 of 6`) when `ens.install.json` holds `max_workers`, a whole number of at least 1. Any other value is ignored with a warning.
- `install.sh` with config flags keeps the other keys of an existing `ens.install.json` (for example `max_workers`) instead of rewriting the file from the flags alone. A file that is not a JSON object now stops the install (exit 2) before anything is changed.

- A pending command now names who acts on it and when it expires. `ens check` and the board show `pending-cmd` as `<Cmd>@<ts>_owner=<agent|ceo>_expires=<time>`: the owner is the command's `agent`, else the owner of its goal, else `ceo`. A command expires at its optional `expires` field, else after `cmd_expiry_h` hours (new `ens.config.json` key, default 72). Past expiry it is one `expired-cmd` warning instead of an error, and it drops off the board's LATE list. A `CmdHold` with no `end` has no default expiry. `expires` is accepted only on a `Cmd*` line other than `CmdRelease`. New `CmdExpired` event (`cmd_ts`, `why`) settles a stale command.

- A `CmdRelease` line is no longer a pending command: `ens check` (`pending-cmd`), the wake list and `ens handoff` skip it. A release is consumed and checked by `ens change go` and has its own expiry, so it never waits for a `CmdDone`. Every other `Cmd*` line is pending until settled, as before.

- `ens change add` of a `switched` line with `main_repo` set now warns, and still records the line, when its sha is not on `main_ref` or it names no sha, shas or commit. Before, both were refused. New `"main_repo_check":"enforce"` in `ens.install.json` restores the refusal (exit 3); the default is `warn`. A sha that is not 7 to 40 lowercase hex is still always refused.

- `ens change ship` now refuses (exit 3, "ship has no shadow mode; unset ENS_CHANGES/ENS_LEDGER") when an `ENS_CHANGES` + `ENS_LEDGER` pair is honoured, because the ship tool decides on the install's changes file and acts for real. The ship tool's environment no longer carries the caller's `SHIP_LIVE`, `SHIP_CHANGES`, `SHIP_WORK`, `SHIP_ENS` or `SHIP_ENS_DIR`. A pair is also ignored (the install values are used) when the install's changes file cannot be stat'ed, or when `ENS_CHANGES` is a symlink whose target does not exist.

- `ens change`: an `ENS_CHANGES` + `ENS_LEDGER` pair is now also ignored when `ENS_CHANGES` is a hardlink to the install's changes file (same device and inode), not only when its real path matches. `ens change ship` now reads the changes record from the copy under an honoured pair, instead of always reading the install's file.

- `ens change` now passes the install's `changes_file` and `release_ledger` to the changes tool as `ENS_CHANGES` and `ENS_LEDGER`. Before, the tool wrote its own default file whatever the install said, so a test or shadow run on a copy could still write the real records. An `ENS_CHANGES` and `ENS_LEDGER` pair set together in the caller's environment, both absolute, with `ENS_CHANGES` not the install's changes file, wins over the install values (point both at copies for a shadow run). A lone variable, a relative path, or a pair aimed at the install's changes file is ignored and scrubbed. Only `add`, `go` and `check` stay off the live files; `alloc` and `note` still write the install's allocation and inbox files.

- New `bootstrap/drift-check.sh --target DIR [--overlay DIR] [--ref TAG|SHA] [--repo PATH]`: compares an install with a release (default: the tag `v<VERSION>`) by content and file mode, never writes to the target, and prints one JSON line `{"ts","target","ref","overlay","drift","files","count"}` (up to 50 paths). Exit 0 no drift, 1 drift, 2 usage or error.

- New `ens handoff <agent-id|role|goal> [--max-bytes N] [--now <time>] [--json]` (read-only): a seat handoff from the ledger alone, in eight sections that read `none` when empty (goals owned, open runs, typed waits, open owner items, open Owed rows, pending commands, last 10 decisions and defaults, rework-loop families). Rows are cleaned and fenced like the seat seed; the output is at most 8 KiB by default, cuts the least important rows first and names each cut. An unknown agent is exit 2. The ens-backend skill now says to write this output at the top of the handoff file instead of hand-writing state.

- A critic result file starts with `PASS|PASS-WITH-FIXES|FAIL <CH-id> <40-hex sha>`. `ens change go` reads a go line's `critic` when it is an absolute path and exits 3, naming the mismatch, when the first line is FAIL or names another CH or sha (the old `PASS <sha>` form names no CH and never matches). New `review_recording` in `ens.config.json` (`off`, `warn` default, `enforce`): a go line with no critic file is warned or, under `enforce`, refused.
- Compat: under `review_recording` `warn` (default) and `off`, a critic file whose first line is the old `PASS <sha>` or `PASS-WITH-FIXES <sha>` form is accepted, with one `review recording: old critic line form` warning, when the sha equals the go line's sha. FAIL, another sha, another CH or an unparsable line still exit 3, and `enforce` refuses the old form.
- `ens change add` of a `switched` line checks that its `sha`, `shas` or `commit` (7 to 40 lowercase hex) is an ancestor of `main_ref` (default `main`) in the install's `main_repo`, and exits 3 when it is not. A switched line naming none of the three is refused when `main_repo` is set. Without `main_repo` it writes the line with one warning. New `install.sh` flags `--main-repo DIR` and `--main-ref REF`.
- `ens change go`: a go line without `owner_words` is accepted with one `review recording: go line has no owner_words` warning under `review_recording` `warn` (default) and `off`, and refused under `enforce`. A go line with `owner_words` must still equal the release's `owner_words` exactly, at every mode.
- The core tests workflow also runs on pushes to `feat/**` branches.

- Rework loops are bounded. A task family is the task id without trailing lowercase letters after its last digit (`G2.T3b` is in `G2.T3`). `ens check` warns `rework-loop <family> <n> runs, no judge or budget lift` from the 4th run of a family unless a `JudgeChose` on a task of the family, or a `Note {"kind":"budget-lift","task":...,"why":...}`, covers the latest runs; a lift covers 3 more starts. `ens append TaskStarted` warns on such a start, and rejects it (exit 2) under the new `"budget_recording":"enforce"` in `ens.config.json` (`off`, `warn` (default) or `enforce`).
- The `idle-with-work` and `stalled-goal` checks are retired: `ens check` and `ens board` no longer report them, and a delivery program wakes the seat or alarms instead. That program is not shipped. Without one, read the board each turn for idle goals with open work and goals where nothing moves. Both names stay in the retired list, so an existing `checks_off` naming them still loads, with one warning each.
- The `judge-due` check is retired: `rework-loop` covers it. A `checks_off` entry naming `judge-due` is accepted with one warning that the check is retired; remove it. Unknown names are still an error.
- The model ids in the backend skill's examples and in the spec move to the 5.6 Sonnet and Opus models. Model family matching is unchanged, so 5.5 ids in existing ledger lines are still read.
- New `brief-changed` warning in `ens check`: an open seat run whose brief file is missing, unreadable or no longer matches its recorded `brief_hash`, so `ens seed` would refuse it. `checks_off` may name it.
- The skills now say that workers are spawned through a resource gate (memory, pressure, load, a worker ceiling and a gap between starts) instead of a fixed limit of 2 workers. The gate itself is not shipped.
- The skills describe two bus conventions for an installation with a bus reconciler (not shipped): a `[due <time>]` line that postpones an owed answer, and a report that starts with `LIVE` or `FAILED` settling the ask it names. The backend skill's start step names the 5.6 worker and judge models.

## 0.2.0 (2026-12-29)

- `install.sh --overlay DIR` installs the public files, then copies DIR's tree on top (adds or replaces files, modes kept) and writes `ens-core/OVERLAY`, a manifest of each overlay file with its sha256 and `added` or `replaced`. `install.sh --check --overlay DIR` reports drift against the tag plus the overlay and exits 1, naming each file. Symlinks and the installer's own files in an overlay are refused. The core tests workflow now also runs on changes under `bootstrap/`.

- `ens change go <abs-json>` records a go line only for a release found in the release ledger (`release_ledger` in `ens.install.json`); `add` still refuses go lines. Without a ledger path it exits 3.
- `ens change go` hardening: `by` in the input is ignored and set to `lead release <owner_ref>` from the verified release; a `CmdRefused` is matched by parsing the ledger line, not by a text search; the release must not be dated after now and its `owner_words` must be non-empty and equal the go line's `owner_words`. A go line now needs `owner_words`.
- `ens change ship merge|revert ...` checks its arguments and the changes record, then runs the install's `ship_tool` and passes its stdout and exit code through. New install keys `ship_tool` and `changes_file`; new `install.sh` flags `--ship-tool` and `--changes-file`. The tool's exit codes are documented in the spec.
- `checks_off` in `ens.config.json` names checks that `ens check`, `ens board` and `ens status` skip; an unknown name is an error.
- `GoalOwnerSet` and `CmdGoalOwner` take optional `agent_id` (uuid) and `note`; `state.prio.owners[goal].agent_id` is the typed id, else the first full uuid in `note`.
- `ens change` reads its tool, roots and release ledger path only from `ens.install.json` next to `ens.ts` (written by `install.sh --changes-tool/--changes-root/--release-ledger`). `ENS_CHANGES_TOOL` and `ENS_CHANGES_ROOTS` from the caller are ignored.
- Tests that depend on the local timezone run with `TZ=UTC`, so the suite passes in any timezone.
- New tests for goal owner ids and for `ens seat` and `retires`.
- `ens change ship` no longer takes `--test CMD` from the caller. The install's optional `ship_test` key (new `install.sh --ship-test CMD`) is passed to the ship tool as `--test`; without it no test option is passed.
- `ens change ship revert` now needs a record line and a go line whose sha equals the sha to revert, as `merge` does (exit 3 otherwise).
- `ens change go` copies only a fixed list of go-line fields and refuses any other field (exit 2, naming it). When the record line for the CH carries a `sha` or `shas`, the go sha must be one of them; `ship merge` also checks the sha and the branch against the record when it names them. `go` now needs `changes_file` in the install config (exit 3 without it).
- `checks_off` refuses the integrity checks by name (`bad-line`, `bypass`, `check-failed`, `duplicate-lineage`, `ledger-cycle`, `ledger-depth`, `ledger-tampered`, `owner-tap`, `time-backwards`). A unit test pins the list of check names to the codes the check code emits.
- `install.sh` refuses control characters (newline, tab) in the paths and commands it writes to `ens.install.json`, prints an absolute `PATH` line for a relative `--target`, refuses an overlay file at the top level or with a newline in its name, and `--check --overlay` compares file modes. A reinstall with only some config flags rewrites the whole file (documented).
- The core tests workflow uses `actions/checkout@v6` and `actions/setup-node@v6`.
- Internal review ids and a job name are gone from comments and test titles.

- Tests no longer cite a private spec name or host-tool names; test agents are called "job-runner".
- Timing budget tests (`d7`, `g12v`, `check`, `perf-prio`) gate only the time assertion under `ENS_PERF_TESTS=1`; the large-ledger functional assertions always run.
- The `heavy` chaos test's CPU budget is gated under `ENS_PERF_TESTS=1` too.
- The `ens` launcher falls back to `readlink -f`, then a pure-bash resolve, when `realpath` is missing.

## 0.1.0 (2026-12-27)

First public release.

- `ens` CLI: `init`, `append`, `verify`, `state`, `check`, `board`, `status`, `rank`, `seat`, `seed` and more. Append-only ledger with a lock, an anchor file and schema validation for every event.
- `ENS_DIR` (or `--dir`) selects the ledger; `ens --version` prints the version.
- Four role skills (`ens-backend`, `ens-lead`, `ens-seat`, `ens-worker`) and the `ens-core` skill with the CLI guide and spec.
- `bootstrap/install.sh --target DIR` installs the skills and the CLI; `--check` reports drift.
- Unit, end-to-end, chaos and replay tests, run with `node --test` on Node 24.
- Timing budget tests run only with `ENS_PERF_TESTS=1` (CI sets it), because they depend on the machine.
- Design records from the project's own setup moved to `docs/history/`.
