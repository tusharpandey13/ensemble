# Ensemble machine

Companion to [DESIGN.md](DESIGN.md). This file is the whole system as one state machine: its state, its inputs, its outputs, the properties it must keep, how they are checked, and the tests that hold the parts outside the proof to account.

## 1. Shape

```
           +----------------------------- shell (Rust, impure, small) ---------------------------+
 inputs -> | stamp {seq, at, wall, boot} -> append to log (SQLite, fsync) -> core::step(state, ev)  |
           |   -> new state, whose outbox holds the effects -> executors run them -> outcomes are   |
           |      new inputs                                                                       |
           +---------------------------------------------------------------------------------------+
 core: pure library crate. step(State, Envelope) -> (State, Vec<Effect>). No IO, no clock, no randomness.
```

- **One serial loop.** Every input (an owner command, a Paseo observation, a gate query, a resource sample, an effect outcome, a clock tick) becomes one envelope, is logged, then stepped. Handlers never touch state. Synchronous callers (the gate, the front agent's tools) wait for the reply effect their envelope produced.
- **Log before effect.** The envelope is durable before the step runs. Effects live in `state.outbox` and are run only after the step is logged. A crash at any point replays to the same outbox. Each effect carries an idempotency key derived from its id and the kernel's fencing epoch.
- **Ids and time come from state.** Ids come from `state.next_id`. Times come only from envelopes. The core crate bans `std::time`, `std::fs`, `std::net`, `rand` and async runtimes at build time.
- **Facts are always absorbed, commands may be refused.** An event is either a fact (something that happened outside: an agent finished, a PR was merged, the owner tapped) or a command (something someone wants). Every fact changes state or raises an alarm, in every phase. Only commands get `Refused{reason}`. <!-- polish:allow SESSION_REF -->
- **The environment is everything outside the core:** the owner, every language model, Paseo, GitHub, the OS, the job runner, the gate classifier and the clock. The model checker plays all of them adversarially, within the alphabet in section 4. <!-- polish:allow SESSION_REF -->

## 2. Global state and bounds

| Component | Content | Production cap | Model-check cap |
|---|---|---|---|
| `now`, `wall`, `boot`, `next_id`, `epoch` | last envelope's times; id counter; fencing epoch | none | shifted and renamed away |
| `rules` | version; settings (σ, sitting windows, quiet hours, places, notice levels, merge and plan-apply policy per repo); caps (section 7); allow and deny classes; checks | 200 patterns, 50 checks | 2 rule sets plus 1 change |
| `holds` | `{scope, end, grace, created}` | 16 | 2 |
| `goals` | phase, scope (data), rank, done-checks, replans | 8 live | 2 |
| `tasks` | goal, kind, executor, phase, stage, deps, owned paths, counters, budget, active time, late, checkpoint hash, provenance of each constraint | 32 per goal | 3 per goal |
| `attempts` | task, kind (run, oracle, owner, merge, job), phase, started, last alive, tokens, Paseo epoch, last turn id | 1 live per task | 1 per task |
| `decisions` | subject, subject version, facts, menu, decider, deadline, recommended option, reversible, carryovers | 16 open owner items | 2 |
| `allows` | one-time allows `(task, normalized action, expiry)` | 16 | 1 |
| `oracle` | queue by class, in-flight requests | queue 8 | 2 |
| `res` | last sample (headroom, load, disk, quota, per-run CPU), admitted memory | 1 sample | buckets ok, high, critical |
| `sitting` | today's count, active sitting (place, budget, items), owner `at` and `away` flags | 1 active | 1 |
| `paseo` | epoch, up, plugin up, last reconcile | none | epoch 0 to 1 |
| `forge` | comment cursor, dirty objects | none | abstracted |
| `outbox` | `{effect, attempts}` | 64 | 3 |
| `alarms` | ring | 64 | 1 |

The log is the trace, not state, so it grows. Snapshots every N events keep replay bounded.

## 3. Objects and phases

### Goal
`open → done | failed | cancelled`. A goal holds its scope as data: repos, path prefixes, task kinds and a budget ceiling. "Fits the scope" is set inclusion. `done` needs its `verify` task done and no live task. Done-checks that pass while tasks are live raise a decision (drop the rest, or keep going).

### Task
One unit of work. There is no separate plan object: the task graph is the plan.

| Field | Values |
|---|---|
| `kind` | `plan` (output: graph edits), `work` (output: a change), `verify` (runs the done-checks), `owner` (identity, secret or manual) |
| `executor` | `worker` for work, `oracle` for plan, `shell` for verify, `owner` for owner tasks |
| `phase` | `waiting(cond, deadline?)`, `active(attempt)`, `done`, `dropped` |
| `cond` | `deps`, `slot`, `owner`, `job`, `oracle`, `window` |
| `stage` (plan and work) | `make → review → apply`. For work, apply is the merge. For plan, apply adds the edits to the graph. |

- Every goal starts with one `plan` task and ends with one `verify` task.
- A `waiting` with no deadline is allowed only for `owner`, `slot` and `window`. `owner` waits carry over. `slot` waits rely on fairness F4. `window` waits end at the window's start.
- Review sends a change or plan back to `make` with findings, at most `review_rounds` times, then raises a decision.
- Re-planning is a new `plan` task scoped to a subgraph. Its edits must map every live task in that subgraph to keep or drop. A dropped live task has its attempt stopped and its owner items withdrawn.
- A done task never reopens. A later failure opens a repair task that depends on it, and holds its live dependants until a decision.

### Attempt
`live → ended(cause)`. Causes: `ok`, `failed`, `bad-result`, `stuck`, `overrun`, `resource`, `shed`, `lost`, `host`, `held`, `cancelled`, `refused`, `denied`, `unknown`.

| Kind | Started by | Ends on |
|---|---|---|
| `run` | `CreateAgent`, with the brief as the create prompt | a structured result, an error, the stuck window, overrun, an OOM kill, a shed, a Paseo restart, a hold, a cancel |
| `oracle` | `OracleRequest` | a decision event, malformed output, its deadline |
| `owner` | `OwnerSend` (a card in a sitting) | the step's verify check, a deny, a refusal by the step runner, a revoke |
| `merge`, `job` | `Merge`, `SubmitJob` | the outcome fact |

- **Runs never wait on a person.** A run that needs the owner, a heavy job or another task ends with a structured result (`needs_owner`, `needs_job`, `blocked_by`) and a checkpoint commit. The task then waits, holding no memory.
- **Counting.** `failed`, `bad-result`, `stuck`, `overrun` count as failures. `resource`, `shed`, `lost`, `host` count as infra. `held` and `cancelled` count nothing. The second `resource` end of one task raises a decision whose recommended option is "route the heavy step through the job runner".
- **An owner attempt that may have half-run** (a restart while a root step ran) ends `unknown`. The step's verify check runs before anything is asked again.

### Decision <!-- polish:allow WORKLOG_HEADING -->
`open → decided`. One object for every judgment, whoever makes it.

- **The menu is generated** from the subject's legal moves, then filtered by caps, scope, budget and the deny classes. A capped subject's menu is `{ask owner, drop}`.
- **The decider is policy:** the owner when any option is irreversible, raises a budget past `budget_raise`, widens scope, or the subject is owner-only (identity, secrets, plan approval under the `owner` policy, merges under `owner`, a deny follow-up). The oracle otherwise.
- **Every decision carries its subject's version.** A choice for a changed subject is applied only if it is still in the regenerated menu. Otherwise the decision is asked again, which counts.
- **Owner decisions** wait for a sitting, carry over when unanswered, and are flagged after `carryovers_flag` sittings. A reversible one with a recommended option takes that option after `default_after` sittings and says so in the digest, with undo. An irreversible one is never defaulted, needs the option typed out (not a number), and takes effect after `undo_window`.

| Subject | Menu |
|---|---|
| A task out of attempts | retry (same, changed brief, stronger model); add a prerequisite; re-plan this part; wait until a time; ask owner; drop |
| A gate query (action in neither class) | allow once; deny with route; ask owner |
| Proposed subtasks in a result | accept (within scope and budget); reject; re-plan |
| An owner item the plan didn't list | add it (counted as a planning miss); re-plan; drop the task |
| A plan or change review | approve; send back with findings |
| Plan apply or merge under the `owner` policy | yes; no |
| The owner denied a step | it was a mis-tap (re-issue after the runner's cooldown); stop the chain |
| A blocking check failed and the worker claims a false alarm | waive once (only if the rule allows that decider); uphold |
| An ambiguous owner message | the readings, each as a command |

### Hold (pause, stop, priority)
An overlay on top of the phases. A hold never changes a task's phase, so facts that arrive while held are absorbed normally, and nothing needs to be remembered for release.

- `scope`: `Goals(set)` captured when the hold is made (later goals are not covered), or `AllExcept(set)` (covers new goals too; used by priority), or `Task(t)`, or `Drain` (all runs, for host-disruptive steps).
- `end`: `At(time)`, `UntilReleased`, or `UntilTerminal(goal)`, which ends on done, failed or cancelled.
- **Effect on covered objects:** no agent starts, no oracle request for them is dispatched, no job, no merge and no new owner card. A live covered run gets `StopRun` (commit and stop), then `CancelAgent` after `grace`; its attempt ends `held` and the memory is freed. An executing identity step is never interrupted.
- A hold that would form a cycle of `UntilTerminal` ends is refused when submitted.

### Rule
`shadow → enforce → retired`. A rule is `(predicate, point, mode, waivable_by)`. Points: transition guard, OS, tool hook, output check, audit query. `waivable_by` is `owner` or `oracle`. Deny classes are a separate type with no waiver field, so no decision can name them.

## 4. Event alphabet

Every input is `Envelope{seq, at, wall, boot, ev}`. `at` is monotonic within a boot and non-decreasing across boots. `wall` is used only for display and wall-time schedules.

| Source | Facts | Commands |
|---|---|---|
| Clock | `Tick`, `ClockGap{Δ}` (suspend), `WallStep{Δ}` | |
| Owner, via chat or a parsed GitHub comment | `OwnerSeen` | `Goal`, `Answer{item, value}`, `Hold`, `Release`, `Cancel`, `Priority`, `At{place, minutes}`, `Feedback`, `Rule{quoted, rule}`, `RuleConfirm`, `Set{key, value}` |
| Oracle | `Decided{req, version, choice, cites}`, `Malformed{req}`, `OracleDown` | |
| Paseo (adapter, plugin) | `AgentCreated`, `CreateFailed`, `TurnStarted{agent, turn, msg}`, `TurnEnded{agent, turn, outcome, result?}`, `ForeignTurn{agent, turn}`, `Snapshot{epoch, agents}`, `PaseoDown`, `PaseoUp{epoch}`, `PluginDown`, `VetoQuery{q}` | |
| Gate classifier | `GateQuery{q, run, action, class}` | |
| OS and job runner | `Sample{headroom, load, disk, quota, cpu_by_run}`, `OomKill{run}`, `JobStarted`, `JobDone{ok, log_ref}` | |
| Shell executors | `PreflightResult`, `ChecksResult{tests, owned, tree}`, `MergeResult{ok, conflict, outside}`, `VerifyResult`, `StepRunnerEvent{started, done, refused, revoked}`, `EffectFailed{transient}`, `Boot{version}` | |
| GitHub | `Comment{author, via_app, item, text}`, `ExternalChange{merged, closed, edited}`, `ProjectionAck`, `ProjectionFailed` | |

- **Status queries** (`now`, `why x`) are read-only. They are answered from state and logged, and they change nothing.
- **Hooks are hints, snapshots are truth.** Turn events are idempotent and monotone in turn id: anything at or below `last_turn` is ignored. A `Snapshot` is diffed against `attempts` deterministically.
- **Agent text is untrusted.** Results, reasons and summaries enter state as quoted, length-capped data. They never become commands and never count as observed facts. Oracle requests are redacted like the log.
- **Secrets never enter the log.** The shell scans every inbound command before stamping it. A hit is redacted and refused, and the reply offers a secret item instead.

## 5. Step semantics

Each step does three things in order: absorb the event, run the scheduler pass, collect effects.

1. **Absorb.** A fact updates the object it names. A fact the current phase didn't expect is still recorded: it ends or advances the object as observed (a PR merged outside ensemble ends the merge stage) and raises an alarm, plus a decision if the object is live. A command is validated against state. It is accepted with an echo, or refused with a reason.
2. **Scheduler pass**, run on every step:
   - **Deadlines.** Every armed deadline at or before `now` fires its defined move: a live run past `stuck` or `overrun` is cancelled; an oracle request past its lease is re-sent once, then its menu's safe default applies; a hold `At` ends; an undo window closes.
   - **Holds.** Coverage is recomputed. Newly covered runs get `StopRun`.
   - **Readiness.** Tasks whose deps are done move from `waiting(deps)` to `waiting(slot)`.
   - **Admission.** Tasks in `waiting(slot)` start in rank order, with aging, while every predicate holds:
     - the sample is fresher than `sample_max_age`;
     - headroom after the start's cost and the oracle reserve stays above `admit_margin`;
     - disk is below `disk_stop` and quota is above `quota_floor`;
     - no hold covers the task;
     - its owned paths don't overlap any live task's;
     - at most one start, and one new clone, per sample interval.
   - **Shedding.** When headroom falls below `shed_margin`, the lowest-ranked live run is stopped. Its attempt ends `shed`. The gap between the two margins stops shed-and-restart thrash.
   - **Oracle queue.** Dispatch in class order: parse, gate query, decision, review, plan. Within a class, by goal rank and then age. One request per subject at a time. Requests for held goals wait.
   - **Sitting.** A sitting opens at a window, or at once on `At{place}`, only if some owner item is blocked on it. It holds the open owner items for that place, packed by agent-minutes unblocked per owner-minute, within `sitting_minutes`. Preflights run again at open, and again just before each card. Dependent steps go one at a time; independent decisions go together. The sitting ends at its budget or on "done for now". Kernel-opened sittings are capped at `sittings_per_day`. Sittings the owner pulls with `At` don't count. After two missed sittings the owner is `away`: no more sitting notices, one digest a day. Any owner event clears `away` and offers a catch-up sitting with fresh preflights.
3. **Collect.** The new effects go into the outbox with fresh ids.

**Answers.** An answer is accepted for any open owner item, inside a sitting or not. The first effective answer wins. A different later answer replaces it until its effect starts, and is refused with a pointer after. `later` defers the item to a time or the next sitting. `you decide` takes the recommended option; on an irreversible item, the echo starts the undo window.

**Gate.** The worker's pre-tool hook asks the gate classifier. Allow and deny classes are answered there without the kernel. An action in neither class becomes a `GateQuery`. The kernel then answers allow at once if a matching one-time allow exists; otherwise it raises a decision and holds the hook until `approval_hold`. If the decision is "ask owner", the reply denies with "finish with `needs_owner` naming this exact action". The owner's yes becomes a one-time allow for that task and that normalized action. At most `approval_loops` per task.

**Preflight failures.** A failed preflight keeps the item queued and names the cause on the board. If the cause is something a task can fix (disk, load from a job), the item raises a decision whose recommended option adds that task as a prerequisite.

**Merging is a critical section.** A cancel logged before the `Merge` effect abandons the change. After it, the reply is "already merged at sha X" with a revert task offered. A conflict sends the change back to `make` and counts as infra.

**Disruptive owner steps** (a reboot, a daemon restart) are sent only while a `Drain` hold is active and no run is live. Runs ended by the host restart end `host`. After the boot, the step's verify check decides whether it ran.

**Withdrawal.** Dropping a task with an owner card already sent emits `Revoke` and a "don't tap" line. A runner execution seen after that is recorded and raises an alarm.

**Reconcile.** `Snapshot` is requested on boot, on `PaseoUp`, after a subscription gap, and when `now − last_reconcile > reconcile`.
- A run `created` whose message turn shows up becomes `working`.
- A closed agent with a newer Paseo epoch ends `lost`.
- A closed idle agent with the same epoch is the idle cleanup, not a failure.
- An ensemble-labelled agent with no attempt is archived and raises an alarm.
- A turn on an ensemble agent not started by the kernel is `ForeignTurn`. On a worker, it becomes owner input to the task. On an oracle agent, that agent is replaced.

**Forge.** Comments are polled once a minute with conditional requests. The cursor is GitHub's own `updated_at` minus an overlap, deduplicated by comment id. Projection writes are coalesced per object and capped per minute. A hand edit to a projected object is never overwritten; it becomes an `ExternalChange` fact. Auth failures count as infra and hold merges for that repo; the token's expiry raises a secret item a week ahead. Agent text is escaped before projection: no mentions, images, raw HTML or kernel markers.

**Recovery.** Kernel restart = load the snapshot, replay the log through `step`, then run the outbox. An effect whose outcome is unknown is reconciled against outside truth (Paseo agent id, GitHub marker, merge sha, step-runner id) before it is run again. There is no other recovery path.

## 6. Effects and the outbox

The effect type is a closed enum:

- **Agents:** `CreateAgent{run, brief, schema, provider}`, `StopRun`, `CancelAgent`, `ArchiveAgent`, `Snapshot`
- **Gate and oracle:** `GateReply{q, allow, reason}`, `VetoReply{q, allow}`, `OracleRequest{req, class, facts, menu, version, deadline}`, `OracleCancel`
- **Work:** `SubmitJob`, `CancelJob`, `CloneForRun`, `CommitWip`, `RunChecks`, `Merge`, `Push`, `RunVerify`
- **Owner:** `RunPreflight`, `OwnerSend{item}`, `Revoke{item}`, `Notify(OwnerNotice)`
- **Records:** `Project{obj}` (GitHub and the state repo), `React{comment, kind}`, `WriteGateProfile{version}`
- **Shell:** `Sample`, `PollForge`, `ReloadPlugin`, `StoreSnapshot`

`OwnerNotice` is closed too: `SittingReady`, `SittingItems`, `Emergency`, `Digest`, `Receipt`, `StatusReply`, `Alarm`. Nothing else can reach the owner, by type.

**Idempotency per effect:**
- Paseo create: `idempotencyKey` and `agentId` both equal the attempt id.
- GitHub writes: upsert by a hidden marker naming the object.
- Merge: checked against the expected parent sha.
- Step-runner sends: keyed by item id.
- Phone pushes: at least once.

An effect fails transiently up to `effect_retries`, then raises an alarm. The adapter and plugin never retry; the outbox does.

## 7. Caps

| Cap | Default | Model |
|---|---|---|
| `attempt_failures` per round | 2 | 1 |
| `infra` per round | 4 | 1 |
| `review_rounds` per task | 2 | 1 |
| `decisions` per task | 3 | 1 |
| `replans` per goal | 3 | 1 |
| `delivery` sends per run | 2 | 1 |
| `approval_loops` per task | 2 | 1 |
| oracle lease re-sends | 1 | 1 |
| `effect_retries` | 5 | 1 |
| `carryovers_flag`, `default_after` (sittings) | 3, 2 | 1, 1 |
| `sittings_per_day`, `sitting_minutes` | 2, 20 | 1, symbolic |
| `stuck` (silent, no CPU), `overrun` (× deadline) | 20 min, 3 | symbolic |
| `delivery` window, `grace`, `approval_hold` | 60 s, 2 min, 3 min | symbolic |
| `preflight_max_age`, `sample_max_age` | 10 min, 60 s | symbolic |
| `undo_window` | 60 s | symbolic |
| `budget_raise` | 1.5 × | 1.5 × |
| `admit_margin`, `shed_margin`, oracle reserve | high − 0.6 GiB, high − 0.2 GiB, 0.4 GiB | buckets |

A round is the attempts between two decisions. `decisions` never resets, so with no owner input a task makes at most (2 + 4) × (3 + 1) + 2 = 26 runs.

## 8. Safety invariants

Each is an `always` property on every reachable state, or on every step (using a ghost copy of the last event and its effects).

| Id | Invariant |
|---|---|
| S1 | A worker run exists only for a task in an applied plan. |
| S2 | An owner card is sent only if its preflight passed at most `preflight_max_age` ago, under the current rules version. |
| S3 | A covered object gets no start, oracle dispatch, job, merge or owner card. A covered live run is stopped or cancelled within `grace`. An executing identity step is never interrupted. |
| S4 | `GateReply{allow}` and one-time allows are only for actions the classifier put in neither class. No decision, waiver or setting changes a deny class. A deny-class action never has "allow" in a menu. |
| S5 | Live tasks own disjoint paths (checked at admission). A merge happens only after checks show changed paths inside the owned set: no symlink leaving it, no gitlink or submodule, no attribute or hook file unless owned, no mode change outside the allowlist. |
| S6 | Every start meets every admission predicate on a sample fresher than `sample_max_age`. |
| S7 | Every owner notice is an `OwnerNotice` variant. A worker event reaches the owner only through an owner task or a decision. Kernel-opened sittings ≤ `sittings_per_day`. Loud notices are emergencies only. |
| S8 | `now` equals the last envelope's `at`, which never decreases. Every deadline is `now` plus a cap. |
| S9 | A decision changes state only if its request is open, its choice is in the regenerated menu, its version check passes and its citations are in the request. Otherwise the fallback applies. |
| S10 | A review request never goes to an oracle context that saw the authoring. |
| S11 | Each owner item has at most one effective answer. A replacement is accepted only before the effect starts. |
| S12 | After the owner denies a step, no start for that task or its dependants until the deny follow-up is answered. |
| S13 | At most one live attempt per task. A live attempt implies an active task. |
| S14 | Usage above the token budget cancels the run in the same step. |
| S15 | Terminal phases absorb. A terminal task has every change merged or abandoned. |
| S16 | Every counter is ≤ its cap. `decisions` and `review` never decrease. When a cap is reached, only the fallback moves are enabled. |
| S17 | A merge needs: `auto` and review passed; or `window` and now inside the window; or `owner` and the owner's yes. |
| S18 | `rules` change only on `RuleConfirm` quoting a prior owner `Rule` command, or on an owner `Set`. |
| S19 | No fact is ever refused. Only commands get `Refused`. |
| S20 | Every outbox entry was produced by a logged step. No effect runs before its step is durable. (Shell level: checked by crash-point tests.) |
| S21 | A withdrawn owner item gets `Revoke` and no further card. |
| S22 | A disruptive owner step is sent only under an active `Drain` with no live run. |
| S23 | A GitHub comment becomes a command only if its author is the owner and it was not made with any token ensemble holds. |
| S24 | A `Hold` set with `UntilTerminal` ends has no cycle. |

## 9. Liveness

**Fairness assumed:**
- **F1.** `Tick` arrives infinitely often.
- **F2.** Every outbox entry eventually yields an outcome or `EffectFailed`.
- **F3.** Infinitely often Paseo is up and a snapshot succeeds.
- **F4.** Infinitely often a sample shows headroom above `admit_margin`.

**Not assumed:** that the owner ever acts, that any model answers (or answers well), that any worker finishes, or that GitHub is ever up.

| Id | Property | Under |
|---|---|---|
| L1 | Every task reaches `done` or `dropped`, or waits on the owner, or is covered by a hold. | F1-F4 |
| L2 | No livelock: no cycle of steps without owner events keeps a live task away from a quiescent state. | F1-F3 |
| L3 | Bounded attempts: with no owner event, runs per task ≤ the bound in section 7. Checked as safety. | none |
| L4 | An owner card is answered, denied, withdrawn, or returned to the queue at the sitting's end. Queued items are flagged after `carryovers_flag`. | F1, F2 |
| L5 | An oracle request ends in an applied decision or the fallback within its deadline plus one lease. | F1, F2 |
| L6 | A hold ends as declared. `UntilTerminal(g)` ends when `g` is done, failed or cancelled. | F1, F2 |
| L7 | A created run is working or ended within `delivery` × `delivery_sends`. | F1-F3 |
| L8 | Every goal is terminal, waits on the owner, or is covered. | F1-F4 |
| L9 | Every outbox entry completes, or reaches its retry cap and raises an alarm. | F2 |
| L10 | With the owner silent for ever, oracle requests per goal per day and notices per day stay under fixed constants. | F1 |

Every non-owner wait has a deadline whose move strictly decreases the variant (decisions left, attempts left in the round, live tasks). So L3, L5, L7 and L10 are checked as safety, and L1, L2 and L8 need only the cycle pass below.

## 10. What is proven and what is not

**Proven, for the configurations checked** (2 goals × 3 tasks × 2 path sets, caps at model values; small-scope evidence, not a proof for every size):
- every move of every object, including cross-object moves, holds, counters, deadlines, menu generation, decision checks, admission over the last sample, gate replies, one-time allows, sittings and carryovers, merge policy, the outbox and recovery by replay;
- S1-S19, S21-S24 against every behaviour of the environment model;
- L1-L10 under F1-F4.

**Assumed by the environment model, then watched by trace validation:**
- Paseo: hooks may be lost, duplicated or reordered; snapshots are true; a restart closes agents; idle cleanup is not a crash; a message id is deduplicated (until step 0 shows it, the environment model allows a duplicate brief); <!-- polish:allow SESSION_REF -->
- the gate classifier puts each action in the right class, and Claude Code honours the hook's deny;
- the job runner, the step runner and the meaning of resource samples;
- GitHub reports comment authors and app attribution truthfully.

**Outside, tested but never proven:**
- the shell's executors (idempotent by integration tests), the adapter and plugin (stateless by review and by kill-mid-call tests), the gate classifier (its own test corpus);
- OS confinement: the worker user, per-run confinement and memory limits. An escape is out of scope; audit queries look for traces of one;
- model behaviour: the quality of a plan, a review or a decision; the front agent's parse accuracy; whether a summary is true. The proof says only that **no model output can break the invariants or cause an unbounded loop**; <!-- polish:allow SESSION_REF -->
- "a tap is never refused" is not provable. What is proven is S2 plus a re-check before each card. The world can still change between the check and the tap; the step runner then refuses, nothing runs, and the item is re-sent without counting.

## 11. Checking plan

1. **Model check the real code.** A Stateright model wraps `core::step`. `World = {core: State, env: Env}`. `actions()` emits every environment move:
   - the clock jumps only to the next armed deadline;
   - the owner sends any command from a small typed set, or stays silent;
   - the oracle returns every menu item, malformed output, or nothing;
   - Paseo delivers, drops or duplicates hooks, restarts, or answers a snapshot;
   - workers return any result kind;
   - the OS returns sample buckets or an OOM kill of any live run;
   - the shell completes or fails any outbox entry.

   All `S*` properties are `always`. `sometimes` properties guard against an environment that is too tight: some task merges, some hold ends, some decision applies, some sitting closes.
2. **Make the space finite.** Shift every time by `−now`, drop passed deadlines, rename ids by first appearance, sort symmetric goals, bucket memory and tokens. Expect 10⁶ to 10⁸ states. Runs go through the job runner on a larger machine, never on the server.
3. **Liveness.** Stateright's `eventually` misses cycles, so a cycle pass over the explored graph (Tarjan, about 150 lines) flags any strongly connected component with no owner event in which a live task never becomes quiescent.
4. **Trace validation, nightly.** Replay the production log through `step`:
   - the state hash logged every N events must match (determinism);
   - every logged fact must be in `env::actions(world)` at that point (conformance).

   A failure means Paseo, GitHub or the OS did something the environment model forbids. It becomes an incident; the environment model is widened and checked again. <!-- polish:allow SESSION_REF -->
5. **Later, optional.** Kani proofs that `step` never panics and keeps S4, S11, S13 and S15 for all states within the caps.

The build fails if a property fails, a `sometimes` is never reached, or the cycle pass finds a fair cycle.

## 12. Chaos tests

Thresholds are pass conditions. Tests that touch the live server use only the owner-approved harness and no synthetic load.

**Step 0, on the live host (environment facts the design relies on):**

| Test | Pass |
|---|---|
| Worker launched under the worker user through the provider wrapper, with the plugin stopped, then reopened | uid, environment and tools are the same as with the plugin up; no Paseo credential readable |
| Unknown, denied and ask-type actions from a worker | 0 prompts reach any owner surface |
| OOM in a run's memory unit, against a plain kill and a crash | three distinguishable signatures |
| Daemon restart with a queued message carrying a known id | the turn runs once |
| A labelled agent left 2 hours beside the other plugins | every turn not started by the harness is listed; opt-out labels honoured |
| Step runner: revoke a pending step; arm a step for later | both behaviours recorded |
| Pass a preflight, raise load past the runner's limit, tap | the runner refuses and nothing runs; the re-check before the card would have held it |
| Worker writes its clone's git config and hooks | contained to its own clone; the kernel's git ignores them |
| Clear a warm oracle agent | session id changes or context drops to baseline, 20 of 20; time per clear versus a fresh agent |
| Sleep and clock | sleep targets masked; clock steps at recent boots listed |

**Step 1-2, on a test kernel with fake agents:**

| Test | Pass |
|---|---|
| Kill at every await and IO point of every effect, across the synthetic goal suite | state after restart equals no-crash state; no non-idempotent effect observed twice |
| Truncated and corrupted database pages, ENOSPC, EIO on append | start succeeds or refuses with a named page; no effect runs after a failed append |
| Old logs replayed by the new binary; an old binary on a new log | all replay; the old binary goes read-only and raises an alarm |
| A second kernel process | cannot take the lock; a stale-epoch effect is refused by the adapter |
| Wall steps of ±1 min to ±1 day; suspends of 10 min to 3 days | no `stuck` or `late` from the clock alone |
| Duplicated, dropped, reordered and delayed Paseo events; repeated reconciles | same state as clean delivery; failures count distinct turns |
| An adversarial worker: oversized fields, Markdown tricks, forged ids, no result, two results | caps hold; nothing reaches the owner; S7 holds |
| Oracle faults: silence, late answer for an old request, wrong id, off-menu choice, unknown citation twice, agent lost mid-request | fallback or a new request within bounded calls |
| Every fact applied while held, then released | nothing lost (S19) |
| 14 days with the owner silent, 3 goals | L10 constants hold; nothing runs while held |

## 13. Load tests

Fake agents with a fixed memory profile, a mocked GitHub with real rate limits. Heavy runs go through the job runner.

| Id | Test | Pass |
|---|---|---|
| LD1 | A recorded busy day replayed: 5 goals, 27 tasks, 8 owner steps, a memory spike, a priority change, a daemon restart, a reboot step, the owner away overnight, at a low and a high memory cap | No top-ranked task waits more than 5 min while a lower-ranked goal holds memory. High cap: all goals done the same day, ≤ 45 owner-minutes outside chat, ≤ 4 phone notices. Low cap: the top goal done the same day. |
| LD2 | Random hold, priority and admission sequences at 1-3 slots, 10,000 runs | A top-ranked task starts within one shed cycle whenever held or lower-ranked runs hold its memory |
| LD3 | A task whose step always needs more memory than the cap | ≤ 2 kills, then a decision; ≤ 30 wasted worker-minutes; other tasks keep running |
| LD4 | Memory ramp plus a ±1 GiB square wave for 8 h | each run shed and restarted at most once an hour; never above the hard cap |
| LD5 | 5 plans at once, then 30 reviews and 10 gate queries in 2 h, at 1×, 2× and 3× oracle service time | gate-query p90 wait ≤ 5 min at 2×; no oracle call caused by a wait for a slot or the owner |
| LD6 | Gate latency with the disk saturated by a scratch-disk job | gate p99 < 200 ms; no deny caused by slowness |
| LD7 | 7 clones of a 28k-file repo at once | under 90 s each with a shared dependency store; gate p99 unchanged |
| LD8 | GitHub: rate limits, a 60-min outage, a full re-sync, a runaway worker | no 403 or 429; owner comment read within 2 min outside an outage; backlog drained in 30 min |
| LD9 | 5 days of synthetic goals with an owner who keeps to 2 sittings | sittings ≤ 20 min in 95%; no card with a preflight older than 10 min |
| LD10 | One year of events | replay from snapshot under 30 s; state repo commit under 200 ms |
| LD11 | Real agents, reduced: 3 days, 2 workers, the real oracle | no unbounded growth in kernel or oracle memory; LD9 thresholds hold |
