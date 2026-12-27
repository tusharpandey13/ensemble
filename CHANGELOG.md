# Changelog

## 0.1.0 (2026-12-27)

First public release.

- `ens` CLI: `init`, `append`, `verify`, `state`, `check`, `board`, `status`, `rank`, `seat`, `seed` and more. Append-only ledger with a lock, an anchor file and schema validation for every event.
- `ENS_DIR` (or `--dir`) selects the ledger; `ens --version` prints the version.
- Four role skills (`ens-backend`, `ens-lead`, `ens-seat`, `ens-worker`) and the `ens-core` skill with the CLI guide and spec.
- `bootstrap/install.sh --target DIR` installs the skills and the CLI; `--check` reports drift.
- Unit, end-to-end, chaos and replay tests, run with `node --test` on Node 24.
- Timing budget tests run only with `ENS_PERF_TESTS=1` (CI sets it), because they depend on the machine.
- Design records from the project's own setup moved to `docs/history/`.
