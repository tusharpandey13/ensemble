# Ensemble design

**v0.7 for review, 16-Dec-2026.** Nothing gets built until this is approved. The formal machine, its properties and its tests are in [MACHINE.md](MACHINE.md).

## In one page

Ensemble runs AI agents on long, complex work for one owner on one small server. You talk to it in a chat, you see the work on a board, and you're asked for something only when nothing else can do it.

1. **One state machine runs everything.** A pure Rust function, `step(state, event) → (state, effects)`, holds all state: goals, tasks, holds, decisions, sittings and limits. Models, Paseo, GitHub, the OS, the clock and you are all sources of events. The machine is model-checked on its real code, and every night the production log is replayed through it.
2. **Code does the mechanics; models make judgments through one interface.** A judgment request (a plan, a review, a decision) goes out with the facts and a menu of legal moves. One decision event comes back. The kernel checks it before acting.
3. **The log is the only truth.** Status, the board, GitHub and a read-only state repo are generated from it. Nothing an agent says counts as a fact. <!-- polish:allow SESSION_REF -->
4. **Effects follow the log.** Every action is logged as intended before it runs, carries an idempotency key, and its result comes back as an event. A crash at any point replays to the same place.
5. **You're asked only to prove identity, decide what blocks work, hand over a secret, or, as a last resort, do a manual step.** Asks are batched into at most two sittings a day of 15-20 minutes, grouped by where you need to be.
6. **Every loop has a counter and a cap.** No retry, re-plan or wait can go on for ever without reaching you.

```mermaid
flowchart LR
  you([You]) -- chat --> front[Front agent<br/>status, submit]
  front --> kernel
  you -- comments --> gh[GitHub: board, goals, PRs]
  gh -- your comments --> kernel
  kernel[Kernel<br/>step + log + outbox] -- generates --> gh
  kernel -- sittings, emergencies --> phone([Phone])
  kernel -- request + menu --> oracle[Judgment<br/>plan, review, decide]
  oracle -- decision --> kernel
  kernel -- brief --> workers[Workers<br/>own OS user]
  workers -- structured result --> kernel
```

## What you see

- **Chat.** One reply for each message you send. "stop" pauses everything at once, then asks if you meant less. The front agent passes the kernel's text through as written.
- **The Now board.** A pinned GitHub issue whose body is edited in place every minute, never a comment. Each goal's issue body has the same section for that goal. "?" in chat returns the same text.
- **Sittings.** At most two a day, opened only if something waits on you, capped at your budget, grouped by place (phone, laptop, on-site). Say "I'm at the laptop now" to get one built on the spot.
- **The digest.** One message a day, or at the start of a sitting:
  - what's done;
  - what's late against σ, and by how much;
  - spend;
  - hidden events (memory kills, auto-approvals, planning misses);
  - allowlist candidates;
  - your open feedback.
- **Phone.** Loud only for safety emergencies. Soft for "sitting ready". Nothing else.

**Mock 1: goal confirmation (one chat reply)**
```
New goal #14: release the server update with the gate fix
Done when: the switch succeeds; the gate test passes; the server boots it (assumed)
Plan: 4 tasks, about 1 h 20 m of agent time (σ 0.85 → 1 h 08 m)
From you: 1 phone tap (reboot, ~3 min) · 0 laptop · 0 decisions
Starts about 6 min after you say ok. #12 and #13 keep running.
Reply: ok · first (hold the others until #14 is done) · show plan
```

**Mock 2: the Now board**
```
NOW · updated 15:40

WAITING ON YOU (next sitting 18:00, ~6 min, phone only)
  1  #14 reboot tap                     phone · 3 min · why you: root step
  2  #12 keep old backups with keys?    decision · recommended: remove keys
RUNNING (2 agents, memory 7.1 of 9 GB)
  #14 T2 build release                  23 m of 34 m (σ)
  #12 T5 sort old commits               8 m of 13 m
HELD
  #13 UI polish   held by you until #14 is done
  #14 T3 switch   waits on T2 and your tap (1)
LATE none · TODAY 3 done, 1 memory kill (retried), 4 auto-approvals
SPEND today 2.1 h agents, 1.4 M tokens, 38% of weekly quota
```

**Mock 3: a sitting (soft phone notice, then one chat message)**
```
Phone: Sitting ready · 3 items · ~7 min · phone only

SITTING 18:00 · budget 15 min · phone only
Choose (answer together, e.g. "1A 2 later"):
  1  #12 Old backups hold the server's keys.
     A) remove the keys from them (recommended, reversible)  B) keep them
     Blocks: T7 backup. Waiting costs nothing until tomorrow.
  2  #15 Local edits to the config repo: keep or overwrite?
     Diff: <link> · recommended: keep · blocks nothing yet
Tap (sent to your approval app after the decisions):
  3  #14 reboot the server · ~3 min · agents stop safely first
     Preflight just now: load 2.1, 5.0 GB free, disk 61%
Not in this sitting: 1 laptop step (~2 min). Say "at laptop" any time.
```

## A busy day

1. **07:30.** You write three goals and say the incident clean-up comes first. One reply: three goals open, the other two held until the clean-up is done. Planning starts at once; it costs only tokens.
2. **07:45.** The clean-up plan lists your part up front: one root tap, one manual step (plug in a backup disk, on-site), one decision. Its review passes. The plan has owner steps, so it waits for your ok; you send "ok" from the bus.
3. **08:30.** A worker needs a 30-minute build. It finishes its run with `needs_job`, and the build goes to the job runner. The worker's memory is freed while the build waits for room. When the build is done, a new run picks up from the checkpoint with the build log.
4. **09:35.** Memory runs high. The kernel stops the lowest-ranked run at a safe point. It restarts when headroom returns past a wider margin, so it doesn't thrash. A task killed by memory twice gets a decision whose recommended option is "send the heavy step through the job runner".
5. **10:10.** A worker wants to restart a service that's on neither list. The gate holds the call while the judgment interface decides "allow once"; the worker carries on. A delete through a variable path is in the deny class, so it's refused at once with the safe route, and no decision can change that.
6. **10:40.** You type "stop". Every goal is held at once; runs commit and stop within two minutes, freeing their memory. The reply asks: "Held everything. Only the release? Reply 'just #12'." You do, and the others resume.
7. **11:30.** You're at home. "I'm on-site for 15 min" builds a sitting with the backup-disk step and the root tap. Each preflight runs again just before its card.
8. **15:40.** Paseo restarts. Runs it closed end as `lost`, which is not counted against their tasks. The kernel reconciles from a snapshot and restarts them from their checkpoints.
9. **18:00.** The sitting opens: two decisions in one message, then the reboot tap. Before sending the tap, the kernel drains: every run checkpoints and stops. After the boot, the step's verify check confirms it ran.
10. **18:30.** The clean-up goal is done, and the held goals resume on their own. You comment "ship it" on the release PR; the kernel reacts 👍 and records the answer. The digest arrives with σ deltas and one feedback item still open.

## How it works

| Part | What it is | What it may not do |
|---|---|---|
| **Kernel** | A Rust daemon: the pure `step` library inside a small shell with the log, the outbox, a serial event loop and the executors | Make a judgment |
| **Paseo adapter** | Small TypeScript process. Turns effects into Paseo calls and Paseo events into facts. | Hold state, retry, decide |
| **Paseo plugin** | TypeScript. Gives the front agent its two tools; asks the kernel before any agent is created in ensemble's workspaces, and refuses if it can't reach it. | Hold state, retry, decide |
| **Front agent** | Your Paseo chat, small model | Do work, see agent output, word facts itself |
| **Judgment** | One interface for planning, reviewing and deciding. Its agents get read-only access to the repos in the request. | Act, widen scope, change rules |
| **Worker** | One Paseo agent per task attempt, under its own OS user, confined to its own clone | Talk to anyone, write outside its clone, ask you anything |

**The one machine.** Goals, tasks, attempts, decisions, holds and rules all live in one global state. There is no separate plan object: the task graph is the plan, and planning is an ordinary task whose output is graph edits. A task is either active, waiting for a reason (dependencies, a slot, you, a job, judgment, a window), done or dropped. Pause, stop and priority are holds laid over that state, not states of their own, so nothing that happens during a pause is lost. [MACHINE.md](MACHINE.md) has the full alphabet, the invariants and the caps.

**Judgment.** Every judgment is a request with the facts, the subject's version and a menu generated from the legal moves. The menu is already filtered by caps, scope and budget, and the deny class never appears in it. The kernel accepts a choice only if it is still legal when it arrives. Silence or bad output gets the menu's safe default, which never acts. Whether the interface is served by a warm agent (cleared and verified before each request) or a fresh agent per request is settled by a step 0 measurement. The machine is the same either way.

**Workers.** Each worker gets its brief as its create prompt, so the brief can't sit unread. A worker has no kernel tools. It returns one structured result: done, `needs_owner`, `needs_job`, `blocked_by`, or proposed subtasks. Runs never wait on a person: a run that needs you ends with a checkpoint commit, and the task waits without holding memory. Liveness comes from Paseo's timeline and the run's CPU use, never from what the worker says. <!-- polish:allow SESSION_REF -->

**Permissions.** Claude Code's own settings, owned by root for the worker user, never prompt and disable the ask-the-user tools. A pre-tool hook asks a gate classifier, which allows or denies known actions without the kernel. Deny beats allow. Anything else goes to judgment while the hook waits; "ask the owner" denies the call with an instruction to finish with `needs_owner`. Your yes becomes a one-time allow for that task and that exact action.

**Your part.** Two shapes:
- **Choose:** a decision with you as decider. It carries options, a recommended one, what it blocks and what waiting costs. Unanswered decisions carry over to the next sitting. A reversible one takes its recommended option after two sittings, with undo. An irreversible one never does, and needs the option typed out.
- **Do and verify:** an identity tap, a secret handover or a manual step. Each declares where it happens, its minutes, why it needs you, and the check that proves it was done. A preflight runs before it is queued and again just before its card. A step that disrupts the server drains all runs first. A withdrawn step is revoked on your phone.

**Records.** The log is a SQLite file written only by the kernel, with a separate backup copy. A private state repo gets one Markdown file per object, committed in batches; it is a read-only view and never a recovery source. GitHub has one issue per goal (its tasks as a checklist in the body), a PR per change, and the Now board. Your comments on these are input: one stateless parse turns each into typed commands, acknowledged with a reaction. The kernel replies with a comment only if a comment is ambiguous or refused. Comments from anyone else, or made with any token ensemble holds, are ignored.

**Merging.** Each run works in its own clone. The kernel fetches from it and runs git with hooks and filters off. Changed paths must stay inside the task's owned paths, with no symlink leaving them and no submodule, attribute or mode change. Merge policy per repo: `auto`, `release-window` (the default for deploy repos) or `owner`.

**Resources.** Admission from measured memory headroom, with room kept for judgment, one start per sample, and a gap between the start and shed margins. Shedding stops the lowest-ranked run at a safe point. Heavy work goes through the job runner. Memory kills and Paseo restarts count in a separate capped counter, not against the task's failures.

## Commands

| You say | Command | What happens |
|---|---|---|
| a new piece of work | `goal` | Planning starts; the confirmation (mock 1) shows your cost. Work starts on ok, or at once when the plan has no owner steps, nothing irreversible and fits its budget. |
| "stop", "pause #12 until 6" | `hold` | Held at once. A bare stop holds everything that is running, until you resume, then asks if you meant less. "Stop now" skips the two-minute grace. |
| "#7 first", "#7 blocks everything" | `priority` | #7 ranks first and holds everything else, including later goals, until #7 ends |
| "go", "resume #12" | `release` | Held work resumes from checkpoints |
| "drop #12" | `cancel` | Runs stop; owner items are withdrawn and revoked |
| "1A", "later", "you decide" | `answer` | Answers any open item, in or out of a sitting. "later" defers it; "you decide" takes the recommended option. |
| "I'm at the laptop for 20 min" | `at` | A sitting now, with the items for that place |
| "why #12?", "who set this limit?", "?" | status | The reason, the source (your words, a rule, or "assumed by the planner") and what it blocks. "?" returns the Now board. |
| "this plan is unreadable" | `feedback` | Logged and shown in the digest. Changes nothing by itself. The reply offers "fix it" (a task) or "make it a rule". |
| "σ = 0.85", "sittings at 9 and 18" | `set` | Applied now, with undo. No ceremony. |
| "always X" | `rule` | The exact wording and where it's checked come back for your confirmation. Deny additions apply at once; other checks start in shadow mode. |

The front agent sends all commands from one message in one `submit`, and returns the kernel's single receipt. Kernel guards back up the small model: a rule needs your quoted words; phrases like "first" or "blocks everything" are checked for a missed `priority`; every open item your message mentions gets a command or an explicit "left open".

## Failures this design rules out

| Failure seen in agent-run systems | Ruled out by | Invariant |
|---|---|---|
| A one-word stop freezes a manager agent, which then ignores later instructions | Holds are kernel state with a scope and an end; no agent holds authority | S3, L6 | <!-- polish:allow SESSION_REF -->
| An agent reports work as running when nothing runs | Status is built from the log and relayed verbatim | S7 | <!-- polish:allow SESSION_REF -->
| Model-written timestamps become evidence | Only the shell stamps time | S8 |
| Agents build polling loops on a wake service | Timers are deadlines in state; agents have no wake tools | S8 |
| Agent traffic and permission prompts flood the owner | Workers can't reach chat; the gate never asks | S7, S4 |
| Vague feedback becomes a rule nobody set | Rules change only on confirmed quoted words | S18 |
| Asks arrive mid-run, one at a time | Plans list owner steps; asks are batched into sittings | S7 |
| An approved tap is refused for load or memory | Preflight again before every card | S2 |
| A paused goal holds the memory the top goal needs | A hold stops runs and frees memory | S3 |
| Retries after memory kills loop all night | Infra retries are counted and capped | S16, L3 |
| Work continues after "X blocks everything" | `priority` holds the rest | S3 |
| A withdrawn root step is still tappable | Withdrawal revokes it | S21 |

## Reuse and ports

Box-specific parts sit behind seven ports, each with a default an outside user can run:

| Port | Default | Purpose |
|---|---|---|
| `Host` | Paseo, with a worker provider that launches under the worker user | create, stop, observe agents |
| `JobRunner` | pueue, or an inline run in a memory-capped unit | heavy jobs, on this host or another |
| `IdentityApprover` | none (falls back to a decision) | root steps, with revoke |
| `Notifier` | ntfy | phone notices |
| `Forge` | GitHub | issues, PRs, comments |
| `MergeBackend` | serial rebase-test-merge | merging |
| `ResourceProbe` | cgroup v2 and `/proc` | memory, load, disk, CPU per run |

Also reused rather than built: SQLite for the log and outbox, Claude Code's own deny settings and hooks, an existing pre-tool gate daemon as the classifier, systemd units for per-run confinement and memory limits, and the official Rust MCP SDK for the front agent's tools. The plugin ships under Paseo's AGPL; the kernel can take a permissive licence because it talks to the plugin only over a socket.

## Not in v1

- Agents talking to each other
- Long-lived agents with authority
- A workflow engine; the log is SQLite
- Agents running on a second machine (heavy jobs may, through the job runner)
- A UI beyond chat, phone notices and GitHub; sub-issues per task
- An A2A server (task phases map onto A2A task states)

## Build plan

Each step ships with its tests before the next starts.

| Step | Delivers | Done when |
|---|---|---|
| 0 | Measurements and an owner-approved test harness. First you get the exact list of host changes; nothing root is prepared before you approve it. | Every step 0 chaos test in MACHINE.md §12 has a result. Measured: warm-clear versus fresh judgment latency and memory, front-agent eval on the real prompt, OOM signatures, the live memory cap, GitHub identity and scopes. |
| 1 | Core crate: types, `step`, invariants, and the Stateright model with the cycle pass | 2 goals × 3 tasks explored with every S property, every `sometimes` reached, no fair cycle |
| 2 | Shell: SQLite log, outbox, clock, replay; adapter and plugin; reconcile | Crash-point, clock, duplicate-event and split-brain tests pass; nightly trace validation runs |
| 3 | Workers: launch, gate, jobs, admission and shedding; owner tasks and sittings | 0 prompts reach you; LD1-LD4 and LD9 pass on fake agents |
| 4 | Judgment interface, with the implementation step 0 chose | Recorded incidents get sensible decisions; oracle fault tests pass; LD5 passes |
| 5 | GitHub: Now board, goal issues, PRs, comment input; state repo; digest | Your comment becomes a command with a reaction; LD8 passes |
| 6 | Front agent, commands, mocks; first real coding goal | Done with no owner item outside the plan, 0 prompts, 0 agent messages in chat |
| 7 | Server operations with root steps | The busy day runs for real |

## Decided

1. One formally verifiable state machine: a pure Rust `step` over one global state, an outbox run by a thin shell, model-checked with Stateright on the real function, and nightly trace validation. Models, you, Paseo, GitHub, the OS and the clock are event sources. The Paseo adapter and plugin are TypeScript, stateless, with no retries.
2. A Paseo chat front agent whose only job is talking with you, with two tools: `status` and `submit`. No hidden intake agent and no worker traffic. Rules change in chat after you confirm the exact wording, never through a PR.
3. The kernel log is the only truth, with its own backup. One private state repo is a read-only view. GitHub is a one-way projection. Your comments on ensemble's issues and PRs are input; other people's are ignored.
4. You're involved only to prove identity, make blocking decisions, hand over secrets and, as a last resort, do manual steps. Up to two sittings a day of 15-20 minutes. Unanswered decisions carry over; a default is taken only for reversible steps. σ stays.
5. Planning, supervising and reviewing sit behind one interface. A warm agent or a fresh one per request is decided by measurement in step 0.
6. Workers are Paseo agents, one per task attempt, isolated by the OS.
7. Step 0 host changes are shown to you as an exact list before any root step is prepared.
8. The repo is public; host-specific details stay in a private appendix.

## Decisions needed

1. **Approve the step 0 host-change list** (worker user, its root-owned settings, the gate profile, the worker launch wrapper, the kernel's service user and data directory, the test harness). *Recommended:* approve it as listed, after reading it.
2. **Arm-ahead for root steps.** Approving a planned root step in the morning sitting and letting it run when its inputs are ready, after a fresh preflight, within 24 hours, revocable. Without it, a goal with two root steps in sequence takes a day or more. *Recommended:* allow it, with each step pinned to its exact command.
3. **Plan approval.** *Recommended:* plans start on their own only when they have no owner steps, nothing irreversible and fit the budget; every other plan waits for your ok.
4. **Memory for agents.** At the lower cap measured so far, one worker fits; at the higher one, three. *Recommended:* the higher cap, with room kept for judgment.
5. **The kernel's GitHub identity.** *Recommended:* a GitHub App, so its writes are marked as its own and never read back as yours. Workers get no GitHub token.
6. **Licence.** *Recommended:* Apache 2.0 for the kernel, AGPL v3 for the Paseo plugin.
