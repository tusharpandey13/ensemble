# Ensemble bootstrap ("ens")

**Draft for review, 17-Dec-2026.** This is the smallest part of the [design](DESIGN.md) that can run today: one script and three instruction files. It exists to get stalled work moving now. The full system gets built later, on top of it.

## In one page

- **`ens` is a small Python script,** using only the standard library. It owns the record, the rules and the timer. Agents and the front chat only *call* it. They never edit its files and never decide what runs next.
- **A ledger file is the only truth.** `ens` writes one line per event and stamps the time itself. Each line carries the hash of the line before it, so an edit by anyone else is detected. Status is computed from the ledger.
- **A tick runs every minute.** It is plain code with no model. Each tick it checks on running agents, starts work that is ready, ends expired holds, and opens sittings.
- **Three instruction files:**
  - the **lead skill**, for your chat
  - the **worker brief**, the template every worker starts from
  - the **judge brief**, for the rare judgment call
- **The event names match [MACHINE.md](MACHINE.md),** so the real kernel can later replay this ledger.

```mermaid
flowchart LR
  you([You]) -- chat --> lead[Lead chat<br/>talks, calls ens]
  lead -- ens commands --> ens[(ens: ledger + rules)]
  tick[ens tick<br/>every minute, no model] --> ens
  tick -- paseo run / stop --> workers[Workers]
  workers -- ens finish --> ens
  tick -- paseo run --> judge[Judge<br/>fresh per call]
  judge -- ens decide --> ens
  tick -- sitting ready --> phone([Phone])
  tick -- one card per sitting --> lead
```

## The record

| Object | States |
|---|---|
| Goal | `active` · `done` · `failed` · `cancelled` |
| Task | `planned` · `ready` · `running` · `waiting(why)` · `done` · `failed` · `cancelled` |
| Run | `started` · `ended(ok, error, lost, stopped)` |
| Owner item | `queued` · `sent` · `answered` · `withdrawn` |
| Hold | scope (all, a goal or a task) · end (a time, "until resumed", or "until goal X ends") · a deadline it can never pass |

`waiting(why)` is one of: a dependency, you, an approval, a job, or judgment.

`ens` refuses any command that isn't legal in the current state. It exits with a reason, and the caller sees it. Facts from outside, such as "the agent ended", are always recorded. <!-- polish:allow SESSION_REF -->

## Rules `ens` enforces

1. **Nothing starts under a hold.** A hold stops running agents of its scope at once, and their work is committed first. Every hold has a scope and an end, and a hold whose goal fails or is cancelled ends with it.
2. **Priority is a rank.** Higher-ranked ready work starts first. Lower-ranked work uses spare capacity only while the top goal waits on you.
3. **Admission comes from measured memory.** A new run starts only if Paseo's memory group has room for one more agent (measured, about 0.7 GB at peak) and the run count is below the cap. Heavy builds go to the job queue, never into a worker.
4. **Budgets end every loop.**
   - A task gets 2 failed runs before the judge decides.
   - The judge gets 2 calls per task before the task becomes a decision for you.
   - A memory kill or a Paseo restart counts separately, with a cap of 3.
5. **You're asked only through owner items.** Each item is one of four kinds:
   - identity
   - decision <!-- polish:allow DECISIONS_LEADIN -->
   - secret
   - manual step, which must state why no automated route exists

   Each item also has a place, its minutes, a check that proves it was done, and a preflight command.
6. **Sittings.** At your sitting times (for example 09:00 and 18:00), if any item is queued, `ens`:
   - re-runs each preflight;
   - builds one card;
   - sends one soft phone notice;
   - posts the card into the lead chat.

   Outside sittings, only a safety emergency reaches you.
7. **Permission prompts.** A worker stuck on a prompt for more than 2 minutes is stopped, never answered. Its task waits for approval, and the exact command goes onto your next card.
8. **Watchdog.** A run whose agent is gone, errored, or silent and idle for 15 minutes ends `lost` or `error`. The task is retried within its budget, from the last commit.

## The tick, every minute

Each tick does these steps in order:
1. **Reconcile.** Run `paseo ls --json` and match each `ens` run to its agent by label. Record anything that ended, went missing, or has a pending prompt.
2. **Expire holds** whose end has come.
3. **Start ready tasks,** in rank order, while admission allows. Each start runs `paseo run --no-wait --title … --label ens.task=… --label ens.run=… --cwd …` with the worker brief as the prompt.
4. **Start a judge** for each task that is out of budget.
5. **Run the sitting,** if it's time.
6. **Update the board:** one GitHub issue body, edited only when it changes and at most every 5 minutes.
7. **Verify the ledger's hash chain.** A break is a safety emergency.

The tick runs as a user-level timer, needs no root, and holds a lock so two ticks never overlap. If a tick fails three times in a row, a phone notice goes out.

## Commands

| Who | Command | Does |
|---|---|---|
| Lead | `ens goal add`, `ens task add` (with deps, rank, owned paths, brief file) | Planning results go in as goals and tasks |
| Lead | `ens hold`, `ens release`, `ens priority`, `ens cancel` | Your stop, go, first and drop |
| Lead | `ens answer <item> <choice>` | Your answer from chat |
| Lead | `ens status [goal]`, `ens why <task>` | Plain-language status from the ledger |
| Worker | `ens finish <run> <result.json>` | `done`, `needs_owner`, `needs_job`, `blocked_by`, or proposed subtasks |
| Worker | `ens ask <run> <item.json>` | An owner item, checked for kind and fields |
| Judge | `ens menu <task>`, `ens decide <task> <option> --why` | Choose one of the legal options |
| Timer | `ens tick` | The loop above |

## The three instruction files

**Lead skill, for your chat:**
- Talk only; never do the work.
- Send one reply per message from you.
- Every fact comes from `ens status` or `ens why`.
- "stop" runs `ens hold all` at once, then asks whether you meant less.
- Act right away on anything reversible.
- Never turn feedback into a rule.
- Planning is a task like any other. A plan needs your ok only when it contains owner items or anything irreversible.

**Worker brief:**
- The goal and the task, scope in and out, and done-checks.
- The paths it owns, its budget, and its checkpoint.
- Rules:
  - Don't message anyone, and don't ask the user anything.
  - Commit often.
  - Send heavy builds to the job queue.
  - Finish with `ens finish`.
  - If you need something only the owner can give, use `ens ask`, then `ens finish needs_owner`.

**Judge brief:** the facts `ens` provides and the menu from `ens menu`. The judge picks one option and gives a reason. It can't widen scope, raise a budget, or choose anything on the deny list.

## What it does not do yet

Compared with the full design:
- **No verified core.** `ens` has unit tests, not model checking.
- **Isolation.** Workers run under the same user as Paseo. The box's existing deny gate and floor hooks are the protection.
- **The ledger is protected by detection, not prevention.** An edit is caught, not stopped.
- **Interpreting your words.** The lead chat is still a model. <!-- polish:allow SESSION_REF -->
- **Inputs.** There's no GitHub comment input, outbox, state repo view or digest.

## Build

- **One build agent, about 4 hours:**
  - `ens` in about 600 lines;
  - unit tests for every rule above, plus a fake `paseo` for the tick;
  - the three instruction files.
- **Load:** a short session to bring in the current work as goals and tasks, then a test sitting.
- **Hard limit:** no other new infrastructure until the loaded work is moving.

## Decisions needed

Reply like a sitting, for example "1A 2A 3A 4A".

1. **Build it.**
   - A) go (suggested)
   - B) change first
2. **Where the ledger lives.**
   - A) the private state repo, committed hourly for history (suggested)
   - B) local only
3. **Sitting times.**
   - A) 09:00 and 18:00 (suggested)
   - B) other times
4. **Workers at once.**
   - A) as many as memory allows, capped at 3 (suggested)
   - B) 1
