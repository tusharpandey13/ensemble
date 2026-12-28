# Changelog

## Unreleased

- `GoalOwnerSet` and `CmdGoalOwner` take optional `agent_id` (uuid) and `note`; `state.prio.owners[goal].agent_id` is the typed id, else the first full uuid in `note`.
- `ens change` reads its tool, roots and release ledger path only from `ens.install.json` next to `ens.ts` (written by `install.sh --changes-tool/--changes-root/--release-ledger`). `ENS_CHANGES_TOOL` and `ENS_CHANGES_ROOTS` from the caller are ignored.
- Tests that depend on the local timezone run with `TZ=UTC`, so the suite passes in any timezone.
- New tests for goal owner ids and for `ens seat` and `retires`.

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
