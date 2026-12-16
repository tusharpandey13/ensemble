# Ensemble design

**v0.1 draft for review, 16-Dec-2026.** Comment on any line in the pull request. Nothing gets built until this is approved.

## In one page

Ensemble runs AI agents on long, complex work. You talk to it in a chat, you watch the work on GitHub, and you're asked for something only when it's needed.

It rests on five rules:

1. **Code runs the system and models do the work.** Scheduling, timers, task states, stops, retries and rule checks are ordinary code. Models plan, build, review and talk to you, and nothing else.
2. **One record.** Everything that happens is an event in an append-only log, stamped by ensemble's own clock. Every status answer is computed from that log. An agent's memory or claims never count as status.
3. **Git is the interface.** A goal becomes an issue, its tasks become sub-issues, and each change becomes a pull request. The same objects are tracked as files in git, so the work is readable offline and GitHub is a view of it.
4. **Rules are enforced, not read.** Each rule in the constitution is turned into a check that code runs. A rule that can't be checked gets rewritten or dropped.
5. **You're asked for two things only:** proving it's you, or making a decision that blocks work. The system refuses any other request to you.

```mermaid
flowchart LR
  you([You]) -- chat --> front[Front agent<br/>Paseo chat]
  front -- ensemble tools --> kernel
  subgraph kernel[Kernel: plain code]
    log[(Event log)] --> state[State]
    sched[Scheduler and clock]
    rules[Rule checks]
  end
  kernel -- brief --> workers[Worker agents<br/>Paseo]
  workers -- results via ensemble tools --> kernel
  kernel <--> git[(Git files)]
  git <--> gh[GitHub: issues, PRs, discussions]
  you -. read, review, answer .-> gh
```

## What went wrong last time, and the fix

A previous attempt ran everything through long-lived "manager" agents that followed rules written in prose. It failed in ways this design is meant to make impossible:

| What happened | Fix in ensemble |
|---|---|
| A one-word "stop" froze a manager agent, which then refused your relayed instructions | There are no manager agents. Stop and pause are commands in code, and each has a scope (which work) and an end (until when). |
| An agent reported work as running when nothing was running | Status is computed from the event log. The front agent can only query it. |
| A made-up timestamp was filed as a "31-minute delivery delay" | Only the kernel writes times. Agents never do. |
| An agent ran a 5-minute polling loop on a rate-limited wake service, so its wakes came 26 minutes late | Timers live in the kernel, and agents have no wake or poll tools. |
| Agent traffic and permission prompts landed in your chat | Agents can't reach your chat. Permission prompts go to the kernel, which denies them and gives the safe route. |
| A rule like "max 60 lines" was invented from vague feedback | Rules change only through a pull request you approve. |
| Plans were split along remarks rather than a design | Plans are typed documents checked against a schema, with tasks, inputs and done-checks. |

## A walk-through

You write in chat: *"Add an export button to the reports page in app X."*

1. **Goal.** The front agent turns this into a goal with done-checks. It shows them to you, and creates issue `#12` once you say yes.
2. **Plan.** The kernel starts a planner agent with a brief. The planner returns a plan with three tasks, their order, the files each one owns, and a time budget for each. The kernel checks the plan against the schema and the rules, then posts it on `#12` as sub-issues.
3. **Approval.** The plan needs nothing from you beyond your earlier yes, because the goal already set its scope. Had it needed a new decision, a decision request would have gone to you.
4. **Work.** The kernel starts worker agents for the tasks whose inputs are ready, each in its own git worktree. Each worker gets a brief and the ensemble tools, and nothing about the other workers.
5. **A subtask appears.** Worker 2 finds the CSV library is missing and proposes a subtask, "add the dependency". The kernel accepts it because it stays inside the goal's scope and budget. It becomes sub-issue `#15` and runs before worker 2 continues.
6. **Review.** Each finished task opens a pull request. A reviewer agent with fresh context checks it against the brief and the rules. Tests run as a gate. When everything passes, the kernel's merge queue merges it.
7. **Done.** When every done-check passes, the kernel closes `#12`. The front agent tells you in one line, with the link.

At any point you can ask the chat "what's happening on #12?", and the answer comes from the log. You can also read the issue in the GitHub app.

## The parts

| Part | What it is | What it may do | What it may not do |
|---|---|---|---|
| **Kernel** | A small TypeScript daemon | Everything stateful: log, state, scheduling, clock, rule checks, starting and stopping agents, GitHub sync | Call a model |
| **Front agent** | Your Paseo chat | Query state, create goals, pass on your answers and commands | Do the work, or see agent traffic |
| **Planner** | An agent, one run per goal | Turn a goal into a typed plan | Start work |
| **Worker** | An agent, one run per task attempt | Do one task in its own worktree | Talk to other agents or to you, or act outside its owned files |
| **Reviewer** | An agent with fresh context | Check a change against its brief and the rules | Edit the change |
| **Git store** | Tracked files | Hold events, issues, PRs and discussions as files | — |
| **GitHub bridge** | Part of the kernel | Mirror the git store to GitHub, and read your comments and reviews as input | Decide anything |

No agent lives longer than its task. When a task ends, its agent session is closed.

## Work objects

| Object | Meaning | On GitHub |
|---|---|---|
| **Goal** | What you want, with done-checks | Issue |
| **Plan** | Typed graph of tasks for a goal | Sub-issues and a checklist on the goal |
| **Task** | One unit of work, with a brief | Sub-issue |
| **Run** | One agent session working on one task | Linked from the task, with its transcript |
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

The clock runs only in `ready`, `running` and `review`. Time spent waiting on you never counts against an agent.

### The brief, which is what an agent receives

- goal and task, in plain words
- what's in and out of scope
- done-checks (tests, files, behaviour)
- files it owns, and may edit only these
- time and token budget
- links to inputs (issues, files, earlier results)
- the shape its result must take

### The result, which is what an agent returns

- status: `done`, `blocked`, or `failed`
- summary, three lines at most
- changes made (branch, commits)
- proposed subtasks, if any
- what it could not do, and why
- requests for you, typed as identity or decision

The kernel checks the result against its schema. A result that doesn't fit is sent back once, and on a second failure the task fails.

## How agents talk

Agents don't message each other. All traffic goes through the kernel:

- **Kernel → agent:** the brief, sent as the first prompt through Paseo. The kernel records Paseo's message id, then waits for the agent's turn to start. If the turn hasn't started within 60 seconds, the kernel re-sends once, then marks the run stuck.
- **Agent → kernel:** only through ensemble's tools: `progress`, `propose_subtasks`, `request`, `finish`. Each call becomes an event with the kernel's timestamp.
- **Agent → agent:** never directly. If a worker needs something from another task, it records a dependency or proposes a subtask.

Front-agent tools: `status`, `explain`, `create_goal`, `approve`, `answer`, `pause`, `resume`, `cancel`. Every command that changes something has a scope, and pause also has an end.

## Scheduling and resources

- **Ready queue,** ordered by goal priority, then critical path, then age.
- **Limits:** four agents at once by default, and one heavy job at a time (builds, evals, large I/O). The kernel starts work only when memory and load are below set thresholds, read from the system and never estimated by an agent.
- **Watchdog:** if a run produces no event for N minutes, the kernel checks the agent in Paseo and restarts it from its last checkpoint or fails the task. After two failures, the task is marked blocked with the reason.
- **Time budgets:** each task has a duration budget set at planning. Your stress factor σ multiplies it into the deadline. The ledger of budget against actual time is computed from the log.

## Enforcing the constitution

The constitution is a file in the repo (`constitution.yaml`). Each article states its rule in plain words and names the tier that enforces it:

| Tier | Enforced by | Examples |
|---|---|---|
| **1. Kernel** | State machine and scheduler | No work starts without an approved plan. Every stop has a scope and an end. Waiting on you doesn't count against an agent. One heavy job at a time. |
| **2. Tool hooks** | Rules generated for each run, checked before each tool call | No destructive commands. Edits only inside the worktree and owned files. No secrets on command lines. |
| **3. Output checks** | Schema and format validators | The result has the required shape. Claims link to evidence. Messages to you stay short. |
| **4. Reviewer** | A fresh-context agent checking named articles | Is the change in scope? Is it proportionate? |

An article that fits no tier is rewritten until it does, or dropped. Changes come in as a pull request you approve, and each change is tested against recorded past incidents before it goes live.

## Your involvement

Agents can send you only two kinds of request:

- **Identity:** a one-tap proof that it's you, for example to approve a root step or a secret.
- **Decision:** a choice only you can make. It comes with the options, a recommended default, what it blocks, and the cost of waiting.

Any other request is rejected back to the agent as "find an automated route or report blocked". Requests are grouped so they reach you in batches, not one by one. You answer in chat or on GitHub.

*You said you'd add more on this. Batching times, defaults on timeout, and the identity mechanism are open.*

## Safety

- Workers run as Paseo agents with deny-first hooks generated for each run. A blocked action returns the safe route, so the agent never sits on a prompt.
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
| 4 | Front agent in Paseo chat | You create a goal, approve a plan and ask for status in chat |
| 5 | Constitution checks, tiers 1–4 | Replayed past incidents are caught by the right tier |
| 6 | First real coding goal | Done-checks pass with no request to you beyond the plan |

## Decisions needed from you

1. **Where the git store lives.** Recommended: an `ensemble/` folder on a separate branch of each project repo, so it travels with the project and stays out of `main`'s history.
2. **Kernel host.** Recommended: its own small daemon that talks to Paseo, so a Paseo restart doesn't take it down. The alternative is a Paseo plugin. *Pending the Paseo integration research.*
3. **Requests on GitHub.** Recommended: Discussions for decisions, comments on the goal for everything else.
4. **Your involvement:** the details you said you'd add.
