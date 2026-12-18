# Ensemble bootstrap (skills only)

**Draft for review, 17-Dec-2026.** This is the part of the [design](DESIGN.md) that runs today using only agents and skills: no new code. It gets stalled work moving now, and the full system replaces it piece by piece later.

## Three agents, three skills

| Agent | Skill | Does | Never |
|---|---|---|---|
| **Lead**: your chat | [ens-lead](../bootstrap/skills/ens-lead/SKILL.md) | Turns your words into typed commands in the ledger. Answers status from the ledger and board. Shows the backend's cards exactly as written. | Do work, start or stop agents, invent facts |
| **Backend**: no one reads its chat | [ens-backend](../bootstrap/skills/ens-backend/SKILL.md) | Runs the commands, plans goals into tasks, starts and watches workers, enforces holds, priority, budgets and memory, builds sittings, keeps the board | Talk to you, answer permission prompts, act on memory instead of the ledger |
| **Workers and judges**: one per task, or per decision | [ens-worker](../bootstrap/skills/ens-worker/SKILL.md) | Do one task from a brief file and write one result file. A judge picks one option from a menu. | Talk to anyone, ask you anything, wait on a prompt, run heavy work |

```mermaid
flowchart LR
  you([You]) -- chat --> lead[Lead]
  lead -- Cmd lines --> ledger[(ledger.jsonl)]
  lead -- nudge --> backend[Backend]
  hb[Sentinel watches<br/>+ daily heartbeat] --> backend
  backend <--> ledger
  backend -- create --> workers[Workers / judges]
  workers -- result files --> backend
  backend -- CARD, DONE, FAILED --> lead
  backend -- sitting ready --> phone([Phone])
  backend -- board --> gh[GitHub board issue]
```

## How it hangs together

- **The ledger is the only truth.** It is an append-only JSONL file in the program folder, committed to git after every tick. Every line is written with `date`, so no model writes a time. The lead writes only your commands to it; the backend writes everything else.
- **Your chat reads the record directly.** The lead answers from the ledger and the board, so it can't report work that isn't recorded.
- **Workers are created by the backend,** so their finish notices go to the backend's chat and never to yours.
- **Every wait is a watch.** The backend arms a Sentinel watch for each thing it waits on: a worker's time budget, the file an owner step writes, a hold's end, a due sitting. Sentinel checks them in code every minute and wakes the backend only when one fires. Your messages wake it through the lead's nudge, and finished workers through Paseo's notices. A daily heartbeat is the safety net. Sittings are flexible: one is offered when queued items block the top goal or have waited 4 hours, at most twice a day, or whenever you ask.
- **Every loop has a budget:** 2 failed runs, 3 handoffs, 3 infra kills, then 2 judge calls. After that it becomes your decision.
- **Holds have a scope and an end.** Only `HoldSet` lines in the ledger stop work; nothing remembered does.
- **The backend's turn is a fixed tick:**
  1. load
  2. commands
  3. reconcile
  4. prompts
  5. holds
  6. budgets
  7. starts
  8. sitting
  9. board
  10. close

  The skill lists the exact steps.

## Coverage of v0.8

| v0.8 feature | Bootstrap | How |
|---|---|---|
| Clean chat: one reply per message, facts from the record | ✅ | Lead skill |
| Workers: one per task, no messaging, structured result | ✅ | Worker skill, created by the backend |
| Judgment through one interface, with a legal-move menu | ✅ | A fresh judge per decision |
| Owner items of four kinds, a preflight at send time, sittings, a phone notice | ✅ | Backend skill and ntfy |
| Planning as a task; the plan lists your items up front; planning misses | ✅ | Backend skill |
| Merge on pass, deploy gated | ✅ | Backend skill and `CONSTITUTION.md` |
| Board on GitHub, edited only on change | ✅ | Backend skill |
| One record, times from the clock | 🟡 | `date` in every write. Nothing detects an edit. |
| Holds, priority, idle capacity, budgets, memory admission | 🟡 | Applied by the backend model each tick, not by code |
| Permission prompts never reach you, and never stall work overnight | 🟡 | The host's deny gate and floor. The backend cancels a worker's stuck turn when Paseo reports it and checks every running worker each tick; repeats become one owner item. The lead clears a stuck backend on your next message, so a stuck backend can wait until then. |
| Watchdog and reconcile after restarts | 🟡 | Each tick, plus the host's existing watchdog for errored agents |
| Your GitHub comments as input | ❌ | Later |
| Verified core, outbox, per-run sandbox, state repo view, digest | ❌ | The full build |

## Known risks, and what watches them

| Risk | Watch |
|---|---|
| The backend misapplies a rule, or loses track | It starts every turn from the ledger. The lead nudges the backend when its newest ledger line is more than 40 minutes old while a run is open. The judge and budgets bound every loop. |
| A model writes a wrong fact into the ledger | Every result is checked against the task's done-checks by the backend, not taken on trust | <!-- polish:allow SESSION_REF -->
| The backend's context grows | It writes a handoff file and compacts at about 60%. Its memory has no authority. |
| A prompt shows on your phone before the backend stops the worker | Workers follow the gate's rules to avoid prompts. At most one tick of exposure. |

## Setting it up

1. Install the three skills where the program's agents run.
2. Create the program folder:
   - `ledger.jsonl`
   - `BOARD.md`
   - `CONSTITUTION.md`, with the deny list and an auto-take list that starts empty
   - `briefs/`
   - `results/`
3. Start the backend with its daily heartbeat, then start the lead chat. Both run on Opus: the backend plans, re-checks waits and decides open items, and the lead reads intent and answers status. Workers run on Sonnet; planning and judging runs on Opus.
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
