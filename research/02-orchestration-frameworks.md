# 02 - Orchestration frameworks and topologies (research, 16-Dec-2026)

Scope: orchestration frameworks and multi-agent topologies only. Confidence: H/M/L. Items marked (kb) come from background knowledge not re-verified this session; treat as M/L. Search-snippet-only facts are marked (snippet).

## Executive summary
1. Frameworks have converged on two layers: an agent loop (handoffs/subagents) on top of a durable-execution substrate (checkpoints or workflow engine). Durability is now table stakes. (H)
2. Graph-based execution won the "big framework" fight: LangGraph 1.0 (Oct 2025), Google ADK 2.0 (graph workflows, GA May-Jun 2026), Microsoft Agent Framework 1.0 (Apr 2026, orchestration patterns 1.0 Jul 2026). (H)
3. Microsoft retired AutoGen/Semantic Kernel into Agent Framework (maintenance mode only). Consolidation, not proliferation, is the 2026 trend. (H)
4. Durable-execution engines (Temporal, DBOS, Prefect, Restate, Hatchet) are being bolted under agent SDKs rather than replaced: Temporal x OpenAI Agents SDK GA 23-Mar-2026; Pydantic AI ships first-class Temporal/DBOS/Prefect/Restate/Hatchet backends; Diagrid Catalyst 2.0 wraps LangGraph/MAF/ADK. (H/M)
5. New 2026 category: "meta-harness" / orchestrator over coding agents (Databricks Omnigent, June 2026, Apache-2.0, alpha; Claude Code Agent Teams, Feb 2026, experimental). This is exactly ensemble's space and is still immature. (M)
6. Evidence: multi-agent wins on parallelizable, read-heavy, breadth-first work (Anthropic +90.2% at ~15x tokens; Google +80.9% on Finance-Agent) and loses on sequential/tightly-coupled work (Google -39 to -70% on PlanCraft). (H)
7. Token budget is the confound: at equal thinking tokens single agents match or beat MAS on multi-hop reasoning (Stanford, Apr 2026), though the result is contested. Anthropic: token usage alone explains 80% of BrowseComp variance. (M)
8. Cognition moved from "don't build multi-agents" (Jun 2025) to "writes single-threaded, intelligence multi-threaded" (Apr 2026): generator-verifier review, smart-friend escalation, manager+children work; free-form swarms don't. (H)
9. Failures are mostly architectural: MAST (1642 traces, 7 frameworks, 14 modes in 3 groups: system design, inter-agent misalignment, task verification). Independent (uncoordinated) agents amplify errors up to 17.2x vs 4.4x for centralized. (H)
10. Gap: nobody does cross-vendor, cross-harness (Claude Code/Codex/etc.) orchestration with durable state, cost accounting, isolation (worktrees/sandboxes), and human gates as one small open tool. (M)

## Comparison table
| Framework | Orchestration model | State / durability | HITL | Observability | Lang / license | Momentum | Conf |
|---|---|---|---|---|---|---|---|
| LangGraph 1.0 (Oct 2025) | Explicit state graph; supervisor/swarm libs | Checkpoint per node, resume after restart | interrupt to approve/edit/reject | LangSmith (commercial) | Py+TS, MIT | Largest mindshare; stability-focused 1.0 | H |
| Microsoft Agent Framework 1.0 (Apr 2026; orchestrations 1.0 Jul 2026) | Sequential, concurrent, handoff, group chat, Magentic-One; workflows | Checkpointing; Foundry hosting | Approval flows | OpenTelemetry, Foundry | .NET+Py, MIT (kb) | Official successor of AutoGen+SK | H (GA) / M (details) |
| Google ADK 2.0 (Py GA 19-May-2026, Go 30-Jun, Kotlin 9-Dec) | Graph-based workflow runtime; agents as nodes; earlier hierarchical sub-agents | Sessions; breaking schema change in 2.0 | Tool confirmation (kb) | Cloud Trace/OTel (kb) | Py/TS/Go/Kotlin/Java, Apache-2.0 | Rapid multi-language rollout | H (GA) / L (rest) |
| OpenAI Agents SDK | Handoffs + agents-as-tools; sandbox agents (2026) | Sessions; durable via Temporal (GA 23-Mar-2026) | Guardrails/approvals (kb) | Built-in tracing (kb) | Py+TS, MIT (kb) | High; provider-agnostic via LiteLLM | M |
| Claude Agent SDK | Subagents via Agent tool (no nesting); Agent Teams (Claude Code only, experimental, Feb 2026, not in -p/SDK mode) | Session resume, file memory | Permission hooks | Hooks/OTel (kb) | Py+TS, Anthropic commercial terms (kb) | Strong via Claude Code | H (subagents/teams) |
| CrewAI | Role-based crews + Flows (event-driven) | Flow state persistence (kb) | Yes (kb) | Enterprise cloud | Py, MIT | ~$18M raised; ~$3.2M ARR reported Sep 2026 (snippet, unverified) | M/L |
| Pydantic AI | Typed agent loop, graph lib, agent delegation | Durable via Temporal/DBOS/Prefect/Restate/Hatchet capabilities | Deferred tools/approval | Logfire/OTel | Py, MIT | Strong in typed-Python niche | H (durability) |
| Mastra | Workflow graph (steps, branch, parallel), agents | Snapshots, suspend/resume (kb) | suspend/resume | Built-in tracing (kb) | TS, Apache-2.0 (kb) | Leading TS-native | L (not verified this session) |
| Temporal / DBOS / Restate / Inngest / Hatchet | Not agent frameworks: workflow engines; code is the orchestrator | Event-sourced replay, exactly-once-ish | Signals/awaitables | Native UIs | Many langs; MIT/Apache (Temporal, Restate BSL-ish - verify) | Default durable substrate | H (Temporal, DBOS via Pydantic docs) |
| Letta | Stateful agents with memory tiers; multi-agent via messaging | Server-side persistent agent state | Yes (kb) | ADE UI | Py/TS, Apache-2.0 (kb) | Memory niche | L |
| smolagents (HF) | Code-writing agents, manager/managed-agents | Minimal | Minimal | Via OTel (kb) | Py, Apache-2.0 | Small/simple, research-friendly | L |
| Databricks Omnigent (Jun 2026) | Meta-harness over Claude Code/Codex/Pi/custom; YAML agents; sandboxed sessions | Harness-level | Governance layer | Databricks | Apache-2.0, alpha; needs Py3.12, Node22, tmux (snippet) | New, unclear vs Agent Bricks | M |
| Others 2026 (snippet-only, L) | open-multi-agent (TS, MIT, 1-Apr-2026, checkpoints+tamper-evident journal); Diagrid Catalyst 2.0 (Jul 2026); Omnara (Oct 2026); Agent Hive (Nov 2026) | | | | | | L |

## Topologies and evidence
- **Orchestrator-worker** (Anthropic "multi-agent research system", 13-Jun-2025, H): Opus-4 lead + Sonnet-4 subagents beat single Opus-4 by 90.2% on internal research eval; ~15x chat tokens (agents ~4x); parallel subagents cut time up to 90%. Failure modes: spawning 50 subagents for trivial queries, vague task briefs causing duplicated work, endless search, error compounding in long runs. Lesson: embed effort-scaling rules in the prompt. Google (Jan 2026, H) agrees: centralized orchestrator gives best success/error-containment balance (4.4x vs 17.2x error amplification independent).
- **Hierarchical / manager-children** (Cognition Apr 2026, H): live in Devin; weaknesses: managers over-prescriptive, children assume shared state, don't report back by default. Claude Agent SDK forbids nested subagents (H), a pragmatic limit on depth.
- **Swarm / peer / decentralized**: Google tested decentralized and hybrid; no better than centralized, worse on error control (H). Cognition calls negotiating networks "mostly a distraction". Claude Agent Teams (peer messaging + shared task list, experimental) is the main counter-bet; no published benchmarks found (L).
- **Pipeline / prompt chaining**: Anthropic "Building effective agents" (19-Dec-2024, H): prefer simple composable workflows (chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer) over frameworks; start with raw APIs. Pipelines trade latency for accuracy; deterministic, cheap, debuggable.
- **Debate / critic / generator-verifier**: Mixed. Stanford (Tran & Kiela, arXiv 2604.02460, Apr 2026, M): sequential/parallel/debate/ensemble MAS do not beat single agent at equal thinking-token budgets on multi-hop QA (FRAMES, MuSiQue); contested (budget max 10K tokens; Arora critique, L). Counter-evidence: Cognition's review agent with clean context finds ~2 bugs/PR, ~58% severe (H, vendor self-report). Pattern that works: verifier with independent, fresh context, not free-form debate.
- **Map-reduce fan-out**: Cognition's stated preferred structure ("map-reduce-and-manage") and Anthropic's breadth-first research; Google's best-case (+80.9% Finance-Agent, decomposable). Best-supported topology. (H)
- **Router / smart-friend escalation**: Anthropic routing (cheap vs strong model); Cognition "smart friend" works only when primary model is strong enough to know when to escalate (SWE-1.5 failed). (M/H)
- **Failure taxonomy**: MAST (Cemri et al., arXiv 2503.13657, NeurIPS 2025, v3 26-Oct-2025, H): 14 modes, 3 categories, kappa 0.88, failures often trace to system design rather than model weakness; includes LLM-judge annotator and dataset (reusable for ensemble tests). No 2026 successor found in this pass (L); "Do More Agents Help?" (arXiv 2606.05670) and PACE (arXiv 2611.17610 per snippet) exist but I could not read findings.

## When multi-agent wins / loses
Wins (H unless noted):
- Decomposable, read-heavy, breadth-first work with little shared state (research, multi-source analysis, large-scale search/review).
- Context isolation: a subagent burns 10s of K tokens and returns a summary; also fresh-context verifiers avoid "context rot".
- Wall-clock parallelism (up to 90% time cut) when value per task justifies tokens.
- Heterogeneous models (cheap worker, strong planner/verifier).
- Weak single-agent baseline: gains shrink as baseline gets strong (Google: diminishing/negative above ~45% baseline success, M).
Loses:
- Sequential reasoning/planning (-39 to -70%), tightly coupled code edits, many-tool tasks (coordination overhead; 16+ tools cited).
- Equal-compute comparisons on reasoning tasks (M, contested).
- Low-value tasks: 15x token cost must be repaid.
- Parallel writers to shared artifacts (Cognition, Anthropic: most coding).
- Unstructured peers: error amplification up to 17.2x.
Cost rule of thumb: agent ~4x, multi-agent ~15x chat tokens; token spend explains most quality variance, so always ask "would the same tokens in one agent do as well?".

## Implications for ensemble
Concrete recommendations:
1. Default topology = orchestrator + map-reduce fan-out with single-writer rule: many read/analyze/verify workers, one writer per artifact (worktree/branch per writer, merge step as an explicit node). Ship free-form peer messaging as opt-in, off by default.
2. Make the orchestration a durable, inspectable run (event log with replay), not an in-process loop. Do not reinvent Temporal: either keep a minimal append-only journal (cf. open-multi-agent) or provide an adapter to a workflow engine. Decide early; this is the biggest architecture fork.
3. Treat worker harnesses (Claude Code, Codex, etc.) as pluggable executors behind one spec (Omnigent-style declarative config), with per-worker sandbox, model, budget.
4. First-class cost/token budgets per run and per node, with an effort-scaling policy (1 agent for simple, N for complex) enforced by the tool, not left to prompts (Anthropic's 50-subagent failure).
5. Verifier nodes with fresh context as a built-in primitive (generator-verifier); structured findings, with the coder filtering against instructions to avoid loops (Cognition).
6. Mandatory structured handoff contract: task brief, output schema, what-I-couldn't-do report-back. Directly addresses MAST inter-agent misalignment and Cognition's "children don't report back".
7. Human gates as workflow nodes (approve/edit/reject), with notifications; resumable after hours.
8. Built-in evals: replay runs, MAST-style LLM-judge failure tagging, and an A/B "single agent same token budget" baseline per workflow so users can see if multi-agent earns its cost.
9. Limit depth (1 level default, like Claude SDK) and fan-out caps.
10. Observability via OpenTelemetry GenAI conventions plus a local trace UI; avoid a hosted-only story.

Gaps nobody fills well:
- Cross-harness orchestration that is open, light, local-first (Omnigent is alpha and Databricks-flavored; Agent Teams is Claude-only and unavailable in SDK/-p mode).
- Merge/conflict handling for parallel code writers as a first-class concern.
- Cost-aware, evidence-based topology selection ("should this even be multi-agent?") built into the tool.
- Shared state beyond chat: typed blackboard/task list with ownership and leases across heterogeneous agents.
- Durable long-running coding runs with cheap resume (framework durability exists, harness-session durability does not).

## Sources
- Anthropic, Building effective agents, 19-Dec-2024: https://www.anthropic.com/engineering/building-effective-agents (H)
- Anthropic, How we built our multi-agent research system, 13-Jun-2025: https://www.anthropic.com/engineering/multi-agent-research-system (H)
- Cognition, Don't Build Multi-Agents, Jun 2025: https://cognition.com/blog/dont-build-multi-agents (H)
- Cognition, Multi-Agents: What's Actually Working, 22-Apr-2026: https://cognition.com/blog/multi-agents-working (H)
- Google Research, Towards a science of scaling agent systems, 28-Jan-2026: https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/ ; arXiv 2512.08296 (versions differ slightly) (H)
- Cemri et al., Why Do Multi-Agent LLM Systems Fail? arXiv 2503.13657 (v3 Oct 2025): https://arxiv.org/abs/2503.13657 ; https://sky.cs.berkeley.edu/project/mast/ (H)
- Tran & Kiela, Single-Agent LLMs Outperform MAS Under Equal Thinking Token Budgets, 2-Apr-2026: https://arxiv.org/abs/2604.02460 (M)
- Do More Agents Help? https://arxiv.org/pdf/2606.05670 (findings unread); PACE https://arxiv.org/pdf/2611.17610 (snippet)
- LangGraph 1.0: https://blog.langchain.com/langchain-langgraph-1dot0 ; https://docs.langchain.com/oss/python/releases/langgraph-v1 (H)
- Microsoft Agent Framework 1.0: https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/ ; orchestration 1.0: https://devblogs.microsoft.com/agent-framework/agent-frameworks-orchestration-patterns-reach-1-0 ; https://visualstudiomagazine.com/articles/2026/04/06/microsoft-ships-production-ready-agent-framework-1-0-for-net-and-python.aspx (H/M)
- Google ADK 2.0: https://adk.dev/2.0/ ; https://developers.googleblog.com/en/why-we-built-adk-20/ ; Kotlin 2.0 9-Dec-2026 (M; dates vary across pages)
- Temporal x OpenAI Agents SDK: https://docs.temporal.io/develop/python/integrations/openai-agents-sdk ; https://temporal.io/blog/announcing-openai-agents-sdk-integration (H)
- Pydantic AI durable execution: https://pydantic.dev/docs/ai/durable-execution/ (engine count differs across doc versions) (M)
- Claude Agent SDK subagents: https://code.claude.com/docs/en/agent-sdk/subagents ; Agent teams: https://code.claude.com/docs/en/agent-teams (H)
- Databricks Omnigent: https://www.databricks.com/en/blog/introducing-omnigent-meta-harness-combine-control-and-share-your-agents ; https://docs.databricks.com/aws/en/omnigent/ (M)
- Diagrid Catalyst 2.0: https://infoq.com/news/2026/08/diagrid-catalyst-ai-agents (M)
- CrewAI funding/ARR (low quality): https://www.descubre.vc/en/news/crewai-reaches-3-2m-in-arr-and-18m-in-total-funding-2026-09-15 (L)
- Not verified this session: Mastra, Letta, smolagents, Inngest, Restate, DBOS specifics, OpenAI Agents SDK internals (table entries marked kb/L).
