# Ensemble machine

**v0.8 for review, 17-Dec-2026.** Companion to [DESIGN.md](DESIGN.md). This file is the whole system as one state machine: its state, inputs and outputs, the properties it must keep and how they are checked, the port contracts, the tests, and the staged build with its parallel lanes.

## 1. Shape

```
inputs -> shell: stamp {seq, at, wall, boot}
       -> append to log (SQLite, group commit)
       -> core::step(state, envelope)
       -> new state with new outbox entries
       -> executors run ready entries
       -> outcomes come back as inputs

core: pure crate.
step(State, Envelope) -> (State, Vec<Effect>)
No IO, clock, randomness, floats or HashMap.
```

- **One serial loop.** Every input becomes one envelope, is logged, then stepped. Handlers never touch state.
- **Log before effect.** The effects `step` returns are exactly the entries it added to `state.outbox`. The shell runs entries from the outbox only, and only after the step's log batch is durable. Envelopes are fsynced in group commits of 50-100 ms.
- **Ids and time come from state and envelopes.** Ids are `(incarnation, n)`. A restore from backup starts a new incarnation, so no id is ever reused. Times come only from envelopes. The core crate bans `std::time`, `std::fs`, `std::net`, `rand`, async runtimes, `f32`/`f64` and `HashMap` at build time. Ratios such as σ are fixed-point ×1000. Every order is total, with an id tie-break.
- **Three input classes.**
  - A *fact* is something that happened outside. It is always absorbed, never refused (S19).
  - An *owner command* is something the owner wants. It is accepted with an echo, or refused with a reason.
  - A *request* (a gate query, a status query) is answered on its live connection. It is logged, never refused, and never turned into a durable effect.
- **The environment is everything outside the core:** the owner, every language model, the agent host, GitHub, the OS, the job runner, the gate classifier, the identity approver and the clock. The model checker plays all of them adversarially, within the alphabet in §4 and the bounds in §9. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Scheduling choices go through a `Policy` trait** (admission order, shed and preemption victim, sitting packing, lane order). In production one policy runs. In the model the environment may pick any legal choice, so safety holds for every policy. <!-- polish:allow SESSION_REF,CONVERSATION -->

## 2. State and bounds

| Component | Content | Production cap | Model cap |
|---|---|---|---|
| clock | `now`, `wall_offset`, `boot`, `incarnation`, `next_id` | none | shifted, compacted |
| `rules` | version, `profile_acked`, settings (σ, zone, sitting windows, quiet hours, places, merge policy per repo, plan policy, deploy gate and release window per deploy repo, auto-take kinds), allow patterns, deny class, checks | 200 patterns, 50 checks | 2 rule sets, 1 change |
| `holds` | scope, end, by, deadline | 16 | 2 |
| `goals` | phase, scope, kind (owner or internal), serves, value (rate, profile), owner, milestones, last outcome time, score, replans, task count | 8 live | 1-2 |
| `tasks` | goal, kind, phase, stage, deps, owned paths, origin, budget use, decisions, active time, checkpoint, change (head, checks, CI), irreversible flag | 32 per goal | 5 per goal |
| `attempts` | live only: task, kind, started, last alive, tokens, host epoch, sessions and turns seen | 1 per task | 1 per task |
| `decisions` | subject, shape, version, menu, decider, recommended, windows shown, `later` flag, phase | 16 open owner items | 2 |
| `exceptions` | one-time allows, arms, re-issues | 16 | 1 |
| `gate` | open queries (run, action, held until, decision) | 8 | 1 |
| `oracle` | two lanes (gate, main): queue, in flight with lease | 8 per lane | 2 |
| `res` | last sample (headroom, load, disk, quota, CPU and memory per run), admitted memory, starts this sample | 1 sample | buckets |
| `owner` | open windows (place, until), active sitting, today's count, missed count, `away` | 1 active | 1 |
| `host` | epoch, up, last reconcile | none | epoch 0-1 |
| `forge` | cursors, dirty objects, write budget used, auth per repo | none | abstracted |
| `outbox` | entry: effect, object, tries | 64, plus 8 reserved for safety effects | 3 |
| `alarms` | count per kind, a ring of recent ones, notices sent today | 64 | 1 |
| `unverified` | seq of the first out-of-model fact | none | flag |

Ended attempts leave state; their ends stay in the task's budget use. The log is the trace, not state. Snapshots every N events, and at every version change, keep replay bounded. Log segments older than the off-box backup window are archived.

## 3. Objects

### 3.1 Goal

`open → done | failed | cancelled`. A goal holds its scope as data: repos, path prefixes, task kinds and a budget ceiling. "Fits the scope" is set inclusion.

- **done** when its verify task is done and no task is live.
- **failed** when its verify task is dropped, directly or through a dropped dependency (§3.2).
- **cancelled** on the owner's `cancel`.

A terminal goal stops its live attempts, withdraws its owner items (a sent card gets `Revoke`) and leaves the ranking. Priority is not a hold (§5.2, step 5).

**Score.** Each open owner goal has a value (`rate`, 1-10) derived from the record, and a profile: `standard`, `fixed_date` or `expedite`. Its score is `rate × (1 + s/τ)`, where `s` is the time since the goal's last `MilestoneReached` (or since it opened), and waiting never pauses `s`. A `fixed_date` goal is multiplied by 5 once within 2 days of its date. An `expedite` goal, set only by the owner's "#n first", ranks above every other goal, and a newer one replaces the older, which drops back to its previous value. An `internal` goal (agents' own tooling) has no rate and must name the owner goals it serves; its score is the inherited sum of the goals it serves or blocks, so it never outranks them unless one of them waits on it. The owner's stated order is a hard constraint: a value that would put a goal above one the owner ranked higher is refused. Progress is only a `MilestoneReached`, never a finished task. Held, done and cancelled goals have no score. "Rank" in this document means position by score, ties to the older goal.

### 3.2 Task

One unit of work. There is no plan object: the task graph is the plan.

| Kind | make | review | apply |
|---|---|---|---|
| `plan` | oracle, main lane: graph edits | oracle, only for a plan that will start without the owner | the kernel adds the edits |
| `work` | worker run | oracle | merge |
| `verify` | the goal's done-checks, as a job (Stage A: a read-only run) | none | none |
| `owner` | owner card: identity, secret or manual | none | none |
| `deploy` | a deploy job in the release window, or the owner's tap | none | none |

The executor follows from (kind, stage); it is not a field.

- **Phase:** `waiting(cond)`, `active(attempt)`, `done`, `dropped`.
- **Conditions:** `deps`, `admit` (an admission predicate fails; the board shows which one, but it isn't stored), `owner(item)`, `decision(d)`. Work in flight of any kind is `active`, so a task never waits while one of its attempts is live (S13). No condition carries a deadline. Deadlines live on attempts, decisions and kernel holds.
- **Origin:** every task records how it came to exist: `plan(t)`, `decision(d)` or `fast_lane(goal)` (S1).
- **Plans.** Every goal starts with a plan task and ends with a verify task, except fast-lane goals. A plan's output is validated before apply: tasks inside scope, owner steps declared with their fields (§5.8), deps acyclic, the task cap respected.
- **Fast lane.** An owner instruction about one existing artifact (a PR, a plan's text, a file) in one repo becomes a goal with one work task and its verify. There is no plan task; the work's review is the check. "Make it a single script" and "apply the plan template" take this path and start at once.
- **Review** sends a change or plan back to `make` with findings. Each send-back counts in the `review` class.
- **Re-planning** is a new plan task for the goal's unfinished part. Live runs of the goal are cancelled, done tasks stay, and the edits replace every task that isn't done. It counts toward `replans` per goal.
- **A done task never reopens.** A later failure (a verify fails, or CI goes red after a merge) opens a repair task in the same goal. If the goal is already done, the repair is a new fast-lane goal.
- **Dropped dependencies propagate.** When a task is dropped, each dependant gets a `dropped dependency` decision in the same step. Dropping a verify task fails its goal.
- **Rank inheritance.** A task's admission rank is the highest score of any task that transitively depends on it, so a top goal never waits behind its own prerequisite in a lower goal.

### 3.3 Attempt

`live → ended(cause)`. Kinds: `run`, `oracle`, `job`, `merge`, `owner`.

| Kind | Started by | Ends on |
|---|---|---|
| `run` | `CreateAgent`, with the brief as the create prompt | a structured result, an error, `stuck`, `overrun`, an OOM kill, a cancel (hold, shed, preemption, drain, goal end), a host restart, no turn within `delivery` |
| `oracle` | `OracleRequest` | a decision, a plan, a parse, malformed output, the lease |
| `job` | `SubmitJob` | `JobDone`, a cancel |
| `merge` | `Merge` | `MergeResult` |
| `owner` | `OwnerSend` (a card, or a tap sent to the approver) | the step's verify check, a deny, a refusal, a revoke, the window's end |

**Every cause belongs to one class.** The cause itself is a display string, outside the checked state.

| Class | Causes | Counts as |
|---|---|---|
| done | a `done` result, a merge, a verify pass | nothing |
| fault | failed, bad result, stuck, overrun | `fault` |
| infra | OOM kill, shed, lost (host restart or no turn within `delivery`), host down, merge conflict | `infra` |
| handoff | a result of `needs_owner`, `needs_job`, `blocked_by` or `subtasks` | `handoff` |
| neutral | held, cancelled, preempted, returned (a card back to the queue at a window's end), stale parent | nothing |
| unknown | an owner step or job cut by a restart mid-run | verify first; if it didn't happen, fault |

- **Neutral ends are bounded without counting.** A hold needs an owner event (a drain happens only after the owner's go). A preemption needs a start of a higher-ranked task, and those are bounded. A return needs an owner window. A stale parent needs another merge in the same repo.
- **Runs never wait on a person.** A run that needs the owner, a job or another task ends with a structured result and a checkpoint commit. The task then waits, holding no memory.
- **Ends are observed, not assumed.** An attempt leaves `live` only on a fact: a turn end, an OOM kill, a snapshot showing the agent closed, or the run's scope gone. A run whose cancel failed keeps its memory admitted until one of those arrives. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **A cancel is final.** Once `CancelAgent` is emitted, the attempt's cause is fixed (held, preempted, shed, cancelled). A result that arrives after it is kept as a checkpoint, never as `done`. Releasing the hold only affects admission.
- **No re-send.** A run with no turn started within `delivery` is cancelled and ends `lost`. The next attempt has a new id, and so a new create key.

### 3.4 One budget rule

For each task and class c in {fault, infra, handoff, review}: `used[c] ≤ cap[c]`. Gate queries count per (task, normalized action) against `cap[gate]`.

- When a class reaches its cap, the task waits on a stuck decision.
- **Any applied decision on the task resets its class counters.**
- `decisions` counts decisions applied by anyone but the owner (the oracle, a fallback, an auto-take). It never resets. At its cap, the only moves left are `escalate` and `drop`.
- Owner answers don't count. They are owner events, and every bound below is stated without owner events.
- Per goal: `replans ≤ cap`, `tasks ≤ cap`.
- **Budgets follow the task family.** A split, follow-up or renamed task carries its `origin`, and its runs count against the original task's classes. Going past a cap takes an applied decision or an owner answer that names the cap; a delegation rule lifts a cap only if it names budgets.
- The shell's own attempts follow the same rule: effect tries, oracle lease re-sends.

**Bound.** With no owner event, runs per task ≤ (fault + infra + handoff + review) × (decisions + 1) = (2 + 4 + 3 + 2) × (3 + 1) = **44**. Per goal, ≤ 44 × the task cap. Checked as safety with a ghost counter of runs since the last owner event (§11).

At the infra cap, the recommended move follows the dominant cause. Two OOM ends recommend `retry` with the heavy step through the job runner.

### 3.5 Decision

One object for every judgment, whoever makes it. `open → decided(choice, by)`.

**Subjects have two shapes.**
- **Proposal**, where something needs a yes: a plan, a change under review, proposed subtasks, an owner item the plan didn't list, an unknown gate action, a plan approval, a merge under the `owner` policy.
- **Stuck**, where something can't go on: a budget class at its cap, a dropped dependency, a preflight failure that a task could fix, the owner denied a step, or a fact that contradicts a live object.

**The menu is generated from eight moves.**

| Move | Meaning | Legal when |
|---|---|---|
| `accept` | apply the proposal; for a gate query, allow once | proposal; never for a deny-class action |
| `reject(findings)` | send back; for a gate query, deny with the safe route | proposal; for a change or plan, review budget left |
| `retry(brief)` | a new attempt: same brief, changed brief, or stronger model | stuck; `decisions` left; for a denied step, after the approver's cooldown |
| `add(task)` | add a prerequisite task | task cap not reached; inside scope |
| `replan` | re-plan the goal's unfinished part | `replans` left |
| `wait(until)` | come back at a time | decider is the oracle; until ≤ now + `wait_max` |
| `escalate` | ask the owner | decider is the oracle |
| `drop` | drop the task; dependants get `dropped dependency` | always |

The menu is the moves legal for the shape, intersected with the moves legal in the current state, then filtered by caps, scope, budget and the deny class. Per-subject menus are generated test output, not spec.

**Decider.** The owner, when an option is irreversible, raises the budget past `budget_raise`, widens scope, or the subject is owner-only: a plan approval, a merge under `owner`, a step the owner denied. The oracle otherwise; it is the only decider that isn't the owner. This is the owner's default delegation: the oracle decides what is reversible, within budget and inside an owner goal, and its choice reaches the owner in the next batch marked "decided for you", never as an owner answer. The oracle may also `escalate` a choice it judges high-impact or low-confidence. A delegation rule never lifts a cap unless it names budgets (§3.4). The front agent never decides: it can only ask for a decision, which opens one for the oracle.

**Irreversibility comes from action classes, never from planner text.** These classes are irreversible: deploys, identity steps not declared idempotent, deletes outside a clone, sending or publishing outside the box, secret rotation and force pushes. Planner text can add the label, never remove it.

**Fallback.** On silence, malformed output, an illegal choice, or a lease expired twice:
- a proposal is rejected (at the review cap, escalated);
- a stuck subject is escalated;
- an owner decision stays open.

The fallback never acts.

**Versions.** A decision carries its subject's version. The version covers only the menu's inputs: phase, deps, budget use, scope and the rules version. Samples, ticks, liveness and usage never change it. A choice for a changed subject applies only if it is still in the regenerated menu. Otherwise a new decision opens, and it counts.

**Owner decisions:**
- **They wait for the owner** in a sitting or window. They carry over when unanswered, and are flagged after `carryovers_flag` windows. Plan confirmations are delivered at once (§5.11).
- **`later`** defers the item to the next window at its place, or to a stated time. It revokes a card already sent. An item answered `later` is never auto-taken, but it still counts toward the flag.
- **`you decide`** takes the recommended option. It is refused on an irreversible item, on an item with no recommended option, and when several items are open and none is named.
- **An irreversible option** must be typed out, not given as a letter. It takes effect after `undo_window`, during which another answer or "cancel N" replaces it.
- **Auto-take** applies only to decision kinds on the owner-approved list `rules.auto_take`, which is empty by default. It never applies to irreversible options, owner-only subjects or items answered `later`. It fires only after the item was shown in `default_after` windows, the last one carrying a "last call" line. Windows missed while `away` don't count. An auto-take counts toward `decisions`.

### 3.6 Hold

An overlay on the phases. A hold never changes a phase, so facts that arrive while held are absorbed normally.

- **Scope:** `Nodes(set)` of goals or tasks (a bare stop captures every goal open at that moment), or `AllExcept(set)` (used by drains).
- **End:** `Wall(t)` (owner times, re-armed on clock facts), `UntilReleased` (owner holds), or `UntilItemEnds(item)` with deadline `drain_max` (drains).
- **By:** owner or kernel. **Every kernel hold has a deadline** (S27).
- **Effect.** No run, job or merge starts for a covered object. A covered live run or job is cancelled at once, and the kernel commits the clone's work in progress as the checkpoint. There is no grace period: a stopped run takes no further tool call. Oracle work, owner cards, reviews and comment parses of covered goals go on, since they hold no worker memory. A drain also covers oracle agents and merge checks.
- **Release.** A bare "go" ends owner holds only. "Resume #12" removes #12 from owner holds. A drain ends only by its item, its deadline, or dropping the item. Every receipt lists the holds still in force.

### 3.7 Rules and exceptions

- **Settings** (σ, windows, places, zone, merge policy, plan policy, auto-take list) change on the owner's `change` at once; the receipt shows the old value. **Caps are build constants**, not settings.
- **A rule** is a predicate at a point: a transition guard, the OS, the tool hook, or an output check. It changes only through the owner's exact words. `change` with the owner's raw text opens an owner decision, "apply this exact wording?", with a 7-day backtest ("would have blocked 3"). The owner's yes applies it, and a confirmed rule is enforced at once. There is no shadow mode.
- **The deny class** is a separate type with no exception field. A new deny applies in the kernel at once, and purges matching one-time allows in the same step. It applies at the gate once `ProfileAck` confirms the new version. Until then, a query carrying an older profile version never gets "allow" for anything that matches the new deny.
- **An exception** is `(kind, task, normalized action or step, input digest, expiry, granted by)`. Its kinds are a one-time allow, an arm (Stage C) and a re-issue after a mis-tap. No deny-class action can have one, by type.

## 4. Event alphabet

`Envelope{seq, at, wall, boot, ev}`. `at` is monotonic. Across a reboot it continues from the last logged value, plus the wall-clock gap if positive, logged as `ClockGap`. `wall` is for display and wall deadlines only.

| Source (port) | Facts | Commands and requests |
|---|---|---|
| Clock | `Tick`, `ClockGap{Δ}`, `WallStep{Δ}`, `DayBoundary` | |
| Leader and backends, through the ledger command | | `GoalOwnerSet{goal, agent}`, `PrioritySet{goal, rate, profile, why}`, `MilestoneSet{goal, milestone, outcome, check}`, `MilestoneReached{goal, milestone, evidence}`, `PriorityReviewed{goal, outcome, why}`; `GoalAdded` gains `kind`, `serves` and `owner_rank` |
| Owner, through the front agent or a parsed comment | `Present{place, until}`, `Note{text}`, `OwnerSeen` | `Owner{raw, msg, via, parsed_by, cmd}`, cmd ∈ `Goal`, `Answer{item, value}`, `Hold`, `Release`, `Cancel`, `Priority`, `Change` |
| Oracle | `Decided{req, version, choice, cites}`, `PlanOut{req, version, edits}`, `Parsed{batch, cmds}`, `Malformed{req}`, `OracleDown`, `OracleUp` | |
| Host | `AgentCreated`, `CreateFailed`, `TurnStarted{agent, turn}`, `TurnEnded{agent, turn, outcome, result?}`, `ForeignTurn`, `Snapshot{epoch, agents}`, `HostDown`, `HostUp{epoch}`, `SubscriptionGap`, `Usage{agent, tokens}` | |
| Launcher and probe | `Sample{headroom, load, disk, quota, per run}`, `OomKill{run}`, `ScopeGone{run}`, `ExternalFreeze` | |
| Gate | `ProfileAck{version}` | `GateQuery{q, run, action, profile}` (request) |
| Job runner | `JobStarted`, `JobDone{ok, log}` | |
| Workspace and merge | `BundleChecked{task, head, size, tree}`, `MergeResult{ok, conflict, stale_parent, outside}` | |
| Identity approver | `PreflightResult{item, ok, cause}`, `StepEvent{started, done, refused, denied, revoked}`, `VerifyResult` | |
| Forge | `Comment{id, hash, author, via_app, item, text}`, `CiResult{pr, sha, ok, log}`, `ExternalChange{merged, closed}`, `ForgeAuth{ok}`, `ProjectionAck`, `ProjectionFailed` | |
| Notifier | `NoticeSent{id}`, `NoticeFailed{id, cause}` | |
| Shell | `EffectDone{id}`, `EffectFailed{id, transient}`, `Boot{version}`, `Restored{from_seq}`, `OutOfModel{seq}`, `UnknownFact{raw}` | `Status{query}` (request) |

- **Ownership is checked at the door.** A backend may write task, run and milestone events only for goals it owns, and a task start from anyone else is refused. Only the leader writes values, owners and reviews. A value that breaks the owner's stated order, or a goal with no outcome past its window, is a `check` error and an alarm; the earliest time any alarm can open is a kernel deadline.
- **Turn ids are per session, not global.** A host turn id is a session namespace, random per reopen, plus an integer ordinal. Turn events are deduplicated by the set of (agent, turn id). Within a session they are ordered by the ordinal as an integer. A new namespace is a new session, picked up by snapshot.
- **Agent text is untrusted.** Results, reasons and summaries enter state as quoted, length-capped data, never as commands or observed facts. An over-cap result is a bad result, never truncated and used. The adapter caps bytes and nesting depth before parsing.
- **The owner's raw words ride on every command.** The core checks rule changes and irreversible answers against them.
- **Secrets never enter the log.** Every inbound payload (commands, comments, agent results) is scanned before stamping. A hit is redacted and raises an alarm; a command with a hit is refused, and the reply offers a secret step.
- **Status queries are requests.** They are answered from state and logged, and they change nothing but the reply.
- **Unknown variants** from a newer binary are absorbed as `UnknownFact` plus an alarm.
- **Learned from the bootstrap's log.** The first run needed events this table lacked, and the bootstrap's alphabet adds them: `NoticeFailed`, `RunArchived` (an `ArchiveAgent` effect done), `RunInterrupted` (a run stopped at a permission prompt), `PlanningMiss` (an owner item no plan listed), and `Note` with a closed list of kinds. A new `Note` kind is a change under [EVOLUTION.md](EVOLUTION.md), not free text.

## 5. Step semantics

Each step does three things in order: absorb the event, run the scheduler pass, collect effects.

### 5.1 Absorb

A fact updates the object it names. A fact the current phase didn't expect is still recorded: it ends or advances the object as observed (a PR merged outside ensemble ends the merge stage) and raises an alarm, plus a stuck decision if the object is live. A command is validated against state, then accepted with an echo or refused with a reason.

### 5.2 Scheduler pass

**1. Deadlines.** There are two kinds (S8):
- *cap deadlines* are `now + cap`, monotonic, and shifted by a `ClockGap`, so time asleep isn't run time;
- *wall deadlines* come from an owner command or a setting window, and are re-armed on `WallStep` and `ClockGap`.

| Deadline | Move |
|---|---|
| `stuck` (no turn activity and no CPU) or `overrun` (active time > `overrun` × estimate) | cancel; fault |
| `delivery` | cancel; lost (infra) |
| oracle lease | re-send once, then the fallback |
| `approval_hold` | the hook gets "retry the identical call in 60 s, not counted" |
| owner window end | open cards return (neutral) |
| `drain_max` | the drain ends; its item is re-queued with "drain failed: run X didn't stop" |
| `undo_window` | the irreversible answer takes effect |
| owner hold `Wall(t)` | the hold ends |
| no `Sample` for k × `sample_max_age` | alarm: "admission stopped: no memory reading" |
| every start blocked for `resource_alarm` | alarm naming the predicate |

**2. Holds.** Coverage is recomputed. Newly covered runs and jobs are cancelled.

**3. Readiness.** A task whose deps are done moves to admission.

**4. Admission, one rule.** An attempt starts only if every predicate for its kind holds now. Among ready attempts, goals are served in score order, then oldest first; this replaces the earlier order of rank, then age. A live attempt is stopped when one of its revocation predicates holds.

Every kind needs: the goal open, no covering hold, budget left in the class, and, for runs, merges, deploys and owner cards, the kernel not `unverified`.

| Kind | Start predicates | Revocation |
|---|---|---|
| run | sample younger than `sample_max_age`; headroom − peak(kind) − reserve ≥ `admit_margin`; disk below `disk_stop`; quota above `quota_floor`; owned paths disjoint from every task with a live attempt or an unmerged change; at most one start per sample | headroom below `shed_margin` (victim by Policy, lowest rank); preemption (step 5); token budget exceeded (`Usage`); covered |
| oracle | a slot free in its lane; for agent-backed lanes, the reserve fits | lease |
| job | a typed kind; gate class not deny | covered |
| merge | review passed on this head; bundle checks ok; CI green when the repo has CI; no other merge in flight in the repo; policy `auto`, or the owner's yes | none |
| owner card | owner present at the item's place (a sitting or an `at` window); preflight passed within `preflight_max_age`; no open deny follow-up in its chain; if disruptive, the owner's go and a complete drain | window end; withdrawal |
| deploy | release window open, or the owner's tap; drain complete; preflight passed | none |

*Reserve* is the front agent while its runtime is up, plus the oracle's agents while a request is queued or in flight. *peak(kind)* is the measured peak memory for the task kind, 0.7 GiB until 10 runs of that kind are measured.

**5. Preemption (score order with idle capacity).** Say a ready task can't start only for memory, and some live run has a lower score. Once the ready task has waited `preempt_wait`, the lowest-ranked live run is cancelled (neutral, uncounted).
- For the expedited goal, `preempt_wait` is 0.
- Otherwise the victim must have run `victim_min`, and no run is preempted twice within `victim_gap`.

So lower goals use the capacity the top goal can't use while it waits on the owner, and yield the moment it can run. Because every open goal's score keeps rising while it is neglected, no goal is starved: a goal waiting only on capacity eventually outranks the goals that hold it, unless one is expedited.

**6. Oracle lanes.** There are two lanes, each with its own capacity.
- The **gate lane** serves gate queries and comment parses. It is never held.
- The **main lane** serves decisions, reviews and plans. Policy orders it (default: decisions, then reviews, then plans; each by score, then age).

One request per subject at a time. A request that finds its lane's queue full stays in state, undispatched; it is never refused. Leases run from dispatch.

**7. Owner windows and sittings.**
- **Kernel sittings.** A kernel sitting opens at a configured time only if some item waits, at most `sittings_per_day`.
- **`Present{place, until}`** (the owner's "at") opens a window at once. It sends the items for that place plus phone items. Items that become ready inside the window are sent at once. If nothing is ready, the reply names the next item for that place and its ETA, which comes from the plan.
- **What a window sends.** The leader packs one card from every backend's items, and Policy orders it (default: score order of the goal each item holds up, within the window's minutes). Preflight runs at open and again before each card. Dependent steps go one at a time, independent decisions together, disruptive cards last.
- **End.** A window ends at its budget, at its `until`, or when the owner says "done".
- **Away.** After two missed kernel sittings the owner is `away`: no sitting notices, one evening summary. Any owner event clears `away` and offers a catch-up window with fresh preflights.

**8. Collect.** New effects go into the outbox with fresh ids.

### 5.3 Answers

An answer is accepted for any open owner item, inside a window or not. The first effective answer wins. A different later answer replaces it until its effect starts; after that it is refused with "done at X; to reverse it, start a new goal". This is the commit point (X7). `later`, `you decide`, typed irreversible options and auto-take follow §3.5.

### 5.4 Gate

Stage A has no gate hook: Claude Code's own allow and deny lists answer, and anything else is denied with the safe route and logged. Allowlist candidates appear in the sitting header. Stage B adds:

- **Classifier.** The worker's pre-tool hook asks the classifier (the `Gate` port): allow, deny with a route, or unknown. Known classes are answered without the kernel.
- **Authentication.** The gate maps a query to a run by the caller's identity, never by the body: peer credentials and the peer process's cgroup, or, with a same-uid launcher, a per-run token readable only inside that run's sandbox. Unauthenticated queries are dropped and counted.
- **Unknowns.** An unknown becomes a `GateQuery` request carrying the classifier's profile version. The kernel then:
  1. re-checks the deny class over `state.rules`;
  2. answers allow at once if a one-time allow from the current rules version matches;
  3. otherwise opens a decision on the gate lane and holds the hook until `approval_hold`.

  If the decision is `escalate`, the reply denies with "finish with `needs_owner` naming this exact action". The owner's yes becomes a one-time allow for that task and that normalized action.
- **Budget.** Queries count per (task, normalized action). At the cap the reply is deny with `needs_owner`; it never drops the task.
- **Timeouts.** At boot the shell checks: hook timeout > classifier forward timeout > `approval_hold` + 30 s. Otherwise no worker is admitted. A reply that comes after the hook gave up is not sent: an allow becomes a one-time allow, and the worker was already told to retry the identical call in 60 s.
- **No replay.** Gate replies answer live connections and are not durable effects. On boot, open queries are closed as `abandoned`, uncounted, with no oracle call.

### 5.5 Workers and results

- **The brief is the create prompt**, so it can't sit unread. A worker has no kernel tools. <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow HISTORY_SELFREF -->
- **One structured result per run:** `done{head}`, `needs_owner{query or plan step}`, `needs_job{kind, args}`, `blocked_by{task}` or `subtasks{...}`.
- **Validation:**
  - `done` with an empty diff against the base is a bad result, unless the task kind allows an empty change.
  - `blocked_by` a done task, a task outside the goal, or one that would close a dependency cycle is a bad result.
  - Re-proposing subtasks that were rejected is a bad result.
  - `needs_owner` must name a gate query answered `escalate`, or an owner step listed in the plan. Anything else becomes a proposal, "owner item the plan didn't list". The card shows the normalized action, never the worker's prose. <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow LOCAL_STATE -->
- **Supervision is per goal owner.** The backend that owns a goal supervises its runs: reconcile, prompts, budgets and archiving. A run stays with the backend that started it until it ends, so a change of owner cancels nothing.
- **Liveness** comes from the host's timeline and the run's CPU use, never from what the worker says.
- **Confinement (the `Launcher` port):**
  - read-write on the task's clone only, read-only on the toolchain, network limited to HTTPS and the gate;
  - Stage A runs the worker under the same uid, wrapped by Landlock through landrun;
  - Stage B uses a separate worker user, through a sudo-pinned wrapper that runs `systemd-run --scope` (memory cap, OOM signal, CPU accounting) and then landrun;
  - oracle agents run under the same launcher, with read-only access to the repos in their request.
- **Workspace (the `Workspace` port):**
  - one clone per task, reset to the checkpoint for each attempt and deleted when the task ends;
  - clones live under a size-capped directory on a different filesystem from the log;
  - a clone's target directory is cleaned first, and at most one clone is made per `clone_gap` while a job runs.

### 5.6 Jobs (Stage B)

- **A job spec is typed:** a kind (build, test, eval, deploy) from the repo's declared recipes, plus arguments. Never a free command.
- **Jobs are gated.** The classifier checks a job like a tool call, and the deny class applies.
- **Jobs are confined.** A job runs as the worker user, under the same Landlock profile, in the task's clone, with its own memory cap.
- **Jobs are keyed.** The key is the effect id, and `find(key)` runs before `submit`.
- The task is `active` while its job runs. On `JobDone`, a new run picks up from the checkpoint with the job's log.
- **Merge checks** (tests) go through the job runner too. The kernel itself only fetches, checks paths and fast-forwards.

### 5.7 Merging

- **Bundles, not shared repos.** Inside its sandbox, the worker side writes a git bundle. The kernel checks its size, runs `git bundle verify`, and fetches it into a quarantine repo with hooks, filters and config off. The S5 tree checks run there. Only then do objects enter the kernel's repo.
- **One merge per repo in flight.** `Merge` carries the expected parent and an `Ensemble-Change: <effect id>` trailer for reconcile.
- **Outcomes.** A stale parent re-queues the merge, uncounted. A real conflict sends the change back to `make` and counts as infra.
- **CI.** A red `CiResult` before the merge is a `reject` with the log as findings (review class). A red result after the merge opens a repair.
- **The merge is a critical section.** A cancel logged before `Merge` abandons the change. After it, the reply is "already merged at X", and a revert is offered as a new task.
- **Merge policy per repo:** `auto` (the default: review passed, checks, CI) or `owner`. Deploy repos merge like any other; only the deploy is gated (§5.8).

### 5.8 Owner steps, drains and deploys

- **Every owner task declares:** place, minutes, why it needs the owner, what exactly to do, a verify check, a preflight, whether it is disruptive, and whether it is idempotent or else its recovery.
- **Card flow:** preflight, card in a window, answer or tap, verify.
- **A disruptive step** offers "go". On the owner's go:
  1. preflight;
  2. drain: a kernel hold `AllExcept{item}` that cancels runs, jobs, merge checks and oracle agents, but not the item;
  3. preflight again;
  4. the tap is sent, with `valid_until`.

  The drain ends when the item ends, or at `drain_max`, when the item is re-queued with the cause. With no go, there is no drain.
- **After a restart** the step's verify check decides whether it ran. An `unknown` non-idempotent step runs its declared recovery, never a blind retry.
- **Withdrawal.** Dropping an item with a card already sent emits `Revoke`, and a "don't tap" line. An exhausted `Revoke` raises a loud emergency.
- **A refused tap** means nothing ran. The step is sent again once its preflight passes, uncounted.
- **A denied tap** opens a deny follow-up, which is owner-only and never auto-taken: mis-tap (re-issue after the approver's cooldown), or stop the chain.
- **Deploy (Stage C).** A release gets its own deploy task after its merges. Each deploy repo has a gate: its release window, or the owner's tap. The drain comes first. The host deploys only release tags, so moving the tag is the deploy. Host maintenance that restarts the agent host is itself a scheduled disruptive step, or skips while runs are live. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Arm-ahead (Stage C).** Only if the identity approver can arm natively; the kernel never stores an approval. An arm is an exception (step, exact command, input digest, expiry). It fires only if:
  - the input digest is unchanged;
  - no hold covers it;
  - a fresh preflight passed;
  - it is inside quiet hours or the release window, unless the owner said "as soon as ready".

  Validity runs from when its inputs are ready, capped at 72 h from arming. Any change to its inputs revokes it.

### 5.9 Reconcile

A `Snapshot` is requested on boot, on `HostUp`, after a `SubscriptionGap`, and every `reconcile`.
- An idle agent with a live attempt: the last turn's structured output is fetched by turn id, so no result is lost to a dropped hook.
- A closed agent with a newer host epoch ends `lost`. A closed idle agent with the same epoch is the host's idle cleanup, not a failure.
- A labelled agent with no attempt is archived and raises an alarm. So is a run scope with no live attempt (Stage B).
- A turn the kernel didn't start, on an ensemble agent, is a `ForeignTurn`. On a worker, its text becomes a note on the task and the agent is archived again. On an oracle agent, the request goes to a fresh agent. <!-- polish:allow SESSION_REF,CONVERSATION -->

### 5.10 Forge

- **Projections are not outbox entries.** They are derived from `forge.dirty`, rendered, and written only when the text changed. Writes are coalesced per object and kept within the write budget (≤ 4 a minute, ≤ 200 an hour). They retry with backoff without limit. A GET is skipped when the last ETag still matches.
- **No ticking values.** Times are shown as start times. The board carries a "checked HH:MM" line updated at most every 10 minutes, so a dead kernel shows as stale.
- **Hand edits are overwritten.** The owner's input is comments. Merged and closed PRs are facts.
- **Lookups** list by label through REST, never search. Issue numbers are recorded from keyed creates.
- **Comment intake** covers issue comments, review comments, and the reviews of each open ensemble PR.
  - Requests are conditional, and `since` advances only when new data arrived, so quiet polls cost nothing.
  - Comments are deduplicated on (id, body hash). An edit is parsed again; an edit after the effect started gets a refusal reply. Deleting a comment doesn't retract it.
- **Parsing.** Quoted lines, code blocks and kernel text are stripped first. All new comments from one poll go in one parse request on the gate lane, at most `parse_per_min`.
- **Instructions are actions.** An owner instruction on a PR or plan under review (including inline comments and "request changes") is a `reject(findings)` answer on that review. On a merged PR or a done goal, it starts a fast-lane goal.
- **Reactions:** 👀 noted, 👍 accepted, 🚀 its effect is done, 😕 ambiguous or refused, plus one reply comment.
- **Authorship.** A comment becomes a command only if the owner wrote it and not through ensemble's identity (S23). That needs a GitHub App (Stage B). In Stage A, on a test repo with the owner's existing token, kernel comments carry a hidden marker and are skipped.
- **Escaping.** Agent text is escaped before projection: no mentions, images, raw HTML or kernel markers.
- **Auth failures** count as infra and hold that repo's merges until `ForgeAuth{ok}`.

### 5.11 Chat and phone delivery

- **Receipts.** Each owner message gets one receipt, as the `submit` result, relayed verbatim.
- **Kernel-initiated chat text** (plan ready, sitting items, window replies, alarms that block work) is batched. Outside a window there is at most one batch per `chat_batch`. A batch is appended to the front chat as one timeline item by the plugin, with no front-agent turn, if the host renders and pushes such items (measured before Stage A). Otherwise it is one front-agent turn per batch, whose only instruction is to relay the text. **Never one per event.**
- **Plan confirmations** are delivered as soon as the plan is ready. They answer the owner's own goal message, so they aren't sitting asks. <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow HISTORY_SELFREF -->
- **Phone** (the `Notifier` port):
  - soft for "sitting ready";
  - loud only for a closed set of emergencies: a sent card that couldn't be revoked, a log append that failed, a determinism failure, a host protocol mismatch.

  Each notice has a sequence id, so a retry replaces it and a revoke deletes it. Tapping a notice opens the chat. Other alarms go to the board and the sitting header. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Kernel down.** The tool call fails, and the front agent may send only a fixed line: "ensemble isn't answering; nothing was stopped; retrying". The kernel is a service that restarts in seconds. In safe mode or with a full disk, the shell still accepts a stop: it freezes every run through the launcher (Stage B), and logs `ExternalFreeze` when it can append again.

### 5.12 Recovery, versions and safe mode

- **Restart:** load the snapshot, replay the log through `step`, reconcile unknown outcomes (§6), then run the outbox. There is no other recovery path.
- **Restore from backup:** a new incarnation, logged as `Restored{from_seq}`. Every in-flight attempt and sent card becomes `unknown` and is reconciled.
- **Versions:**
  - a new event or effect variant ships in two phases: release n reads it, and release n+1 writes it;
  - a snapshot is stored at every `Boot{version}`, and each log segment replays under its own version;
  - the adapter and plugin handshake a protocol version at connect. A mismatch is an emergency, and nothing starts until it is fixed.
- **Safe mode.** `unverified` is set by `OutOfModel` (the online `allowed` check, Stage B) or by a determinism mismatch. In safe mode, no new run, merge, owner card or deploy starts, and facts are still absorbed. The owner releases it by answering the alarm item.
- **Disk.** The log sits on a different filesystem from clones and jobs. On ENOSPC the kernel deletes its own reserve file to log the alarm, then enters safe mode.
- **Backup.** `sqlite3_rsync` copies the log every 10 minutes to a second disk, and a nightly copy goes off the box. Append-only triggers guard the log table.

## 6. Effects and the outbox

The effect type is a closed enum. Nothing else can act on the world.

- **Keys.** An effect's idempotency key is a pure function of (incarnation, effect id). It never includes the boot number. Single-kernel exclusion is a file lock.
- **Per-object order.** An effect on object o starts only after every earlier effect on o has an outcome (FIFO per object; T3). So `Revoke` never overtakes `OwnerSend`.
- **Outcomes.** Every effect ends with a typed outcome fact, or `EffectDone` or `EffectFailed`.
- **Retries.** Transient failures retry up to `effect_tries`, then take the escalation in the table. **A safety effect never ends in "alarm only."**
- **Reserved slots.** The outbox keeps slots for `CancelAgent`, `Revoke`, `CommitWip` and scope stops, so a full outbox never blocks them.
- **Projections and reactions** are derived from `forge.dirty`, not outbox entries.

| Effect | Key at the far end | Unknown outcome is reconciled by | Order | On exhausted tries |
|---|---|---|---|---|
| `CreateAgent` | agent id = attempt id | listing agents by label | first for its attempt | attempt ends `lost` |
| `CancelAgent`, `ArchiveAgent` | idempotent | snapshot | after create | Stage B: the launcher stops the scope; Stage A: alarm, memory stays admitted |
| `CommitWip` | idempotent (commit if dirty) | reading the clone's head | before cancel's end | alarm; next attempt starts from the last commit |
| `ChatAppend` | notice id | the plugin lists items by id | FIFO per chat | fall back to a relay turn |
| `OracleRequest` | request id = agent id | listing agents | none | fallback |
| `CloneForTask`, `ResetWorkspace` | target cleaned first | stat of the target | before create | infra end |
| `SubmitJob`, `CancelJob` | job key = effect id | `find(key)` | after `CommitWip` | infra end; cancel escalates to the scope stop |
| `FetchBundle` | read only | re-run | after the run ends | infra end |
| `Merge` | expected parent plus trailer | searching the target branch for the trailer | one per repo | re-queue |
| `Push` | branch name plus head | `ls-remote` | after the merge | infra; merges for the repo wait |
| `RunPreflight` | read only | re-run | before `OwnerSend` | item stays queued |
| `OwnerSend` | item id if the approver deduplicates; otherwise at most once | listing the approver's pending requests; never a blind re-send | after the preflight | item re-queued |
| `Revoke` | item id; notifier sequence id | listing pending | after `OwnerSend` | loud emergency, "don't tap X" |
| `Notify` | sequence id: a retry replaces | none needed | FIFO per topic | dropped and counted |
| `WriteGateProfile` | version | reading the version back (`ProfileAck`) | FIFO | alarm; no allow for new-deny matches meanwhile |
| `StoreSnapshot` | seq | file exists | none | alarm |

Replies to requests (gate replies, status replies, `submit` receipts) answer live connections, so they aren't outbox entries.

## 7. Caps and timers

Caps are build constants. "Model" is the value used in model checking.

| Cap | Default | Model |
|---|---|---|
| budget classes per task per round: fault, infra, handoff, review | 2, 4, 3, 2 | 2, 1, 1, 1 (config A), 1 each elsewhere |
| gate queries per (task, action) | 2 | 1 |
| `decisions` per task, non-owner | 3 | 1-2 |
| `replans` per goal, tasks per goal | 3, 32 | 1, 5 |
| `effect_tries`, oracle lease re-sends | 5, 1 | 1, 1 |
| `carryovers_flag`, `default_after` (windows) | 3, 2 | 1, 1 |
| `sittings_per_day`, `sitting_minutes` | 2, 20 | 1, abstract |
| `chat_batch`, phone alarm notices a day | 10 min, 3 | abstract, 1 |
| `parse_per_min`, forge writes | 4; 4 a minute and 200 an hour | abstracted |
| `stuck`, `overrun` | 20 min, 3 × estimate | concrete orderings |
| `delivery`, `undo_window` | 60 s, 60 s | concrete orderings |
| `approval_hold`, hook timeout floor | 10 min, `approval_hold` + 30 s | concrete orderings |
| oracle leases from dispatch: gate and parse, decision, review, plan | 3, 10, 20, 40 min | concrete orderings |
| `preflight_max_age`, `sample_max_age`, `resource_alarm` | 10 min, 60 s (Stage B: also on a pressure trigger), 30 min | concrete orderings |
| `unsent_max` | 30 min | concrete orderings |
| `drain_max`, `wait_max` | 15 min, 24 h | concrete orderings |
| `preempt_wait`, `victim_min`, `victim_gap` | 3 min (0 for the expedited goal), 15 min, 60 min | Policy |
| `clone_gap` while a job runs | 2 min | abstract |
| `budget_raise` | 1.5 × | 1.5 × |
| peak per task kind, `admit_margin`, `shed_margin` | 0.7 GiB until measured; high − 0.6 GiB; high − 0.2 GiB | buckets |

## 8. Safety invariants

Each is an `always` property over every reachable state, or a transition property checked in `next_state` with a sticky violation flag. They are grouped by the axiom that implies them.

**X1. Log.** State is a fold of `step` over the stamped log.
- **S8.** `now` is the last envelope's `at` and never decreases. Every armed deadline is a cap deadline (`now + cap`, shifted by `ClockGap`) or a wall deadline from an owner command or a setting window.
- **S19.** No fact or request is refused. Only owner commands get `Refused`. Unknown variants are absorbed.
- **S20.** Every outbox entry was produced by a logged step, and none runs before its step is durable. (Shell level: crash-point tests.)

**X2. Graph.**
- **S1.** Every task has an origin: an applied plan edit, an accepted in-scope decision, or a fast-lane goal.
- **S13.** At most one live attempt per task. A live attempt implies an active task.
- **S15.** Terminal phases absorb. A terminal task has every change merged or abandoned.
- **S28.** The dependency graph is acyclic in every state.
- **S29.** At most one goal is expedited. The `serves` and `blocks` relations are acyclic.

**X3. Budget.**
- **S16.** Every budget counter is within its cap. `decisions` never decreases. At a cap, only the fallback moves are enabled.
- **L3** (checked as safety). With no owner event, runs per task stay within the bound in §3.4.

**X4. Admission.** An attempt starts only when every predicate for its kind holds.
- **S2.** An owner card is sent only if its preflight passed within `preflight_max_age` under the current rules version. `OwnerSend` carries `valid_until`, and the approver refuses after it.
- **S3.** A covered object gets no run, job or merge start. A newly covered live run or job is cancelled in the same step.
- **S5.** Tasks with a live attempt or an unmerged change own disjoint paths. A merge needs bundle checks showing changed paths inside the owned set: no symlink leaving it, no gitlink or submodule, no attribute or hook file unless owned, no mode change outside the allowlist.
- **S6.** Every run start meets every run predicate on a sample younger than `sample_max_age`.
- **S12.** After the owner denies a step, nothing in that chain starts until the deny follow-up is answered.
- **S14.** Usage above a run's token budget cancels it in the same step.
- **S17.** A merge needs review passed on its head, checks, CI green when the repo has CI, no other merge in flight in the repo, and the policy (`auto`, or the owner's yes).
- **S22.** A disruptive step is sent only after the owner's go, under a complete drain with no live run, job or merge check.
- **S27.** Every kernel-made hold has a deadline no later than `drain_max` after its creation.

**X5. Decision.**
- **S9.** A decision changes state only if its request is open, its choice is in the regenerated menu, its version matches, and its citations are in the request. Otherwise the fallback applies.
- **S25.** `you decide` never resolves an irreversible item or one with no recommended option. An auto-take happens only for a kind on `rules.auto_take`, never for an irreversible option, an owner-only subject or an item answered `later`, and only after a "last call" window.

**X6. Rules and exceptions.**
- **S4.** A gate allow or one-time allow is only for an action the classifier put in neither class, that matches no deny pattern in `state.rules`, and whose query carries a profile version at least `profile_acked`. Adding a deny pattern removes matching one-time allows in the same step. No decision, exception or setting changes the deny class.
- **S18.** A rule changes only on the owner's yes to a decision that quotes the owner's raw words. A setting changes only on an owner `change`. Caps never change at run time.

**X7. Commit point.**
- **S11.** Each owner item has at most one effective answer. A replacement is accepted only before the effect starts.
- **S21.** A withdrawn owner item gets `Revoke` and no further card.

**X8. Channels.**
- **S7.** Every owner notice is a closed `OwnerNotice` variant. A worker's text reaches the owner only through an owner task or a decision. Kernel sittings are at most `sittings_per_day`. Loud notices carry a cause from the closed emergency set. Chat batches outside a window are at most one per `chat_batch`.
- **S23.** A GitHub comment becomes a command only if the owner wrote it and not through any identity ensemble holds.
- **S26.** No logged payload, projection, notice or oracle request matches the secret scanner.

**Shell-level properties**, checked by fault-injection tests rather than the model: <!-- polish:allow SESSION_REF,CONVERSATION -->
- **T1.** Keys are pure functions of (incarnation, effect id).
- **T2.** Every effect variant has a dedupe key or a reconcile query; running any effect twice from any crash point equals running it once (except `Notify`, which is at least once and replaced by sequence id).
- **T3.** Effects on one object run in FIFO order.
- **T4.** Ids are never reused across incarnations.
- **T5.** An older binary absorbs unknown variants and never runs an unknown effect.
- **T6.** While the kernel is unreachable, no agent is created in ensemble's workspaces.

Retired: v0.7's S24 (no cycle of goal-terminal holds), because priority is no longer a hold. Moved out of the proof: v0.7's S10 (reviews never go to an oracle context that saw the authoring). With a fresh agent per request it holds by construction. A warm agent, if Stage B's measurement picks one, lives inside the oracle adapter, and its clears are tested there.

## 9. Liveness

**The environment is bounded instead of fair.** The model's environment must satisfy: <!-- polish:allow SESSION_REF,CONVERSATION -->
- **E1.** The clock reaches every armed deadline.
- **E2.** Every outbox entry completes or fails within K environment steps.
- **E3.** The host is down for at most D consecutive steps, and a snapshot succeeds while it is up.
- **E4.** At most B consecutive samples fail an admission predicate for resources.

These are stronger than "infinitely often", and are stated as such. They turn most liveness into bounded response, checked as `always`.

**Not assumed:** that the owner ever acts, that any model answers well, that any worker finishes, or that GitHub is ever up.

**Quiescent** task: done, dropped, waiting on an owner item that is on a delivered card or packed into the next scheduled sitting, waiting on a decision whose decider is the owner on the same terms, covered by an owner hold, or waiting on a resource predicate with its alarm open. Kernel holds are never quiescent. An owner item on no card and no scheduled sitting, or on a card whose notice failed, is not quiescent either: it is the kernel's wait, and it raises an alarm after `unsent_max`. In the first run, items never reached a card and the notices failed, so work waited on the owner while the owner had no way to know.

| Id | Property | Under |
|---|---|---|
| L1 | Every task becomes quiescent. | E1-E4 |
| L2 | No livelock: no cycle of steps without owner events keeps a task from quiescence. | E1-E3 |
| L3 | Runs per task without owner events stay within the bound (safety). | none |
| L4 | An owner card is answered, denied, withdrawn or returned at its window's end. | E1, E2 |
| L5 | An oracle request ends in an applied decision or the fallback within its lease plus one re-send, from dispatch. A queued request is visible on the board. | E1, E2 |
| L6 | Owner holds end as declared. Kernel holds end by `drain_max`. | E1 |
| L7 | A created run is working or ended within `delivery`. | E1-E3 |
| L8 | Every goal is terminal, or each of its tasks is quiescent. | E1-E4 |
| L9 | Every outbox entry completes, or takes its escalation. | E2 |
| L10 | With the owner silent for ever, oracle requests per goal per day, chat batches and phone notices per day stay under fixed constants. | E1 |
| L11 | No starvation: every open, unheld goal whose tasks can start gets a run slot within a bound, whatever the other goals do. | E1-E4 |

Every deadline's move either ends an attempt, which strictly uses budget, or ends a hold. That is why L3, L5, L7 and L10 are safety properties, and L1, L2, L8 and L11 need only bounded response plus Stateright's cycle-aware `eventually` as a cross-check (§11).

## 10. What is proven, what is assumed, what is outside

**Proven for the configurations checked** (§11; small-scope evidence, not a proof for every size):
- every move of every object, including holds, budgets, deadlines, menu generation, decision checks, admission over the last sample, preemption, gate replies, exceptions, windows and carryover, drains, merge policy and the outbox's ordering;
- S1-S9, S11-S19, S21-S23 and S25-S29, against every behaviour of the bounded environment (S20 is shell level);
- L1-L11 under E1-E4.

**Assumed by the environment model, and watched online and nightly by the `allowed` check (§11):**
- the host: hooks may be lost, duplicated or reordered; snapshots are true; a restart closes agents; idle cleanup is not a crash; a create key is deduplicated;
- the gate classifier puts each known action in the right class, and Claude Code honours the hook's deny. S4 is proven relative to the classifier for known classes; for unknowns the kernel re-checks the deny class itself;
- the job runner, the identity approver and the meaning of resource samples;
- GitHub reports comment authors and App attribution truthfully;
- a send subscribes the sender to the target's turn ends unless it opts out, so every send from a coordinator opts out;
- the host floor text-matches command strings, so some legal actions are refused. Test runs and heavy jobs go through a sanctioned runner, never through a worker's own shell.

**Models that carry authority, and how they are bounded:**
- **The leader and the comment parser speak for the owner.** The leader is the front agent: the only agent the owner talks to. Their output is owner commands. They are bounded in four ways:
  1. every parsed command is echoed in the same receipt or reaction;
  2. each command carries the owner's raw words and message reference, and the kernel checks through the host that the message exists and was written by the owner (where the host records authorship; measured before Stage A);
  3. rule changes and irreversible answers must quote those raw words;
  4. every answer can be replaced until its effect starts.

  The leader may read the whole record and every agent's status, investigate, steer the work, and ask the oracle to decide. It also decides at its own level: which goals, their values, their owners and, only when necessary, shelving or reordering a goal, each with a recorded reason. These are leader events, not owner answers, and the kernel refuses a value that breaks the owner's stated order. A goal lowered or shelved while it has an open alarm is the one leader decision the owner is told about unasked. The leader's owner commands carry the owner's words; its own decisions never do. Where the host doesn't record who wrote a chat message (in the bootstrap, owner and operator messages reach the leader the same way), bound 2 is unmet: the leader quotes the owner's words verbatim and the receipt echoes the quote. A choice taken for the owner under a delegation rule is the oracle's decision, shown as "decided for you", and is never written as the owner's answer.

  A misparse can still do a reversible wrong thing once.
- **The planner's labels.** Irreversibility comes from action classes. Planner text can only add the label, so a planner mistake can make the owner decide more, never less.
- **Workers and the oracle.** No worker or oracle output can break an invariant or cause an unbounded loop. That is the part the proof covers.

**Outside, tested but never proven:**
- the shell's executors (T1-T6, by fault injection), the adapter and plugin (stateless, by review and kill-mid-call tests), and the classifier (its own corpus);
- OS confinement. An escape is out of scope; audits look for traces of one;
- model quality: whether a plan, review or decision is good, and whether a summary is true;
- recovery by replay. The model proves determinism, which is trivial for a pure function. The real risks are exactly-once effects, outcome-unknown reconcile and version boundaries, and those are shell tests; <!-- polish:allow SESSION_REF,CONVERSATION -->
- "a tap is never refused" is not provable. S2 plus the re-check before each card is. The world can still change between the check and the tap; the approver then refuses, nothing runs, and the item is sent again without counting.

## 11. Checking plan

1. **Model-check the real code.** An unpublished `ensemble-model` crate wraps `core::step`. `World = {core, env, ghost}`. The environment emits every move in §4 within E1-E4:
   - the clock fires any armed deadline (sound for safety, and it covers every ordering of the timers);
   - the owner sends any command from a small typed set, within an owner-move budget, or stays silent;
   - the oracle returns every menu index, a stale version, bad citations, an off-menu choice, malformed output, any plan from a finite plan catalog, or nothing;
   - the host delivers, drops or duplicates hooks, restarts, or answers a snapshot;
   - workers return any result kind, for ever;
   - the OS returns sample buckets, or an OOM kill of any live run;
   - the shell completes or fails any ready outbox entry, in any order the per-object FIFO allows;
   - the gate asks under the current or the previous profile version;
   - GitHub sends owner, non-owner and App-authored comments, and edits.
2. **Three configurations:**
   - **A:** 1 goal × 5 tasks (plan, two work tasks in a chain, verify, one spare), fault cap 2 and the other caps 1. Targets: re-plan, repair, prerequisite, dropped dependency, goal failure, the handoff loop, S12 chains.
   - **B:** 2 goals × 3 tasks, 2 holds, overlapping paths, priority. Targets: holds, preemption, score order and inheritance, one expedite (S29), no starvation (L11), S5, drains, merges in one repo.
   - **C:** 1 goal × 3 tasks, with owner moves and windows rich and scheduling abstract. Targets: S2, S11, S21, S22, S25, carryover, `later`, auto-take, deny follow-ups.
3. **Keep the space finite:**
   - order-preserving id compaction, never renaming by first appearance;
   - time shifted by −now, with timestamps older than the largest cap clamped to one value;
   - `next_id`, seq and boot dropped from the canonical form;
   - live attempts only;
   - the scheduling Policy as an environment choice;
   - transition properties as a sticky violation flag, not a ghost copy of the last event;
   - canonical encoding hashed with blake3, never `std::hash`.
4. **Tooling.**
   - Stateright is pinned to a master commit. Master gained weak and strong fairness, `leads_to` and cycle-aware `eventually` in Dec-2026, so there is no custom cycle pass.
   - That code is weeks old and just fixed a set/map hashing bug. For the first month, a toy model with a hand-checked cycle oracle cross-checks it.
   - DFS for the large safety runs; `spawn_simulation` nightly for depth past the configurations.
   - Runs go through the job queue on a larger machine, never on the agent host. <!-- polish:allow SESSION_REF,CONVERSATION -->
5. **`sometimes` guards** against an environment that is too tight: a work task merges, a hold ends, an oracle choice applies, a window closes, a re-plan applies, a goal fails, a preemption happens, a disruptive step is sent under a drain, an `escalate` reaches the owner.
6. **Trace validation (Stage B).**
   - **Online check.** A pure `allowed(state, event)` predicate over concrete values runs in the shell before each step. On failure the fact is still stepped (S19), then `OutOfModel` is logged and safe mode starts.
   - **Generator agreement.** A test checks that every action the model's generator emits satisfies `allowed`. The converse, that the predicate is no wider than the generator modulo the bucketing, is argued per event kind in a reviewed table. That table is the claim that the proof covers production. <!-- polish:allow SESSION_REF,CONVERSATION -->
   - **Nightly determinism.** Replaying each log segment under its own binary version must reproduce the logged state hashes.
   - **Divergence classes:** environment, core bug, log corruption, version boundary.
   - **When it starts.** The first meaningful run uses real host logs from Stage A. Synthetic logs from fake agents only check the model against itself. <!-- polish:allow SESSION_REF,CONVERSATION -->
7. **Later, optional:** Kani proofs that `step` never panics and keeps S4, S11, S13 and S15 for all states within the caps.

The build fails if a property fails, a `sometimes` is never reached, or a fair lasso is found.

## 12. Ports and the wire protocol

Each port is a contract in the style of a REQUIRED-operations spec:
- the effects it consumes and the facts it must emit;
- a stable key rule, and `lookup(key)`;
- errors mapped to `EffectFailed{transient}`;
- the delivery guarantees the environment model assumes;
- a conformance suite: that port's slice of the Stateright environment, replayed against the real implementation.

| Port | Consumes | Emits | lookup | Stage A implementation |
|---|---|---|---|---|
| `Host` | `CreateAgent`, `CancelAgent`, `ArchiveAgent`, `ChatAppend`, snapshot requests, result fetch | `AgentCreated`, `TurnStarted`/`TurnEnded`, `Snapshot`, `HostUp`/`HostDown`, `SubscriptionGap`, `Usage`, `ForeignTurn` | agent by id or label | Paseo, through the TS adapter |
| `Launcher` | how a worker or oracle process is wrapped; scope stop; freeze | `Sample` per run, `OomKill`, `ScopeGone`, `ExternalFreeze` | scope by run id | landrun under the same uid |
| `Workspace` | `CloneForTask`, `ResetWorkspace`, `CommitWip`, `FetchBundle` | `BundleChecked` | clone by task | git clone per task |
| `Gate` | `WriteGateProfile`; answers known classes locally | `GateQuery` (request), `ProfileAck` | profile version | Claude Code allow and deny lists; unknown is denied |
| `Oracle` | `OracleRequest` (lane, facts, menu, version, lease) | `Decided`, `PlanOut`, `Parsed`, `Malformed`, `OracleDown`/`OracleUp` | request id | a fresh Paseo agent per request |
| `JobRunner` | `SubmitJob`, `CancelJob` | `JobStarted`, `JobDone` | `find(key)` | none (Stage B) |
| `IdentityApprover` | `RunPreflight`, `OwnerSend`, `Revoke` | `PreflightResult`, `StepEvent`, `VerifyResult` | pending by item | none (Stage B). Default for others: a manual step with the same verify check |
| `Notifier` | `Notify`, revoke by sequence id | `NoticeSent`, `NoticeFailed` | sequence id | ntfy (`X-Sequence-ID` replaces; `DELETE` revokes) |
| `Forge` | projections, reactions, pushes | `Comment`, `CiResult`, `ExternalChange`, `ForgeAuth`, projection acks | object by label marker | GitHub with the existing token, on a test repo |

**Not ports:**
- *merging* is a kernel module, because S5, S17 and the critical section bind it to the kernel's own fast-forward;
- *resource probing* is a module, because cgroup v2 is the interface. Workers are Linux-only.

**Kernel ↔ TypeScript: JSON-RPC 2.0 over a Unix socket.**
- The kernel calls `host.create`, `host.send` (used only for the front agent's relay turn), `host.cancel`, `host.archive`, `host.snapshot`, `host.fetchResult` and `chat.append`. Each request carries its key.
- The adapter sends `host.event` notifications carrying facts.
- Both sides open with `hello{protocol, versions}`.
- Types are generated from the Rust enums (JSON Schema to TypeScript), so the closed enums can't drift between languages. The protocol is versioned with the event schema.
- The adapter depends on the host's protocol package where it can, and pins the host's minor version.

**Front tools: rmcp, with caller authentication.**
- The kernel serves `status{query}` and `submit{commands, msg, raw}` over a Unix socket.
- Each front-agent create gets a fresh bearer token in its MCP config.
- `submit` also checks the owner message reference (§10).
- Any other caller gets nothing.

## 13. Chaos tests

Thresholds are pass conditions. Tests that touch the live host use only an owner-approved harness, and no synthetic load.

**Before Stage A, no root (measurements on the live host):**

| Test | Pass |
|---|---|
| Reopen an agent and keep sending | the kernel sees every turn of the new session | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Same create key sent twice; daemon restart with a queued create | one agent, one turn |
| An appended chat item with no turn | recorded: shown on the phone? pushed? |
| A labelled agent left 2 hours beside the other plugins | every turn not started by the harness listed; opt-out labels honoured |
| Front agent's MCP config across a reopen | tools survive, or the plugin re-injects them |
| Host timeline authorship | owner messages distinguishable from messages sent by agents or the CLI |
| A worker under landrun tries to write outside its clone, read another run's directory, connect to the host's port | all three refused |
| Front-agent eval on the real prompt, errors weighted (a dropped deferral, a missed stop, an invented rule are unsafe) | no unsafe miss, or a bigger model |

**Stage A, on a test kernel with fake agents:**

| Test | Pass |
|---|---|
| Kill at every await and IO point of every effect, across the synthetic goal suite | state after restart equals the no-crash state; no non-idempotent effect observed twice (T1-T3) |
| Truncated and corrupted pages, ENOSPC, EIO on append | start succeeds or refuses naming the page; no effect after a failed append |
| A second kernel process | can't take the lock |
| Wall steps of ±1 min to ±1 day; suspends of 10 min to 3 days | no `stuck` or `late` from the clock alone; wall holds fire at their wall time |
| Duplicated, dropped, reordered and delayed host events; repeated reconciles; reopened sessions | same state as clean delivery |
| Adversarial worker: oversized fields, deep nesting, forged ids, no result, two results, `needs_owner` naming an unknown action, `blocked_by` a done task, empty `done` | caps hold; bad results; nothing reaches the owner (S7) |
| A worker that returns `needs_owner` for ever | at most 3 handoffs per round, then a decision; L3 bound holds |
| Oracle faults: silence, a late answer for an old request, a wrong id, an off-menu choice, bad citations twice, the agent lost mid-request | fallback or a new request within bounded calls | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Every fact applied while held, then released | nothing lost (S19) |
| Hold matrix: stop, then priority, then "resume #12", then bare go | the receipt lists the holds left; priority unchanged |
| Comment corpus: edits, deletes, quoted kernel text, a storm of 40 comments | one parse per poll; quotes never parsed; edits re-parsed |
| 14 days with the owner silent, 3 goals | L10 constants hold |
| Restore from backup with collisions planted | new incarnation; no id reused; in-flight work reconciled |

**Stage B adds:**
- a forged gate query from another run;
- a deny rule added while the profile write is pending;
- hook timeout ordering at boot;
- an OOM in a run scope, against a plain kill and a crash;
- a scope orphaned by a client crash;
- a job that `needs_job` loops;
- the uid and confinement of a job;
- an N-1 binary reading a log with a new variant; <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow LOCAL_REF_ID -->
- an `allowed` failure entering safe mode;
- a `Revoke` against a pending approver request;
- an approver send with a lost response.

**Stage C adds:**
- a drain with a hung host;
- a disruptive step with a heavy job running;
- the host's nightly maintenance with live runs;
- an arm whose inputs change after arming.

## 14. Load tests

Fake agents with a fixed memory profile (0.4 GiB at start, growing 0.1 GiB an hour to 0.7), and a mocked GitHub with real limits (5,000 an hour primary; 80 a minute and 500 an hour content-generating; 304s free). They run on a test kernel, never against the live daemon. Heavy runs go through the job queue.

| Id | Test | Pass |
|---|---|---|
| LD1 | A recorded busy day: 5 goals, 27 tasks, 8 owner steps, a memory spike, a stop, a priority, a host restart, a reboot step, the owner away overnight; at a low and a high memory cap; an engaged and a sittings-only owner; oracle service at 1× and 2× | High cap, 1×, engaged: 5 of 5 goals by evening, ≤ 45 owner-minutes outside chat commands, ≤ 3 phone notices. 2×: ≥ 3 of 5 the same day, all by the next evening. Sittings-only: ≥ 4 of 5 the same day. Low cap: the top goal the same day. All: no top-ranked ready task waits > 5 min while a lower-ranked run holds memory (≤ 15 min at the low cap); no stretch of nothing running > 30 min that the board doesn't attribute to a named item or window. |
| LD3 | A task whose step always needs 2 GiB, with and without per-run memory caps | With caps: exactly 2 OOM ends, then a decision; ≤ 30 worker-minutes lost beyond checkpoints. Without: the OOM victim is the lowest-ranked live run in 10 of 10 trials (Stage B). |
| LD4 | 8 h ramp plus a ±1 GiB square wave, plus +2.7 GiB in under 60 s; run as a fast simulation of `step` | no run shed and restarted within the hour; admissions plus sheds < 20 an hour |
| LD5 | 5 plans at once, then 15 reviews and 10 gate queries in 2 h, at 1×, 2× and 3× service time | Gate p90 ≤ 3 min at 1× and ≤ `approval_hold` at 3×; 0 hook expiries at 1×; review p90 ≤ 30 min at 1× and ≤ 90 at 2×; the last plan applied ≤ 60 min after the burst at 1×; no refused fact on overflow |
| LD6 | Gate and kernel latency while a scratch-disk job and 2 clones saturate the disk | classifier p99 < 200 ms; `submit` and `status` p99 < 1 s; log fsync p99 < 250 ms |
| LD7 | 7 task starts on a 28k-file repo in 10 min, then 7 restarts from checkpoints | first clone < 90 s each with a shared dependency store; restarts reuse the clone, < 15 s each; the log's disk never saturated |
| LD8 | GitHub: 8 live goals × 32 tasks for 8 h; a 60-min outage; a full re-sync; an owner hand edit every 10 min | content writes ≤ 200 an hour and ≤ 4 a minute; 0 HTTP 403 or 429; an owner comment parsed within 2 min outside an outage; backlog drained within 30 min; ≤ 5 alarms per outage |
| LD9 | 5 days of synthetic goals, both owner models | sittings ≤ 20 min in 95%; 0 cards with a preflight older than 10 min; 0 plans waiting for an ok the plan policy didn't need |
| LD10 | One year of events (about 2.4 M envelopes) | replay from snapshot < 30 s; backup copy < 5 min; log size per event flat |
| LD12 | 3 deploy-repo merges in sequence, then a deploy (Stage C) | all merged within 3 h of review; nothing deployed before the window or tap |
| LD13 | A disruptive step with a heavy job and 5 live runs (Stage C) | preflight, drain, preflight order; drain ≤ 15 min or the step re-queues; replay after the reboot reaches the same state |
| LD15 | Priority on a goal whose next item is on-site, owner absent 6 h | other goals keep running and yield within 3 min plus a cold start when the top goal can run; comment parse ≤ 2 min |

Cut from v0.7: LD2 (the model check covers it) and LD11 (a multi-day paid run). A soak with real agents needs the owner's explicit approval of its token cost. Until then, Stage A's first real goal and Stage C's busy day stand in for it. <!-- polish:allow SESSION_REF,CONVERSATION -->

## 15. Build stages and lanes

The stages are content sets: what the finished kernel holds, grouped by the host changes each needs. They are not the build order. The order is in [REPLACEMENT.md](REPLACEMENT.md): first capabilities (the job runner and notice delivery), then the separable parts one at a time, then the effect-carrying parts as one unit. Each part is delivered through its own lane set:
1. a frozen contract;
2. the implementation in its own worktree;
3. black-box tests written from the contract alone;
4. a fresh critic;
5. a switch as a measured change ([EVOLUTION.md](EVOLUTION.md)).

The effect-carrying unit (run supervisor, outbox, sittings, admission: parts of A1a, A1b and A2 below) keeps this section's Stateright plan and model configurations, on the real `step`.

### Stage A: overnight walking skeleton

**In:**
- the core crate (types, `step` and invariants for Stage A features), plus Stateright on small configs;
- the shell: SQLite log, outbox, clock, replay;
- the TypeScript adapter: create/send/cancel/observe;
- front agent tools over rmcp with caller authentication;
- commands: goal, hold/stop, priority, release, cancel, answer (including "you decide" and "later"), "?";
- workers as Paseo agents with Claude Code root-free deny settings and per-run Landlock via landrun (unprivileged), each with its own clone and a structured result;
- judgment as a fresh agent per request; <!-- polish:allow SESSION_REF,CONVERSATION -->
- GitHub projection on a test repo with the existing token: goal issue body as the board, a PR per change, comment intake with reactions;
- merge policy `auto` only;
- decisions batched into fixed-time sittings, with an ntfy "sitting ready" notice;
- synthetic load tests with fake agents.

**Out:**
- the separate worker OS user and sudo wrapper;
- identity, secret and manual owner steps;
- root steps, arm-ahead, deploy gating, reboot drain;
- the warm judgment session;
- the state repo view, digest, auto-take list, rules/shadow mode;
- nightly trace validation, the GitHub App, default port implementations;
- job runner integration, CI routing, the second machine.

**Prerequisites:**
- this spec reviewed;
- contracts (enums, port traits, JSON-RPC schema) frozen first;
- Rust builds through the job queue one at a time;
- nothing needs root.

**Done when:** a goal on the test repo goes from chat to a merged PR overnight with real agents; stop, priority, answers and "?" work from chat and from GitHub comments; 0 prompts reach the owner; configs A-C pass at Stage A scope; the Stage A chaos and load tests pass.

**Lanes.** A0 runs first and alone. Then A1a-A6 run in parallel, at most six at once; A1b starts when A1a's `step` skeleton compiles.

| Lane | Delivers | Depends on (interface) |
|---|---|---|
| A0 Contracts | `ensemble-types`: `Event`, `Effect`, `Cmd`, `OwnerNotice`; the port traits from §12; the JSON-RPC schema with generated TS types; the result schema; frozen after review | this spec | <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow HISTORY_SELFREF -->
| A1a Core: work side | `step` for goals, tasks, attempts, budgets, holds, admission, preemption, decisions and the outbox; invariants; model configs A and B at small scope | types only |
| A1b Core: owner side | windows and sittings, answers, carryover, `later`, `you decide`; model config C | types; A1a's state |
| A2 Shell | log, outbox executor with per-object FIFO, clock facts, snapshots, replay, file lock, rmcp front tools with caller tokens | `step`'s signature; port traits; JSON-RPC server side |
| A3 TS adapter and plugin | create, cancel, archive, observe, snapshot, result fetch, chat append; stateless, no retries | JSON-RPC schema; the host's client package |
| A4 Forge | board and plan template rendering from a state snapshot; PR per change; comment polling, parse batching, reactions; write budget | `Forge` trait; a read-only `State` view |
| A5 Worker side | landrun launcher; clone per task, `CommitWip`, bundles, tree checks; root-free deny settings; brief and result prompts | `Launcher` and `Workspace` traits; result schema |
| A6 Judgment, front agent, fakes | plan, review, decide and parse prompts for a fresh agent; front-agent prompt and its eval; fake host and fake agents; the LD1, LD4, LD5 and LD9 harness | `Oracle` trait; JSON-RPC schema (the fakes implement the host side) |

### Stage B: host changes and owner steps

Starts only after the owner approves the exact host-change list (decision 7). <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow LOCAL_WORK_ITEM -->

| Lane | Delivers | Interface |
|---|---|---|
| B0 Host list | the exact root changes, each with its revert; owner approval | none |
| B1 Launcher v2 | worker OS user; root-owned Claude settings; sudo-pinned wrapper → `systemd-run --scope` → landrun; per-run memory caps; OOM priority by rank; host-service `memory.high` at the shed margin; pressure-triggered samples; orphan scope reaper; freeze-all | `Launcher` |
| B2 Gate | classifier behind `Gate`; HTTP hook; caller authentication by peer credentials; gate lane (implementation chosen by measurement: a small model by direct call, or a fresh small agent); profile versions and acks; allowlist candidates | `Gate`, `Oracle` lane |
| B3 Jobs and CI | typed jobs, gated and confined; `find(key)`; merge checks through the job runner; `CiResult` routing; a second machine through the job runner's placement | `JobRunner`, `Forge` |
| B4 Owner steps | identity, secret and manual steps; preflights and verify checks; approver revoke; `at` windows with ETAs | `IdentityApprover`, `Notifier` |
| B5 Records | GitHub App; the state-repo exporter (a timer that reads SQLite and commits Markdown, outside the core); sitting header with σ deltas, quiet events and notes; `sqlite3_rsync` backup; online `allowed` and nightly trace validation; safe mode | `Forge`; read-only log access |
| B6 Judgment and rules | warm-vs-fresh measurement; the unknown-action rate from the recorded tool-call corpus; `change` for settings and rules; the auto-take list | `Oracle`; `Cmd::Change` |

### Stage C: server operations

| Lane | Delivers | Interface |
|---|---|---|
| C1 Drains and root steps | disruptive steps with go, drain, preflight; reboot handling; host maintenance as a scheduled disruptive step | `IdentityApprover`, `Launcher` |
| C2 Deploys | deploy tasks, release windows, tag-pinned host deploys, the tap gate | `JobRunner`, `IdentityApprover` |
| C3 Arm-ahead | only if the approver can arm natively | `IdentityApprover` |
| C4 Real busy day | the LD1 day for real, LD12-LD13; no paid soak without approval | all |

## 16. Deferred, with what brings each back

| Deferred | Brings it back |
|---|---|
| Default port implementations for outside users (a pueue job runner, landrun-only launcher, Claude Code list gate, manual identity steps) | a real outside user asks |
| Owner-changeable caps | the owner asks for one; it would apply from each task's next round | <!-- polish:allow SESSION_REF,CONVERSATION --> <!-- polish:allow HISTORY_SELFREF -->
| Shadow mode for rules | a confirmed rule blocks good work |
| Waivers of blocking checks | a check misfires twice in a month |
| Subgraph re-planning | a whole-goal re-plan throws away live work that mattered, twice |
| A second oracle main lane | review p90 misses LD5 at the measured service time |
| Agents talking to each other; long-lived agents with authority; a workflow engine | never planned |
| A UI beyond chat, phone notices and GitHub; sub-issues per task | the owner asks |
| Kani proofs | after Stage B |
| Cedar for the decider policy | the policy outgrows a screen |
