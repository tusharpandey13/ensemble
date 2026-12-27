# Changing a running ensemble

How a running ensemble changes its own skills, wakes, models and code, one component at a time, while the work goes on. Companion to [DESIGN.md](DESIGN.md) ("the running system changes through one door") and [REPLACEMENT.md](REPLACEMENT.md).

## Why

In its first 36 hours the bootstrap was changed about 20 times by operator messages and about 14 times by commits, and only 3 of those changes had a measured effect. One change was wrong and was undone within two minutes. Two rules were adopted with no source in the owner's words. The system changes while it runs either way. This process makes each change one component, one record, one claim that is checked, and one prepared way back, and keeps it cheap enough to be used.

## Roles

| Role | Who | Does | Never |
|---|---|---|---|
| Detector | code: the turn extractor, `ens check`, the claim check | Turns transcripts and the log into observations, anomalies and counts per failure class | Judges or edits |
| Observer | a standing observer agent (Opus) | Files findings, writes change records, makes class 0-1 changes, runs shadows and reviews | Edits what it is judged by |
| Critic | a fresh Opus agent per class 2-3 change | Attacks the record and the diff: unsupported claim, blast radius, revert | Reads the observer's reasoning before forming its own |
| Approver | the design lead for class 2-3; the owner, through the leader, for class 4 | Writes a `go` line on the change record | Approves without a metric and a revert |
| Program | leader, backends, workers | Keep running, and learn of a change through their skill and a re-read notice | Change their own skills (they file skill feedback) |

## The change record

Every change, including an operator's message, is one record in the observer's `CHANGES.jsonl`. It is written through a validated appender, like the log, never by hand. These fields are written before the change ships:

`id, component, class, finding_ids, evidence, hypothesis, metric, guards, min_events, rollout, revert {commit, reread_notice, state_to_rebuild, compat_test}, review_after`

Later lines on the same id record `go`, `shadow`, `switched`, `reviewed {before, after, n, verdict}` and `reverted`.

The metric comes from a fixed catalogue. Adding a metric is its own class-2 change, so a change can't bring a metric chosen to fit it.

**Enforcement.** A commit hook on the program repo rejects changes to skills, heartbeats, watches or model settings whose message has no change id. The extractor flags operator messages to coordinators that carry none. The hook is the first class-2 change.

## Detection

- **Signals come from code:**
  - extractor observations: turn, trigger, tools, cost, log appends, model, skill version;
  - `ens check` errors;
  - claim checks: a "done", "passed" or "started" told to the owner without a matching log line or parsed log;
  - owner signals: an owner message that asks "what is happening" or "why", or repeats an instruction, opens a finding by itself. People find most silent failures.
- **Findings** carry a class from a living failure taxonomy, a count and `detected_by`.
- **A change is triggered by** a class seen in at least two distinct sessions or days, or by one owner-visible harm:
  - a wrong fact told to the owner;
  - machine work handed to the owner;
  - a choice made without authority;
  - a stall the owner found first.

  A single incident with no harm is only recorded.

## Classes and approval

| Class | What | Approves | Rollout |
|---|---|---|---|
| 0 | The observer's own data: extractor fields, findings, metric views | observer | extractor tests |
| 1 | Skill wording that keeps every limit, permission and responsibility exactly as it is: clarity, order, examples, removing duplicates; word count flat or lower. This includes rewording a ground rule without changing its limit | observer | replay of the affected cases, then switch |
| 2 | Deleting or loosening any limit, "never" line or authority; adding authority or a responsibility. Persona text is class 2, because it carries authority: it says who decides what. A ground rule is added only from a recorded finding, and a new limit is class 2; runtime (wakes, watches, heartbeats, models, context policy); the event alphabet; the metric catalogue; how, or how often, the owner is asked | design lead | replay, fresh critic, switch with the revert armed |
| 3 | A code component that takes a responsibility from the backend or the leader ([REPLACEMENT.md](REPLACEMENT.md)) | design lead | contract, tests through the job queue, critic, shadow with a coverage gate |
| 4 | Host, floor, notices, root, permissions, the constitution, anything outward-facing | owner, as one card item | its own plan, then as class 3 |

When a change fits two classes, the higher one applies. A change to how much a day of neglect costs, or to a goal's value, is a program decision the leader takes on the record, not a system change, and it needs no change record. The owner's own rules go to the program as commands; they don't go through this table.

## Rollout

1. **Replay cases.** Each case is cut from a real turn. It holds a trimmed prefix (the skill, a log slice under 30k tokens, the triggering message) and a code-checked expectation on the first tool calls, including a must-not, for example "doesn't record an answer the owner didn't give". The tools are stubbed: the check reads the calls and doesn't run them. The set starts with the harm incidents of the first run and grows by one case per new harm finding. Harm cases must pass all three of three runs on the production model, other cases 1 of 1. Each case has a cost ceiling, and so does the whole set for one change.
2. **Shadow (class 3).** The component runs check-only beside the backend, on the same log. Its writes are stubbed. Each divergence is recorded as code wrong, agent wrong or ambiguous. The gate is coverage, not time:
   - a replay of the whole historical log;
   - a list of which known incidents it catches and which it misses;
   - injected cases for rare events: cycles, cleared pins, unsent items;
   - one live day with no "code wrong".
3. **Switch.** One commit installs the component together with the skill text that hands the responsibility over. The affected coordinator gets a re-read notice. The leader is one agent, so it gets no canary, and while there is only one backend neither does it: the switch happens with the revert armed and the guards watched for 24 hours. Worker skills can be canaried: new runs get the new skill, and runs in flight finish on theirs. With several backends, a backend persona change can be canaried on one backend first, and the rest follow once its guards hold.

## Verification and rollback

- **Review.** At `review_after`, code computes the metric and the guards from observations and the log, split by skill version.
  - Fewer than `min_events` relevant events: the verdict is `inconclusive` and the change stays until the next review.
  - Otherwise it is kept if the metric moved as stated and no guard regressed, and reverted if not.

  The observer reverts class 0-1 changes itself; for class 2-3 it proposes the revert.
- **Guards** use only checks that existed before the change, so a stricter checker isn't reverted for finding more. They cover owner-visible harms, owner commands that produced nothing, coordination cost per idle hour, and the rubric dimensions the change touches.
- **Kill switch.** If a class 2-3 change produces a new kind of owner-visible harm within 24 hours, or crosses a guard line set in its record, the observer runs the prepared revert at once and reports afterwards.
- **A revert names** the commit, the re-read notice for long-lived agents, the state the old skill must rebuild, and a test that the old skill can read the lines the new component wrote.
- **The outer check** is the daily [RUBRIC.md](RUBRIC.md) scorecard. A dimension that drops to F names the changes switched in that window.

## Drift and self-reinforcing mistakes

- **The editor is not the judge.** The observer can't edit:
  - the extractor's metric code or the metric catalogue;
  - replay expectations;
  - the rubric or taxonomy merges;
  - its own brief or the log.

  Changes to those are class 2.
- **Attribution.** One change in flight per component, and at most two in the whole system.
- **Subtractive, but not alone.** Class 1 edits keep word counts flat or lower. A weekly pass proposes deleting rules that never fired or that conflict, and each deletion is class 2.
- **Failures are remembered.** A reverted change comes back only with new evidence, cited in its new record.
- **Error budget.** The baseline is the first week's harm rate under this process. Above it, only reverts and harm fixes ship.
- **Meta-review.** Each week a fresh critic reads the kept and reverted changes and the findings behind them, and reports to the design lead.

## Observer operations

- **Wakes.** A few fixed heartbeats a day, a watch on guard lines, and messages from the design lead; never a short clock.
- **Memory.** Each wake starts from the change records, the findings and the metrics, not from its own memory. It compacts at a set size.
- **Cost.** A daily cost cap covers replays too. Past the cap the observer only reviews and reverts, and it reports.
- **Approvals.** No class 2-3 change ships without a recorded `go`.

## Relation to the kernel

The end state is unchanged: a kernel that owns every mechanical rule, verified where it carries authority, and calls models for judgment. Each kernel part arrives as a change under this process, in the order of [REPLACEMENT.md](REPLACEMENT.md). The separable parts come first, one at a time. The effect-carrying parts come as one verified unit: run supervisor, outbox, sittings and admission. The event alphabet the TypeScript core learned from the running log becomes the contract for the Rust `step`. The switch is gated on both deriving the same state from the live log.
