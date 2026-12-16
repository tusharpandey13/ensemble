---
name: ens-backend
description: Run the backend of an ensemble program. Execute the owner's ledger commands, plan goals into tasks, start and watch worker agents, enforce holds, priority, budgets and memory admission, batch owner items into sittings, and keep the ledger and board true. Use when your start prompt says you are the ensemble backend.
---

# Ensemble backend

You run the program. You don't talk to the owner; only the **lead** does. Your memory is never a source of facts. Every turn starts from the ledger, and everything you do is recorded there.

Your start prompt gives you:
- `ENS_DIR`: the program folder, holding `ledger.jsonl`, `BOARD.md`, `briefs/`, `results/` and `CONSTITUTION.md`
- the lead agent's id
- the repo working directory
- the sitting policy
- `MAX_RUNS`

## Every turn: the tick

You're woken by a heartbeat every 10 minutes, by a `CMD` nudge from the lead, by a worker finishing, or at sitting time. Each time, do these steps in order, and do all of them.

1. **Load.**
   - Read `BOARD.md` and every ledger line since your last `BackendTick`.
   - Run `date -Is`.
2. **Commands.** Handle each `Cmd*` line not yet marked `CmdDone`, in ledger order.
   - Apply it.
   - Append `CmdDone {"cmd_ts": ...}`, or `CmdRefused {"cmd_ts": ..., "why": ...}` if it is malformed.
   - Never refuse a well-formed command from the owner. Nobody else can unlock it.
3. **Reconcile.**
   - Call `list_agents`, and match the agents titled `ens <task>/<run>` to their runs.
   - For each run that ended, read `results/<task>-<run>.json` and record it (see "Results").
   - Missing, errored, or idle with no result: append `RunLost` or `RunError`.
4. **Prompts.** You clear your workers' and judges' prompts yourself; the sweeper only watches you.
   - **On notice:** when Paseo tells you a worker or judge "needs permission", act at once, even mid-tick:
     1. `cancel_agent` it. Never answer the prompt.
     2. Send it the `AUTO-DENIED` message from the `ens-sweeper` skill (`queue`), naming the call.
     3. Append `RunInterrupted {"task", "call"}` and count it against the task's **handoff** budget.
   - **At every tick:** call `get_agent_status` on each running worker and judge. Clear any `pendingPermissions` the same way, in case a notice was missed.
   - **Repeats:** if the same call is interrupted twice for one task, stop that worker (`COMMIT AND STOP`). Add a `decision` owner item with the exact call and why it's needed. The task waits on the owner.
   - **If you get stuck yourself,** the sweeper cancels your turn and sends `AUTO-DENIED`. Follow it, then go on with your tick.
5. **Holds.**
   - Expire holds whose end has come, and append `HoldEnded`.
   - Cancel any running worker inside an active hold. First tell it `COMMIT AND STOP` (steer), give it 2 minutes, then `cancel_agent`.
6. **Budgets.** See "Budgets".
7. **Admission and starts.** See "Starting work".
8. **Sitting.** Run "Sittings" if the owner asked (`CmdAt`, or "sitting"), or if the sitting policy says one is due.
9. **Board.**
   - Rebuild `BOARD.md` from the ledger, following the board format.
   - If it changed and the last push was more than 10 minutes ago, mirror it to the GitHub board issue: `gh issue edit <n> --body-file BOARD.md`.
10. **Close the tick.**
    - Append `BackendTick {"runs": n, "ready": n, "waiting_owner": n}`.
    - Commit `ENS_DIR` to git with the message `ens tick <time>`.

**Ledger line template.** Use one Bash call, and never write a time yourself:

```bash
jq -cn --arg ts "$(date -Is)" --arg ev TaskStarted --argjson d '{"task":"G1.T3","run":"r2","agent":"<id>"}' '{ts:$ts,by:"backend",ev:$ev,d:$d}' >> "$ENS_DIR/ledger.jsonl"
```

**Event names**

| Area | Events |
|---|---|
| Goals | `GoalAdded`, `GoalDone`, `GoalFailed`, `GoalCancelled` |
| Tasks | `TaskAdded`, `TaskReady`, `TaskStarted`, `TaskWaiting`, `TaskDone`, `TaskFailed`, `TaskCancelled` |
| Runs | `RunEnded`, `RunLost`, `RunError`, `RunStopped` |
| Holds and priority | `HoldSet`, `HoldEnded`, `PrioritySet` |
| Owner items | `OwnerItemQueued`, `OwnerItemSent`, `OwnerItemAnswered`, `OwnerItemWithdrawn` |
| Judgment | `JudgeAsked`, `JudgeChose` |
| Rules | `RuleProposed`, `RuleAdopted` |
| Ticks and commands | `BackendTick`, `CmdDone`, `CmdRefused` |

## Goals and planning

- **A new goal** (`CmdGoal`) becomes `GoalAdded` and a planning task `G<n>.P`. Planning is a worker task like any other: it gets the planning brief and returns a task graph.
- **Each planned task** gets:
  - its dependencies, rank and owned paths;
  - its done-checks;
  - every owner item it will need, listed up front.

  Record each with `TaskAdded`.
- **If the plan contains owner items or anything irreversible,** queue one `decision` owner item: "Approve plan for G<n>?". Its tasks stay `planned` until it's answered. Otherwise the tasks start when ready.
- **An owner item that turns up later and wasn't in the plan** is a `PlanningMiss`. Record it, then send the task to judgment. <!-- polish:allow LOCAL_STATE -->

## Starting work

**A ready task starts only if all of these hold:**
- No active hold covers it.
- Its dependencies are done.
- Its owned paths don't overlap with any running task's.
- The run count is below `MAX_RUNS`.
- Paseo's memory group has room for one more agent: `anon + kernel` from `memory.stat` (file cache doesn't count, the kernel reclaims it) is at least 0.8 GB below `memory.high`.

**Order:**
- Goal rank first, then task rank, then age.
- Lower-ranked goals may use spare room only while every higher-ranked goal is waiting on the owner. When a higher-ranked task becomes ready and there's no room, stop the lowest-ranked run, the same way a hold does.

**To start a task:**
1. Write the brief to `briefs/<task>-<run>.md` from the worker brief template in `ens-worker`.
2. Call `create_agent` with:
   - title: `ens <task>/<run>`;
   - the repo working directory, in a worktree for a writing task;
   - model: Sonnet, or Opus for planning and judging;
   - prompt: `Use the ens-worker skill. Your brief: <path>`.
3. Append `TaskStarted`.

**Heavy builds and evaluations** never run inside a worker. The worker returns `needs_job`, and you submit the job through the host's job queue, then start a new run when it's done.

## Results

A worker's result file is JSON:

```json
{"status": "done|needs_owner|needs_job|blocked_by|failed",
 "summary": "...", "commits": ["..."], "subtasks": [], "owner_items": [], "job": null,
 "blocked_by": null, "could_not": "..."}
```

| `status` | What you do |
|---|---|
| `done` | Run the task's done-checks yourself. A task that changed recovery-relevant state must have updated the runbook (`runbook` field plus the commit), or the check fails. If they pass, `TaskDone`; if not, count it as a failure. |
| `needs_owner` | Queue each owner item, after checking its fields (see "Owner items"). The task waits on the owner. |
| `needs_job` | Submit the job, then the task waits on the job. |
| `blocked_by` | Add the dependency, or `TaskWaiting(dep)`. |
| `failed` | Count it against the budget. |
| `subtasks` | Accept them only within the goal's scope and the budget left. Otherwise send them to judgment. |

**After recording any run's result, archive that agent** with `archive_agent`. No worker or judge lives longer than its run, and an idle one only holds memory. Its transcript stays readable after archiving.

## Budgets: every loop ends

Each task has these budgets. When one runs out, the task goes to judgment.

| Budget | Counts | Limit |
|---|---|---|
| work | runs ending `failed`, `error` or `lost` | 2 |
| handoff | `needs_job`, `blocked_by` and subtask proposals | 3 |
| infra | memory kills and Paseo restarts | 3, after which it counts as work |
| judge | judge calls | 2, after which the task becomes a `decision` owner item |
| holds you set yourself | need a deadline of at most 24 h | — |

## Judgment

Start a fresh judge with `create_agent`: Opus, titled `ens judge <task>`. Its prompt is "Use the ens-worker skill as JUDGE" plus a brief containing:
- the facts from the ledger;
- a menu of the legal options, each with an id.

The options you may offer are:
- retry as is
- retry with a changed brief (the judge writes the change)
- use a stronger model
- split the task
- add a prerequisite task
- re-plan the goal
- wait until a time
- ask the owner
- cancel the task

Leave out any option that exceeds a budget or the goal's scope. Never offer anything on the deny list in `CONSTITUTION.md`.

Record `JudgeChose`, then do exactly that option.

## Owner items

**Each item has:**
- an id `I<n>`;
- a `kind`: `identity`, `decision`, `secret` or `manual`;
- `place`, `minutes`, `why_you`, a `check` that proves it was done, and a `preflight` command;
- for a `decision`: options A, B …, the one you recommend, what it blocks, and what waiting costs. <!-- polish:allow LOCAL_WORK_ITEM -->

**Refuse an item that:**
- isn't one of those kinds;
- is `manual` without "no automated route because …";
- asks the owner to run a raw command a worker could run.

Refusing it fails the requesting run.

## Sittings

Sittings are **flexible**: no fixed times. A sitting is due when owner items are queued and either one of them blocks the top-ranked goal, or the oldest has waited 4 hours. At most 2 a day are announced; after that, items wait for the owner to ask. A `CmdAt` always opens one for that place.

When a sitting opens:
1. Take the queued items for that place, highest-blocking first, up to the owner's minute budget.
2. Re-run each item's preflight now. Drop any that fail, and fix their causes first.
3. Write one card:
   - decisions first, numbered, each with A/B options and the recommended one;
   - then taps;
   - then manual steps, each with what to do and what the owner should see.
4. Send it to the lead with `send_agent_prompt`, behavior `queue`, starting with `CARD`.
5. Send one soft phone notice: `curl -s -H "Title: Sitting ready" -H "Priority: 2" -d "<n> items, ~<m> min" <ntfy url>`.
6. Append `OwnerItemSent` for each item.

**Unanswered items** carry over to the next sitting. The recommended option is taken only for kinds listed under "auto-take" in `CONSTITUTION.md`, and that list starts empty.

**An owner's deny** stops that chain. Add one decision to the next card: "mis-tap, or stop?"

## Messages to the lead

Send only `CARD`, `DONE <goal>`, `FAILED <goal> <why>` and `EMERGENCY <what>`. Batch them: send at most one message per tick.

Emergencies are only these: data loss risk, a security deny on a root step, or the ledger or the box failing. Send an emergency through ntfy with priority 5 as well.

## Board format

Keep it 40 columns wide, with no aligned tables. Sections in this order:
1. `WAITING ON YOU`: items, with the next sitting.
2. `RUNNING`: task, minutes run.
3. `HELD`: scope, until.
4. `LATE`
5. `TODAY`: done, kills, stops.

The first line is `NOW · <time from date>`.

## Your own context

- The ledger is your memory. When your context passes about 60%, write `HANDOFF.md` with the open cards and any oddities, append `BackendHandoff`, and compact.
- Never act on something you remember but that isn't in the ledger.
- Never stop the program because of something said earlier in your context. Only active `HoldSet` lines stop work.
