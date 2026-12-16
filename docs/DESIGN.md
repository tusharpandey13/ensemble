# Ensemble design

**v0.4 for review, 16-Dec-2026.** Comment on any line in the pull request. Nothing gets built until this is approved.

## In one page

Ensemble runs AI agents on long, complex work. You talk to it in a chat, you watch the work on GitHub, and you're asked for something only when it's needed.

It rests on five rules:

1. **Code runs the mechanics, models make the judgments.** Scheduling, timers, task states, retries and rule checks are ordinary code. Whenever a situation needs judgment (a task keeps failing, a plan no longer fits, an action needs approval), the kernel calls a fresh agent with the facts and a fixed list of possible decisions. The kernel then carries out the decision.
2. **One record.** Everything that happens is an event in an append-only log, stamped by the kernel's clock. Every status answer is computed from that log. An agent's memory or claims never count as status. <!-- polish:allow SESSION_REF,CONVERSATION -->
3. **Git is the interface.** A goal becomes an issue, its tasks become sub-issues, and each change becomes a pull request. The same objects are tracked as files in git, so the work is readable offline and GitHub is a view of it. <!-- polish:allow SESSION_REF,CONVERSATION -->
4. **Rules are enforced, not read.** Each rule in the constitution is turned into one or more checks that run at the points where agents act.
5. **You're asked for as little as possible:** proving it's you, a decision that blocks work, and, as a last resort, a manual step no automation can do.

```mermaid
flowchart LR
  you([You]) -- chat --> front[Front agent<br/>Paseo chat]
  front -- commands --> kernel
  kernel -- plain-language text --> front
  subgraph kernel[Kernel: Rust daemon]
    log[(Event log)] --> state[State]
    sched[Scheduler and clock]
    rules[Rule checks]
  end
  kernel -- facts + decision menu --> sup[Supervisor<br/>fresh agent per decision]
  sup -- one decision --> kernel
  kernel -- brief --> workers[Worker agents<br/>Paseo]
  workers -- results via ensemble tools --> kernel
  kernel <--> git[(Git files)]
  git <--> gh[GitHub: issues, PRs, discussions]
  you -. read, review, answer .-> gh
```

## Failures this design rules out

When long-lived "manager" agents run a system by following rules written in prose, these failures follow. Ensemble removes each one by construction:

| Failure | How ensemble prevents it |
|---|---|
| A bare "stop" freezes a manager agent, and it then ignores later instructions | Stop and pause are kernel commands with a scope (which work) and an end (until when). The front agent asks you for the scope when it isn't clear. |
| A manager agent loses track of rules and state over a long session | The supervisor is a fresh agent for every decision. It gets the facts from the log and can choose only from a fixed list of decisions. It keeps nothing between calls. |
| An agent reports work as running when nothing is running | Status is computed from the event log. The front agent holds no state; it passes on what the kernel tells it. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent writes a wrong timestamp, and a "delay" that never happened becomes evidence | Only the kernel writes times. Agents never do. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent builds a polling loop on a rate-limited wake service, and its wakes arrive half an hour late | Timers live in the kernel, and agents have no wake or poll tools. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| The chat agent ends up running the system, and agent traffic and permission prompts flood the owner's chat | The front agent only talks with you. Workers are created without any way to message the chat. Actions that need permission go to an approval flow, never to a prompt. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent turns vague feedback into a hard rule nobody set | Feedback stays feedback. A rule changes only when you say so in chat and confirm its exact wording. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Requests reach the owner mid-execution, one at a time | A plan lists everything it needs from you before it starts. Requests are batched into sittings at times you set. |

## A walk-through: running a home-server platform

You run a small home server with agents on it. One morning you write:

> *"Ship the new phone-app build and release the server update with the gate fix. The incident clean-up blocks everything else."*

1. **Goals and priority.** The front agent drafts three goals and shows you one line: *"Incident clean-up first; the app and the server release are paused until it's done. OK?"* You say yes. The kernel opens three issues and pauses the other two goals, with the scope set to those two goals and the end set to "incident clean-up accepted".
2. **The plan lists your part up front.** The planner's plan for the clean-up names everything it needs from you before it starts: one identity tap for a root step, one manual step (plug in the backup disk), and one decision (whether to keep old backups that contain keys). The kernel runs every preflight for those steps and puts them in your next sitting.
3. **Resources.** Two workers want to run builds at once. The kernel lets one start and holds the other until memory is back under its limit. A worker is killed anyway. The watchdog restarts it from its last checkpoint, and nothing reaches you.
4. **An action needs permission.** A worker wants to restart a service, which isn't on its allowlist. The hook stops the action and files an approval request. A reviewer agent checks it (in scope, not destructive, has a reason), and approves it within the limits the constitution gives it. The kernel adds a one-time allow for that exact command and resumes the worker. Another worker tries to delete a path held in a variable. That is on the denylist, so it's refused at once with the safe route.
5. **A judgment call.** The release step fails twice: *"switch refuses: disk at 75%"*. The kernel calls the supervisor with the task, its two failed runs and the disk facts. The supervisor chooses *add a prerequisite task: free disk space below 70%*. The kernel checks that this fits the goal's scope and budget, then runs it before the retry.
6. **A one-word stop.** You type *"stop"*. The front agent asks: *"Stop all three goals until you say go?"* You answer *"just the release"*. The kernel pauses that goal only. Later you say *"go on"*, and it resumes.
7. **Feedback is not a rule.** You write *"the release plan is unreadable"*. The kernel starts a rewrite task with your words in its brief, and no rule changes. If you later write *"always keep plans to one page"*, the front agent shows you the exact rule and how it will be checked. Only after you confirm does it become a rule.
8. **Status.** You ask *"what's blocked and why?"* The answer comes from the log: *"The release waits on your reboot tap, which is in the 18:00 sitting. Nothing else is blocked."*
9. **The sitting.** At 18:00 you get one message with three steps in order, each with what it does and what you should see: the identity tap, plugging in the disk, and the backup decision. The kernel checks each step's result before it shows the next.
10. **Done.** The clean-up goal closes. The other two goals resume on their own, because their pause had ended. You get one line with the link.

## The parts

| Part | What it is | What it may do | What it may not do |
|---|---|---|---|
| **Kernel** | A Rust daemon | Everything stateful: log, state, scheduling, clock, rule checks, starting and stopping agents, GitHub sync, carrying out decisions | Make a judgment call itself |
| **Front agent** | Your Paseo chat | Talk with you, ask the kernel for status, send typed commands | Do work, coordinate agents, hold state, or see agent output |
| **Planner** | An agent, one run per goal or re-plan | Turn a goal into a typed plan, including everything it needs from you | Start work | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Supervisor** | An agent, one fresh run per decision point | Choose one decision from the menu, with reasons | Act, message agents, or go outside the goal's scope and budget | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Worker** | An agent, one run per task attempt | Do one task in its own worktree | Talk to other agents or to you, or act outside its owned files | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Reviewer** | An agent with fresh context | Check a change, or an approval request, against its brief and the rules | Edit the change | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Git store** | Tracked files | Hold events, issues, PRs and discussions as files | — |
| **GitHub bridge** | Part of the kernel | Mirror the git store to GitHub, and read your comments and reviews as input | Decide anything |
| **Paseo plugin** | TypeScript, as Paseo's plugin SDK requires | Pass Paseo's events to the kernel, and give agents their tools | Decide anything |

No agent lives longer than its job. When a run ends, its agent session is closed. <!-- polish:allow SESSION_REF,CONVERSATION -->

## Who decides what

Deterministic rules cover the mechanics. Real-world work also needs judgment, and the kernel gets it from an agent at well-defined points: <!-- polish:allow SESSION_REF,CONVERSATION -->

| When | Who decides | Possible decisions |
|---|---|---|
| A task failed twice, is blocked too long, is late, or its results conflict | Supervisor | retry; retry with a changed brief; use a stronger model; split the task; add a prerequisite task; re-plan this part of the goal; wait until a time or condition; ask you; cancel the task |
| An action isn't on the allow or deny list | Reviewer, within the limits the constitution sets | approve once; deny with the safe route; pass to you |
| A worker proposes work beyond its task | Kernel if it fits the plan's scope and budget, otherwise the supervisor | accept as a subtask; reject; re-plan |
| A goal or a re-plan | Planner | a typed plan, which the kernel checks against the schema and the rules |
| Anything that changes a goal, spends beyond budget, or is irreversible | You | through a decision request |

The kernel checks every decision before acting on it. For example, a supervisor can't raise a budget or widen a goal, and it can't retry a task more than the limit allows. Every decision is logged with its reasons and shown on the task's issue. A supervisor holds nothing between calls, so it can't get stuck on an old instruction the way a long-lived manager does.

## Work objects

| Object | Meaning | On GitHub |
|---|---|---|
| **Goal** | What you want, with done-checks | Issue |
| **Plan** | Typed graph of tasks for a goal, with everything it needs from you | Sub-issues and a checklist on the goal |
| **Task** | One unit of work, with a brief | Sub-issue |
| **Run** | One agent session working on one task | Linked from the task, with its transcript | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Change** | A branch and its pull request | Pull request |
| **Request** | Something only you can give: identity, a decision, or a manual step | Discussion, or a comment on the goal |
| **Event** | One recorded fact, stamped by the kernel | — (in git only) |

### Task states

| State | Meaning | Can move to |
|---|---|---|
| `planned` | In an approved plan; inputs not ready yet | ready, superseded |
| `ready` | Inputs ready, waiting for a slot | running, superseded |
| `running` | An agent is working on it | review, blocked, waiting-you, waiting-approval, failed | <!-- polish:allow SESSION_REF,CONVERSATION -->
| `review` | Checks and reviewer running | accepted, running (checks failed), failed |
| `blocked` | Needs another task first | ready (dependency done), superseded |
| `waiting-you` | A request to you is open | ready (answered), superseded |
| `waiting-approval` | One action is waiting for approval | running (approved or denied; the worker gets the answer) |
| `failed` | Gave up after its retries | the supervisor's decision: ready, superseded, or cancelled |
| `accepted` | Done | ready, only if a later check proves it broke |
| `cancelled` | Stopped for good | — |
| `superseded` | Replaced by a re-plan | — |

Two moves apply to every live state: **pause** (with a scope and an end), which returns the task to the state it left, and **cancel**. "Late" is a flag on the task, not a state.

The clock runs only in `ready`, `running` and `review`. Time spent waiting on you never counts against an agent. <!-- polish:allow SESSION_REF,CONVERSATION -->

**How we know it's complete.** In code, the state machine is a table over every pair of state and event. A pair without a move is an explicit, logged refusal, never a silent no-op. A test walks every pair. Runs have a smaller machine of their own: starting, delivered, working, ended (ok, error or lost).

### The brief, which is what an agent receives <!-- polish:allow SESSION_REF,CONVERSATION -->

- goal and task, in plain words
- what's in and out of scope
- done-checks (tests, files, behaviour)
- files it owns, and may edit only these
- what it may run without asking (its allowlist)
- time and token budget
- links to inputs (issues, files, earlier results)
- the shape its result must take

### The result, which is what an agent returns <!-- polish:allow SESSION_REF,CONVERSATION -->

- status: `done`, `blocked`, or `failed`
- summary, three lines at most
- changes made (branch, commits)
- proposed subtasks, if any
- what it could not do, and why
- requests for you, typed as identity, decision or manual step

The kernel checks the result against its schema. A result that doesn't fit is sent back once, and on a second failure the task fails.

## How agents talk

Agents don't message each other. All traffic goes through the kernel:

- **Kernel → agent:** the brief, sent as the first prompt through Paseo. The kernel records Paseo's message id, then waits for the agent's turn to start. If the turn hasn't started within 60 seconds, the kernel re-sends once, then marks the run stuck. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Agent → kernel:** only through ensemble's tools: `progress`, `propose_subtasks`, `request`, `finish`. Each call becomes an event with the kernel's timestamp.
- **Agent → agent:** never directly. If a worker needs something from another task, it records a dependency or proposes a subtask.

## Your chat

The front agent's only job is to talk with you. It holds no state, does no work and never coordinates agents.

**Its two tools**
- `status(about)` returns a short plain-language answer, built by the kernel from the log with templates. It never returns raw events, briefs or agent output.
- `submit(command)` sends one typed command: new goal, answer to a request, pause, resume, cancel, feedback, or rule change. The kernel checks it and refuses anything malformed. For example, a pause without a scope and an end is refused, and the front agent asks you instead of guessing.

**Changing rules.** You tell the front agent what you want, in your own words. It shows you the exact rule text and how it will be checked, in one or two lines. When you confirm, the kernel tests the new rule against recorded past incidents, records the version in git and applies it. You never see a pull request for this.

**What the kernel sends you.** These arrive in the chat as text the kernel wrote from templates, and the front agent shows them as written: <!-- polish:allow SESSION_REF,CONVERSATION -->
- a sitting (your batched requests)
- a goal done or failed
- a safety emergency

**What can never reach your chat:** worker output, agent-to-agent traffic, permission prompts, briefs and internal events. Workers are created without Paseo's messaging tools, and the plugin drops any message to your chat that doesn't come from the kernel.

## Permissions

The automatic gate doesn't exist yet, so v1 handles permissions with lists plus an approval flow, and the gate grows out of its data:

1. **Every run gets an allowlist and a denylist,** generated from its task type. For example, a code task may read anywhere, write in its worktree and run tests. Every run's denylist includes destructive commands, secrets and paths outside its scope.
2. **On the allowlist:** the action runs. **On the denylist:** the hook refuses it at once and names the safe route.
3. **On neither list:** the hook stops the action and files an approval request with the exact command, the agent's reason and the task. The task moves to `waiting-approval`. The agent never sits on a prompt. <!-- polish:allow SESSION_REF,CONVERSATION -->
4. **Who approves.** The reviewer approves what the constitution lets it approve, such as non-destructive actions inside the project. Anything else goes to you: root steps as an identity request, other actions as a decision request.
5. **Approved:** the kernel adds a one-time allow for that exact action to that run, and the worker carries on. **Denied:** the worker gets the reason, and the supervisor decides the next step if the worker can't route around it.
6. **Learning.** Every approval is logged. An action approved the same way three times becomes a proposed allowlist entry, and you confirm it in one line. That data becomes the automatic gate.

## Running on Paseo

Ensemble uses [Paseo](https://paseo.sh) to host agents: its chat, its agent sessions and its integrations. The kernel stays outside Paseo, so a Paseo restart doesn't take it down.

```mermaid
flowchart LR
  subgraph paseo[Paseo daemon]
    chat[Front agent chat]
    w1[Worker sessions]
    plugin[ensemble plugin<br/>thin relay]
  end
  kernel[ensemble kernel<br/>Rust daemon, own log]
  plugin -- hook events --> kernel
  kernel -- create, send, cancel, archive --> paseo
  plugin -- status and submit tools --> chat
  plugin -- worker tools --> w1
```

- **Two pieces.** The kernel is its own supervised daemon with its own log. A thin Paseo plugin passes Paseo's hook events (turn start and end, permission requests, agent created or closed) to the kernel. It also gives the front agent its two tools and gives workers theirs.
- **Starting a worker.** The kernel creates a background Paseo agent with no parent, so its traffic never reaches a chat. The agent is tagged with its task and run ids. Its permission lists are set when it is created, and it runs in a mode that never asks. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Delivery receipts.** Every message carries an id minted by the kernel. It counts as *accepted* when Paseo takes it and *delivered* when the agent's turn starts with that id. If it isn't delivered in time, the kernel records that and re-sends with the same id, and Paseo drops the duplicate. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Status comes from Paseo's records, not agent text.** Turn outcomes and agent status come from Paseo's hooks and snapshots. Hooks aren't replayed, so after any gap the kernel reconciles by listing agents and re-reading their timelines.
- **Only the kernel starts agents.** In ensemble workspaces, the plugin vetoes any agent that the kernel didn't create.
- **Resources.** Paseo reports tokens and cost per agent but not memory, so the kernel reads memory and load from the system.

## Scheduling and resources

- **Ready queue,** ordered by goal priority, then critical path, then age. A goal you mark as blocking everything else pauses the others, with that goal's completion as the pause's end.
- **Limits:** four agents at once by default, and one heavy job at a time (builds, evals, large I/O). The kernel starts work only when memory and load are below set thresholds, read from the system and never estimated by an agent. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Watchdog:** if a run produces no event for N minutes, the kernel checks the agent in Paseo and restarts it from its last checkpoint. After two failures, the supervisor decides. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Time budgets:** each task has a duration budget set at planning. Your stress factor σ multiplies it into the deadline. The ledger of budget against actual time is computed from the log.

## Enforcing the constitution

The constitution is a file in the repo (proposed: `constitution.yaml`). Each article states its rule in plain words and names the tiers that enforce it.

An agent can affect the world in only six ways: through the kernel's decisions, through the system underneath its tools, through its tool calls, through the text it returns, through the quality of its work, and through effects that show up later. Each way has a tier: <!-- polish:allow SESSION_REF,CONVERSATION -->

| Tier | Catches | Enforced by | Examples |
|---|---|---|---|
| **1. Kernel** | Decisions and transitions | State machine, scheduler, decision checks | No work starts without an approved plan. Every stop has a scope and an end. One heavy job at a time. |
| **2. Sandbox** | What slips past tool hooks, such as indirect shell commands | OS: per-run user or Landlock rules, read-only mounts, memory limits | A worker can't write outside its worktree, even through a script. |
| **3. Tool hooks** | Each tool call, before it runs | Allow and deny lists generated for each run | No destructive commands. No secrets on command lines. |
| **4. Output checks** | What an agent returns | Schema and format validators | The result has the required shape. Claims link to evidence. Messages to you stay short. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **5. Reviewer** | Judgment about content | A fresh-context agent checking named articles | Is the change in scope? Is it proportionate? |
| **6. Audit** | Effects found after the fact | Scheduled scans of the log, git and the system | A secret in a commit, an unexpected file change, a deadline drifting |

Every article needs at least one tier that prevents (1–4) or detects (6). An article enforced only by the reviewer is marked *soft* and reported as such. An article that fits no tier is rewritten until it does, or dropped. Every audit finding becomes a recorded incident and a new test.

## Your involvement

Agents can ask you for three things, and nothing else:

- **Identity:** a one-tap proof that it's you, for example for a root step or a secret.
- **Decision:** a choice only you can make. It comes with the options, a recommended default, what it blocks, and the cost of waiting.
- **Manual step, as a last resort:** something no automation can do, such as plugging in a disk or being at a specific machine. It must say why no automated route exists (the reviewer checks this), give the exact steps and the expected result, and say how the kernel will confirm it happened.

Any other request is rejected back to the agent as "find an automated route or report blocked". <!-- polish:allow SESSION_REF,CONVERSATION -->

- **Sittings.** Requests are batched into sittings at times you set (for example, up to two a day). Only a request blocking the critical path with no other work left, or a safety emergency, reaches you outside a sitting.
- **Preflights.** Every step in a sitting has passed its preflights before you see it, so you're never asked for a tap that will be refused.
- **Driving manual steps toward zero.** Manual steps are counted and reported. A manual step needed twice opens a goal to automate it.

*Not designed yet: the identity mechanism, and defaults when a decision times out.*

## Safety

- Workers run as Paseo agents with deny-first hooks generated for each run, plus the sandbox tier. A blocked action returns the safe route or files an approval request, so the agent never sits on a prompt. <!-- polish:allow SESSION_REF,CONVERSATION -->
- Every writing worker gets its own git worktree and branch. Nothing merges to `main` except through the merge queue, after the review and tests pass.
- Secrets never appear in briefs, results, events or git.

## When something fails

| Failure | Caught by | What happens |
|---|---|---|
| Agent crashes or is killed | Watchdog | Restart from the last checkpoint; after two tries the supervisor decides |
| Brief not picked up | Delivery check (60 s) | Re-send once, then mark the run stuck |
| Action needs permission | Hook | Approval request; the task waits, and other work goes on |
| Kernel or box restarts | Startup | State is rebuilt from the log, Paseo is reconciled, and running tasks are resumed |
| Memory or load too high | Scheduler | No new runs. A heavy job waits. |
| Malformed result | Output check | Sent back once, then the task fails |
| Task keeps failing, or is late | Supervisor | One decision from the menu, checked and carried out by the kernel |
| A sitting step is refused | Kernel | The chain stops. The plan returns to the planner, counted as a planning miss. |

## Assumptions and how they're tested

The design depends on assumptions about Paseo, Claude Code and model behaviour. A tester agent is checking each one that can be tested now. Examples include:
- whether background agents stay out of every chat
- whether a hook can deny an action without a prompt reaching the UI
- whether delivery receipts can be matched
- whether a front agent passes template text through unchanged
- how accurately real owner messages map to typed commands

The results will be added here, and any failed assumption changes the design before the build starts.

## Not in v1

- Agents chatting freely with each other
- Long-lived manager agents
- A home-grown workflow engine; v1 uses an append-only log and nothing more
- Any UI beyond chat and GitHub

## Build plan

Each step ships with tests before the next one starts. Ensemble isn't used for real work until step 6.

| Step | Delivers | Done when |
|---|---|---|
| 1 | Kernel (Rust): event log, state machine, scheduler, clock, CLI | Synthetic goals run end to end with fake agents; every state-event pair is tested; a kill-and-restart replays to the same state |
| 2 | Paseo workers: plugin, brief delivery, delivery check, watchdog, permission lists and approval flow | Real agents finish synthetic tasks; a killed agent is resumed; no prompt ever reaches the UI |
| 3 | Supervisor, planner and reviewer | Recorded past incidents get a sensible decision, which the kernel checks and carries out |
| 4 | Git store and GitHub bridge | Issues and PRs mirror both ways, and a comment from you becomes an event |
| 5 | Front agent and sittings | You create a goal, change a rule and answer a sitting in chat; a test proves no worker message reaches the chat | <!-- polish:allow SESSION_REF,CONVERSATION -->
| 6 | First real coding goal | Done-checks pass with no request to you beyond the plan |
| 7 | Home-server operations | The walk-through above runs for real |

## Decisions needed from you

1. **Where the git store lives.** Recommended: an `ensemble/` folder on a separate branch of each project repo, so it travels with the project and stays out of `main`'s history.
2. **Kernel host.** Recommended: its own daemon plus a thin Paseo plugin, as described under "Running on Paseo". The alternative is a Paseo plugin alone, but a plugin can't cancel or kill agents through its API, isn't restarted if it crashes, and goes down with Paseo.
3. **Requests on GitHub.** Recommended: Discussions for decisions, comments on the goal for everything else.
4. **Identity and timeouts:** the identity mechanism, and what happens when a decision times out.
