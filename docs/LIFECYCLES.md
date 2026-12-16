# Ensemble lifecycles

Appendix to [DESIGN.md](DESIGN.md). Every object ensemble tracks has a lifecycle, and each one is written below as a table.

**How completeness is guaranteed**
- In the Rust kernel, states and events are enums, and every transition is a `match` with no wildcard arm. A missing case is a compile error.
- A pair of state and event with no move listed here is an explicit, logged refusal, never a silent no-op.
- A property test feeds random event sequences to every machine and checks that every non-terminal state can still reach a terminal one.

Two moves apply to every live state of a goal or a task. **Pause** (with a scope and an end) remembers the state it left and returns to it. **Cancel** ends it.

## Goal

| State | Meaning | Moves |
|---|---|---|
| `draft` | Proposed by the front agent | you confirm → `planning`; you drop it → `cancelled` |
| `planning` | Planner and plan review running | plan approved → `running`; plan rejected twice → supervisor decides (re-plan or ask you) |
| `running` | Tasks in progress | all done-checks pass → `done`; planning miss or supervisor re-plan → `replanning`; unrecoverable → `failed` |
| `replanning` | Some tasks are being planned again | new plan approved → `running` |
| `done` · `failed` · `cancelled` | Terminal | — |

## Plan

| State | Meaning | Moves |
|---|---|---|
| `drafting` | Planner is writing it | plan returned and schema-valid → `in-review`; schema fails twice → supervisor |
| `in-review` | The judgment session, with its context cleared, reviews it | approved → `approved`; rejected → `drafting` (at most twice) |
| `approved` | Work runs from it | re-plan → `superseded` |
| `superseded` | Replaced by a newer plan | — |

A plan lists every owner step it expects. An owner step that turns up later without being listed there is a **planning miss**: it's logged, counted, and sent to the supervisor.

## Task

| State | Meaning | Moves |
|---|---|---|
| `planned` | In an approved plan; inputs not ready | inputs ready → `ready`; re-plan → `superseded` |
| `ready` | Waiting for a slot or for resources | run started → `running`; re-plan → `superseded` |
| `running` | A run is active | change submitted → `review`; needs another task → `blocked`; owner step needed → `waiting-you`; action needs approval → `waiting-approval`; shed for resources → `ready` (not counted as a failure); run failed → retry, or `failed` after 2 |
| `review` | Checks and reviewer running | pass → `accepted`; fail → `running` (at most 2 review rounds, then `failed`); merge conflict → `running` (rebase) |
| `blocked` | Needs another task first | dependency done → `ready`; dependency failed, or blocked longer than its limit → supervisor |
| `waiting-you` | An owner step is open | answered → `ready`; denied or timed out → supervisor |
| `waiting-approval` | One action awaits approval | approved or denied → `running` (the worker gets the answer) |
| `failed` | Retries used up | supervisor: retry with a changed brief → `ready`; re-plan → `superseded`; give up → `cancelled` |
| `accepted` | Done | a later check proves it broke → `ready` |
| `cancelled` · `superseded` | Terminal | — |

"Late" is a flag on the task, not a state. The clock runs only in `running` and `review`. Waiting for a slot, for resources or for you is never counted against the agent. <!-- polish:allow SESSION_REF,CONVERSATION -->

## Run

One agent session working on one task attempt. <!-- polish:allow SESSION_REF,CONVERSATION -->

| State | Meaning | Moves |
|---|---|---|
| `created` | Paseo agent created; brief sent | turn started with the brief's message id → `working`; not started in time → recovery (below) |
| `working` | Agent is active | `finish` called → `ended-ok`; silent with no CPU for N minutes → `stuck`; agent errored → `ended-error`; out-of-memory kill → `ended-resource`; kernel cancels → `ended-cancelled` |
| `stuck` | Silent and idle too long | supervisor: nudge, restart from checkpoint, or fail |
| `ended-*` | Terminal | — |

**Delivery recovery.** If the brief isn't picked up in time, the kernel reads Paseo's queue. A message waiting behind a turn is promoted to interrupt that turn. If the agent is dead, the kernel creates a new one from the checkpoint. <!-- polish:allow SESSION_REF,CONVERSATION -->

**Liveness** comes from Paseo, not from agent messages: the active turn, new timeline items such as tool calls, background work, and the process's CPU time. A long build that is silent but busy is `working`.

**Checkpoint:** the worktree's last commit, plus the last `progress` note, plus the run summary. A restart is a new session given the brief and the checkpoint.

## Owner step

The only way anything reaches you. Its kind is `identity`, `decision`, `manual` or `secret`.

| State | Meaning | Moves |
|---|---|---|
| `drafted` | Created by a plan or a run | kind-specific checks pass → `preflight`; a manual step without a "no automated route because …" reason → rejected |
| `preflight` | The kernel runs the step's checks (load, memory, disk, locks, time windows) | all pass → `queued`; any fail → back to the task, which fixes the cause first |
| `queued` | Waiting for your next sitting | sitting starts → `sent`; urgent (critical path, nothing else to do) → `sent` now |
| `sent` | In front of you | answered → `answered`; you deny → `denied`; no answer by the sitting's end → `queued` for the next one |
| `answered` | Done; result checked by the kernel | — |
| `denied` | You said no | the chain stops; one "mis-tap or stop?" question in your next message | <!-- polish:allow SESSION_REF,CONVERSATION -->
| `withdrawn` | No longer needed (task cancelled or re-planned) | — |

If answers come both in chat and on GitHub, the first one wins and the kernel echoes it. A later one is refused, with a pointer to the first.

## Change

A branch and its pull request.

| State | Meaning | Moves |
|---|---|---|
| `open` | PR opened by a worker | checks and reviewer pass → `approved`; fail → task back to `running` |
| `approved` | Cleared for merging | repo policy `auto` → `queued`; `release-window` → `held` until the window; `owner-decision` → owner step |
| `held` | Waiting for its window or for you | window opens or you approve → `queued` |
| `queued` | In the merge queue | merged → `merged`; conflict → task back to `running` |
| `merged` | Terminal | — |

Before merging, the kernel checks that the PR's changed paths are inside the task's owned files.
