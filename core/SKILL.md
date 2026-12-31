---
name: ens-core
description: Write the ensemble ledger and read derived views with the `ens` command; never edit ledger.jsonl by hand.
---

# ens core

`ens` owns every write to `$ENS_DIR/ledger.jsonl`. `ENS_DIR` comes from `--dir <path>`, else the environment variable. With neither, every command exits 3 ("ENS_DIR is not set") and uses nothing: there is no fallback to the current directory. Each such refusal (unset, or not a ledger directory) also appends one short JSON line (at most 200 characters, no payload) to `ENS_REFUSED_LOG` when that is an absolute path, else to `$XDG_STATE_HOME/ens/refused.log` (default `~/.local/state/ens/refused.log`, directory created on write); a lead can arm a Sentinel `log_line` watch on that file to learn of a caller running without `ENS_DIR`. After a restart, check that `ENS_DIR` is still set before you append. Full contract: `core/SPEC.md`. <!-- polish:allow LOCAL_DOTDIR -->

## Commands

- `ENS_DIR=<dir> ens append <Event> '<json d>' [--by lead|backend|backend:<goal>]` validates, stamps `ts`, appends under a lock and prints the written line (stdout); stderr says `ens: wrote <absolute ledger path> line <n>`, so you can see which file took it. `--by` defaults to `backend`; `lead` writes only `Cmd*` events (not `CmdDone` or `CmdRefused`); `backend:G3` is the backend that owns G3.
- `ens init` creates the empty ledger, only when it is missing (a new program). `append` never creates one: with no ledger it exits 3 and says so. If you did not expect that, `ENS_DIR` is wrong: do not run `init` to make the error go away.
- `ens verify [--json] [--full] [--full-every <minutes>]` checks the ledger against `.ledger-anchor` (a hash chain `append` keeps): exit 0 ok, exit 4 if lines were removed or changed. When the file's size and mtime match the anchor it reads nothing (`mode: stat`); it does the full pass otherwise, on every 10th minute of the hour clock (set the period with `--full-every`), and with `--full`. A change to size or mtime is caught on the next run; a same-size rewrite with a preserved mtime is caught within the period. Read-only apart from one line in `LEDGER-ALARM.log` the first time a break is seen.
- `ens state [--json]` prints the state derived from the ledger.
- `ens check [--json] [--run-minutes N] [--since <ISO time of the previous check>]` prints anomalies, one per line: `<severity> <code> <subject> <detail>`, alarms first. The exit code counts `error` only; an `alarm` is a standing fact about a neglected goal, not a failure.
- `ens status [--json]` is the one-screen state for coordinators: use it instead of reading the ledger or BOARD.md. At most 20 lines, fixed columns, exit 0: per open goal its rank (`-` = held or unranked) and counts of open, running, waiting and done tasks (6 goals shown, then `+N more`); open runs with agent and minutes (4 shown); queued owner items; holds; `ens check` error count; handoff files over the cap; hours since the last milestone reached. Read-only.
- Handoff size: a coordinator handoff file (`HANDOFF-*.md`, the seat state file) stays under 20,000 bytes (about 5,000 tokens). `ens check` warns `handoff_size` for each file over it, found in `$ENS_DIR/handover` and in `HANDOFF-*.md` directly under each `roots` directory (or its `handover/`).
- `ens board [--write]` prints the board as GitHub Markdown (one `##` heading per section, one list item per line; `GOALS` lists each open goal by name with its id, score, hours since milestone, owner, then each `CmdGoal` not yet accepted by a `GoalAdded` with its `cmd_ts`; `check` reports such a command after 5 minutes, any other after 10; `RUNNING` shows only runs with a `TaskStarted`, and counts them against `max_workers` when `ens.install.json` has it; an empty section says `none`); `--write` replaces `$ENS_DIR/BOARD.md`. Every accepted `append` already rebuilds it, so it is never stale.
- For a payload with free text, write it with the Write tool and use `--file`: `ens append <Event> --file <path> [--by ...]` (or pipe it: `ens append <Event> -`). One payload source only; at most 64 KiB; exit 2 if the file is missing or not a plain file.
- `ens append --help` lists every event with its writer and fields; `ens append <Event> --help` shows one. Use it instead of guessing field names.
- Lineage verbs (clear-and-respawn): see Lineages below.
- `ens rank [--json]` prints the goals in priority order with their scores.
- `ens report models [--since <ISO time>] [--json]` prints runs per task class and model family from the ledger (see Model policy).
- `ens focus --agent leader|backend|backend:<goal>` prints your turn header (at most 6 lines): the goals that matter most now, or the goal you own, its score, its next milestone and what blocks it. Read it first each turn.

`TaskStarted` is rejected until the task has a `TaskAdded`, and while the same task and run is still open: add the task first, and give a new run a new id.

Never put `ts` or a leading clock time ("10:30 ...") in `d`, `why`, `note`, `text` or `what`: the tool stamps times.

## Default: fast

This is how ens works by default, not an incident mode. Super quick iterations, always unblocked, parallel and pipelined.

1. **v1 first.** v1 is the smallest path that works for the common (p95) case. Hardening, edge cases and full-spec compliance are later iterations, with past data reconciled afterwards. A spec is the target, not the v1 gate. Only real harm today blocks v1: secrets, root, money, or irreversible loss. Briefs and plans name the v1 cut and the later iterations, and hardening cut from v1 gets a dated slot on the goal, never a silent drop.
2. **No process waits.** Slots run back to back, and independent changes share a slot. There are no ship windows, shadow periods, staged rollouts, reload spacing or day-long watches by default. Go to full with a ready kill switch and an after-proof. Changes land without waiting on a slow build. Independent work starts now. Before new work waits, name what it needs from work in flight (a file both change, a result, a host slot), or the hold or owner tap that covers it. With nothing to name, it starts now and its brief says "now", never "after X"; when only a part depends, the other parts start now. Write a real dependency as `deps` on the task or as `TaskWaiting` with a typed `on` (`{"task":...}`, `{"run":...}`, or `{"at":...}` for a slot that no run in your ledger holds), never only in a message. The limit is the host's, and the running workers of all backends count towards it: the ceiling of the spawn gate where the host runs one (it refuses a start and names the reading, so wait and try again); otherwise `MAX_RUNS` of the start prompt. A lower `MAX_RUNS` still binds your own runs. At the limit the highest-ranked work runs and the rest gets a typed wait.
3. **Install gate.** The gate is passing tests, an after-proof, and a ready revert or kill switch. Cheap automated pre-checks that save an owner tap stay; gates that hold a release for edge cases go. A post-live check that fails reverts only on real harm (for example, agents cannot talk); otherwise its miss is the next iteration.
4. **Every change gets a critic, run alongside build and install.** Sonnet by default; Opus for the security floor, secrets, root and auth. Floor, secrets, root and auth: start the Opus critic at build start, and it must finish before LIVE. Everything else installs with its critic running in parallel; a FAIL means fix next, or revert on real harm. A failed critic returns a fix list, and the re-review covers only the delta.
5. **"Slow" triggers a breakdown.** When the owner says slow or shows frustration, or a milestone runs past 2x its estimate, a breakdown follows within 30 minutes (your retro template): timeline, wait per step, cause, class fix. Reversible fixes are applied at once, and the owner gets a GitHub link.
6. **The owner runs no commands.** Never hand the owner a shell command. Owner shell cards are only for identity, 2FA and physical presence. Everything else goes through the prepared-tap route; where the host has none, batch owner commands into at most one card per hour.
7. **Cost first.** A diagnosed cost leak is fixed the same day. Use the cheapest model that can do the job. `notifyOnFinish` false, report only to your parent, no status asks, one batched message per milestone, and the bus where the host runs one.
8. **Unchanged:** the ground rules, the security floor and hooks, owner taps for root, deploys and secrets, and never bypassing a check. A blocking rule gets a one-line change plus its tap.

Where an older line in any ens skill or older docs sets a wait, window, shadow period, spacing or critic order, this section wins, except over item 8 and the ground rules.

Message rule (part of this default):
- Message another agent ONLY if the receiver must ACT on it: do a step, give a tap or go, or change its plan.
- BANNED: "recorded", "noted", "DONE", "handoff committed", "waiting for X", echoes of what the receiver already knows, and status nobody asked for. State goes in your handoff file; others read it when they need it.
- To the CEO, only three kinds: (1) a tap-route id for the owner's device (shell lines only for identity, 2FA or presence; where the host has no tap route, root or deploy install lines are still allowed, batched as in item 6); (2) a milestone LIVE or FAILED, in one line; (3) a blocker that needs the owner.
- No checkpoint or DONE replies to anyone; workers report in the result file only.
- Where the host runs a message bus (not shipped; `awt-msg` stands for it): answer a bus request with `awt-msg send --reply-to <jti>` or `--ref bus/<id>` (an explicit reply link, so the `Owed` row can settle; a bus/<id> mention in the text also settles but is less reliable).
- Where the bus has a reconciler (not shipped; `ens ingest-bus` applies neither rule): Not now? Send the asker a `--type result` message with a line that starts with `[due 2027-01-01T18:00:00+00:00]` (offset needed, at most 14 days ahead), naming the ask: the owed alarm stays quiet until then. The last one wins, but the asked agent can push an ask later only twice in all, the first `[due]` included.
- There too, start a result report with `LIVE` or `FAILED` and name the ask it answers: that settles it, whatever `--type` you send. Name no other open ask in it: every one you name is settled.

## Model policy: Sonnet first

- Workers start on Sonnet (or Haiku). A run on an Opus model with `task_class` `build`, `fix`, `research` or `mechanical` needs one of: a `model_reason` on `TaskStarted` (`"model_reason":"<why, at most 200 characters>"`) or `--model-reason "<why>"` on `ens seal-brief`, or an earlier run of the same task that failed on Sonnet or Haiku (`RunEnded` `failed` or `needs_*`, `RunLost`, `RunError`). An Opus run after a Sonnet success is still limited. Design, critic, judge and review work (`review`, `other`) may run on Opus with no reason, and so may runs with a `runner` other than `agent`. By the default (Default: fast, item 4), though, a critic of an ordinary change runs on Sonnet; Opus is for the security floor, secrets, root and auth.
- Every agent run states its `task_class` and `model` on `TaskStarted` (a warning under `warn`, a rejection under `enforce`); runs with another `runner` are exempt.
- `ens.config.json` `"model_policy"` is `"off"`, `"warn"` or `"enforce"` (missing = `warn`). Under `warn` the line is written and stderr says `model policy:` with how to pass it; under `enforce` the call is rejected (exit 2) and nothing is written. Fix a warning by giving the reason or moving the run to Sonnet, not by turning the policy off.
- `ens report models [--since <ISO time with offset>] [--json]` prints, per task class and model family: runs, done, failed or `needs_*`, lost or error, runs per task, escalations, and the share of Opus first runs that carry a reason. Read-only.

## Run data

- Spawn every worker with the label `ens.task=<task>/<run>` (for example `ens.task=G3.T2/r1`).
- `TaskStarted`: `agent` is the full Paseo agent id (36-char UUID; a short id warns, or is rejected under `enforce`). A run with no Paseo agent (an owner tap, a job, a sitting, the backend itself) gives `"runner":"owner|job|sitting|backend"` and `agent` as a free-text id; it needs no UUID and no seal. Give `task_class` on every agent run: with a scope active, a Paseo-agent run with no class warns (rejected under `enforce`), and only a run whose class and model family (`review/opus`) have a scope needs a seal. Optional: `task_class` (`build|fix|research|review|mechanical|other`), `model`, `effort` (`low|medium|high|xhigh|max`), `skill` and `brief` (paths of the files the worker was started from). `ens` computes `skill_hash` and `brief_hash` itself; do not write them. `arm`, `trait_set`, `ch_id`, `p_arm` and `rule_version` are rejected; `ens` copies the trait fields from the run's seal. Before you spawn a worker whose brief holds `{{TRAITS}}`, run `ens seal-brief <task>/<run> --class <c> --model <m> --brief <path>` (the brief must sit inside `ENS_DIR`); it prints `sealed`, and then `TaskStarted` must give that same `brief` unchanged. Never write `BriefSealed` by hand.
- `RunEnded`: give `session` (a session id in UUID form, the log file name) and `agent`. `ens` reads `cost`, `api_ms`, `tokens` (`in`, `out`, `cache_read`, `cache_write`) and `lines` (`added`, `removed`) from the session log under `ens.config.json` `"transcripts"`. Never write those fields, or `cost_missing`, `cost_partial` and `session_shared`, by hand. The cost is the highest `cost-state` line of the session. `cost_missing: true` means the session log had no cost line; `cost_partial: true` means the 32 MiB scan cap stopped the read, so the cost is the highest line found; `session_shared: true` means an earlier run used the same session.

## Lineages

A lineage is one task run that owns a Paseo agent: `<task>/<run>`, for example `G3.T2/r1` (it must match a `TaskStarted`); its instances are `<lineage>#<n>`. pcic clears and reseeds that Paseo agent; `ens` only records the controls and serves views. Whoever writes a control is the backend or the lead: **the lineage's own agent never requests its own respawn, pause or kill** (`ens` cannot check who calls; this is a rule for you).

- `ens lineage set <lineage> [--tokens N] [--wall-minutes N] [--turns N] [--defer-minutes N] [--action respawn|compact]` appends `LineageSet`; each set merges over the last. Give at least one option.
- `ens respawn <lineage> [--traits <id>|none] --why TEXT` appends `RespawnRequested`. In v1 `--traits` must equal the run's sealed `trait_set` or be `none`; anything else is exit 2 (`trait change on respawn not supported yet`).
- `ens pause-clear <lineage> [--why TEXT]` stops the automatic triggers (an explicit respawn still works); `ens resume-clear <lineage> [--unpark]` lifts it, and `--unpark` also lifts a park.
- `ens kill <lineage> --why TEXT` only records the kill (`LineageKilled`); pcic archives that Paseo agent and logs its end.
- `ens lineage show <lineage> --json` (read-only): `{"lineage","config":{tokens,wall_minutes,turns,defer_minutes,action: only the keys ever set},"paused","parked","killed","instances":{"last":"<id>"|null,"open":["<id>",...]}}`. `parked` stays true until a `ClearResumed` with unpark.
- `ens lineage requests [--since <ledger line>] --json` (read-only, cheap enough to poll every turn end): `[{"line","ts","kind":"respawn"|"kill","lineage","traits"?,"why"}]`, oldest first. A respawn request is open until an ingested `InstanceEnded` with reason `respawn` on a later line; a kill, until one with reason `killed`. Pass the highest `line` you handled as `--since`.
- `ens seed <lineage> --instance <n>` prints the start prompt: the role line (`Use the <skill> skill.`), `seed_rules_ref` from the config if set, the sealed brief file (its sha256 is checked; a mismatch is exit 3), then after a `---` line the newest 40 ledger lines of the task, the latest result file (`<results_dir>/<task>-<run>.json`) and the handoff of the last ingested `InstanceEnded`. At most 96 KiB: the volatile part is cut first, a stable part over the cap is exit 3. The stable bytes are the same for every instance. pcic adds the `awt resume` output and any cancelled permissions after it.
- `ens ingest-lineage` reads `ens.config.json` `lineage_log` (an absolute path of pcic's `lineage.jsonl`; a symlink or non-regular file is refused, exit 3) into `InstanceStarted`, `InstanceEnded` and `LineageParked` events, once per `event_id`, and prints `{"ingested","skipped","bad"}`. `.lineage-cursor` in `ENS_DIR` only saves rereading; deleting it is safe. Malformed rows are skipped and counted on stderr. `ens append` never writes these three events.
- `check` reports `duplicate-lineage` (error) when an instance `#n+1` started while `#n` has no `InstanceEnded`.

## Seats

A standing coordinator is a seat: task `<goal>.SEAT`, run `<goal>.SEAT/r<n>`, `runner:"seat"`, a `brief` path inside `ENS_DIR`, written as `--by backend:<goal>`. Only one run of a seat task is open at a time: to change the brief or replace a lost agent, end the old run first (`RunEnded status=done note=relabelled`, or `RunLost`), then start `r<n+1>`. Seat runs never trigger `open-run`; a `seat-lost` wake goes to `leader` when the agent is archived or in error. Seed one with `ens seed <goal>.SEAT/r<n> --instance <k> [--handoff <path>]`. Full rules: the "Seat runs" section of `core/SPEC.md`.

## Events

The event table (required and optional fields, who may write each) is in `core/SPEC.md`. A rejection names the field and what is allowed; fix the call and retry.

Ids: goal `G1`, task `G1.T2`, run `r1`, item `I23`. An old item or task already in the ledger under an odd id (like `M4`) is named by that exact id when you answer, withdraw or close it; new ones always use the pattern.

## Priorities (optional fields and events)

A goal's score rises the longer it goes without an outcome. Nobody writes a score: `ens rank` computes it. Everything below is optional; leave it out and nothing changes. The lead writes only commands; you write the event each command causes and name the command with its `cmd_ts`.

- `GoalAdded` may carry `kind` (`owner`, the default, `internal`, or `program`), `serves` (required for `internal`: the owner goals it serves, like `["G3"]`), `ledger` (required for `program`: the sub-program's absolute directory, inside ENS_DIR or a configured root) and `owner_rank` (only from the owner's words: `cmd_ts` of a `CmdGoal` that carries `owner_words`). An internal goal has no rate; it ranks through the goals it serves or blocks. A program goal takes no tasks or milestones here.
- Value: the lead's `CmdPriority` `{"goal","rate":8,"why":"<evidence from the record>"}` (`rate` 1-10; `why` is required with a rate, profile or sub_order; `profile` is `standard`, `fixed_date` with `date`, or `expedite`; `expedite` and `sub_order` need `owner_words`). You settle it with `PrioritySet` carrying the same fields and `cmd_ts`. A rate that breaks the owner's order (`owner_rank`) is rejected, and the message names the goal to change first.
- `MilestoneSet` `{"goal","milestone":"M1","outcome":"what the owner would recognise","check":"how you prove it"}` at planning: outcomes, never tasks. `MilestoneReached` `{"goal","milestone","evidence"}` after running the check. Only `MilestoneReached` is progress; `TaskDone` is not. A milestone is reached once.
- Owner of a goal: the lead's `CmdGoalOwner` `{"goal","agent":"backend:G3","why"}`, settled by your `GoalOwnerSet` (same fields plus `cmd_ts`); `"agent":"backend"` gives it back. Once a goal has an owner, only its owner writes its task, run and milestone events (`--by backend:G3`); the previous owner may still close out what it started.
- Review: the lead's `CmdReview` `{"goal","outcome":"next_step|rate_changed|shelved|owner_item","why"}` is settled by your `PriorityReviewed`; `next_step` needs `what` (and `agent`), `owner_item` needs `item`.
- `check` reports `goal-cycle` when goals serve or block each other in a loop. `ens.config.json` may set `"tau_hours"` (default 12) and `"prioritizer"`: `"warn"` (the default: the new owner-item rules print a warning and the line is written), `"enforce"` (they reject) or `"off"` (no new rules, no alarms). Adopt in order: fix what warn prints, run a day with no warnings, then set `enforce`.
- Alarms (`check`, severity `alarm`, listed first, never part of the exit code; `; wake due: <who>` appears only for a wake in the last hour or after your `--since`; once a ledger uses the prioritizer): `no-outcome` (a goal has had no `MilestoneReached` for 12 h, 6 h for the top goal; the detail names its wait chain), `top-share` (the top goal got under half of the last 12 h of task starts while it had startable work), `owner-order` (the ranking contradicts the owner's order with no inheritance to explain it), `lowered-under-alarm` (a rate lowered, or a goal held, cancelled or closed without its final milestone, while its alarm was open; an order from the owner is exempt: put the owner's words in `owner_words` on the `CmdHold`, `CmdCancel` or `CmdPriority` that you relay, and the alarm never opens for it), `owner-tap` (an owner item that is unprepared, stale, or the only open work of a goal), `program-unreadable`, `program-empty`, `ledger-cycle`, `ledger-depth`, and `wake-rate` (more than 3 wakes an hour for one goal). Inheritance is a maximum: a goal that others wait on, or an internal goal that serves several, ties its biggest dependant and never outranks it. Leave `item` out of `OwnerItemQueued` and use the id `ens` prints; a reused id is refused. Answer an alarm with the lead's `CmdReview`; a milestone or a review restarts its window. `ens next-deadline` prints the earliest time an alarm can open or wake again: arm a wake for it.
- An owner item is only for what only the owner can give: `OwnerItemQueued` needs `class` (`identity`, `root_host`, `secret`, `physical`, `money`, `message_to_people` or `deploy_publish_irreversible`) and is prepared with `place` or `command`, `check` and `minutes`; `kind` `decision` is rejected. Owner shell cards are only for identity, 2FA and physical presence: an item with a `command` and neither kind nor class `identity` or `physical` is warned (rejected under `"owner_cards":"enforce"` in ens.config.json); give `tap` (the id of the prepared-tap route) instead of `command`. A preference takes the recommended default: `Note {"kind":"decision","basis":"recommended","choice":"B","why":"..."}` (no `item`, no `rule`); `Note {"kind":"default-taken",...}` is accepted too. Both show under DECIDED FOR YOU.
- Programs of programs: a `program` goal reads its sub-ledger read-only (`ens rank` shows its top goal; its neglect is the largest among the sub-ledger's open, unheld goals). A sub-backend queues an owner tap in the top ledger with `for {"ledger","goal","task"}` and `goal` the program goal, and its task waits `{"item":"I3","ledger":"<top ENS_DIR>"}`.

## Typed waits

`TaskWaiting.on` is one wait or a non-empty array (all must hold). Strings are rejected, and so is an owner wait with no item beside it. A `file` may be an absolute path inside a root listed in `ENS_DIR/ens.config.json` (`{"pins":"/abs/PINS.md","roots":["/abs/dir"]}`); pin waits need that config.

| Wait | Holds when |
|---|---|
| `{"task":"G3.T2"}` | a later `TaskDone` for it |
| `{"item":"I23"}` | a later `OwnerItemAnswered` or `OwnerItemWithdrawn` |
| `{"run":"G3.T2/r1"}` | a later `RunEnded`, `RunLost`, `RunError` or `RunStopped` |
| `{"at":"2026-12-18T10:59:37+00:00"}` | now is at or past the time |
| `{"file":"out/done.txt"}` | the file (inside ENS_DIR) changed in a later whole second than the wait line |
| `{"note":{"kind":"k"}}` | a later `Note` with those same fields |
| `{"pin":"STEP"}` / `{"pin":"STEP","was":"<sha256>"}` | the pins file has a row for STEP (whose hash differs from `was`) |
| `{"sitting_step":"id"}` | a later `SittingStepDone` with that id |
| `{"owner":"what"}` | a label: only inside an array with an `{"item":"I23"}` wait; the item decides |

When `check` reports `cleared-wait`, the wait holds: write `TaskReady` (or `TaskStarted`) for that task.

To let `wait-cycle` see a pin or sitting-step wait, say who produces it: `TaskAdded` or `TaskStarted` may carry `"produces":{"pin":"STEP"}` or `{"sitting_step":"id"}`. Without it the wait has no edge. A sitting or owner step that other tasks wait on is modelled as a task with `"produces":{"sitting_step":"id"}`, so a cycle through it is visible; without that task the cycle cannot be seen.

An owner's answer is `OwnerItemAnswered` with the `cmd_ts` of the `CmdAnswer` (or `CmdFeedback`) it came from, nothing else. A choice you took for the owner under a rule is a `Note` `kind` `decision`, never an answer. A hold you leave past its `end` stops protecting the goal: write `HoldEnded` (`check` warns `expired-hold`). An owner hold with no end time uses `owner_words` and no `end` (its `HoldSet` gives `cmd_ts` and no `end`); it lasts until `HoldEnded`.

New errors from `check`: `unsent-item` (an item queued and not sent within 30 min: send it), `budget-cap` (a task family past its `cap_runs`: ask a judge, record `JudgeChose`). Optional fields for them: `origin` and `cap_runs` on `TaskAdded`.

Decisions for the owner: only the backend, under a rule, as `Note {"kind":"decision","item":"I1","choice":"A","rule":"<RuleAdopted ts>"}`. A `RuleAdopted` needs `cmd_ts` and `quoted` copied exactly from the owner's `CmdRule`. The lead's `CmdAnswer` carries `owner_words`, the owner's own text. `RunEnded` may carry `exit` and `tests` `{passed,failed}`, from parsed logs, never from a free-text summary; its cost fields come from `session` (see Run data).

When `check` reports `dead-wait`, the wait names a task, item or run that does not exist or had already closed before the wait line: it can never clear. Write a new `TaskWaiting` on a real target, or `TaskReady` if the condition already held.

Idle goals with work and goals with nothing moving are no longer `check` findings; a delivery program that reads the ledger wakes the seat or raises an alarm instead. That program is not shipped. Without one, read the board each turn for idle goals with open work and goals where nothing moves.

Every command but `init` exits 3 when there is no ledger yet; only `ens init` creates it.

## Wakes

`ens digest --since <n | cursor file> [--json] [--max <k>]` answers "what is new in this ledger since I last looked" in one cheap call, for a reader that works in batches instead of one message per event. It reads one ledger and writes nothing, not even the cursor. A cursor file holds `{"line":n,"sha":"<sha256 of line n>"}`; read the digest, then save its `next` as the new cursor. If the ledger was rewritten or restored, the digest starts again from line 0 and says `cursor_reset`. Nothing new prints `{"new":0}`.

`ens handoff <agent-id|role|goal> [--max-bytes N] [--now <time>] [--json]` prints what a coordinator seat has open, from the ledger alone: goals owned, open runs, typed waits and what clears them, open owner items and Owed rows, pending commands, its last 10 decisions and defaults taken, and rework-loop families. Each section reads `none` when empty. It stops at 8 KiB (or `--max-bytes`), cutting the least important rows first and naming each cut in the `Cut to fit` line. An agent that is not a coordinator in this ledger is exit 2. Write its output at the top of your handoff file and add your own oddities as free text below it.

`ens wakes [--json] [--now <time>] [--agents - | --agents-file <path>]` prints the open reasons to wake a role: `cleared-wait`, `cmd`, `run-finished`, `deadline` and `alarm`. It reads the ledger and writes nothing. Each reason has a `key` made from the content of the line that opened it, a `to` role (`leader`, `backend`, `backend:<goal>`, or `unrouted` for a command that names no goal, scope or task), an `agent` and `fallback` (the id on the goal's latest run, when no `GoalOwnerSet` names an owner), a `since` time, and `parked` (`hold` or `run-limit`) on a wait that is correct to leave. Settle a reason with the ledger line it asks for: that closes it. To leave a cleared wait on purpose, record a new typed wait with the reason. While `ens verify` fails the output is `mode` `hold` with no reasons: fix the ledger first. The optional config key `wake` (`off`, `shadow`, `deliver`) is printed as `mode` for the program that delivers the wakes. Record every wait as a typed wait: a wait on free text never opens a reason. `--now` (or `ENS_NOW`) sets the clock to epoch seconds or an ISO time with offset, for tests and replays; a bad value is exit 2.

## The ledger guard

The lead arms a Sentinel `log_line` watch on `ENS_DIR/LEDGER-ALARM.log` for each ledger it owns; a new line there means lines of the ledger vanished or changed. When `append` meets a break it logs it once, writes a `LedgerTampered` event, re-anchors and still writes your line. `check` then reports `ledger-tampered` (error). Find the cause (what wrote to the file, which lines are gone), recover the lines from the board, the git history or the agents that wrote them, then append `TamperAcknowledged '{"cause":"...","recovered":"..."}'` (the lead or the backend may). Never edit `ledger.jsonl` or `.ledger-anchor` by hand; a hand edit is exactly what the guard reports.

Keep `.ledger-anchor` out of git. If it is committed, a checkout or reset that restores an old ledger restores the anchor that matches it, and the guard misses exactly that loss. `ens init` adds `.ledger-anchor` and `.ledger-anchor.*` to `ENS_DIR/.gitignore` when `ENS_DIR` is inside a git work tree; `verify` and `check` print an `anchor-not-ignored` warning on stderr (exit codes unchanged) when no `.gitignore` from `ENS_DIR` up to the work tree root ignores it. Add the lines, or run `ens init`.

## Exit codes

- `append`: 0 written; 2 rejected (reason on stderr, nothing written); 3 I/O or lock failure.
- `state`, `board`, `init`: 0; 3 I/O or no ledger (`init`: ledger missing but an anchor remains).
- `verify`: 0 ok; 4 mismatch; 3 I/O.
- `check`: 0 no errors; 1 at least one `error`; 3 I/O.
- Usage mistakes exit 2.

## Examples

Every `ens` command needs `ENS_DIR` (or `--dir`), an absolute path to the ledger directory; there is no fallback to the current directory.

```
ENS_DIR=/abs/path/to/ledger-dir ens append TaskStarted '{"task":"G3.T2","run":"r1","agent":"<full agent uuid>","task_class":"build","budget_min":45}'
ENS_DIR=/abs/path/to/ledger-dir ens append TaskWaiting '{"task":"G3.T3","on":[{"task":"G3.T2"},{"item":"I23"}]}'
ENS_DIR=/abs/path/to/ledger-dir ens append GoalAdded '{"goal":"G4","kind":"internal","serves":["G3"],"text":"runner"}'
ENS_DIR=/abs/path/to/ledger-dir ens append CmdPriority '{"goal":"G3","rate":8,"why":"asked first, three times"}' --by lead
ENS_DIR=/abs/path/to/ledger-dir ens append PrioritySet '{"goal":"G3","rate":8,"why":"asked first, three times","cmd_ts":"<ts of that CmdPriority>"}'
ENS_DIR=/abs/path/to/ledger-dir ens append MilestoneReached '{"goal":"G3","milestone":"M1","evidence":"drill passed, run r4"}' --by backend:G3
ENS_DIR=/abs/path/to/ledger-dir ens focus --agent backend:G3
ENS_DIR=/abs/path/to/ledger-dir ens append CmdHold '{"scope":"G3","end":"2026-12-19T09:00:00+00:00","now":true}' --by lead
ENS_DIR=/abs/path/to/ledger-dir ens check --json
```
