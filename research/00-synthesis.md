# Research synthesis (16-Dec-2026)

Combined reading of three reports:
- [01-comms-protocols.md](01-comms-protocols.md): MCP, A2A, AG-UI, messaging patterns, failure modes
- [02-orchestration-frameworks.md](02-orchestration-frameworks.md): frameworks, topologies, when multi-agent wins
- [03-coding-agent-orchestration.md](03-coding-agent-orchestration.md): practice with coding agents

Confidence tags and sources live in the individual reports.

## Where all three agree

1. **Durable state is the source of truth, not the chat or the stream.** Use an append-only event log plus files and git (one worktree per writer). The orchestrator is a thin, restartable scheduler, and resuming a run means replaying the log.
2. **Orchestrator plus fan-out, single writer per artifact.** Read-only work (research, review, verification) parallelises well. Parallel writes need declared file ownership and a merge step. Free-form peer swarms do worse: errors grow 17x for independent agents against 4x with a central orchestrator (Google), and Cursor's lock-based flat setup ran 20 agents at the throughput of 2 or 3.
3. **Structured handoff contract.** Each delegation states the goal, constraints, non-goals, done criteria, an output schema, a budget and references to artifacts. The output is validated before it moves on, and the report back includes what could not be done. This addresses MAST's inter-agent misalignment failures and Cognition's "children don't report back".
4. **Fresh-context verifier as a built-in step.** Generator plus verifier is the multi-agent pattern with the most evidence behind it (Cognition, Cursor's judge role, Anthropic).
5. **The tool enforces budgets, not the prompts.** Token and time budgets apply per task and per run, along with a concurrency cap, model tiering by role and awareness of cache time-to-live. The tool reports cost per finished or merged task. Multi-agent runs cost about 15x the tokens of a plain chat.
6. **Human gates are workflow states.** A2A's `input-required` state serves both human-in-the-loop and agent-to-agent questions. Questions land in one inbox with one-tap answers, and the run resumes after hours.
7. **Agent-agnostic executors.** Claude Code, Codex, OpenCode and others plug in behind one small contract (a brief goes in; a branch or result plus a summary comes out). Vendors leave this gap open on purpose.
8. **Default to 3-5 agents and a nesting depth of 1.** Review capacity is the real bottleneck. Start with parallel read-only work before parallel implementation.
9. **Don't invent a wire protocol.** Model tasks internally in A2A's shape, persist them in the log, and expose them through thin MCP (first) and A2A adapters behind a pinned version layer. MCP's 2026-07-28 spec drops sessions and moves tasks out of the core spec into an optional extension, so expect churn.
10. **Security across agents.** Tag every message with its provenance and trust level, give each agent its own set of capabilities (Meta's Rule of Two), and never forward untrusted content to a privileged agent automatically.

## Gaps no one fills well

- Open, local-first orchestration across different harnesses. Omnigent is an alpha and Databricks-flavoured. Claude Agent Teams works only with Claude, is experimental, and is not available in the SDK or `-p` mode.
- First-class merge and conflict handling for parallel code writers: overlap detection when a task is created, a deterministic merge queue and test gates.
- Choosing a topology from evidence: deciding whether a task should be multi-agent at all, with a "single agent at the same token budget" baseline.
- Typed shared state (task list or blackboard) with ownership and leases across different kinds of agents.
- Cheap resume of long coding sessions. Frameworks are durable, but harness sessions are not.

## Open design forks (owner input wanted)

1. **Durability substrate:** a minimal in-house append-only journal, or an adapter to a workflow engine such as Temporal, DBOS or Restate. Report 02 calls this the biggest architecture fork. The research leans towards a minimal journal plus git for a local-first tool.
2. **Scope:** a general agent orchestrator, or one focused on coding agents. The gaps cluster on the coding side (merging, worktrees, review capacity).
3. **First surface:** an MCP server (`delegate`, `task_status`, `task_result`, `send_message`, `ask_human`), a CLI, or a UI.
4. **Relation to existing tools:** whether ensemble sits above existing agent hosts and task trackers or replaces parts of them.

## Holes in the research

The following were not verified and need a pass if they matter:
- ANP, Agent Protocol, and OpenAI's and Anthropic's agent-to-agent APIs
- Mastra, Letta, smolagents, Inngest and Restate, and the internals of the OpenAI Agents SDK
- Jules, Devin's internals, Amp, OpenCode, Sculptor and Crystal
- The paper "Do More Agents Help?" (arXiv 2606.05670), which could not be read

Several figures come from search snippets and are marked lower confidence in the individual reports.
