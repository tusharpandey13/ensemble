# Replacing the agentic backend, one part at a time

The bootstrap runs ens with three skills: a lead chat, a backend agent and workers. The static design ([DESIGN.md](DESIGN.md), [MACHINE.md](MACHINE.md)) moves every mechanical rule into a verified kernel and calls a model only for judgment. <!-- polish:allow SESSION_REF -->

We get there by replacement, not a cutover. Each step takes one responsibility away from the backend agent and gives it to code, while the program keeps running. The ledger stays the record throughout. A step is done when the backend's skill no longer describes that responsibility, and the scorecard shows no regression on [RUBRIC.md](RUBRIC.md).

## Order

Ranked by owner-visible harm prevented per unit of work, as measured on the first run. Each step depends only on the steps above it.

| # | Part | Replaces in the backend skill | Failures it ends | Status |
|---|---|---|---|---|
| 0 | **Capabilities: a sanctioned runner and notice delivery.** Agents run test suites and heavy jobs through a runner the host allows. A test notice is delivered at program start, and a failed notice raises an alarm the lead and the board carry. Host changes, so each is an owner item. | "needs_job becomes an owner item", "phone notices are failing" on cards | The owner as test runner (pasted output, commands that did nothing), cards nobody was told about, pins made without a green run | Next |
| 1 | **Core: validated log and derived state.** One `ens` command: `append` checks the event name and fields, stamps the time and rejects anything else; `state` reduces the ledger into goals, tasks, runs, waits, holds and items; `check` lists anomalies. Waits are typed (`{"task"}`, `{"item"}`, `{"run"}`, `{"pin"}`, `{"sitting_step"}`, `{"file"}`, `{"at"}`); untyped waits are rejected. Budgets are counted per task family. Checks include cleared waits, wait cycles across tasks, pins and sitting steps, items never put on a card, an idle box with open work, and families past their cap. The first slice of the kernel's `step(state, event)`. | Ledger template, event names, board, "re-check every waiting task", budget counting | Invented times, drifting field names, events outside the alphabet, a stale board, a cleared wait nobody picks up, a cycle of waits, runs with no end line, items never closed or never sent, loops past their budget | Built for item and task waits; a replay of the first run's log catches none of its lost wakes, because those waited on pins, sitting steps and free text. Extend, then deploy |
| 2 | **Wake gate.** After each append, the core decides whether the backend has anything to do: a command, a cleared wait, a deadline, a finished run. It arms the watches and wakes the backend with the reason. | "Every wait is a watch", idle ticks | Polling, idle model turns, lost wakes | |
| 3 | **Lead `submit`.** The lead keeps reading intent and investigating. A typed `submit` validates each command against the core before it is recorded. An answer carries the owner's verbatim words. A rule carries the quote of the owner's rule command and nothing more than the named limits. | Command template | Malformed commands, answers recorded for the owner, rules with words the owner didn't say | |
| 4 | **The effect-carrying unit: run supervisor, admission, sittings, outbox.** Starts, reconciles and archives workers and judges; clears their permission prompts; enforces time and retry budgets; admits by memory, run limit, owned paths, holds and rank; decides when a sitting is due, which items go on it, and the card's layout; every effect leaves through the outbox. Built together in Rust with Stateright on the real `step`, shadowed against the live log, switched as one change. Only the wording of each item is left to judgment. | Reconcile, prompts, budgets, archiving, starting work, holds, sittings, messages to the lead | Stuck workers, orphan agents, overload, priority mistakes, cards with unnumbered questions | |

After step 4, the backend agent is left with planning, briefs, judging and item wording: the oracle in [MACHINE.md](MACHINE.md).

## Rules for each step

- The new part reads and writes the same `ledger.jsonl`. No migration and no downtime.
- It ships with the backend skill change that hands the responsibility over, in the same commit.
- It runs beside the agent first, in check-only mode, and reports where the agent's work differs from its own, each difference classed as code wrong, agent wrong or ambiguous. It takes over on coverage, not on time: a replay of the whole historical log that names which known incidents it catches and which it misses, injected cases for rare events, and at least one live day with no "code wrong". <!-- polish:allow SESSION_REF -->
- Each step is a change record under [EVOLUTION.md](EVOLUTION.md): a metric, guards, a prepared revert, and the approval its class needs.
- Builds and test suites go through the job queue.
- The recovery runbook gains a line for the new part and how to turn it off.
