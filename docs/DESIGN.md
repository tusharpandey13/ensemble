# Ensemble design

**v0.2 for review, 16-Dec-2026.** Comment on any line in the pull request. Nothing gets built until this is approved.

## In one page

Ensemble runs AI agents on long, complex work. You talk to it in a chat, you watch the work on GitHub, and you're asked for something only when it's needed.

It rests on five rules:

1. **Code runs the system and models do the work.** Scheduling, timers, task states, stops, retries and rule checks are ordinary code. Models plan, build, review and talk to you, and nothing else.
2. **One record.** Everything that happens is an event in an append-only log, stamped by ensemble's own clock. Every status answer is computed from that log. An agent's memory or claims never count as status. <!-- polish:allow SESSION_REF,CONVERSATION -->
3. **Git is the interface.** A goal becomes an issue, its tasks become sub-issues, and each change becomes a pull request. The same objects are tracked as files in git, so the work is readable offline and GitHub is a view of it. <!-- polish:allow SESSION_REF,CONVERSATION -->
4. **Rules are enforced, not read.** Each rule in the constitution is turned into a check that code runs. A rule that can't be checked gets rewritten or dropped.
5. **You're asked for two things only:** proving it's you, or making a decision that blocks work. The system refuses any other request to you.

```mermaid
flowchart LR
  you([You]) -- your words --> front[Front agent<br/>conversation only]
  front -- relay, word for word --> kernel
  kernel -- cards, written by templates --> you
  subgraph kernel[Kernel: plain code]
    log[(Event log)] --> state[State]
    sched[Scheduler and clock]
    rules[Rule checks]
  end
  kernel -- your message --> intake[Intake agent<br/>hidden]
  intake -- typed command --> kernel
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
| A bare "stop" freezes a manager agent, and it then ignores later instructions | There are no manager agents. Stop and pause are commands in code, and each has a scope (which work) and an end (until when). |
| An agent reports work as running when nothing is running | Status is computed from the event log. The front agent never states facts about the work; facts reach you only as cards from the kernel. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent writes a wrong timestamp, and a "delay" that never happened becomes evidence | Only the kernel writes times. Agents never do. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent builds a polling loop on a rate-limited wake service, and its wakes arrive half an hour late | Timers live in the kernel, and agents have no wake or poll tools. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Agent traffic and permission prompts flood the owner's chat, and the chat agent ends up running the system | The front agent only relays and has no other tools. Nothing but kernel cards can enter your chat. Permission prompts go to the kernel, which denies them and gives the safe route. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| An agent turns vague feedback into a hard rule nobody set | Rules change only through a pull request you approve. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| Work gets split along chance remarks rather than a design | Plans are typed documents checked against a schema, with tasks, inputs and done-checks. |

## A walk-through

You write in chat: *"Add an export button to the reports page in app X."*

1. **Goal.** The front agent relays your words to the kernel and says only "Got it." Behind the kernel, the intake agent reads your message and returns a typed command: *new goal*, with done-checks. The kernel shows you the goal as a card. You tap yes, and it opens issue `#12`.
2. **Plan.** The kernel starts a planner agent with a brief. The planner returns a plan with three tasks, their order, the files each one owns, and a time budget for each. The kernel checks the plan against the schema and the rules, then posts it on `#12` as sub-issues.
3. **Approval.** The plan needs nothing from you beyond your earlier yes, because the goal already set its scope. Had it needed a new decision, a decision request would have gone to you.
4. **Work.** The kernel starts worker agents for the tasks whose inputs are ready, each in its own git worktree. Each worker gets a brief and the ensemble tools, and nothing about the other workers.
5. **A subtask appears.** Worker 2 finds the CSV library is missing and proposes a subtask, "add the dependency". The kernel accepts it because it stays inside the goal's scope and budget. It becomes sub-issue `#15` and runs before worker 2 continues.
6. **Review.** Each finished task opens a pull request. A reviewer agent with fresh context checks it against the brief and the rules. Tests run as a gate. When everything passes, the kernel's merge queue merges it.
7. **Done.** When every done-check passes, the kernel closes `#12` and posts a one-line card with the link.

At any point you can ask "what's happening with the export button?". The front agent relays it. The kernel builds a status view from the log, and the card you get back is written from that view alone. You can also read the issue in the GitHub app.

## The parts

| Part | What it is | What it may do | What it may not do |
|---|---|---|---|
| **Kernel** | A small TypeScript daemon | Everything stateful: log, state, scheduling, clock, rule checks, starting and stopping agents, GitHub sync | Call a model | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Front agent** | Your Paseo chat, on a small model | Talk with you, and relay each message word for word | Use any other tool, read state, state facts about the work, or see tasks, briefs or agent output |
| **Intake** | An agent, one run per message from you, hidden behind the kernel | Turn your message into one typed command: new goal, answer, question, pause, resume, cancel, or feedback | Act on the command; the kernel checks and runs it | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Planner** | An agent, one run per goal | Turn a goal into a typed plan | Start work | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Worker** | An agent, one run per task attempt | Do one task in its own worktree | Talk to other agents or to you, or act outside its owned files | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Reviewer** | An agent with fresh context | Check a change against its brief and the rules | Edit the change | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Git store** | Tracked files | Hold events, issues, PRs and discussions as files | — |
| **GitHub bridge** | Part of the kernel | Mirror the git store to GitHub, and read your comments and reviews as input | Decide anything |

No agent lives longer than its task. When a task ends, its agent session is closed. <!-- polish:allow SESSION_REF,CONVERSATION -->

## Work objects

| Object | Meaning | On GitHub |
|---|---|---|
| **Goal** | What you want, with done-checks | Issue |
| **Plan** | Typed graph of tasks for a goal | Sub-issues and a checklist on the goal |
| **Task** | One unit of work, with a brief | Sub-issue |
| **Run** | One agent session working on one task | Linked from the task, with its transcript | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **Change** | A branch and its pull request | Pull request |
| **Request** | Something only you can give: identity or a decision | Discussion, or a comment on the goal |
| **Event** | One recorded fact, stamped by the kernel | — (in git only) |

### Task states

```mermaid
stateDiagram-v2
  [*] --> planned
  planned --> ready: inputs ready
  ready --> running: agent started
  running --> review: change submitted
  review --> accepted: checks pass
  review --> running: checks fail (same task, same clock)
  running --> blocked: needs another task
  running --> waiting_you: request sent
  waiting_you --> ready: answered
  blocked --> ready: dependency done
  ready --> paused: pause(scope, until)
  running --> paused: pause(scope, until)
  paused --> ready: until reached or resumed
  accepted --> [*]
```

The clock runs only in `ready`, `running` and `review`. Time spent waiting on you never counts against an agent. <!-- polish:allow SESSION_REF,CONVERSATION -->

### The brief, which is what an agent receives <!-- polish:allow SESSION_REF,CONVERSATION -->

- goal and task, in plain words
- what's in and out of scope
- done-checks (tests, files, behaviour)
- files it owns, and may edit only these
- time and token budget
- links to inputs (issues, files, earlier results)
- the shape its result must take

### The result, which is what an agent returns <!-- polish:allow SESSION_REF,CONVERSATION -->

- status: `done`, `blocked`, or `failed`
- summary, three lines at most
- changes made (branch, commits)
- proposed subtasks, if any
- what it could not do, and why
- requests for you, typed as identity or decision

The kernel checks the result against its schema. A result that doesn't fit is sent back once, and on a second failure the task fails.

## How agents talk

Agents don't message each other. All traffic goes through the kernel:

- **Kernel → agent:** the brief, sent as the first prompt through Paseo. The kernel records Paseo's message id, then waits for the agent's turn to start. If the turn hasn't started within 60 seconds, the kernel re-sends once, then marks the run stuck. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Agent → kernel:** only through ensemble's tools: `progress`, `propose_subtasks`, `request`, `finish`. Each call becomes an event with the kernel's timestamp.
- **Agent → agent:** never directly. If a worker needs something from another task, it records a dependency or proposes a subtask.

## Your chat

Your chat is only for talking with you. All of ensemble's complexity stays behind the kernel.

**You → ensemble**
- The front agent has one tool, `relay`, which hands your message to the kernel word for word. It doesn't plan, create goals, read state or see tasks. It never sees agent output.
- A fresh intake agent turns your message into one typed command: new goal, answer to a card, question, pause, resume, cancel, or feedback.
- The kernel checks the command. Pause, resume and cancel need a scope, and pause also needs an end. If the intake isn't sure what you meant, the kernel asks you one short question as a card.

**Ensemble → you**
- Only the kernel writes to your chat, as **cards** built from fixed templates in plain words. A card is one of:
  - a decision or identity request
  - a goal done or failed
  - the answer to your question
  - a safety emergency
- The Paseo plugin posts cards straight into the chat, so no model rewrites them. You answer a card with a tap or a reply. <!-- polish:allow SESSION_REF,CONVERSATION -->
- Answers to free-form questions are written by a narrator agent that sees only the kernel's status view for that question, and the kernel posts the result as a card.

**What can never reach your chat:** worker output, agent-to-agent traffic, permission prompts, briefs, internal events and raw ids. Workers are created without Paseo's messaging tools, and the plugin drops any message to your chat that doesn't come from the kernel.

## Running on Paseo

Ensemble uses [Paseo](https://paseo.sh) to host agents: its chat, its agent sessions and its integrations. The kernel stays outside Paseo, so a Paseo restart doesn't take it down.

```mermaid
flowchart LR
  subgraph paseo[Paseo daemon]
    chat[Front agent chat]
    w1[Worker sessions]
    plugin[ensemble plugin<br/>thin relay]
  end
  kernel[ensemble kernel<br/>own daemon, own log]
  plugin -- hook events --> kernel
  kernel -- create, send, cancel, archive --> paseo
  plugin -- relay tool, kernel cards --> chat
  plugin -- worker tools --> w1
```

- **Two pieces.** The kernel is its own supervised daemon with its own log. A thin Paseo plugin relays Paseo's hook events (turn start and end, permission requests, agent created or closed) to the kernel. It gives the front agent its single `relay` tool and gives workers their ensemble tools. It also posts kernel cards into your chat. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Starting a worker.** The kernel creates a background Paseo agent with no parent, so its traffic never reaches a chat. The agent is tagged with its task and run ids. Its permission rules are set when it is created, and it runs in a mode that never asks. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Delivery receipts.** Every message carries an id minted by the kernel. It counts as *accepted* when Paseo takes it and *delivered* when the agent's turn starts with that id. If it isn't delivered in time, the kernel records that and re-sends with the same id, and Paseo drops the duplicate. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Status comes from Paseo's records, not agent text.** Turn outcomes and agent status come from Paseo's hooks and snapshots. Hooks aren't replayed, so after any gap the kernel reconciles by listing agents and re-reading their timelines.
- **Permission prompts.** They are prevented when the agent is created: deny rules, a mode that never asks, and blocking the tools that ask a person. Any prompt that still appears becomes a kernel event and is denied with the safe route. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Only the kernel starts agents.** In ensemble workspaces, the plugin vetoes any agent that the kernel didn't create.
- **Resources.** Paseo reports tokens and cost per agent but not memory, so the kernel reads memory and load from the system.

## Scheduling and resources

- **Ready queue,** ordered by goal priority, then critical path, then age.
- **Limits:** four agents at once by default, and one heavy job at a time (builds, evals, large I/O). The kernel starts work only when memory and load are below set thresholds, read from the system and never estimated by an agent. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Watchdog:** if a run produces no event for N minutes, the kernel checks the agent in Paseo and restarts it from its last checkpoint or fails the task. After two failures, the task is marked blocked with the reason. <!-- polish:allow SESSION_REF,CONVERSATION -->
- **Time budgets:** each task has a duration budget set at planning. Your stress factor σ multiplies it into the deadline. The ledger of budget against actual time is computed from the log.

## Enforcing the constitution

The constitution is a file in the repo (proposed: `constitution.yaml`). Each article states its rule in plain words and names the tier that enforces it:

| Tier | Enforced by | Examples |
|---|---|---|
| **1. Kernel** | State machine and scheduler | No work starts without an approved plan. Every stop has a scope and an end. Waiting on you doesn't count against an agent. One heavy job at a time. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| **2. Tool hooks** | Rules generated for each run, checked before each tool call | No destructive commands. Edits only inside the worktree and owned files. No secrets on command lines. |
| **3. Output checks** | Schema and format validators | The result has the required shape. Claims link to evidence. Messages to you stay short. |
| **4. Reviewer** | A fresh-context agent checking named articles | Is the change in scope? Is it proportionate? |

An article that fits no tier is rewritten until it does, or dropped. Changes come in as a pull request you approve, and each change is tested against recorded past incidents before it goes live.

## Your involvement

Agents can send you only two kinds of request:

- **Identity:** a one-tap proof that it's you, for example to approve a root step or a secret.
- **Decision:** a choice only you can make. It comes with the options, a recommended default, what it blocks, and the cost of waiting.

Any other request is rejected back to the agent as "find an automated route or report blocked". Requests are grouped so they reach you in batches, not one by one. You answer in chat or on GitHub. <!-- polish:allow SESSION_REF,CONVERSATION -->

*Not designed yet: batching times, defaults when a decision times out, and the identity mechanism.*

## Safety

- Workers run as Paseo agents with deny-first hooks generated for each run. A blocked action returns the safe route, so the agent never sits on a prompt. <!-- polish:allow SESSION_REF,CONVERSATION -->
- Every writing worker gets its own git worktree and branch. Nothing merges to `main` except through the merge queue, after the review and tests pass.
- Secrets never appear in briefs, results, events or git.

## When something fails

| Failure | Caught by | What happens |
|---|---|---|
| Agent crashes or is killed | Watchdog | Restart from the last checkpoint, then mark blocked after two tries |
| Brief not picked up | Delivery check (60 s) | Re-send once, then mark the run stuck |
| Permission prompt | Paseo hook | Denied automatically, with the safe route |
| Kernel or box restarts | Startup | State is rebuilt from the log, and running tasks are resumed |
| Memory or load too high | Scheduler | No new runs. A heavy job waits. |
| Malformed result | Output check | Sent back once, then the task fails |
| Task past its deadline | Clock | Marked late on the issue, and you hear about it only if something of yours moves |

## Not in v1

- Agents chatting freely with each other
- Long-lived manager agents
- A home-grown workflow engine; v1 uses an append-only log and nothing more
- Any UI beyond chat and GitHub
- Live operations work (root, servers). The first real workload is a coding goal.

## Build plan

Each step ships with tests on a synthetic project before the next one starts. Ensemble isn't used for real work until step 5.

| Step | Delivers | Done when |
|---|---|---|
| 1 | Kernel: event log, state machine, scheduler, clock, CLI | Synthetic goals run end to end with fake agents, and a kill-and-restart replays to the same state |
| 2 | Paseo workers: brief delivery, delivery check, watchdog, hooks | Real agents finish synthetic tasks, and a killed agent is resumed |
| 3 | Git store and GitHub bridge | Issues and PRs mirror both ways, and a comment from you becomes an event |
| 4 | Your chat: front agent, intake, cards | You create a goal, approve it and ask for status in chat. A test proves that no worker message can reach the chat. | <!-- polish:allow SESSION_REF,CONVERSATION -->
| 5 | Constitution checks, tiers 1–4 | Replayed past incidents are caught by the right tier |
| 6 | First real coding goal | Done-checks pass with no request to you beyond the plan |

## Decisions needed from you

1. **Where the git store lives.** Recommended: an `ensemble/` folder on a separate branch of each project repo, so it travels with the project and stays out of `main`'s history.
2. **Kernel host.** Recommended: its own daemon plus a thin Paseo plugin, as described under "Running on Paseo". The alternative is a Paseo plugin alone, but a plugin can't cancel or kill agents through its API, isn't restarted if it crashes, and goes down with Paseo.
3. **Requests on GitHub.** Recommended: Discussions for decisions, comments on the goal for everything else.
4. **Your involvement:** batching, timeout defaults and the identity mechanism, which are still to be designed.
