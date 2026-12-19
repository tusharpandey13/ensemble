# Wake gate replay harness

Evidence for `ens wakes` against `.private/ens-core/WAKE-GATE-SPEC.md` r2, section 5 "Replay gate". Brief: `.private/ens-core/briefs/WG2-r1.md`.

## Files

| File | What it does |
|---|---|
| `replay.ts` | Walks a ledger forward, one step per ledger line plus one clock step per minute between lines. Each step writes the prefix into a temp `ENS_DIR` and runs `ens wakes --json`. Tracks when each key opened and closed, scores the known incidents, counts wakes per hour, and checks the volume rule. |
| `incidents.json` | The must-catch list of spec 5.1 (platform ledger), with the windows used to find each reason. |
| `sim.ts` | A reference simulator of the delivery rules in spec 2.6. It is not the `ens-wake` module. It turns a walk into messages, reminders and leader lines so volume can be scored. |
| `gen-injected.ts` | Writes the 24 injected cases of spec 5.2 to `injected/NN-name/`. |
| `injected/` | The 24 cases as data: `case.json` (steps, agent statuses, expected reasons, delivery expectation), `ledger.jsonl`, and `ledger2.jsonl` for the cross-ledger case. Language neutral: the Rust `step` can replay them. |
| `injected.ts` | Runs the cases against `ens wakes` (core part) and `sim.ts` (delivery part). |
| `bench.ts` | `ens wakes` wall time at 3.3k and 30k synthetic lines. |
| `clock-shim.mjs` | `node --import` preload that freezes the clock at `ENS_NOW`. Only `injected.ts` still uses it, for one `append` (the anchor-seed line), because `ens append` has no `--now`. `ens wakes` takes `--now`, so the walk and the bench no longer need it. |
| `lib.ts` | Ledger reader, runner, step planner, agent-status synthesis, key tracker. |

## Determinism and read-only

- Inputs are only read. Prefixes go to fresh temp directories, which are removed at the end.
- The clock is injected: `ens wakes --now <epoch seconds>` (the shim only for the one append), and `TZ=Asia/Kolkata`. The only timer read is `bench.ts`'s, which measures wall time.
- Worker statuses are synthesized from each run's end line: the agent shows `idle` 30 s before it. Agents with a run still open in the prefix are `running` otherwise.

## Running (the Mac, corral route)

Only these go to the Mac: an extracted copy of `core/` (from `git archive`, no `.git`), this folder, and copies of the two ledgers. Never anything else from the platform repo.

```
STAGE=/var/lib/paseo/work/ens-core-replay-put      # a trusted root; mac-job --put takes one directory
git -C /Users/t/src/ensemble archive <commit> core | tar -x -C $STAGE
cp -r core/test/replay $STAGE/replay
cp <platform ledger.jsonl> $STAGE/ledgers/platform.jsonl ; cp <design ledger.jsonl> $STAGE/ledgers/design.jsonl

mac-job --route corral --kind suite --put $STAGE injected -- node replay/injected.ts --core core
mac-job --route corral --kind suite --put $STAGE rep-platform -- node replay/replay.ts --core core --ledger ledgers/platform.jsonl --name platform --incidents replay/incidents.json
mac-job --route corral --kind suite --put $STAGE rep-design -- node replay/replay.ts --core core --ledger ledgers/design.jsonl --name design
mac-job --route corral --kind suite --put $STAGE bench -- node replay/bench.ts --core core
```

Corral has node 24 (`~/corral/toolchain/node`); no nix is needed. stdout is JSON lines: `{"t":"key"}` per reason, then one `{"t":"result"}`.

## What the numbers mean

- **Incident status:** `caught` (opened within one grid step of its `since`), `parked` (opened on time with `parked` set; the deciding open-run and hold lines are cited), `late`, `missed`, or `known-miss` (spec 5.1 names it as one).
- **Messages (volume):** from `sim.ts`. One batch per target per step, one wake in flight per target (ends at a ledger line by that role or after 10 min), one reminder 30 min after the send, one leader line 30 min after that, nothing for parked waits or alarms, nothing for `unrouted`.
- **Volume rule:** backend messages must be at most 1.2 times the ledger lines that closed a key, summed over backend-days.
