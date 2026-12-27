# 01 - Inter-agent communication protocols and patterns (as of 16-Dec-2026)

Method: primary specs/release notes where fetched; otherwise search snippets (marked). Confidence: high/med/low per claim. Not verified: ANP, Agent Protocol (AI Engineer Foundation), OpenAI/Anthropic "agent-to-agent APIs" (no dedicated search done; treat as gaps).

## Executive summary
1. Two protocols won, both under the Linux Foundation: MCP (agent-to-tool/context, in the Agentic AI Foundation since 9-Dec-2025) and A2A (agent-to-agent, v1.0 on 12-Mar-2026). [high]
2. IBM/BeeAI ACP merged into A2A (announced ~Aug 2025); ACP repo archived. Do not build on ACP. [med-high; exact date varies by source]
3. MCP spec 2026-07-28 is a big shift: stateless (no initialize, no sessions), `server/discover`, tasks moved to an extension (`io.modelcontextprotocol/tasks`, poll via `tasks/get`, `tasks/update`), Multi Round-Trip Requests replace server-initiated elicitation/sampling, Roots/Sampling/Logging deprecated. [high]
4. A2A v1.0 standardizes: Agent Card (signed via JWS, `supportedInterfaces[]`), task lifecycle, `SendMessage`/`SendStreamingMessage`/`SubscribeToTask`, push-notification configs, `tasks/list`, OAuth2 (PKCE, device code)/mTLS, JSON-RPC + gRPC + HTTP bindings. [high]
5. A2A claims 150+ supporting orgs and first-party support in Google, Microsoft, AWS clouds (LF press, 9-Apr-2026); production depth across vendors is unverified, mostly vendor-reported. [med]
6. AG-UI (CopilotKit) is an agent-to-frontend event protocol, not agent-to-agent; adoption numbers are vendor-reported. Google A2UI overlaps at the UI layer. [med]
7. Agent-to-agent messaging that actually ships in coding-agent tools is plain: parent-to-subagent prompt, result return, files/git as shared state. Protocol interop between independent agent vendors is still mostly demos. [med]
8. Evidence says multi-agent is costly and brittle: ~15x tokens vs chat (Anthropic), 80% of research-eval variance explained by token use; MAST finds failures cluster in design, inter-agent misalignment, verification. [high]
9. Handoff context loss is the central failure (Cognition: share full traces, actions carry implicit decisions). Mitigation is contracts + shared durable state, not more chat. [med]
10. Cross-agent prompt injection is real and propagates (Prompt Infection; Microsoft red team 2026: cross-domain injection is the top initial-access vector). Treat every agent message as untrusted input. [high]

## Per-protocol table
| Protocol | Layer | Standardizes | Status / adoption | Hype vs shipped | Conf |
|---|---|---|---|---|---|
| MCP 2026-07-28 | agent-to-tool/context | JSON-RPC; tools/resources/prompts; stateless requests, `server/discover`; tasks extension (async, poll, input); MRTR (`input_required` + retry with `inputResponses`) replaces server-initiated elicitation/sampling; OAuth (Client ID Metadata Docs preferred, DCR deprecated); OTel trace in `_meta`; cache hints `ttlMs`/`cacheScope` | AAIF (LF) since Dec-2025; de facto tool standard; 12-month deprecation policy | Shipped, ubiquitous. Tasks are now an extension, so async support varies per server. Agents-as-MCP-servers works but sync-shaped | high |
| A2A v1.0.1 | agent-to-agent | Agent Card at `/.well-known/agent-card.json`, signed cards; Task lifecycle (`TASK_STATE_*`); Message/Part/Artifact; streaming; push notifications; extended card; multi-tenant; `tasks/list` cursor paging; auth schemes | LF project (donated 23-Jun-2025); 1.0 12-Mar-2026, 1.0.1 late May; Java SDK 1.0 final; 150+ orgs claimed | Spec and SDKs shipped. Cross-vendor open-internet discovery largely unproven; mostly intra-enterprise | high (spec) / med (adoption) |
| ACP (IBM/BeeAI) | agent-to-agent REST | REST messaging, async | Merged into A2A, repo archived | Dead as separate standard | med-high |
| AG-UI | agent-to-user app | Event stream (messages, tool calls, state deltas, HITL) | CopilotKit-led; integrations with ADK, MS Agent Framework, LlamaIndex, Agno; A2A supported in matrix; $27M Series A reported May-2026 | Shipped, vendor-metrics only; reliability questions raised in Aug-2026 analysis | med |
| ANP, Agent Protocol | decentralized identity / REST task API | not researched | not researched | unknown | low |
| AGENTS.md | repo instructions | convention file | AAIF project, 60k+ repos claimed | shipped, simple | med |
| Vendor SDK handoffs (OpenAI Agents SDK, Claude Agent SDK subagents, etc.) | in-process | handoff/subagent primitives | widely used | not interoperable protocols | low (not re-verified) |

Notes on what MCP/A2A do NOT standardize: shared memory/blackboard, team topology, delivery guarantees across restarts, cost/budget propagation, task decomposition. MCP 2026-07-28 removed SSE resumability: a broken stream loses the in-flight request and the client must reissue (high).

## Messaging patterns
- Request/response (sync): simplest; blocks the caller; fine for short tool-like calls. MCP classic.
- Async task + poll (MCP tasks ext, A2A Task): durable handle, `get`/`list`/`cancel`; A2A tasks are non-restartable (new task or `referenceTaskIds` for follow-ups). Poll is the robust default; push/webhook as optimization. [high]
- Streaming events (A2A `statusUpdate`/`artifactUpdate`, AG-UI): good for UI; stream closure = completion in A2A v1; no replay in MCP now, so keep truth in a log, not the stream. [high]
- Input-required interrupt (MCP MRTR, A2A `INPUT_REQUIRED`/auth-required states): a task pauses, asks parent or human, resumes by retry. Maps cleanly to human-in-the-loop. [high]
- Mailbox/inbox: per-agent durable queue, sender appends, receiver drains at turn boundaries. Not standardized by A2A/MCP; common in coding-agent harnesses. [med]
- Pub-sub / event log: append-only, replayable; enables audit, resume, backpressure via consumer cursors. Not in the protocols; build it. [med]
- Blackboard / shared state: files, git worktrees, a task board. The pragmatic cross-agent context channel; avoids telephone effect. Needs ownership/locking. [med]
- Handoff (control transfer) vs delegation (parent retains control): Cognition argues for single-threaded context by default; parallel readers (research, review) are fine, parallel writers conflict. [med]
- Structured output as contract: JSON Schema in/out per task (MCP 2026-07-28 allows full JSON Schema 2020-12 for `outputSchema`); validate before the next agent starts. [med]
- Cancellation: A2A cancel task; MCP tasks cancel; must propagate down delegation chains and clean up worktrees/processes (spec does not enforce propagation). [med]
- Backpressure: no protocol support; implement via bounded queues, max concurrent agents, token/cost budgets. [med]

## Failure modes and mitigations
| Failure | Evidence | Mitigation |
|---|---|---|
| Context loss at handoff | Cognition: subagents given only a task string diverge (Flappy Bird example); implicit decisions conflict [med, blog, excerpt only] | Pass references to shared artifacts + decisions log, not summaries; let child read parent trace on demand; structured briefs with constraints/non-goals |
| Telephone effect / cascading trust | Practitioner posts; shared blind spots with same base model [low] | Verify against artifacts (tests, diffs), independent verifier on different model/context, provenance on claims |
| Over-communication / token cost | Anthropic: ~15x tokens multi-agent vs chat; tokens explain 80% of eval variance; only worth it for high-value parallelizable tasks [high] | Budgets per task, cheap models for routine workers, scale effort rules in prompt, single agent by default |
| Taxonomy of failures | MAST (arXiv 2503.13657, NeurIPS 2025): 14 modes in design, inter-agent misalignment, verification; 1600+ traces, kappa 0.88 [high] | Explicit verification stage, role/termination criteria, avoid free-form chat loops |
| Cross-agent prompt injection | Prompt Infection (arXiv 2410.07283): self-replicating injection across LLM agents; Microsoft AI Red Team (4-Jun-2026): cross-domain injection top initial access, memory poisoning persists [high] | Rule of Two (Meta, 31-Oct-2025): no agent combines untrusted input + sensitive data + external action; sanitize/label inter-agent messages as data; least-privilege tools per agent; signed Agent Cards for identity; human gate on risky actions |
| Lost in-flight work on transport failure | MCP 2026-07-28 drops stream resumability [high] | Durable task state outside the transport |

Gap: no controlled study of handoff loss or A2A-message injection rates found (high that none surfaced in these searches).

## Implications for a new orchestration tool (ensemble)
1. Do not invent a wire protocol. Internal model = A2A-shaped (Task, Message, Part, Artifact, states incl. input-required, cancelled), persisted in an append-only event log; expose it over A2A v1 and MCP as thin adapters later. [rec]
2. Be an MCP server first (cheap, ubiquitous): tools like `delegate`, `task_status`, `task_result`, `send_message`, `ask_human`. Use the tasks extension shape (handle + poll + update) but don't rely on clients supporting it; provide a plain polling tool as fallback. [rec]
3. Source of truth is durable state (log + files/git worktree per agent), never the stream or a chat window. Streams are views. Resume = replay log. [rec]
4. Default topology: orchestrator with parallel read-only/research workers, serial or isolated-worktree writers. Make "single agent" a first-class cheap path. [rec]
5. Brief contract: every delegation carries goal, constraints, non-goals, done-criteria, output JSON Schema, budget (tokens/time), refs to artifacts. Validate output against schema; reject and retry before passing downstream. [rec]
6. Mailbox per agent with turn-boundary delivery, plus an interrupt channel (cancel, input-required) that always works; cancellation propagates to children. [rec]
7. Human-in-the-loop = the `input_required` state, surfaced to one inbox with one-tap answers; same mechanism for agent-to-agent questions. [rec]
8. Security: tag every inter-agent message with provenance and trust level; per-agent capability sets enforcing Rule of Two; no auto-forwarding of untrusted content into privileged agents; audit via OTel trace context (`traceparent` in `_meta`). [rec]
9. Cost controls as protocol fields: budget in, usage out per task, global concurrency cap, backpressure by bounded queues. [rec]
10. Track spec churn: MCP deprecation policy gives 12 months; A2A went 0.3 to 1.0 with breaking changes. Isolate protocol code behind an adapter layer; pin versions. [rec]

## Sources
- MCP changelog 2026-07-28 (primary): https://modelcontextprotocol.io/specification/2026-07-28/changelog (fetched 16-Dec-2026)
- MCP draft changelog: https://modelcontextprotocol.io/specification/draft/changelog
- A2A releases (primary): https://github.com/a2aproject/A2A/releases
- A2A what's new in v1 (primary): https://raw.githubusercontent.com/a2aproject/A2A/main/docs/whats-new-v1.md
- A2A announcing 1.0: https://raw.githubusercontent.com/a2aproject/A2A/main/docs/announcing-1.0.md
- LF A2A one-year release (9-Apr-2026): https://www.linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year
- Google OSS blog A2A anniversary (Apr-2026): https://opensource.googleblog.com/2026/04/a-year-of-open-collaboration-celebrating-the-anniversary-of-a2a.html
- LF Agentic AI Foundation (9-Dec-2025): https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation
- TechCrunch AAIF: https://techcrunch.com/2025/12/09/openai-anthropic-and-block-join-new-linux-foundation-effort-to-standardize-the-ai-agent-era/
- IBM ACP page: https://research.ibm.com/projects/agent-communication-protocol ; merge coverage (secondary): https://safeguard.sh/resources/blog/agent-communication-protocol-explained-rest-based-agent-messaging-and-its-merge-into-a2a
- AG-UI repo: https://github.com/ag-ui-protocol/ag-ui ; MarkTechPost (21-May-2026, secondary): https://www.marktechpost.com/2026/05/21/how-copilotkit-is-redefining-the-agentic-ai-stack-in-2026/
- Anthropic multi-agent research system: https://www.anthropic.com/engineering/multi-agent-research-system
- Cognition, Don't Build Multi-Agents: https://cognition.ai/blog/dont-build-multi-agents
- MAST: https://arxiv.org/abs/2503.13657
- Prompt Infection: https://arxiv.org/abs/2410.07283
- Meta Agents Rule of Two (31-Oct-2025): https://ai.meta.com/blog/practical-ai-agent-security/
- Microsoft AI Red Team taxonomy update (4-Jun-2026): https://microsoft.com/en-us/security/blog/2026/06/04/updating-taxonomy-failure-modes-agentic-ai-systems-year-red-teaming-taught-us
- NIST RFI multi-agent security paper: https://arxiv.org/pdf/2603.09002.pdf
