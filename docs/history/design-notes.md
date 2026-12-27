# Design notes v0 (for discussion, not a spec)

> Superseded by [DESIGN.md](DESIGN.md). Kept as the first discussion notes.

16-Dec-2026. This draft comes before a spec. Nothing gets built until the owner approves a spec.

## 1. What a previous attempt taught us

The previous attempt was an ad-hoc orchestration built from long-lived chat agents (a "lead" and an "ops desk") with workers and helpers under them. A prose constitution held the rules, a timer plugin did the waking, and GitHub issues served as the board. It was built while it was also doing real work. It failed in these ways:

| Symptom | Root cause |
|---|---|
| A one-word "stop" froze a manager agent, and it then refused the owner's relayed intent ("need owner go") | The control plane was an LLM reading prose rules. Stop had no scope and no end. |
| The lead said "ops is already doing it" when no agent was running | Status was something an agent remembered or claimed, not something derived from state |
| A "31-minute message delay" was filed as evidence and a new rule was proposed for it | There was no delay. The sender sent at 15:56 but stamped the message "15:25", a time the model made up from a stale clock reading. The host delivered it at once. The receiver logged the stamp as fact, and the sender filed it as evidence. Timestamps and facts were written by models, not taken from logs. |
| Periodic "sweep" wakes arrived up to 26 minutes late | A manager agent built a 5-minute polling loop on a wake service with a per-agent hourly cap. The service deferred the wakes in 10-minute steps, as designed. An LLM did timer work that belongs in code. |
| Agent traffic and permission prompts showed up in the owner's chat | The owner's chat doubled as the message bus |
| Permission prompts were left waiting, and the owner became the approval body | Workers ran in an interactive permission mode |
| A worker was killed at the memory cap and nobody noticed | No admission control and no watchdog in code |
| The lead turned "unreadable" into a 60-line limit, and estimates were inflated | An LLM turned vague feedback into rules nobody had set |
| Plans were split along the owner's remarks, and the system spec was written only after failures | There was no model of the system before work started |
| Work kept going after "X blocks everything" | Priorities were prose and nothing enforced them |
| Owner chores multiplied (taps, pastes, "at the Mac") | Agents could ask the human for anything, at any time |

**Underlying causes:**
1. LLMs ran the control plane: routing, timers, state, priorities, stop and go.
2. Rules lived in prose that each agent interpreted for itself.
3. There was no single state that everything else was derived from.
4. The orchestrator was built while running on itself.

## 2. Core principle: a deterministic kernel with LLM workers

| Done by static code (the kernel) | Done by a model |
|---|---|
| Task states and transitions, dependencies, priorities, stop/pause/resume (each with a scope) | Turning a goal into a plan (as a typed document) |
| Scheduling, concurrency, resource admission, deadlines and clocks | Doing a task (code, docs, research) |
| Delivery: an agent is spawned *with* its inputs, so a message can never sit unread | Reviewing (fresh context, typed findings) |
| Retries, timeouts, watchdogs, resuming after a crash | Talking with the owner in chat |
| Validating every agent output against its contract | Summarising state for humans |
| Gates: tests, lint, policy hooks, merge queue | |
| Mirroring state to GitHub, and handling notifications | |
| Answering "what's running, what's blocked, why" | |

There are no long-lived manager agents. Every agent run is one task with one brief, and it ends when the task ends. The "lead" and "ops desk" become code.

## 3. Components (sketch)

```
 owner ── chat ──▶ front agent (LLM; reads kernel state, proposes goals and plans, relays decisions)
   │                    │ kernel API only (MCP tools)
   │                    ▼
   │              ┌──────────── kernel (deterministic) ────────────┐
   │              │ event log (append-only) → state (SQLite view)   │
   │              │ state machine · scheduler · admission · clocks  │
   │              │ policy engine (compiled constitution)           │
   │              │ contract validator · watchdog · merge queue     │
   │              └───────┬──────────────────────┬─────────────────┘
   │                      │ spawn(brief) / result │ mirror + intake
   │                      ▼                       ▼
   │            executors: Claude Code headless,  GitHub: issue per goal,
   │            Codex, pi … (one worktree per     sub-issue/checklist per task,
   │            writer, hooks = gate)             branch + PR per change, PR review
   └── GitHub app (read the board, review PRs, answer decision comments)
```

## 4. Objects

- **Goal:** what the owner wants, plus its done-criteria. It maps to a GitHub issue.
- **Plan:** a typed DAG of tasks with durations, needs (including human requests) and risks. It is approved once, and approving it is a state transition.
- **Task:** has a brief (goal, constraints, non-goals, done-checks, output schema, budget, refs), an owner role, files it owns, and dependencies.
  States: `planned → ready → running → review → accepted`, with side states `blocked(reason)`, `waiting-human(request-id)` and `paused(scope, until)`.
- **Run:** one agent session for one task attempt, with its transcript, usage and result.
- **Artifact:** a branch, a PR, a file or a report.
- **Request:** the only way to reach a human. Its kind is `identity` or `decision` and nothing else. A decision carries its options, a recommended default and the cost of waiting.
- **Event:** everything above changes only through events. The current state is a view over the log, and resuming means replaying it.

## 5. How the vision maps

| Vision | Mechanism |
|---|---|
| Long, complex tasks with interleaved subtasks | Task DAG in the kernel. Agents can propose subtasks as typed output, and the kernel accepts them only within plan scope and budget. Interleaving is the scheduler's job. |
| Clean chat frontend | One front agent whose only tools are the kernel API. Agent traffic never reaches it. Status answers are queries, not memory. Human requests arrive as batched cards. |
| GitHub / git as the UI | The kernel mirrors goals as issues and tasks as sub-issues, and each change becomes a PR with agent review. The owner can answer a decision by commenting, and the kernel parses that as input. |
| Static logic | Section 2. Models never route, time, schedule or decide transitions. |
| Constitution enforced at the orchestrator level | Section 6. |
| Human only for identity or blocking decisions | `Request.kind ∈ {identity, decision}` is enforced by the kernel. Any other ask is rejected back to the agent as "find an automated route or report blocked". |

## 6. Compiling the constitution

Each article is sorted into the tier that can enforce it, and an article no tier can enforce is rewritten or dropped:
1. **Kernel invariants** (state machine): for example, "no task starts without an approved plan", "a stop has a scope and an end", "the clock excludes waiting-human time", "at most N heavy lanes".
2. **Tool hooks** generated per run (PreToolUse/deny-first): destructive commands, secrets, paths outside the owned files.
3. **Output validators:** message and report format and size, schema, links required for claims.
4. **Reviewer checklist:** the judgment-only remainder, checked by a fresh-context reviewer against named articles.

The constitution is a versioned file. Changes go through a PR that the owner approves, and the compiled rules are tested against recorded incidents before they go live.

## 7. Non-goals for v1

- Free-form chat between agents. Agents coordinate through tasks, artifacts and kernel events.
- Long-lived LLM managers.
- A home-grown workflow engine beyond an append-only journal.
- Any UI beyond chat plus GitHub.

## 8. How it gets built (and how it doesn't)

- It is built conventionally, with tests and synthetic workloads. It does not run real operations until the kernel passes its tests. No dogfooding during construction.
- The MVP slice is: kernel, event log, task state machine, one executor (Claude Code headless with deny-first hooks), GitHub mirror for issues and PRs, and a front agent with MCP tools. One heavy lane, with 3-5 concurrent agents.
- The first real workload is a coding goal, not live operations.

## 9. Decided (owner, 16-Dec)

- **Chat frontend:** a Paseo chat agent whose tools are the kernel API.
- **Source of truth:** an event log plus tracked git files (Markdown or SQLite) that represent GitHub objects: issues, PRs and discussions. GitHub is a projection and an input channel.
- **Executors:** Paseo agents, for Paseo's ergonomics and its integrations with agents. The kernel owns the clock, timers and delivery records:
  - Every send and turn start is a kernel event, stamped by the kernel and linked to Paseo's message id and delivery status.
  - Agents never write timestamps, and they never poll or set their own wakes.
  - Permission prompts become kernel events that are auto-denied with a safe route. They never reach the owner.

## 10. Open questions

- Language
: TypeScript for the Agent SDK and Paseo plugin ecosystem, or something else.
- How identity proofs and human decisions work in detail (the owner will expand on this).
- How ensemble relates to existing task and agent-host tooling.
