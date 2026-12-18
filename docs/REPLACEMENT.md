# Replacing the agentic backend, one part at a time

The bootstrap runs ens with three skills: a lead chat, a backend agent and workers. The static design ([DESIGN.md](DESIGN.md), [MACHINE.md](MACHINE.md)) moves every mechanical rule into a verified kernel and calls a model only for judgment. <!-- polish:allow SESSION_REF -->

We get there by replacement, not a cutover. Each step takes one responsibility away from the backend agent and gives it to code, while the program keeps running. The ledger stays the record throughout. A step is done when the backend's skill no longer describes that responsibility, and the scorecard shows no regression on [RUBRIC.md](RUBRIC.md).

## Order

Ranked by failures prevented per unit of work. Each step depends only on the steps above it.

| # | Part | Replaces in the backend skill | Failures it ends | Status |
|---|---|---|---|---|
| 1 | **Core: validated log and derived state.** One `ens` command: `append` checks the event name and fields, stamps the time and rejects anything else; `state` reduces the ledger into goals, tasks, runs, waits, holds and items; `check` lists anomalies. Waits become typed (`{"task"}`, `{"item"}`, `{"pin"}`, `{"file"}`, `{"at"}`), so the core knows when one clears. The first slice of the kernel's `step(state, event)`. | Ledger template, event names, board, "re-check every waiting task" | Invented times, drifting field names, events outside the alphabet, a stale board, a cleared wait nobody picks up, a cycle of waits, runs with no end line, items never closed | Next |
| 2 | **Wake gate.** After each append, the core decides whether the backend has anything to do: a command, a cleared wait, a deadline, a finished run. It arms the watches and wakes the backend with the reason. | "Every wait is a watch", idle ticks | Polling, idle model turns, lost wakes | |
| 3 | **Run supervisor.** Starts, reconciles and archives workers and judges; clears their permission prompts (cancel and AUTO-DENIED); enforces time and retry budgets. | Reconcile, prompts, budgets, archiving | Stuck workers, orphan agents, budget overruns found late | |
| 4 | **Admission and order.** Memory headroom, run limit, owned-path overlap, holds, goal and task rank. | Starting work, holds | Overload, priority mistakes | |
| 5 | **Sittings.** When a sitting is due, which items go on it, the card's layout, the phone notice and `NoticeFailed`. The model writes only each item's wording. | Sittings, messages to the lead | Cards nobody is told about, unnumbered questions on a card | | <!-- polish:allow SESSION_REF -->
| 6 | **Lead `submit`.** The lead keeps reading intent; a typed `submit` tool validates each command against the core before it is recorded. | Command template | Malformed commands, answers recorded for the owner | |

After step 6, the backend agent is left with planning, briefs, judging and item wording: the oracle in [MACHINE.md](MACHINE.md).

## Rules for each step

- The new part reads and writes the same `ledger.jsonl`. No migration and no downtime.
- It ships with the backend skill change that hands the responsibility over, in the same commit.
- It runs beside the agent first, in check-only mode, for at least one day: it reports where the agent's work differs from its own. It takes over when the report is clean. <!-- polish:allow SESSION_REF -->
- Builds and test suites go through the job queue.
- The recovery runbook gains a line for the new part and how to turn it off.
