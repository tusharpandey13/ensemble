# 03 - Coding-agent orchestration in practice (2025 to Dec 2026)

Researched 16-Dec-2026. Confidence tags: [H] primary/vendor doc or first-party writeup; [M] reputable secondary or several consistent blogs; [L] single blog/forum post or search-snippet only.
Coverage gaps (not verified, no primary source fetched): Google Jules, Devin internals, Amp, OpenCode, Sculptor, Crystal, Paseo. They appear in the table only where a source said something.

## Executive summary
1. Worktree-per-agent is the universal isolation primitive; all nine open-source orchestrators one comparison tested use it, differing only in coordination depth [M].
2. Isolation moves collisions from write time to merge time. Two agents "fixing" the same function contradictorily is a common report [L/M]. Same-file work must be sequenced or file-owned by design [H: Claude docs].
3. Human review is the new bottleneck once agents exceed about 2-4. Mergify moved from 2 to ~12 agents and found review, not coding, was the limit [L]. Most orchestrators leave alignment/conflict/merge to the user [M].
4. Coordination structure matters more than agent count. Cursor: flat self-claiming with locks degraded 20 agents to 2-3 agents of throughput and made agents risk-averse; planner/worker/judge cycles with fresh starts worked; an "integrator" role was removed as a bottleneck [H].
5. Anthropic's C-compiler run (16 agents, ~2,000 sessions, ~$20k) worked because a deterministic harness (git, files, tests as oracle) did coordination and failures were split per file [M; primary post not fully read].
6. Claude Code agent teams (experimental): lead + teammates, shared task list with file-locked claiming and dependencies, JSON-file mailboxes, hooks (TeammateIdle, TaskCreated, TaskCompleted) as quality gates. Documented sweet spot 3-5 teammates, 5-6 tasks each; no resume, one team per session, no nesting [H].
7. Cost: teams and subagents multiply tokens (each has its own context and cache; subagent cache TTL 5 min unless `subagentPromptCacheTtl=1h`) [H]. Tier models by role: Opus planner/reviewer, Sonnet/Haiku workers [M]. Anthropic: tokens explain ~80% of research-eval variance; multi-agent only pays when task value is high [H/M].
8. Persistent state outside the model is the durable idea from Gas Town: git-backed work items (beads), per-worker hooks/queues, supervisors (witness), a merge queue (refinery), "is it done" over "is it running". The system itself is described as chaotic, expensive (thousands of $/month) and only for expert users [M].
9. Cloud/VM agents (Cursor cloud agents, Codex cloud, Copilot agent, Agent HQ) share no state except git; users hit merge conflicts when parallel tasks touch the same files or the base branch moves [M/L].
10. Agent PR acceptance is task-dependent: Codex 77.9%, Cursor 74.5%, Copilot 68.0%, Devin 61.6%; docs 82.1% vs features 66.1% (7,156 PRs, MSR'26) [M]. METR maintainer review: benchmark-passing PRs would be accepted at roughly half the benchmark rate [L/M, secondary].

## Tool landscape
| Tool | Orchestration model | Isolation | Comms | Open source |
|---|---|---|---|---|
| Claude Code subagents | Parent delegates; subagents return a summary; per-subagent model, tools, `isolation: worktree`, optional background | Own context window; optional worktree | Result to caller; named subagents can be messaged | No (CLI source-available only) [H] |
| Claude Code agent teams (exp.) | Lead + teammates, shared task list, self-claim or assign | Separate sessions; worktrees recommended for writers | Mailbox JSON per agent in `~/.claude/teams/`, direct teammate-to-teammate | No [H] |
| Claude Code hooks/plugins | Event hooks gate tool calls, task completion, teammate idle | n/a | exit-code feedback to agent | No [H] |
| OpenAI Codex app + CLI + cloud | Many threads/agents per project; automations on schedule; cloud tasks in parallel | Built-in worktrees (auto-pruned to a limit); cloud sandbox | Thread UI; PRs | CLI open source; app/cloud no [M] |
| Cursor cloud agents (ex-background) | Many parallel agents per user; internal "planners/workers/judge" research for scale | Dedicated VM per agent | Git only | No [H/M] |
| GitHub Copilot agent / Agent HQ | Assign issue to Copilot, Claude, Codex (or several to compare); draft PRs; local/cloud/background sessions | GitHub-hosted cloud | Issue/PR | No [H] (Claude/Codex in public preview Feb 2026) |
| Google Jules, Devin | Async cloud agents producing PRs | Cloud VM | PR/chat | No [L: not researched beyond Agent HQ mentions] |
| Claude Squad | tmux TUI, one session per task | worktree + tmux | none (human) | Yes, AGPL-3.0 [M] |
| Conductor (Melty) | Mac app, dashboard of Claude Code/Codex workspaces, diff review per worktree; later "Conductor Cloud" | worktree | none (human) | No; macOS Apple Silicon only [M] |
| vibe-kanban | Kanban card = worktree + agent | worktree | board | Yes; company shut Apr 2026, community-maintained [M] |
| Gas Town (+ Beads) | Mayor, polecats (ephemeral workers), witness, refinery (merge queue), deacon; 20-30 agents on tmux | worktrees | "mail", hooks, beads in git | Yes (Go); Kilo hosted version May 2026 [M] |
| Amp, OpenCode, Sculptor, Crystal, Paseo | not verified in this pass | | | OpenCode open source (known); rest [L] |

## Patterns that work
- Worktree per agent plus a human-visible diff/review surface per worktree (Conductor, Codex app, Claude Squad). [M]
- Work items as durable files in git (beads; Claude task dir `~/.claude/tasks/`; mailbox files). Survives crashes and restarts; lets a new session resume. [H/M]
- Planner -> workers -> judge in cycles with fresh context each cycle; narrow worker prompts ("finish this task, push"); models assigned by role (Cursor found GPT-5.2 better for long autonomy/planning, Opus 4.5 stopped early). [H]
- Deterministic harness as coordinator: tests/oracle decide done; task claiming via lock files; split work so failures are independent (per file/module). [M/H]
- Hooks as gates: TaskCompleted / TeammateIdle exit-code 2 forces rework (tests, lint) before work counts as done. [H]
- Start with read-only parallelism: review (security/perf/tests lenses), research, competing-hypothesis debugging; implementation parallelism only on disjoint file ownership. [H]
- Size: 3-5 agents; tasks sized to one deliverable (function, test file, review); 5-6 per teammate. [H]
- Sequence merges through a single queue (Gas Town refinery) or an integration branch; keep base branch stable while parallel tasks run. [M/L]
- Model tiering: cheap models for exploration/mechanical work, strong model for planning/review; set subagent model explicitly (default inherits parent). [H/M]
- Fresh starts periodically to counter drift; checkpoints/compaction on long runs. [H: Cursor]

## Anti-patterns
- Flat peer agents with shared locks (Cursor: brittle, slow, risk-averse). [H]
- A dedicated integrator/QC agent in the critical path (Cursor removed it). [H]
- Parallelizing same-file or dependency-heavy work; letting two teammates edit one file. [H]
- Letting an agent resolve large 3-way conflicts without context; leaving agents unattended for long. [L/M]
- Over-decomposing into tickets and heavy role ceremony (Gas Town critique: overlapping ad hoc concepts, weak supervisors, lost work). [M]
- Agents writing outside their worktree (3 of 10 did in one report); worktrees missing gitignored files (.env, deps); stale worktrees piling up. [L]
- Unbounded fan-out: more agents without cost/review budget; team sessions that cannot be resumed. [H]
- Trusting benchmark-style or CI-pass as "done" without human/maintainer-grade review. [M]
- Relying on prompt-injected "approval" relayed between agents (Claude treats relayed approvals as untrusted). [H]

## Open gaps
- No measured review-throughput numbers per human reviewer; the bottleneck is asserted, not quantified.
- Semantic conflict detection (two agents with contradictory intent) before merge: only textual conflicts are handled.
- Resumable, cross-session, cross-machine teams (Claude teams die with session; Codex/Cursor are vendor-bound).
- Heterogeneous-agent orchestration (Claude + Codex + local models) with shared task/state; Agent HQ is GitHub-centric.
- Per-agent resource isolation beyond files: ports, DBs, caches, emulators; little practitioner writing found.
- Budget enforcement (per task/agent token caps, kill switches) and cost attribution; mostly anecdotal.
- Shared spec/brief standards: only per-tool conventions (CLAUDE.md, AGENTS.md, subagent frontmatter).
- Sandbox/permission model for many unattended agents (teammates inherit lead's permission mode incl. bypass).

## Implications for a new orchestration tool
1. Make git + plain files the system of record (task items, briefs, mailboxes, results); the orchestrator is a thin, restartable scheduler, not a stateful brain. Adopt "completion, not uptime".
2. Do not invent a role zoo. Minimum viable roles: planner, worker, reviewer/judge, plus a deterministic merge queue (code, not an LLM) with test gate.
3. Treat review capacity as the scarce resource: small diffs, stacked/ordered PRs, auto-reviewer first pass, one review surface across all agents, explicit WIP limit tied to reviewer attention.
4. Prevent conflicts up front: declare file/module ownership per task, detect overlap at task creation, serialize overlapping tasks, keep a stable integration branch.
5. Gates via hooks/exit codes on task completion (tests, lint, spec-conformance); oracle-based "done" definitions.
6. Cost controls as first-class: role-based model tiering, per-task token/time budgets, cache-TTL awareness (5 min vs 1 h), context budgets and periodic fresh starts; report cost per merged task.
7. Be agent-agnostic (Claude Code, Codex, OpenCode, Cursor CLI as workers) with a small protocol (brief in, branch/PR + summary out); this is the gap vendors leave open.
8. Support remote/sandboxed execution and per-agent resource namespaces (ports, DBs), and resumable sessions across hosts.
9. Default to 3-5 concurrent agents; start with read-only parallel work (review/research) to earn trust before parallel implementation.
10. Keep it observable: a transcript/diff view per agent, human interjection at any time, kill and replace cheaply.

## Sources
- Claude Code agent teams docs (mailbox, task list, hooks, limits, token cost), fetched 16-Dec-2026: https://code.claude.com/docs/en/agent-teams [H]
- Cursor, "Scaling agents" (flat vs planner/worker, numbers, lessons), early 2026: https://cursor.com/blog/scaling-agents [H]; also https://cursor.com/blog/cloud-agent-lessons (not fetched)
- Maggie Appleton on Gas Town (roles, beads, critique), Jan 2026: https://maggieappleton.com/gastown [M]; Heise: https://heise.de/-11178824; SE Daily interview 12-Feb-2026: https://softwareengineeringdaily.com/2026/02/12/gas-town-beads-and-the-rise-of-agentic-development-with-steve-yegge/ (snippet only)
- Anthropic, building a C compiler with parallel Claudes (Carlini), Feb 2026: https://www.anthropic.com/engineering/building-c-compiler ; The Register 9-Feb-2026: https://www.theregister.com/2026/02/09/claude_opus_46_compiler/ ; InfoQ: https://www.infoq.com/news/2026/02/claude-built-c-compiler/ [M, snippets]
- Anthropic, multi-agent research system, Jun 2025: https://www.anthropic.com/engineering/multi-agent-research-system [H; 90.2% gain, tokens ~80% variance; the "15x" figure is secondary]
- GitHub Agent HQ, 29-Oct-2025: https://github.blog/news-insights/company-news/welcome-home-agents/ ; Claude and Codex on Agent HQ, 4-Feb-2026: https://github.blog/2026-02-04-pick-your-agent-use-claude-and-codex-on-agent-hq/ [H]
- Codex app and worktrees, Feb-Mar 2026: https://openai.com/index/introducing-the-codex-app/ ; https://developers.openai.com/codex/app/worktrees [H/M]
- OpenAI forum, parallel Codex tasks conflicting: https://community.openai.com/t/allow-openai-codex-web-to-solve-merge-conflicts/1354486 ; https://community.openai.com/t/target-branch-changes-codex-fails/1278782 [L]
- Cursor forum on background agents/shared context: https://forum.cursor.com/t/parallel-background-agents-with-shared-context/123718 [L]
- Orchestrator landscape: https://www.augmentcode.com/tools/open-source-agent-orchestrators ; https://nimbalyst.com/blog/best-git-worktree-tools-ai-coding-2026/ ; https://thenewstack.io/a-hands-on-review-of-conductor-an-ai-parallel-runner-app/ [M]
- Parallel-agent practitioner posts: https://mergify.com/blog/how-agents-work-with-parallel-agents (Jun 2026) ; https://bernstein.readthedocs.io/en/latest/blog/ten-agents-one-release/ ; https://dev.to/dublecc/parallel-ai-agent-workflows-with-git-worktrees-the-concrete-pattern-59lp [L]
- Claude agent-teams commentary: https://addyosmani.com/blog/claude-code-agent-teams/ ; https://dev.to/mathieu_kessler_8712ec765/claude-code-agent-teams-what-the-docs-dont-tell-you-1iae [L, not fetched]
- Agent PR acceptance (MSR'26, Pinna et al.): https://solar.cs.ucl.ac.uk/pdf/pinna2026msr.pdf ; arXiv https://arxiv.org/abs/2602.08915 ; METR uplift update 24-Feb-2026: https://metr.org/blog/2026-02-24-uplift-update/ [M/L, snippets]
- Subagent cost/model tiering: https://www.mindstudio.ai/blog/claude-code-subagents-cost-tokens ; https://code.claude.com/docs/en/subagents [L/H]
