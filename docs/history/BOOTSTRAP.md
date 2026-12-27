# Ensemble bootstrap (skills only)

**Draft for review, 17-Dec-2026.** This is the part of the [design](DESIGN.md) that runs today using only agents and skills: no new code. It gets stalled work moving now, and the full system replaces it piece by piece later.

## Three roles, three skills

| Agent | Skill | Does | Never |
|---|---|---|---|
| **Leader**: your chat | [ens-lead](../bootstrap/skills/ens-lead/SKILL.md) | Turns your words into typed commands in the ledger. Decides at the very high level: which goals, their values, their owners, and shelving only when necessary, with the reason recorded. Delegates aggressively, judges results not how, answers from the record, and builds the one card you get from the items backends queue. | Do work, relay status or errors, invent facts, decide what is a backend's, answer for you |
| **Backend**: one per priority; no one reads its chat | [ens-backend](../bootstrap/skills/ens-backend/SKILL.md) | Owns one goal: decides at the medium level (milestones, plan, tasks, mitigation), starts and watches its workers, enforces holds, budgets and memory, queues owner items for the leader. Until goals are split off, one backend owns the rest and works them in score order | Talk to you, answer permission prompts, act on memory instead of the ledger, touch another goal's work |
| **Workers and judges**: one per task, or per decision | [ens-worker](../bootstrap/skills/ens-worker/SKILL.md) | Do one task from a brief file, deciding how at the low level, and write one result file. A judge picks one option from a menu. | Talk to anyone, ask you anything, wait on a prompt, run heavy work |

```mermaid
flowchart LR
  you([You]) -- chat --> lead[Leader]
  lead -- Cmd lines --> ledger[(ledger.jsonl)]
  lead -- nudge --> backend[Backend per goal]
  hb[Sentinel watches<br/>+ daily heartbeat] --> backend
  backend <--> ledger
  backend -- create --> workers[Workers / judges]
  workers -- result files --> backend
  backend -- CARD, DONE, FAILED --> lead
  backend -- sitting ready --> phone([Phone])
  backend -- board --> gh[GitHub board issue]
```

## How it hangs together

- **The ledger is the only truth.** It is an append-only JSONL file in the program folder, committed to git after every tick. Every line is written with `date`, so no model writes a time. The leader writes your commands and its own very-high-level decisions to it; a backend writes the events for its own goal.
- **Your chat reads the record directly.** The leader answers from the ledger and the board, so it can't report work that isn't recorded.
- **Workers are created by the backend,** so their finish notices go to the backend's chat and never to yours.
- **Every wait is a watch.** The backend arms a Sentinel watch for each thing it waits on: a worker's time budget, the file an owner step writes, a hold's end, a due sitting. Sentinel checks them in code every minute and wakes the backend only when one fires. Your messages wake it through the leader's nudge, and finished workers through Paseo's notices. A daily heartbeat is the safety net. Each wake starts from `ens state` and the board, not from memory, and the harness compacts a long-lived agent's context at a set size. Sittings are flexible: one is offered when queued items block the top goal or have waited 4 hours, at most twice a day, or whenever you ask.
- **Every loop has a budget:** 2 failed runs, 3 handoffs, 3 infra kills, then 2 judge calls. After that it becomes your decision.
- **Holds have a scope and an end.** Only `HoldSet` lines in the ledger stop work; nothing remembered does.
- **Each skill is a persona, short ground rules and a mechanics reference.** The persona says who the role is, what it cares about and what it lets go of, built around the one artifact code puts in front of it each turn: the leader's priority board, a backend's goal header, a worker's brief. The ground rules are a few hard limits kept apart from it. The mechanics reference holds the command syntax. A backend's start prompt names its one goal.
- **Skills give goals, authority and hard limits, not steps.** Skills written as step-by-step scripts produced rule-following with bad outcomes in the first run: ticks that recorded "unchanged" to the log, "not recorded" as an answer, an answer recorded on the owner's behalf. Mechanics live in the `ens` command instead: it validates every log line, derives state, and reports cleared waits, cycles and stalls.

## Coverage of v0.8

| v0.8 feature | Bootstrap | How |
|---|---|---|
| Clean chat: one reply per message, facts from the record | ✅ | Leader skill |
| Workers: one per task, no messaging, structured result | ✅ | Worker skill, created by the backend |
| Judgment through one interface, with a legal-move menu | ✅ | A fresh judge per decision |
| Owner items of four kinds, a preflight at send time, sittings, a phone notice | ✅ | Backend skill and ntfy |
| Planning as a task; the plan lists your items up front; planning misses | ✅ | Backend skill |
| Merge on pass, deploy gated | ✅ | Backend skill and `CONSTITUTION.md` |
| Board on GitHub, edited only on change | ✅ | Backend skill |
| One record, times from the clock | 🟡 | `date` in every write. Nothing detects an edit. |
| Holds, score order, budgets, memory admission | 🟡 | Applied by the backend model each tick, not by code. The prioritizer ([REPLACEMENT.md](REPLACEMENT.md) step 1b) moves the score, header and alarms into code |
| Permission prompts never reach you, and never stall work overnight | 🟡 | The host's deny gate and floor. The backend cancels a worker's stuck turn when Paseo reports it and checks every running worker each tick; repeats become one owner item. The leader clears a stuck backend on your next message, so a stuck backend can wait until then. |
| Watchdog and reconcile after restarts | 🟡 | Each tick, plus the host's existing watchdog for errored agents |
| Your GitHub comments as input | ❌ | Later |
| Verified core, outbox, per-run sandbox, state repo view, digest | ❌ | The full build |

## Known risks, and what watches them

| Risk | Watch |
|---|---|
| The backend misapplies a rule, or loses track | It starts every turn from the ledger. The leader nudges a backend when its newest ledger line is more than 40 minutes old while a run is open. The judge and budgets bound every loop. |
| A model writes a wrong fact into the ledger | Every result is checked against the task's done-checks by the backend, not taken on trust | <!-- polish:allow SESSION_REF -->
| The backend's context grows | The harness compacts it at a set size; every wake starts from `ens state`. Its memory has no authority. |
| False test results reach the owner | A claim of test results that reaches the owner cites a log the core parsed (exit code and counts), not a summary. |
| A prompt shows on your phone before the backend stops the worker | Workers follow the gate's rules to avoid prompts. At most one tick of exposure. |

## Setting it up

0. Send a test notice to the owner's phone and run one test suite through the sanctioned runner. Don't start the program until both work: without them, machine work lands on the owner and cards go unseen.
1. Install the three skills where the program's agents run. Each holds a persona, ground rules and a mechanics reference.
2. Create the program folder:
   - `ledger.jsonl`
   - `BOARD.md`
   - `CONSTITUTION.md`, with the deny list and an auto-take list that starts empty
   - `briefs/`
   - `results/`
3. Start the backend with its daily heartbeat and a start prompt that names its one goal, then start the leader chat. Both run on Opus: the backend plans, re-checks waits and decides open items at its level, and the leader reads intent, investigates, steers and decides at the very high level, never at the backend's. Workers run on Sonnet; planning and judging runs on Opus. Switching models is a measured change ([EVOLUTION.md](EVOLUTION.md)).
4. Load the current work as goals and let the backend plan it. The first sitting follows.

About an hour, with no new code.

## Decisions needed

Reply like a sitting, for example "1A 2A 3A".

1. **Set it up now.**
   - A) go (suggested)
   - B) change first
2. **Sitting times.**
   - A) 09:00 and 18:00 (suggested)
   - B) other times
3. **Workers at once.**
   - A) as many as memory allows, capped at 3 (suggested)
   - B) 1
