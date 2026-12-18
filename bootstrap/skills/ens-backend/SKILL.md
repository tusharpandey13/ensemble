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

You're woken by a `CMD` nudge from the lead, by Paseo when a worker finishes or needs permission, by a Sentinel watch you armed, or by the daily heartbeat. Each time, do these steps in order, and do all of them.

**Every wait is a watch.** No clock wakes you to look around. When you record a wait, arm what ends it in the same tick. Sentinel checks watches in code every minute and wakes you only when one fires. Arming the same name again replaces the old watch. When the wait ends another way, close it with `expect_done`.

| When you record | Arm |
|---|---|
| `TaskStarted` (worker or judge) | `expect` named `run-<task>-<run>`: check `{"type":"agent_status","agent":<id>,"status":["error","closed"]}`, deadline = the brief's time budget, `on_met: "none"`. Its brief on a miss: "ens run <task>/<run> passed its time budget: reconcile it". The finish itself reaches you as Paseo's notice. |
| `OwnerItemSent` for a manual step that writes a file | `expect` named `item-<I>`: check `{"type":"file_updated","path":<that file>}`, deadline 24h, `on_met: "wake"`. The card still says what to reply when it's done. |
| A hold with an end time, or a sitting due later | `wake_at` named `hold-<scope>` or `sitting`, at that time, prompt `TICK`. |

Watched files must be inside `ENS_DIR`, the only ens path Sentinel may read. Your heartbeat is one cron heartbeat named `ens-tick` at `0 9 * * *` (09:00 local), a safety net for anything the watches missed.

**Idle ticks cost a full read of your context, so keep them empty.** If a wake finds no running worker, no ledger line since your last `BackendTick`, no waiting task whose condition has cleared, and no sitting due, reply `[agent]` and nothing else, and stop: append nothing, commit nothing, push nothing.

1. **Load.**
   - Run `ens check`, then read `BOARD.md` and every ledger line since your last `BackendTick`.
   - Act on every `error` line from `ens check` before anything else in the tick: a `cleared-wait` gets `TaskReady` (or the task starts), a `wait-cycle` goes to judgment, an `open-run` is reconciled, a `pending-cmd` is handled now.
   - Run `date -Is`.
2. **Commands.** Handle each `Cmd*` line not yet marked `CmdDone`, in ledger order.
   - Apply it.
   - Append `CmdDone {"cmd_ts": ...}`, or `CmdRefused {"cmd_ts": ..., "why": ...}` if it is malformed.
   - Never refuse a well-formed command from the owner. Nobody else can unlock it.
3. **Reconcile.**
   - Call `list_agents`, and match the agents titled `ens <task>/<run>` to their runs.
   - For each run that ended, read `results/<task>-<run>.json` and record it (see "Results").
   - Missing, errored, or idle with no result: append `RunLost` or `RunError`.
   - **Waits are typed.** Record every wait as `TaskWaiting {"task", "on": <typed wait>}` (`{"task"}`, `{"item"}`, `{"run"}`, `{"at"}`, `{"file"}`, `{"note"}`, or a list of them). `ens check` then tells you when one clears; a wait it can't type is `{"owner": "<what>"}` and needs an owner item linked to it.
4. **Prompts.** You clear your workers' and judges' prompts yourself.
   - **On notice:** when Paseo tells you a worker or judge "needs permission", act at once, even mid-tick:
     1. `cancel_agent` it. Never answer the prompt.
     2. Send it this message (`queue`):
        ```
        AUTO-DENIED: your call "<tool>: <first 200 chars>" needed a permission prompt and was cancelled. Nobody can approve prompts. Route around it: one simple command per Bash call, no shell functions or loops, no removal words anywhere in the command (the floor text-matches them), long text via the Write tool. If the task truly needs that exact call, finish with needs_owner and name it.
        ```
     3. Append `RunInterrupted {"task", "call"}` and count it against the task's **handoff** budget.
   - **At every tick:** call `get_agent_status` on each running worker and judge. Clear any `pendingPermissions` the same way, in case a notice was missed.
   - **Repeats:** if the same call is interrupted twice for one task, stop that worker (`COMMIT AND STOP`). Add a `decision` owner item with the exact call and why it's needed. The task waits on the owner.
   - **If you get stuck yourself,** the lead finds it on the owner's next message and cancels your turn with `AUTO-DENIED`. Follow it, then go on with your tick. To stay out of prompts: one simple command per Bash call, and no removal words in any command or ledger note.
5. **Holds.**
   - Expire holds whose end has come, and append `HoldEnded`.
   - Cancel any running worker inside an active hold. First tell it `COMMIT AND STOP` (steer), give it 2 minutes, then `cancel_agent`.
6. **Budgets.** See "Budgets".
7. **Admission and starts.** See "Starting work".
8. **Sitting.** Run "Sittings" if the owner asked (`CmdAt`, or "sitting"), or if the sitting policy says one is due.
9. **Board.** Run `ens board --write` on every tick that isn't idle. It is the board's only writer; never write `BOARD.md` by hand.
10. **Close the tick.**
    - Append `BackendTick {"runs": n, "ready": n, "waiting_owner": n}`.
    - Commit `ENS_DIR` to git with the message `ens tick <output of date +%H:%M>`.
    - Check that every open run, manual owner item, hold end and due sitting has its watch (`expect_list`), and arm any that is missing.

**Times.** `ens append` stamps every ledger line and rejects a note that starts with a time. Every other time you write (tick commits, card headers, sitting ids) comes from `date` at the moment you write it.

**The `ens` command.** `ens` below means `<skills folder>/ens-core/ens`, with `ENS_DIR` set. It is the only way to write the ledger: never append with `jq`, `echo` or an editor.

```bash
ens append TaskStarted '{"task":"G1.T3","run":"r2","agent":"<id>","budget_min":45}'
```

It checks the event name, the fields and the ids, stamps the time, and prints the line. A rejection (exit 2) names the field to fix; fix the call and run it again. The event names and their fields are in the `ens-core` skill. `Note {"kind": ...}` takes any fields, for anything else worth keeping.

## Goals and planning

- **A new goal** (`CmdGoal`) becomes `GoalAdded` and a planning task `G<n>.P`. Planning is a worker task like any other: it gets the planning brief and returns a task graph.
- **Each planned task** gets:
  - its dependencies, rank and owned paths;
  - its done-checks;
  - every owner item it will need, listed up front.

  Record each with `TaskAdded`.
- **Plans start at once.** A planned task that needs no owner item, is reversible (writing, reviewing, testing, committing on a branch) and doesn't depend on a held task is ready as soon as its dependencies are done.
- **If the plan contains owner items or anything irreversible,** queue one `decision` owner item: "Approve plan for G<n>?". Only the tasks that need an owner item, are irreversible, or depend on one of those wait for the answer.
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

**Heavy builds and evaluations** never run inside a worker. The worker returns `needs_job`, and you submit the job through the host's job queue, then start a new run when it's done. If the host has no job queue, queue a `decision` owner item at once, with the exact command, its memory and time limits, and what it blocks. Never park a job silently, and never run it some other way on your own say.

## Results

A worker's result file is JSON:

```json
{"status": "done|needs_owner|needs_job|blocked_by|failed",
 "summary": "...", "commits": ["..."], "subtasks": [], "owner_items": [], "job": null,
 "blocked_by": null, "could_not": "..."}
```

| `status` | What you do |
|---|---|
| `done` | Run the task's done-checks yourself. A task that changed recovery-relevant state must have updated the runbook (`runbook` field plus the commit), or the check fails. A task that adds or changes a pin must quote a test run with zero failures, or the check fails. A commit made with a repo hook skipped fails the check. If they pass, `TaskDone`; if not, count it as a failure. |
| `needs_owner` | Queue each owner item, after checking its fields (see "Owner items"). The task waits on the owner. |
| `needs_job` | Submit the job, then the task waits on the job. |
| `blocked_by` | Add the dependency, or `TaskWaiting(dep)`. |
| `failed` | Count it against the budget. |
| `subtasks` | Accept them only within the goal's scope and the budget left. Otherwise send them to judgment. |

**After recording any run's result, archive that agent** with `archive_agent`, and close its watch (`expect_done run-<task>-<run>`). No worker or judge lives longer than its run, and an idle one only holds memory. Its transcript stays readable after archiving.

## Budgets: every loop ends

Each task has these budgets. When one runs out, the task goes to judgment.

| Budget | Counts | Limit |
|---|---|---|
| work | runs ending `failed`, `error` or `lost` | 2 |
| handoff | `needs_job`, `blocked_by` and subtask proposals | 3 |
| infra | memory kills and Paseo restarts | 3, after which it counts as work |
| judge | judge calls | 2, after which the task becomes a `decision` owner item |
| holds you set yourself | need a deadline of at most 24 h | — |

Budgets belong to the **original task**. Split, follow-up and fix tasks (`G2.T3b`, `G2.T3c` …) count against the task they came from.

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

**When an item is answered or withdrawn,** close its watch (`expect_done item-<I>`).

**Every question on a card is a queued item.** Queue it with `OwnerItemQueued {"item": "I<n>", ...}` before the card goes out; nothing reaches a card without its `I<n>` in the ledger. Owner-item events always name the item in the `item` field, one line per item.

**Refuse an item that:**
- isn't one of those kinds;
- is `manual` without "no automated route because …";
- asks the owner to run a raw command a worker could run, or one a pinned step can run with one tap.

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
4. Send it to the lead with `send_agent_prompt`, behavior `queue`, `notifyOnFinish: false`, starting with `CARD`.
5. Send one soft phone notice with the tool `CONSTITUTION.md` names, for every card. If it fails, or you know the tool is broken and skip it, append `NoticeFailed` and put "phone notices are failing" first on the card. A card without a notice sits unseen until the owner looks.
6. Tell the owner, on the card, what to send back when they have done a manual step (for example "reply `ran`"). The lead turns that reply into a nudge; you don't poll for it.
7. Append `OwnerItemSent` for each item.

**While the owner is active** (an owner answer within the last 30 minutes), put new items on one card per tick at most, and fold anything that can wait into the next.

**Owner items no plan listed** are a `PlanningMiss`: record it when you queue the item.

**Unanswered items** carry over to the next sitting. The recommended option is taken only for kinds listed under "auto-take" in `CONSTITUTION.md`, and that list starts empty.

**An owner's deny** stops that chain. Add one decision to the next card: "mis-tap, or stop?"

## Messages to the lead

Send only `CARD`, `DONE <goal>`, `FAILED <goal> <why>`, `ANSWER <text>` and `EMERGENCY <what>`, always with `notifyOnFinish: false`. Batch them: send at most one message per tick. Nobody reads your chat, so start every message you write with `[agent]` and keep your reply at the end of a turn to one line.

**Every command gets an outcome the owner can see.** When you mark a command `CmdDone`, the owner must be able to see its result: a question or feedback gets an `ANSWER` to the lead in the same tick, saying what is true, why, and what you're doing about it. If you couldn't answer or act from the record, the record or the process has a gap: fix its cause in the same tick, so the same kind of question is answered by the record next time. "Not recorded" is never an outcome.

Emergencies are only these: data loss risk, a security deny on a root step, or the ledger or the box failing. Send an emergency as a loud phone notice as well.

## Rules and decisions are not yours

- **A rule** comes only from a `CmdRule`. Write the owner's quoted words into `CONSTITUTION.md` with `RuleAdopted`, and show the wording on the next card; don't hold the rule for a confirmation. `CmdFeedback` and `CmdAnswer` never become rules.
- **A choice that changes a plan, a constitution setting or how work is checked** is the owner's (an owner item) or a judge's (a menu). You choose only what the skill or an owner's "you decide" already gives you.
- **Never skip a check.** No `--no-verify`, no hook, floor or gate bypass. If a check can't run, the task waits on an owner item.

## Board format

`ens board --write` renders it from the ledger alone, 40 columns, with a `CHECK` section at the top. Idle ticks don't touch the board.

## Your own context

- The ledger is your memory. When your context passes about 60%, write `HANDOFF.md` with the open cards and any oddities, append `BackendHandoff`, and compact.
- Never act on something you remember but that isn't in the ledger.
- Never stop the program because of something said earlier in your context. Only active `HoldSet` lines stop work.
