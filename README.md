# ensemble (ens)

`ens` is an append-only ledger, a command-line tool and a set of agent skills for coordinating coding agents. The ledger records goals, tasks, runs, owner items and decisions as JSON lines. `ens` is the only writer. It validates every event, appends under a lock, and keeps an anchor file so tampering is detected. State, checks and a status board are all derived from the ledger.

The role skills (leader, backend, worker, seat) describe how agents use the ledger. They are plain Markdown for Claude Code, so you can read them without running anything.

## Requirements

- Node 24 or newer. `ens` runs TypeScript directly through type stripping. There is no build step and no npm dependency.
- bash
- git

## Install

```sh
git clone <this repository> ensemble
cd ensemble
bootstrap/install.sh --target ~/.claude/skills
```

`--target DIR` is the skills directory. It defaults to `$HOME/.claude/skills`. The script copies the four role skills (`ens-backend`, `ens-lead`, `ens-seat`, `ens-worker`) and the CLI into `DIR/ens-core/`. `bootstrap/install.sh --check --target DIR` reports drift between an install and this repository. A reinstall overwrites existing `ens-*` skills in the target, and files in the target that this repository no longer has show up as drift in `--check`.

### Overlay

To keep local additions or stricter skill text on top of a tagged release, keep them in a directory with the same layout as the target (`ens-core/mytool.mjs`, `ens-backend/SKILL.md`, a whole extra skill such as `ens-extra/SKILL.md`) and install with:

```sh
bootstrap/install.sh --target ~/.claude/skills --overlay /abs/path/to/overlay
bootstrap/install.sh --check --target ~/.claude/skills --overlay /abs/path/to/overlay
```

The script installs the public files, then copies the overlay on top and keeps file modes. An overlay file either adds a file or replaces a public one. It refuses an overlay with symlinks, with a file at its top level (every file sits inside a directory such as `ens-core/`), with a newline in a name, and one that holds `ens-core/ens.install.json`, `ens-core/OVERLAY` or `ens-core/VERSION` (the installer writes those). `DIR/ens-core/OVERLAY` records what is not from the tag: a first line starting with `#`, then one line per overlay file, sorted by path, `<sha256> <added|replaced> <path>`. With `--overlay`, `--check` compares the install with the tag plus the overlay: a hand edit of any file (public or overlay), a changed file mode (for example a lost executable bit), a missing or extra file under the installed skills, and an overlay change not yet installed are drift. It prints each file and exits 1. A replaced public file that matches the overlay is not drift. `--check` without `--overlay` on an overlay install reports every replaced file. A reinstall without `--overlay` removes `OVERLAY`; overlay-added files stay until you delete them. The overlay works with all the other flags.

### Checking an install for drift

`bootstrap/drift-check.sh --target DIR [--overlay DIR] [--ref TAG|SHA] [--repo PATH]` compares an install with a release and never writes to the target. It exports the ref (default: the tag `v<VERSION>`) from the repository, installs it (plus the overlay) into a temporary directory, and compares each installed `ens-*` piece with the target by content and file mode. Other skills in the target are ignored. Stdout is one JSON line:

```json
{"ts":"2026-12-29T06:00:00Z","target":"/home/me/.claude/skills","ref":"v0.2.0","overlay":null,"drift":false,"files":[],"count":0}
```

`files` lists up to 50 paths relative to the target, and `count` is the full number. Detail goes to stderr. Exit 0 is no drift, 1 is drift, 2 is a usage error or an unknown ref.

As an example, a systemd user timer can run it daily and keep the last line (adjust the paths; this is a sketch, not something the installer sets up):

```ini
# ~/.config/systemd/user/ens-drift.service
[Service]
Type=oneshot
ExecStart=/bin/sh -c '/abs/path/ensemble/bootstrap/drift-check.sh --target %h/.claude/skills >> %h/ens-drift.log 2>/dev/null; true'

# ~/.config/systemd/user/ens-drift.timer
[Timer]
OnCalendar=daily
Persistent=true
[Install]
WantedBy=timers.target
```

`ens change` (change records through a tool you choose) is off until the install names the tool: add `--changes-tool /abs/path/tool.mjs`, one or more `--changes-root /abs/dir`, and optionally `--release-ledger /abs/path` (for `ens change go`), `--ship-tool /abs/path` and `--changes-file /abs/path` (for `ens change ship`), and `--main-repo /abs/dir` with optional `--main-ref REF` (default `main`; `ens change add` then checks that a switched sha is on that branch). They are written to `DIR/ens-core/ens.install.json`. The caller's environment cannot set them. Without them the matching `ens change` verbs exit 3.

Put the `ens` launcher on your PATH:

```sh
export PATH="$HOME/.claude/skills/ens-core:$PATH"
ens --version
```

## First ledger

A ledger lives in one directory, named by `ENS_DIR` (or `--dir`). With neither set, every command exits 3 and writes nothing.

```sh
export ENS_DIR="$HOME/my-ledger"
mkdir -p "$ENS_DIR"

ens init                      # creates ledger.jsonl and its anchor
ens append GoalAdded '{"goal":"G1","text":"Try ens","kind":"owner"}'
ens check                     # flags problems in the ledger
ens board --write             # writes BOARD.md in $ENS_DIR
ens --version                 # ens 0.2.0
```

`ens check` exits 0 here: a goal with no task yet is not a finding. Add tasks and runs with `ens append`, and run `ens append --help` to list every event with its required and optional fields. Other useful commands: `ens state`, `ens status`, `ens verify`, `ens rank`.

The CLI reference is `core/SKILL.md` (the installer does not copy it). The full ledger, event and check specification is `core/SPEC.md`. `docs/DESIGN.md` describes the design.

## Tests

The tests need a full git clone (one test reads an old commit), not a tarball or a shallow clone. From the repository root:

```sh
node --test "core/test/unit/*.test.ts"
node --test "core/test/e2e/*.test.ts" "core/test/chaos/*.test.ts"
```

Timing budget tests run only with `ENS_PERF_TESTS=1`, because they depend on the machine.

### Before a merge to main

No hosted CI runs these suites. They run as a Mac container job with `mac-job` (container route), a job runner that is not part of this repository. From the repository root, with the commit to merge checked out:

```sh
git show HEAD:core/tools/main-gate.sh | bash -s -- --run
```

`core/tools/main-gate.sh` bundles `HEAD` and runs that commit's `core/tools/run-suites.sh` as the job. The script checks the commit out with its full history and runs the two commands above on Node 24 with `ENS_PERF_TESTS=1`. It is red if a test fails, if a test folder has no test file, or if no test passed in either part. If the runner is not on `PATH`, set `git config mainGate.runner /path/to/mac-job`. Exit code 75 means nothing ran, so run it again later.

A merge to main needs this run green on the exact commit that becomes main: quote the job id and the pass and fail counts of both parts. A green run is recorded under the clone's git directory, and the same script works as a `pre-push` hook that refuses a push to `main` of a commit with no record. To install it in a clone that has no `pre-push` hook:

```sh
hook="$(git rev-parse --git-common-dir)/hooks/pre-push"
if [ -e "$hook" ] || [ -L "$hook" ]; then
  echo "not installed: $hook already exists" >&2
elif git show origin/main:core/tools/main-gate.sh >"$hook.new" && chmod +x "$hook.new"; then
  mv "$hook.new" "$hook"
else
  rm -f "$hook.new"
  echo "not installed" >&2
fi
```

To update an installed copy, run `git fetch origin` and then the lines below. They replace the hook only if it is a file whose content is exactly a version of `core/tools/main-gate.sh` from the history of `origin/main`. Anything else, such as another hook, an edited copy or a symlink, is refused and left as it is. The old hook stays in place until the new copy is written and checked.

```sh
gate=core/tools/main-gate.sh
hook="$(git rev-parse --git-common-dir)/hooks/pre-push"
if [ -L "$hook" ] || [ ! -f "$hook" ] || ! sum="$(git hash-object --no-filters "$hook")" ||
   ! git log --full-history -m --raw --no-abbrev --format= origin/main -- "$gate" |
     cut -d' ' -f4 | grep -qxF -- "$sum"; then
  echo "not updated: $hook is not a copy of $gate from origin/main" >&2
elif rm -f "$hook.new" && git show "origin/main:$gate" >"$hook.new" && chmod +x "$hook.new" &&
     [ "$(git hash-object --no-filters "$hook.new")" = "$(git rev-parse "origin/main:$gate")" ] &&
     mv -f "$hook.new" "$hook"; then
  echo "updated $hook"
else
  rm -f "$hook.new"
  echo "not updated" >&2
fi
```

The hook checks every remote; `git config --add mainGate.exempt NAME` leaves out one, such as a backup. It is a local check against a missed run: it does not see a merge made on the hosting service, a push from a clone without the hook or a push that skips hooks, and it cannot tell a forged record from a real one.

## What the role skills assume

The skills in `bootstrap/skills/` are written for Claude Code agents launched and supervised by Paseo: one agent per task run, a backend agent that owns a goal, and a leader that talks to the owner. This is optional. The ledger and the `ens` CLI work without Paseo, and the skills are a starting point you can adapt. Steps that use `awt`, a message bus or a job queue are marked optional integrations in the skills.

## What is not included

- The `awt` tool, the message bus, the job queue and the owner notification channel the skills mention. Bring your own, or skip those steps.
- A package or npm release. Install from a clone.
- A hosted service. Everything is files on your machine.

## Docs

- `docs/DESIGN.md`: design and goals
- `docs/RUBRIC.md`: review rubric
- `docs/history/`: design records from the project's own setup (background only)

## License

MIT. See `LICENSE`.
