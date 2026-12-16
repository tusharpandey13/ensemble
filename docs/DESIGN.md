# Ensemble design

**v0.6 for review, 16-Dec-2026.** Comment on any line in the pull request. Nothing gets built until this is approved. Full lifecycles are in [LIFECYCLES.md](LIFECYCLES.md).

## In one page

Ensemble runs AI agents on long, complex work. You talk to it in a chat, you watch the work on GitHub, and you're asked for something only when it's needed.

It rests on five rules:

1. **Code runs the mechanics, models make the judgments.** Scheduling, timers, task states, retries and rule checks are ordinary code. Whenever a situation needs judgment (a task keeps failing, a plan no longer fits, an action needs approval), the kernel sends the facts and a fixed list of possible decisions to a warm, persistent judgment session, then carries out the decision.
2. **One record.** Everything that happens is an event in the kernel's append-only log, stamped by the kernel's clock. Status, the git files and GitHub are all generated from that log. An agent's memory or claims never count. <!-- polish:allow SESSION_REF,CONVERSATION -->
3. **Git is the interface.** A goal becomes an issue, its tasks become sub-issues, and each change becomes a pull request. The same objects are written as files to a git repo, so the work is readable offline. <!-- polish:allow SESSION_REF,CONVERSATION -->
4. **Rules are enforced, not read.** Each rule in the constitution becomes checks at the points where agents act, down to the operating system.
5. **You're asked for as little as possible:** proving it's you, a decision that blocks work, a secret, and, as a last resort, a manual step no automation can do. Each is prepared and checked before it reaches you, and batched into sittings.

```mermaid
flowchart LR
  you([You]) -- chat --> front[Front agent<br/>Paseo chat]
  front -- commands --> kernel
  kernel -- facts with ids --> front
  kernel -- sittings, emergencies --> phone([Your phone])
  subgraph kernel[Kernel: Rust daemon]
    log[(Event log)] --> state[State]
    sched[Scheduler and clock]
    rules[Rule checks]
  end
  kernel -- facts + decision menu --> sup[Judgment session<br/>persistent, cleared by kernel]
  sup -- one decision --> kernel
  kernel -- brief --> workers[Worker agents<br/>own OS user]
  workers -- results via ensemble tools --> kernel
  kernel -- generates --> git[(State repo)]
  kernel -- generates --> gh[GitHub issues and PRs]
  gh -- your comments --> kernel
```

## Failures this design rules out

When long-lived "manager" agents run a system by following rules written in prose, these failures follow. Ensemble removes each one by construction:

| Failure | How ensemble prevents it |
|---|---|
| A bare "stop" freezes a manager agent, and it then ignores later instructions | Stop and pause are kernel commands with a scope and an end (a time, "until resumed", or "until goal X is done"). The kernel echoes back exactly what it paused. |
| A manager agent loses track of rules and state over a long session | The judgment session is persistent for speed, but its memory has no authority. Every request carries all the facts and current rules, the answer must be one choice from a fixed menu, and the kernel clears its context on fixed triggers. |
| An agent reports work as running when nothing is running | Status is computed from the log. The front agent gets facts with ids and must cite them. A claim about progress with no fact behind it is rejected. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent writes a wrong timestamp, and a "delay" that never happened becomes evidence | Only the kernel writes times. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent builds a polling loop on a rate-limited wake service | Timers live in the kernel. Agents have no wake or poll tools. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Agent traffic and permission prompts flood the owner's chat and phone | Workers have no way to message the chat. They run as their own OS user, whose gate never asks: an action that would ask becomes an approval request instead. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent turns vague feedback into a hard rule nobody set | Feedback stays feedback. A rule changes only when you ask for it and confirm its exact wording. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Requests reach the owner mid-execution, one at a time | A plan lists every owner step up front. An unplanned one is a counted planning miss. Steps are batched into sittings. |
| The owner taps "approve", and the step is refused for load, memory or disk | Every owner step passes its preflights before you see it. |
| A request sits for a week with no action | Every waiting state has a time limit. When it's reached, the supervisor decides what happens next. |
| A buggy check with false alarms blocks all work | A new check runs in shadow mode until its false-alarm rate is known. Every blocking check can be waived by the supervisor, and the waiver is logged. |

## A walk-through: running a home-server platform

You run a small home server with agents on it. One morning you write:

> *"Ship the new phone-app build and release the server update with the gate fix. The incident clean-up blocks everything else."*

1. **Goals and priority.** The front agent drafts three goals and shows you one line: *"Incident clean-up first; the app and the server release are paused until it's done. OK?"* You say yes. The kernel opens three issues and pauses the other two goals until the clean-up is done.
2. **The plan lists your part up front.** The clean-up plan names everything it needs from you: one identity tap for a root step, one manual step (plug in the backup disk), and one decision (whether to keep old backups that contain keys). The judgment session clears its context and reviews the plan, then approves it. The kernel runs each step's preflights and puts the steps in your next sitting.
3. **Resources.** A worker needs a large build. It asks the kernel's `job` tool instead of running it itself, so the build waits in the job queue until memory allows. Another worker's session is killed by the memory limit anyway. The kernel classes that as a resource failure, which doesn't count against the task. It retries once memory recovers, from the last checkpoint. Nothing reaches you.
4. **An action needs permission.** A worker wants to restart a service, which isn't on its allowlist. The gate turns this into an approval request. The reviewer checks it is in scope, not destructive, and has a reason, then approves it. The kernel adds a one-time allow for that exact command, and the worker carries on. Another worker tries to delete a path held in a variable. That's on the denylist, so it's refused at once with the safe route. No prompt appears anywhere.
5. **A judgment call.** The release step fails twice: *"switch refuses: disk at 75%"*. The kernel calls the supervisor with the task, its two failed runs and the disk facts. The supervisor chooses *add a prerequisite task: free disk space below 70%*. The kernel checks this fits the goal's scope and budget, then runs it before the retry.
6. **A one-word stop.** You type *"stop"*. The front agent asks: *"Pause all three goals until you say go?"* You answer *"just the release"*. The kernel pauses that goal at a safe point, after committing the worktree and never inside a root step. It replies *"Paused: server release, until you resume."*
7. **Feedback is not a rule.** You write *"the release plan is unreadable"*. The kernel starts a rewrite task with your words in its brief, and no rule changes. If you write *"always keep plans to one page"*, the front agent shows you the exact rule, how it's checked, and what it would have flagged in the past. It becomes a rule only when you confirm.
8. **Status.** You ask *"what's blocked and why?"* The answer is built from facts in the log: *"The release waits on your reboot tap, which is in the 18:00 sitting. Nothing else is blocked."*
9. **The sitting.** At 18:00 your phone shows *"Sitting ready: 3 steps, about 5 minutes."* In chat you get the steps in order, each with what it does and what you should see. The kernel checks each step's result before showing the next.
10. **Done.** The clean-up goal closes, and the other two goals resume on their own. You get one line with the link.

## The parts

| Part | What it is | What it may do | What it may not do |
|---|---|---|---|
| **Kernel** | A Rust daemon | Everything stateful: log, state, scheduling, clock, rule checks, admission, carrying out decisions, generating the git files and GitHub | Make a judgment call itself |
| **Paseo adapter** | A small supervised TypeScript service | Talk to Paseo for the kernel: create, send, cancel, archive, read timelines | Decide anything |
| **Paseo plugin** | TypeScript, as Paseo's plugin SDK requires | Pass Paseo's events to the kernel. Point agents at the kernel's tool server. Veto agents the kernel didn't create. | Decide anything |
| **Front agent** | Your Paseo chat | Talk with you, ask the kernel for facts, send typed commands | Do work, coordinate agents, hold state, or see agent output |
| **Judgment session** | A persistent agent, kept warm, serving three roles from one queue | **Planner:** write a typed plan with every owner step. **Supervisor:** choose one decision from the menu, with reasons. **Reviewer:** check a plan, a change, an approval request or a manual step's justification. | Act, message agents, widen scope, raise budgets beyond a set factor, change rules, or edit what it reviews | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Worker** | An agent, one run per task attempt, as its own OS user | Do one task in its own worktree | Talk to other agents or to you, or write outside its worktree | <!-- polish:allow SESSION_REF,CONVERSATION -->

### Persistent sessions, cleared by the kernel

Starting an agent is slow and begins with a cold cache, so judgment runs in persistent sessions. The front agent is persistent too. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Warm, not stateful.** Each request carries everything needed: the facts from the log, the current rules that apply, and the decision menu. The session's earlier context is never treated as a source of facts. A decision citing a fact that isn't in its request is rejected.
- **The kernel clears context** with the agent's own clear command (or a compaction) on fixed triggers: <!-- polish:allow SESSION_REF,CONVERSATION -->
  - between a plan and the review of that plan, so a review is never anchored on the writing
  - when switching to a different goal
  - after N requests, or when the context passes a size limit
  - after any rejected decision
  
  The process stays warm, and the prompt cache keeps the fixed instructions, so a clear costs almost nothing.
- **Pool size follows memory.** One judgment session by default. A second one opens only when requests queue past a time limit and memory headroom allows it. An idle session closes after a set time and reopens on demand.
- **Workers stay one per task attempt.** Each needs its own OS user, worktree and permission rules at creation, and a task runs for minutes to hours, so start-up time matters less there.
- **Why this doesn't bring back the manager problem.** The old ops desk followed its own memory of a "stop". Here, pauses and priorities are kernel state, sent fresh with every request. The session's memory can't block or start anything.

## Who decides what

Deterministic rules cover the mechanics. Real work also needs judgment, and the kernel gets it from an agent at fixed points: <!-- polish:allow SESSION_REF,CONVERSATION -->

| When | Who decides | Possible decisions |
|---|---|---|
| A task failed twice, is stuck, has waited too long, or its results conflict | Supervisor | retry; retry with a changed brief; use a stronger model; split the task; add a prerequisite; re-plan this part; wait until a time or condition; ask you; cancel |
| A plan is written | Reviewer | approve; send back with reasons (twice at most, then the supervisor) |
| An action isn't on the allow or deny list | Reviewer, within limits the constitution sets | approve once; deny with the safe route; pass to you |
| A worker proposes work beyond its task | Supervisor | accept as a subtask; reject; re-plan |
| An owner step that its plan didn't list (a planning miss) | Supervisor | re-plan; send the step to you; cancel the task |
| A blocking check fails and the worker says it's a false alarm | Supervisor | waive once, logged; uphold |
| Anything that changes a goal, exceeds budget, or is irreversible | You | through a decision step |

The kernel checks every decision before acting on it. No decision can override the deny list. Each one is logged with its reasons and shown on the task's issue. You can override any of them in chat.

## Work objects

| Object | Meaning | On GitHub |
|---|---|---|
| **Goal** | What you want, with done-checks. Checks you didn't state are marked *assumed*. | Issue |
| **Plan** | Typed graph of tasks, with every owner step it needs | Sub-issues and a checklist on the goal |
| **Task** | One unit of work, with a brief | Sub-issue |
| **Run** | One agent session working on one task attempt | Linked from the task | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Change** | A branch and its pull request | Pull request |
| **Owner step** | Identity, decision, secret, or manual step | Comment on the goal |
| **Event** | One recorded fact, stamped by the kernel | — |

Each has a lifecycle with every state and move listed in [LIFECYCLES.md](LIFECYCLES.md). In the Rust kernel, states and events are enums, and every transition is a `match` with no wildcard arm, so a missing case doesn't compile. A test feeds random event sequences and checks that every unfinished state can still reach a finished one.

**The brief, which is what a worker receives:**
- goal and task, in plain words
- what's in and out of scope
- done-checks
- the files it owns
- its allowlist
- time and token budget
- links to inputs
- the checkpoint to resume from, if any
- the shape its result must take

**The result, which is what a worker returns:**
- status
- a summary of three lines at most
- changes made
- proposed subtasks
- what it couldn't do and why
- owner steps it needs

Paseo enforces the result's schema when the agent is created. A result that still doesn't fit is sent back once, then the task fails. <!-- polish:allow SESSION_REF,CONVERSATION -->

## How agents talk

Agents don't message each other. All traffic goes through the kernel:

- **Kernel → agent:** the brief, sent through Paseo with a message id the kernel mints. The run is *working* once Paseo shows a turn started with that id. If that hasn't happened in time, the kernel checks Paseo's queue. A message stuck behind a turn gets promoted. A dead agent is recreated from its checkpoint.
- **Agent → kernel:** only through ensemble's tools, served by the kernel's own tool server: `progress`, `propose_subtasks`, `owner_step`, `job`, `finish`. Each call becomes an event with the kernel's timestamp.
- **Liveness** comes from Paseo, not from agent messages: active turns, tool calls in the timeline, and the process's CPU time. A long build that is silent but busy counts as alive.

## Your chat

The front agent's only job is to talk with you. It holds no state, does no work and never coordinates agents.

**Its tools**
- `status(question)` returns **facts**, each with an id. A fact gives the goal, task, state, since when, blocker and reason. The front agent phrases them, but must cite the fact ids. A check rejects any claim about time or progress that has no fact behind it.
- `submit(command)` sends one typed command: new goal, answer, pause, resume, cancel, feedback, or rule change. The kernel echoes exactly what it understood, and replies "accepted, not started" until work starts. A pause takes a scope and an end: a time, "until resumed", or "until goal X is done". If the scope is unclear, the front agent asks you instead of guessing.

**Changing rules.** You say what you want. The front agent shows the exact rule, how it will be checked, and what it would have caught or falsely flagged on past events. When you confirm, the kernel tests it, records it in git and applies it. The front agent can't propose a rule you didn't ask for. You never see a pull request for this.

**What the kernel sends you:**
- **Sittings and emergencies** go to your phone as a push notice, and into the chat. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Messages from the kernel** go into the chat with a fixed envelope, queued behind your conversation so they never interrupt it. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Done or failed goals** get one line each.

**Keeping agent traffic out.** Paseo has no hook that can drop a message, so ensemble prevents leaks and detects them:
- *Prevention:* workers are background agents with no parent, created without Paseo's messaging and spawning tools. The plugin vetoes any agent the kernel didn't create in ensemble's workspaces, except ones you start yourself.
- *Detection:* every turn the front agent starts is checked against the kernel's sends. Anything else raises an alarm event.

## Permissions and owner steps

### Permissions, until the automatic gate exists

1. **Workers run as their own OS user,** confined to their worktree by the OS (Landlock or the sandbox). They can't write the kernel's log, its state or their own permission rules; the kernel writes those as a service. Paseo's password is stripped from their environment, and the daemon's port and the `paseo` command are denied.
2. **The gate is Claude Code's pre-tool hook.** It answers only allow or deny, never ask. If it can't reach the kernel or its rules, it denies. The tools that ask a person a question are disabled for workers.
3. **Every run gets an allowlist and a denylist** from its task type. On the allowlist, the action runs. On the denylist, it's refused at once with the safe route.
4. **On neither list,** the action becomes an approval request with the exact command, the reason and the task. The task moves to `waiting-approval`, and other work goes on.
5. **The reviewer approves** what the constitution lets it approve, such as non-destructive actions inside the project. Anything else becomes an owner step: root steps as identity, others as decisions.
6. **Approved:** a one-time allow for that exact action, and the worker carries on. **Denied:** the worker gets the reason, and the supervisor decides the next step.
7. **Learning.** Every approval is logged. An action approved the same way three times is proposed as an allowlist entry, and you confirm it in one line. That data becomes the automatic gate.

### Owner steps

Agents can ask you for four things, and nothing else:

| Kind | What it is | How it reaches you |
|---|---|---|
| **Identity** | Approve a pinned privileged step | One tap in the host's existing approval app, which runs the step through its step runner |
| **Decision** | A choice only you can make | Options, a recommended default, what it blocks, and the cost of waiting |
| **Secret** | Hand over a token or key | A hidden-prompt step that stores it where agents can't read it. The kernel keeps only a reference. |
| **Manual step** (last resort) | Something no automation can do, such as plugging in a disk | Must say why no automated route exists (the reviewer checks this), give a prepared one-paste or one-tap action and the expected minutes, and say how the kernel will confirm it happened |

- **Preflights first.** A step reaches you only after its checks (load, memory, disk, locks, time windows) pass, so you're never asked for a tap that will be refused.
- **Sittings.** Steps are batched into sittings at times you set, for example up to two a day. Only a step blocking the critical path with nothing else to do, or a safety emergency, comes outside a sitting.
- **Deny means stop.** If you deny a step, its chain stops, and your next message asks one question: mis-tap or stop?
- **Driving manual steps toward zero.** They're counted and reported. A manual step needed twice opens a goal to automate it.

## Running on Paseo

Ensemble uses [Paseo](https://paseo.sh) to host agents. The kernel stays outside Paseo, so a Paseo restart doesn't take it down.

```mermaid
flowchart LR
  subgraph paseo[Paseo daemon]
    chat[Front agent chat]
    w1[Worker sessions]
    plugin[ensemble plugin]
  end
  kernel[Kernel<br/>Rust, own log,<br/>own tool server]
  adapter[Paseo adapter<br/>TypeScript]
  plugin -- hook events --> kernel
  kernel <--> adapter
  adapter -- create, send, cancel, archive --> paseo
  chat -- tools --> kernel
  w1 -- tools --> kernel
```

- **Three pieces.**
  - The **kernel** is Rust and owns everything stateful.
  - The **adapter** is a small TypeScript service, because Paseo's client library is TypeScript. It talks to the kernel over a local socket.
  - The **plugin** passes hook events to the kernel and points each agent at the kernel's tool server.
- **Tools live in the kernel,** not the plugin. A crashed plugin isn't restarted by Paseo, so the kernel checks the plugin's heartbeat and reloads it when it's down. Agents keep their tools in the meantime.
- **Starting a worker.** The kernel creates a background Paseo agent from its own process, never through another agent, so the worker has no parent. It runs as the worker user. It is tagged with its task and run ids, and has a result schema, permission lists and a mode that never asks.
- **Reconciling.** Paseo's hooks aren't replayed after a gap. After any restart, the kernel lists agents and re-reads their timelines.

## Resources

- **Heavy work goes through the kernel.** Workers run builds, evals and large I/O with the `job` tool, which wraps the host's job queue. The hooks refuse known heavy commands in a worker's shell, with "use job" as the safe route.
- **Admission.** Work starts only when measured memory headroom and load allow it, as read from the system, with one heavy job at a time. On today's host that is one or two extra agents, about 0.4 GB each.
- **Shedding.** When memory runs high, the kernel closes sessions that are only waiting (in `waiting-you`, `blocked` or `review`), which can resume later from their checkpoints. Then it pauses the lowest-priority runs. Every shed is an event.
- **Kills aren't failures.** An out-of-memory kill is a resource failure. It doesn't count against the task and is retried once memory recovers.
- **Budgets.** Each task has a time and token budget. The planner's estimates are checked against the history of similar tasks. Your stress factor σ turns a time budget into a deadline. A run that exceeds its token budget is stopped by the kernel.

## Models

| Role | Model class | Why |
|---|---|---|
| Front agent | Small | A small model matched a mid-size one on mapping real messages to commands (92% vs 88%) |
| Judgment session (planner, supervisor, reviewer) | Strongest | Judgment; one warm session keeps latency low |
| Worker | Mid-size, or the strongest on supervisor escalation | Most of the token spend |

## Merging

- **Every writing worker gets its own git worktree and branch.**
- **Ownership is checked at merge.** The PR's changed paths must lie inside the task's owned files.
- **A merge policy per repo:**
  - `auto`: merge once the reviewer and tests pass
  - `release-window`: hold until a set time
  - `owner-decision`: ask you
- **Deploy and publish repos** use the stricter policies, because merging to their `main` deploys or publishes.

## Enforcing the constitution

The constitution is a file in the state repo. Each article states its rule in plain words and names at least one tier that prevents a breach and one that detects it.

An agent can affect the world through the kernel's decisions, the system underneath it, its tool calls, the text it returns, the quality of its work, effects found later, and privileged steps. Each has a tier: <!-- polish:allow SESSION_REF,CONVERSATION -->

| Tier | Catches | Enforced by | Examples |
|---|---|---|---|
| **1. Kernel** | Decisions and transitions | State machines, scheduler, decision checks | No work without an approved plan. Every pause has a scope and an end. |
| **2. Operating system** | Anything that slips past tool hooks | Worker OS user, Landlock or sandbox, memory limits | A worker can't write outside its worktree, even through a script. |
| **3. Tool hooks** | Each tool call, before it runs | Allow and deny lists for each run | No destructive commands. Heavy work goes through `job`. |
| **4. Output checks** | What an agent returns | Schemas and validators | Results have the required shape. Progress claims cite facts. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **5. Judgment** | What code can't decide | Reviewer and supervisor | Is the change in scope? Is it proportionate? Did the agent act on your plain intent? | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **6. Audit** | Effects found after the fact | Scheduled queries over the log, git and the system | Work that continued while paused, a secret in a commit, drifting estimates |
| **7. You** | The few things only you can authorise | Owner steps | Root steps, secrets, irreversible choices |

- **Nothing is dropped.** A rule code can't check, such as "act on plain intent", goes to tier 5 and is audited in tier 6. It's marked *soft* and reported as such.
- **Waivers.** Every blocking check can be waived by the supervisor or by you. A waiver is logged and counted.
- **Shadow mode.** A new check runs in shadow mode, logging only, until its false-alarm rate is measured. Then it can block.
- **Incidents become tests.** Every audit finding becomes a recorded incident and a test case for future checks.

## Safety

- Workers can't write the kernel's state, their own gate config or another worker's worktree.
- Secrets never appear in briefs, results, events or git. Command lines are redacted before they're logged.
- Anything that comes in from GitHub is untrusted. Only comments from your own account are read, and other people's comments are ignored. <!-- polish:allow SESSION_REF,CONVERSATION -->

## The record

- **The kernel's append-only log is the one truth.**
- **The state repo is generated from it.** Goals, tasks, PRs and owner steps are written there as Markdown files, readable offline and versioned. It's one repo for all goals, because goals often span several project repos. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **GitHub is generated from the same log.** Issues, sub-issues, PR links and status are updated one way.
- **Your comments on GitHub are input.** A comment from your account on any ensemble issue or PR is handled like a chat message about that goal, task or change: a fresh run of the front agent's small model turns it into one typed command (answer, feedback, pause, resume, cancel). The kernel checks for new comments every minute, since the host takes no webhooks, and replies on the same issue with what it understood. Nobody else's comments are read.
- **Nothing is edited by hand,** so there's no two-way sync to reconcile.

## When something fails

| Failure | What happens |
|---|---|
| Agent crashes | Restart from the checkpoint. After two crashes, the supervisor decides. |
| Agent killed for memory | A resource failure: retried after memory recovers, and not counted |
| Brief not picked up | Check Paseo's queue, promote the message, or recreate the agent | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Run stuck (silent, no CPU) | The supervisor decides |
| Action needs permission | Approval request; other work goes on |
| Owner step refused at preflight | Fixed before you see it |
| You deny a step | The chain stops; one "mis-tap or stop?" question |
| Kernel or box restarts | State rebuilt from the log; Paseo reconciled; runs resumed from checkpoints |
| Paseo daemon down | The kernel waits and retries. Its tool server stays up. |
| Plugin crashed | Heartbeat fails; the kernel reloads it |
| GitHub down or token expired | Projection queued and retried; nothing blocks |
| Model quota or rate limit reached | New runs wait; running ones finish |
| Disk nearly full | Admission stops new work. A cleanup task goes in first. |
| Merge conflict | The task goes back to running to rebase |
| Planner or reviewer returns bad output twice | The supervisor decides |
| Log corruption | Start refuses; restore from the state repo's last export |

## Assumptions and test results

A tester agent and its sub-testers checked every assumption that can be tested from inside an agent session (16-Dec). Each failure has already changed this design. <!-- polish:allow SESSION_REF,CONVERSATION -->

| Assumption | Result | What changed |
|---|---|---|
| A plugin can drop chat messages that don't come from the kernel | **Fail.** No hook fires on message send or arrival. | Leaks are prevented and detected, not filtered |
| A worker without Paseo's messaging tools can't reach other agents | **Fail.** Under the same OS user, a worker can read Paseo's credential file and password. | Workers run as their own OS user, with the password stripped from their environment and the daemon's port and the `paseo` command denied |
| A Paseo permission hook can deny prompts | **Fail.** That hook runs after the prompt is already shown. Even in bypass mode, a tool hook that answers "ask" and the ask-the-user tools still reach you. | The gate is Claude Code's pre-tool hook. It answers only allow or deny, and denies if the kernel is unreachable. The ask-the-user tools are disabled for workers. |
| A worker sees only its brief | **Fail.** Other installed plugins add instructions to every agent. | Ensemble's workers are excluded from those plugins, or the brief overrides them (checked in step 0) |
| Four workers fit at once | **Fail at today's memory limits.** Each agent uses about 0.4 GB. | Admission follows measured memory headroom, not a fixed count |
| Workers created by the kernel have no parent | **Partial.** Agents created from inside another agent get a parent label. | The kernel creates workers from its own process, never through an agent | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Delivery receipts | **Partial.** Queued sends return an id and keep order. Receipts with ids the kernel chooses weren't checked. | The adapter uses Paseo's client library directly, which carries the kernel's id |
| The front agent passes kernel text through without changing facts | **Pass,** 16 of 16, including one injected instruction it ignored | — |
| A supervisor given only a state snapshot makes sensible decisions on past incidents | **Pass,** 8 of 8. It refused an unsafe delete only when the deny rule was in its prompt. | The kernel never lets a decision override the deny list |
| Real owner messages map to the right typed command | **Pass with gaps:** 88% (mid-size model) and 92% (small model) on 49 cases, 39 of them real. Both asked for scope on a bare "stop". | Rule changes must quote your words; pause ends must parse; the small model is enough for the front agent |
| Git store out of `main`'s history | **Pass,** on a separate branch. One shared log file conflicts on merge. | The state repo writes one file per object |

Still untested: the permission flow end to end, and delivery receipts with the kernel's own ids. They need a test harness that agent sessions can't run on this host, because the host's guards block writing agent settings and running bypass mode. That harness is step 0.

## Not in v1

- Agents chatting freely with each other
- Long-lived manager agents. The judgment session is persistent, but it holds no authority and gets every fact with each request.
- A home-grown workflow engine; v1 uses an append-only log
- GitHub Discussions; owner steps are issue comments
- The Mac as a second machine for running work
- Any UI beyond chat, phone notices and GitHub

## Build plan

Each step ships with tests before the next one starts.

| Step | Delivers | Done when |
|---|---|---|
| 0 | An owner-approved test harness on the live host, and the remaining spikes | The permission flow and delivery receipts pass end to end; worker OS user with no prompts and no route to Paseo; plugin instructions kept out of workers; queued kernel messages in chat; the kernel can clear a persistent session's context, and how long a clear takes versus starting a new agent; GitHub token scopes; out-of-memory kills distinguishable |
| 1 | Kernel (Rust): log, all lifecycles, scheduler, clock, admission, CLI; and the Paseo adapter and plugin | Synthetic goals run end to end with real agents; every state and event pair is tested; a kill-and-restart replays to the same state |
| 2 | Permissions, owner steps, `job`, shedding | No prompt ever reaches you; a refused tap is impossible; a memory kill is retried, not counted |
| 3 | Judgment session (planner, reviewer, supervisor) with kernel-driven clears | Recorded past incidents get sensible decisions that the kernel checks and carries out |
| 4 | State repo and GitHub projection | Issues and PRs reflect the log, and your comment on an issue becomes a command, and the kernel replies with what it understood |
| 5 | Front agent, sittings, phone notices | You create a goal, change a rule and complete a sitting from your phone. A leak test raises an alarm. |
| 6 | First real coding goal | Done-checks pass with no owner step beyond the plan |
| 7 | Home-server operations | The walk-through runs for real |

## Decided (16-Dec)

1. **The record:** the kernel log is the one truth. The state repo and GitHub are generated from it one way. Your comments on ensemble's issues and PRs are input, as described under "The record".
2. **State repo:** one private repo for all goals.
3. **Decision timeouts:** an unanswered decision carries over to the next sitting. Only the supervisor can take the recommended default, and only for a reversible step.

## Decisions needed from you

1. **Kernel host.** Recommended: Rust kernel plus a TypeScript adapter and plugin, as above.
2. **Step 0 harness.** The remaining tests need host changes: a worker OS user, its gate config, and a test runner outside agent sessions that may write agent settings and use bypass mode on test agents. Before anything is prepared as a step, you get the exact changes to read.
